const crypto = require('crypto');
const { send, fail, body, q, origin, sameOrigin, ipKey, memoryLimit } = require('./_lib/http');
const auth = require('./_lib/auth');
const db = require('./_lib/db');
const plans = require('./_lib/plans');
const stripe = require('./_lib/stripe');
const { track } = require('./_lib/events');

const REF_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';
function refCode() { const b = crypto.randomBytes(7); return Array.from(b, x => REF_ALPHABET[x % REF_ALPHABET.length]).join(''); }
function emailOn() { return !!(process.env.RESEND_API_KEY && process.env.EMAIL_FROM); }

async function attempts(key, max, windowMin) {
  // Brute-force guard stored in Postgres so it holds across function instances.
  const period = 'w' + Math.floor(Date.now() / (windowMin * 60000));
  const row = await db.one(`insert into usage(user_key,period,kind,count) values($1,$2,'auth',1)
    on conflict(user_key,period,kind) do update set count=usage.count+1 returning count`, [key, period]);
  return row.count <= max;
}

async function sendEmail(to, subject, html) {
  const r = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + process.env.RESEND_API_KEY, 'content-type': 'application/json' },
    body: JSON.stringify({ from: process.env.EMAIL_FROM, to: [to], subject, html })
  });
  if (!r.ok) throw new Error('Email failed');
}

async function me(req, res) {
  let user = await auth.currentUser(req);
  if (!user) return send(res, 200, { user: null });
  const stale = !user.billing_synced_at || Date.now() - new Date(user.billing_synced_at).getTime() > 6 * 3600000;
  if (user.stripe_customer_id && stale && stripe.enabled()) { try { user = await stripe.sync(user); } catch {} }
  const u = await plans.usage(user, req);
  const refs = await db.one(`select count(*)::int as n, count(*) filter (where rewarded)::int as rewarded from referrals where referrer=$1`, [user.id]).catch(() => ({ n: 0, rewarded: 0 }));
  return send(res, 200, { user: auth.publicUser(user), usage: { plan: u.plan, edit: u.edit, limits: u.limits }, referrals: refs });
}

async function signup(req, res) {
  const b = body(req);
  const email = String(b.email || '').trim().toLowerCase();
  const password = String(b.password || '');
  if (!auth.validEmail(email)) return fail(res, 400, 'EMAIL', 'Please enter a valid email address.');
  if (password.length < 8) return fail(res, 400, 'PASSWORD', 'Use at least 8 characters for your password.');
  if (!(await attempts(ipKey(req) + ':signup', 8, 60))) return fail(res, 429, 'RATE', 'Too many sign-ups from this network. Try again later.');
  const exists = await db.one(`select id from users where email=$1`, [email]);
  if (exists) return fail(res, 409, 'EXISTS', 'An account with this email already exists. Sign in instead.');
  let referrer = null;
  if (b.ref && /^[a-z0-9]{5,12}$/.test(String(b.ref))) referrer = await db.one(`select id from users where ref_code=$1`, [String(b.ref)]);
  const id = crypto.randomUUID();
  const hash = await auth.hashPassword(password);
  const user = await db.one(`insert into users(id,email,name,password_hash,lang,ref_code,referred_by,bonus_ai) values($1,$2,$3,$4,$5,$6,$7,$8) returning *`,
    [id, email, String(b.name || '').trim().slice(0, 60) || null, hash, b.lang === 'bg' ? 'bg' : 'en', refCode(), referrer ? referrer.id : null, referrer ? 3 : 0]);
  if (referrer) {
    await db.q(`insert into referrals(referred,referrer) values($1,$2) on conflict do nothing`, [id, referrer.id]);
    track('referral_signup', { user, props: { referrer: referrer.id } });
  }
  await auth.createSession(res, id);
  track('signup', { user, props: { ref: !!referrer } });
  return send(res, 200, { user: auth.publicUser(user) });
}

async function login(req, res) {
  const b = body(req);
  const email = String(b.email || '').trim().toLowerCase();
  if (!(await attempts(ipKey(req) + ':login:' + email, 8, 15))) return fail(res, 429, 'RATE', 'Too many attempts. Wait 15 minutes and try again.');
  const user = await db.one(`select * from users where email=$1`, [email]);
  const ok = user && await auth.verifyPassword(String(b.password || ''), user.password_hash);
  if (!ok) return fail(res, 401, 'CREDENTIALS', 'Email or password is incorrect.');
  await auth.createSession(res, user.id);
  track('login', { user });
  return send(res, 200, { user: auth.publicUser(user) });
}

async function forgot(req, res) {
  if (!emailOn()) return fail(res, 503, 'EMAIL_OFF', 'Password reset by email is not available yet.');
  const email = String(body(req).email || '').trim().toLowerCase();
  if (!(await attempts(ipKey(req) + ':forgot', 5, 60))) return fail(res, 429, 'RATE', 'Too many requests. Try again later.');
  const user = auth.validEmail(email) ? await db.one(`select id,email,lang from users where email=$1`, [email]) : null;
  if (user) {
    const t = auth.token(24);
    await db.q(`insert into resets(token_hash,user_id,expires_at) values($1,$2, now() + interval '1 hour')`, [auth.sha(t), user.id]);
    const link = `${origin(req)}/app#/reset?token=${t}`;
    const bg = user.lang === 'bg';
    await sendEmail(user.email, bg ? 'Нова парола за OTATAM' : 'Reset your OTATAM password',
      `<div style="font-family:system-ui,sans-serif;font-size:15px;color:#123d33"><p>${bg ? 'Натиснете връзката, за да изберете нова парола. Тя е валидна 1 час.' : 'Use this link to choose a new password. It is valid for 1 hour.'}</p><p><a href="${link}" style="background:#123d33;color:#fff;padding:12px 18px;border-radius:10px;text-decoration:none;display:inline-block">${bg ? 'Нова парола' : 'Reset password'}</a></p><p style="color:#6b7a73">${bg ? 'Ако не сте поискали това, игнорирайте имейла.' : 'If you did not ask for this, you can ignore this email.'}</p></div>`).catch(() => {});
  }
  return send(res, 200, { ok: true });
}

async function reset(req, res) {
  const b = body(req);
  const password = String(b.password || '');
  if (password.length < 8) return fail(res, 400, 'PASSWORD', 'Use at least 8 characters for your password.');
  const row = await db.one(`select * from resets where token_hash=$1 and used=false and expires_at>now()`, [auth.sha(String(b.token || ''))]);
  if (!row) return fail(res, 400, 'TOKEN', 'This reset link is invalid or has expired.');
  await db.q(`update resets set used=true where token_hash=$1`, [row.token_hash]);
  await db.q(`update users set password_hash=$1 where id=$2`, [await auth.hashPassword(password), row.user_id]);
  await db.q(`delete from sessions where user_id=$1`, [row.user_id]);
  await auth.createSession(res, row.user_id);
  const user = await db.one(`select * from users where id=$1`, [row.user_id]);
  return send(res, 200, { user: auth.publicUser(user) });
}

async function update(req, res) {
  const user = await auth.currentUser(req);
  if (!user) return fail(res, 401, 'AUTH', 'Please sign in.');
  const b = body(req);
  if (b.newPassword) {
    if (String(b.newPassword).length < 8) return fail(res, 400, 'PASSWORD', 'Use at least 8 characters for your password.');
    if (!(await auth.verifyPassword(String(b.password || ''), user.password_hash))) return fail(res, 401, 'CREDENTIALS', 'Current password is incorrect.');
    await db.q(`update users set password_hash=$1 where id=$2`, [await auth.hashPassword(String(b.newPassword)), user.id]);
  }
  const name = b.name !== undefined ? String(b.name).trim().slice(0, 60) : user.name;
  const lang = b.lang === 'bg' || b.lang === 'en' ? b.lang : user.lang;
  const updated = await db.one(`update users set name=$1, lang=$2 where id=$3 returning *`, [name || null, lang, user.id]);
  return send(res, 200, { user: auth.publicUser(updated) });
}

async function remove(req, res) {
  const user = await auth.currentUser(req);
  if (!user) return fail(res, 401, 'AUTH', 'Please sign in.');
  if (!(await auth.verifyPassword(String(body(req).password || ''), user.password_hash))) return fail(res, 401, 'CREDENTIALS', 'Password is incorrect.');
  await stripe.cancelNow(user);
  await db.q(`delete from users where id=$1`, [user.id]);
  await auth.destroySession(req, res);
  return send(res, 200, { ok: true });
}

module.exports = async function handler(req, res) {
  const action = q(req, 'action') || 'me';
  try {
    if (!db.hasDb()) {
      if (action === 'me') return send(res, 200, { user: null, accounts: false });
      return fail(res, 503, 'NO_DB', 'Accounts are not available yet.');
    }
    if (action === 'me' && req.method === 'GET') return await me(req, res);
    if (req.method !== 'POST') return fail(res, 405, 'METHOD', 'POST only');
    if (!sameOrigin(req)) return fail(res, 403, 'ORIGIN', 'Cross-site request blocked');
    if (!memoryLimit(ipKey(req) + ':auth', 60, 60000)) return fail(res, 429, 'RATE', 'Slow down a little.');
    if (action === 'signup') return await signup(req, res);
    if (action === 'login') return await login(req, res);
    if (action === 'logout') { await auth.destroySession(req, res); return send(res, 200, { ok: true }); }
    if (action === 'forgot') return await forgot(req, res);
    if (action === 'reset') return await reset(req, res);
    if (action === 'update') return await update(req, res);
    if (action === 'delete') return await remove(req, res);
    return fail(res, 404, 'UNKNOWN', 'Unknown action');
  } catch (e) {
    if (e.code === 'NO_DB') return fail(res, 503, 'NO_DB', 'Accounts are not available yet.');
    return fail(res, 500, 'SERVER', 'Something went wrong. Please try again.');
  }
};
