// Minimal Stripe REST client (no SDK). Products and prices are created on first use.
const crypto = require('crypto');
const db = require('./db');

const API = 'https://api.stripe.com/v1/';
const VERSION = '2024-06-20';
const PRICES = {
  month: { cents: Number(process.env.PRO_MONTHLY_CENTS || 599), lookup: null },
  year: { cents: Number(process.env.PRO_YEARLY_CENTS || 3900), lookup: null }
};
PRICES.month.lookup = `otatam_pro_month_eur_${PRICES.month.cents}`;
PRICES.year.lookup = `otatam_pro_year_eur_${PRICES.year.cents}`;
const TRIAL_DAYS = Number(process.env.PRO_TRIAL_DAYS || 7);

function enabled() { return /^(sk|rk)_(test|live)_/.test(process.env.STRIPE_SECRET_KEY || ''); }
function mode() { return String(process.env.STRIPE_SECRET_KEY || '').includes('_live_') ? 'live' : 'test'; }

function encode(obj, prefix, out = []) {
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === null) continue;
    const key = prefix ? `${prefix}[${k}]` : k;
    if (Array.isArray(v)) v.forEach((x, i) => typeof x === 'object' ? encode(x, `${key}[${i}]`, out) : out.push([`${key}[${i}]`, String(x)]));
    else if (typeof v === 'object') encode(v, key, out);
    else out.push([key, String(v)]);
  }
  return out;
}

async function call(path, { method = 'GET', params = null, idempotency } = {}) {
  const qs = params ? new URLSearchParams(encode(params)).toString() : '';
  const headers = { authorization: 'Bearer ' + process.env.STRIPE_SECRET_KEY, 'stripe-version': VERSION };
  if (method !== 'GET') headers['content-type'] = 'application/x-www-form-urlencoded';
  if (idempotency) headers['idempotency-key'] = idempotency;
  const r = await fetch(API + path + (method === 'GET' && qs ? '?' + qs : ''), { method, headers, body: method === 'GET' ? undefined : qs });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(d.error?.message || `Stripe ${r.status}`), { status: r.status, stripe: d.error });
  return d;
}

let priceCache = null;
async function prices() {
  if (priceCache) return priceCache;
  const found = await call('prices', { params: { active: 'true', lookup_keys: [PRICES.month.lookup, PRICES.year.lookup], limit: 10 } });
  const byKey = Object.fromEntries((found.data || []).map(p => [p.lookup_key, p]));
  let product = null;
  for (const interval of ['month', 'year']) {
    if (byKey[PRICES[interval].lookup]) continue;
    if (!product) {
      const list = await call('products', { params: { active: 'true', limit: 100 } });
      product = (list.data || []).find(p => p.metadata && p.metadata.otatam === 'pro');
      if (!product) product = await call('products', { method: 'POST', params: { name: 'OTATAM Pro', description: 'Unlimited AI trip planning, longer trips, route optimisation and exports.', metadata: { otatam: 'pro' } }, idempotency: 'otatam-pro-product-v1' });
    }
    byKey[PRICES[interval].lookup] = await call('prices', { method: 'POST', params: { product: product.id, currency: 'eur', unit_amount: PRICES[interval].cents, recurring: { interval }, lookup_key: PRICES[interval].lookup, nickname: `OTATAM Pro ${interval}ly` }, idempotency: `otatam-price-${PRICES[interval].lookup}` });
  }
  priceCache = { month: byKey[PRICES.month.lookup].id, year: byKey[PRICES.year.lookup].id };
  return priceCache;
}

async function ensureCustomer(user) {
  if (user.stripe_customer_id) return user.stripe_customer_id;
  const c = await call('customers', { method: 'POST', params: { email: user.email, name: user.name || undefined, metadata: { user_id: user.id } }, idempotency: `otatam-cus-${user.id}` });
  await db.q(`update users set stripe_customer_id=$1 where id=$2`, [c.id, user.id]);
  user.stripe_customer_id = c.id;
  return c.id;
}

const RANK = { active: 5, trialing: 5, past_due: 4, unpaid: 2, incomplete: 1, canceled: 0, incomplete_expired: 0, paused: 1 };

async function sync(user) {
  if (!enabled() || !user.stripe_customer_id) return user;
  const list = await call('subscriptions', { params: { customer: user.stripe_customer_id, status: 'all', limit: 10 } });
  const subs = (list.data || []).sort((a, b) => (RANK[b.status] || 0) - (RANK[a.status] || 0) || b.created - a.created);
  const s = subs[0];
  const row = s ? {
    id: s.id, status: s.status,
    interval: s.items?.data?.[0]?.price?.recurring?.interval || s.plan?.interval || null,
    end: s.current_period_end || s.items?.data?.[0]?.current_period_end || null,
    cancel: !!s.cancel_at_period_end
  } : { id: null, status: null, interval: null, end: null, cancel: false };
  const updated = await db.one(`update users set stripe_subscription_id=$1, sub_status=$2, sub_interval=$3, sub_period_end=$4, sub_cancel_at_period_end=$5, billing_synced_at=now() where id=$6 returning *`,
    [row.id, row.status, row.interval, row.end ? new Date(row.end * 1000).toISOString() : null, row.cancel, user.id]);
  return updated || user;
}

async function hadSubscription(customer) {
  const list = await call('subscriptions', { params: { customer, status: 'all', limit: 1 } });
  return (list.data || []).length > 0;
}

async function checkout(user, interval, origin) {
  const p = await prices();
  const customer = await ensureCustomer(user);
  const trial = TRIAL_DAYS > 0 && !(await hadSubscription(customer));
  const session = await call('checkout/sessions', {
    method: 'POST',
    params: {
      mode: 'subscription',
      customer,
      client_reference_id: user.id,
      line_items: [{ price: interval === 'year' ? p.year : p.month, quantity: 1 }],
      allow_promotion_codes: 'true',
      success_url: `${origin}/app?checkout=success#/account`,
      cancel_url: `${origin}/pricing?checkout=cancelled`,
      subscription_data: { metadata: { user_id: user.id }, ...(trial ? { trial_period_days: TRIAL_DAYS } : {}) },
      metadata: { user_id: user.id }
    }
  });
  return { url: session.url, trial };
}

async function portal(user, origin) {
  const customer = await ensureCustomer(user);
  try {
    return (await call('billing_portal/sessions', { method: 'POST', params: { customer, return_url: `${origin}/app#/account` } })).url;
  } catch (e) {
    if (!/configuration/i.test(e.message)) throw e;
    const conf = await call('billing_portal/configurations', {
      method: 'POST',
      params: {
        business_profile: { headline: 'OTATAM Pro' },
        features: {
          customer_update: { enabled: 'true', allowed_updates: ['email', 'address', 'tax_id'] },
          invoice_history: { enabled: 'true' },
          payment_method_update: { enabled: 'true' },
          subscription_cancel: { enabled: 'true', mode: 'at_period_end' }
        }
      }
    });
    return (await call('billing_portal/sessions', { method: 'POST', params: { customer, return_url: `${origin}/app#/account`, configuration: conf.id } })).url;
  }
}

function verifyWebhook(raw, header) {
  const secret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!secret || !header) return false;
  const parts = Object.fromEntries(String(header).split(',').map(x => x.split('=')).map(([k, ...v]) => [k, v.join('=')]));
  const t = parts.t;
  const sigs = String(header).split(',').filter(x => x.startsWith('v1=')).map(x => x.slice(3));
  if (!t || !sigs.length || Math.abs(Date.now() / 1000 - Number(t)) > 600) return false;
  const expected = crypto.createHmac('sha256', secret).update(`${t}.${raw.toString('utf8')}`).digest('hex');
  return sigs.some(s => s.length === expected.length && crypto.timingSafeEqual(Buffer.from(s), Buffer.from(expected)));
}

async function cancelNow(user) {
  if (!enabled() || !user.stripe_subscription_id) return;
  try { await call(`subscriptions/${user.stripe_subscription_id}`, { method: 'DELETE' }); } catch {}
}

module.exports = { enabled, mode, prices, checkout, portal, sync, verifyWebhook, cancelNow, PRICES, TRIAL_DAYS };
