// Plan limits and metered usage. Costly AI calls are always checked server-side.
const db = require('./db');
const { isPro } = require('./auth');
const { ipKey, memoryLimit } = require('./http');

const LIMITS = {
  guest: { plan: 2, edit: 6, maxDays: 5, period: 'day' },
  free: { plan: 5, edit: 25, maxDays: 7, period: 'month' },
  pro: { plan: 80, edit: 400, maxDays: 14, period: 'month' }
};

function tier(user) { return !user ? 'guest' : isPro(user) ? 'pro' : 'free'; }

function periodKey(kind) {
  const d = new Date().toISOString();
  return kind === 'day' ? d.slice(0, 10) : d.slice(0, 7);
}

function limitsFor(user) {
  const t = tier(user);
  const l = { ...LIMITS[t], tier: t };
  if (user && user.bonus_ai && t !== 'pro') l.plan += Math.min(20, user.bonus_ai);
  return l;
}

async function usage(user, req) {
  const l = limitsFor(user);
  const key = user ? 'u:' + user.id : ipKey(req);
  const period = periodKey(l.period);
  const out = { plan: 0, edit: 0 };
  if (!db.hasDb()) return { ...out, limits: l, key, period };
  try {
    const rows = await db.q(`select kind,count from usage where user_key=$1 and period=$2`, [key, period]);
    rows.forEach(r => { out[r.kind] = r.count; });
  } catch {}
  return { ...out, limits: l, key, period };
}

// Returns {ok, used, limit, tier}. Increments only via commit().
async function check(user, req, kind) {
  const u = await usage(user, req);
  const limit = u.limits[kind];
  if (!db.hasDb()) {
    // Without a database, fall back to a per-instance limiter so AI cost stays bounded.
    const ok = memoryLimit(`${u.key}:${kind}`, kind === 'plan' ? 3 : 10, 86400000);
    return { ok, used: 0, limit, tier: u.limits.tier, key: u.key, period: u.period };
  }
  return { ok: u[kind] < limit, used: u[kind], limit, tier: u.limits.tier, key: u.key, period: u.period };
}

async function commit(c, kind) {
  if (!db.hasDb() || !c) return;
  try {
    await db.q(`insert into usage(user_key,period,kind,count) values($1,$2,$3,1)
      on conflict(user_key,period,kind) do update set count=usage.count+1`, [c.key, c.period, kind]);
  } catch {}
}

module.exports = { LIMITS, tier, limitsFor, usage, check, commit };
