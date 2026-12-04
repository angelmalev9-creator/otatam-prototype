const crypto = require('crypto');
const db = require('./db');
const { cookies, setCookie } = require('./http');

const COOKIE = 'otm_s';
const SESSION_DAYS = 45;

function sha(s) { return crypto.createHash('sha256').update(String(s)).digest('hex'); }
function token(bytes = 32) { return crypto.randomBytes(bytes).toString('base64url'); }

function scrypt(password, salt) {
  return new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, 64, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }, (err, key) => err ? reject(err) : resolve(key));
  });
}

async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const key = await scrypt(String(password), salt);
  return `scrypt$16384$8$1$${salt.toString('base64')}$${key.toString('base64')}`;
}

async function verifyPassword(password, stored) {
  try {
    const [algo, , , , saltB64, keyB64] = String(stored).split('$');
    if (algo !== 'scrypt') return false;
    const expected = Buffer.from(keyB64, 'base64');
    const key = await scrypt(String(password), Buffer.from(saltB64, 'base64'));
    return key.length === expected.length && crypto.timingSafeEqual(key, expected);
  } catch { return false; }
}

async function createSession(res, userId) {
  const t = token();
  await db.q(`insert into sessions(token_hash,user_id,expires_at) values($1,$2, now() + interval '${SESSION_DAYS} days')`, [sha(t), userId]);
  setCookie(res, COOKIE, t, { maxAge: SESSION_DAYS * 86400 });
}

async function destroySession(req, res) {
  const t = cookies(req)[COOKIE];
  if (t && db.hasDb()) { try { await db.q(`delete from sessions where token_hash=$1`, [sha(t)]); } catch {} }
  setCookie(res, COOKIE, '', { maxAge: 0 });
}

async function currentUser(req) {
  if (!db.hasDb()) return null;
  const t = cookies(req)[COOKIE];
  if (!t || t.length < 20) return null;
  try {
    return await db.one(`select u.* from sessions s join users u on u.id=s.user_id where s.token_hash=$1 and s.expires_at>now()`, [sha(t)]);
  } catch { return null; }
}

const ACTIVE = ['active', 'trialing', 'past_due'];

function isPro(u) {
  if (!u) return false;
  const now = Date.now();
  if (u.pro_until && new Date(u.pro_until).getTime() > now) return true;
  if (u.sub_status && ACTIVE.includes(u.sub_status)) {
    if (!u.sub_period_end) return true;
    return new Date(u.sub_period_end).getTime() + 3 * 86400000 > now;
  }
  return false;
}

function publicUser(u) {
  if (!u) return null;
  return {
    id: u.id,
    email: u.email,
    name: u.name || '',
    lang: u.lang || 'en',
    plan: isPro(u) ? 'pro' : 'free',
    refCode: u.ref_code,
    createdAt: u.created_at,
    proUntil: u.pro_until,
    trialTrip: u.trial_trip || null,
    trialAvailable: !isPro(u) && !u.trial_trip,
    billing: u.stripe_customer_id ? {
      status: u.sub_status || null,
      interval: u.sub_interval || null,
      periodEnd: u.sub_period_end || null,
      cancelAtPeriodEnd: !!u.sub_cancel_at_period_end
    } : null
  };
}

function validEmail(e) { return /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,24}$/.test(String(e || '')); }

module.exports = { sha, token, hashPassword, verifyPassword, createSession, destroySession, currentUser, isPro, publicUser, validEmail };
