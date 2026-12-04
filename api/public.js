// Public endpoints: runtime config, shared trips, product analytics events, admin funnel.
const { send, fail, body, q, sameOrigin, memoryLimit, ipKey } = require('./_lib/http');
const db = require('./_lib/db');
const auth = require('./_lib/auth');
const stripe = require('./_lib/stripe');
const plans = require('./_lib/plans');
const { track } = require('./_lib/events');

function strip(trip) {
  // Shared view hides private data: expenses, booking references, personal notes.
  const t = { ...trip };
  t.budget = t.budget ? { total: t.budget.total, currency: t.budget.currency } : null;
  t.bookings = [];
  t.checklist = null;
  t.notes = '';
  t.days = (t.days || []).map(d => ({ ...d, notes: '', stops: (d.stops || []).map(s => ({ ...s, note: '', done: false })) }));
  return t;
}

module.exports = async function handler(req, res) {
  const action = q(req, 'action');
  try {
    if (action === 'config') {
      return send(res, 200, {
        accounts: db.hasDb(),
        billing: stripe.enabled() && db.hasDb(),
        billingMode: stripe.enabled() ? stripe.mode() : null,
        email: !!(process.env.RESEND_API_KEY && process.env.EMAIL_FROM),
        pricing: { currency: 'EUR', month: stripe.PRICES.month.cents / 100, year: stripe.PRICES.year.cents / 100, tripPass: Number(process.env.PRO_TRIP_PASS_CENTS || 499) / 100, trialDays: stripe.TRIAL_DAYS },
        limits: plans.LIMITS,
        // Live fares need a provider key; without one the app compares on the providers' own sites.
        travelLive: { flights: !!(process.env.TRAVELPAYOUTS_TOKEN || process.env.SERPAPI_KEY), stays: !!process.env.SERPAPI_KEY }
      }, { 'cache-control': 's-maxage=60, stale-while-revalidate=300' });
    }

    if (action === 'shared') {
      const id = String(q(req, 'id') || '');
      if (!db.hasDb() || !/^[A-Za-z0-9_-]{6,20}$/.test(id)) return send(res, 200, { trip: null });
      const r = await db.one(`select t.data, t.updated_at, u.name, u.ref_code from trips t join users u on u.id=t.user_id where t.share_id=$1`, [id]);
      if (!r) return send(res, 200, { trip: null }); // an expected state, not an error
      track('shared_view', { props: { id } });
      return send(res, 200, { trip: strip(r.data), author: (r.name || '').split(' ')[0] || null, ref: r.ref_code || null, updatedAt: r.updated_at }, { 'cache-control': 's-maxage=30, stale-while-revalidate=120' });
    }

    if (action === 'event') {
      if (req.method !== 'POST' || !sameOrigin(req)) return send(res, 204, {});
      if (!memoryLimit(ipKey(req) + ':ev', 120, 60000)) return send(res, 204, {});
      const b = body(req);
      const user = await auth.currentUser(req);
      await track(String(b.name || ''), { user, anon: b.anon, props: b.props && typeof b.props === 'object' ? b.props : null });
      return send(res, 200, { ok: true });
    }

    if (action === 'stats') {
      const user = await auth.currentUser(req);
      const admins = String(process.env.ADMIN_EMAILS || '').toLowerCase().split(',').map(s => s.trim()).filter(Boolean);
      if (!user || !admins.includes(user.email)) return fail(res, 403, 'FORBIDDEN', 'Admins only');
      const days = Math.min(90, Math.max(1, Number(q(req, 'days')) || 30));
      const events = await db.q(`select name, count(*)::int as n, count(distinct coalesce(user_id::text, anon))::int as people from events where created_at > now() - ($1 || ' days')::interval group by name order by n desc`, [String(days)]);
      const users = await db.one(`select count(*)::int as total, count(*) filter (where created_at > now() - ($1 || ' days')::interval)::int as recent, count(*) filter (where sub_status in ('active','trialing'))::int as paying, count(*) filter (where sub_status='trialing')::int as trialing from users`, [String(days)]);
      const trips = await db.one(`select count(*)::int as total, count(*) filter (where share_id is not null)::int as shared from trips`);
      // Accounts that asked to hear when Pro opens (the launch list), newest first.
      const proList = await db.q(`select u.email, u.name, max(e.created_at) as at from events e join users u on u.id = e.user_id where e.name='pro_interest' group by u.email, u.name order by at desc limit 500`);
      return send(res, 200, { days, events, users, trips, proList });
    }

    return fail(res, 404, 'UNKNOWN', 'Unknown action');
  } catch (e) {
    return fail(res, 500, 'SERVER', 'Something went wrong.');
  }
};
