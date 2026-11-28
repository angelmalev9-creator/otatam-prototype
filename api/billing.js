const { send, fail, body, rawBody, q, origin, sameOrigin } = require('./_lib/http');
const { currentUser } = require('./_lib/auth');
const stripe = require('./_lib/stripe');
const db = require('./_lib/db');
const { track } = require('./_lib/events');

async function webhook(req, res) {
  const raw = await rawBody(req);
  if (!stripe.verifyWebhook(raw, req.headers['stripe-signature'])) return fail(res, 400, 'SIGNATURE', 'Invalid signature');
  let evt; try { evt = JSON.parse(raw.toString('utf8')); } catch { return fail(res, 400, 'BAD_JSON', 'Bad payload'); }
  const obj = evt.data && evt.data.object || {};
  const customer = obj.customer || null;
  if (customer && /^(checkout\.session\.completed|customer\.subscription\.|invoice\.)/.test(evt.type)) {
    const user = await db.one(`select * from users where stripe_customer_id=$1`, [customer]);
    if (user) {
      await stripe.sync(user);
      if (evt.type === 'checkout.session.completed') track('checkout_success', { user, props: { via: 'webhook' } });
    }
  }
  return send(res, 200, { received: true });
}

module.exports = async function handler(req, res) {
  const action = q(req, 'action');
  try {
    if (action === 'webhook') {
      if (req.method !== 'POST') return fail(res, 405, 'METHOD', 'POST only');
      return await webhook(req, res);
    }
    if (req.method !== 'POST') return fail(res, 405, 'METHOD', 'POST only');
    if (!sameOrigin(req)) return fail(res, 403, 'ORIGIN', 'Cross-site request blocked');
    if (!stripe.enabled()) return fail(res, 503, 'BILLING_OFF', 'Payments are not enabled yet.');
    const user = await currentUser(req);
    if (!user) return fail(res, 401, 'AUTH', 'Please sign in first.');
    const b = body(req);
    if (action === 'checkout') {
      const interval = b.interval === 'year' ? 'year' : 'month';
      const out = await stripe.checkout(user, interval, origin(req));
      track('checkout_started', { user, props: { interval, trial: out.trial } });
      return send(res, 200, out);
    }
    if (action === 'portal') return send(res, 200, { url: await stripe.portal(user, origin(req)) });
    if (action === 'sync') {
      const updated = await stripe.sync(user);
      const { publicUser } = require('./_lib/auth');
      if (b.fromCheckout) track('checkout_success', { user: updated, props: { via: 'return' } });
      return send(res, 200, { user: publicUser(updated) });
    }
    return fail(res, 404, 'UNKNOWN', 'Unknown action');
  } catch (e) {
    return fail(res, e.status && e.status < 500 ? 400 : 502, 'BILLING', 'Billing request failed: ' + (e.message || 'unknown error'));
  }
};
