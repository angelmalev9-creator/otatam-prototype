// Plan limits and metered usage. Costly AI calls are always checked server-side.
const db = require('./db');
const { isPro } = require('./auth');
const { ipKey, memoryLimit } = require('./http');

// tripEdits: AI changes ("Ask OTATAM") per trip; null = no per-trip limit (Pro, and a free account's first trip).
const LIMITS = {
  guest: { plan: 2, edit: 6, maxDays: 4, tripEdits: 3, period: 'day' },
  free: { plan: 5, edit: 25, maxDays: 4, tripEdits: 3, period: 'month' },
  pro: { plan: 80, edit: 400, maxDays: 14, tripEdits: null, period: 'month' }
};

// Used only while there is no database (no accounts yet), so a failed attempt never uses up the day.
const NO_DB_CAP = { plan: 8, edit: 30 };
const MEM = new Map();
const today = () => new Date().toISOString().slice(0, 10);
function memUsed(k) { const e = MEM.get(k); return e && e.day === today() ? e.n : 0; }
function memAdd(k) { const d = today(), e = MEM.get(k); MEM.set(k, e && e.day === d ? { day: d, n: e.n + 1 } : { day: d, n: 1 }); if (MEM.size > 50000) MEM.clear(); }

function tier(user) { return !user ? 'guest' : isPro(user) ? 'pro' : 'free'; }

function periodKey(kind) {
  const d = new Date().toISOString();
  return kind === 'day' ? d.slice(0, 10) : d.slice(0, 7);
}

// A free account's first trip includes Pro: it can be as long as a Pro trip and has no per-trip AI limit.
function trialAvailable(user) { return !!user && !isPro(user) && !user.trial_trip; }
function tripIsPro(user, tripId) { return !!user && (isPro(user) || (!!user.trial_trip && !!tripId && user.trial_trip === String(tripId))); }

function limitsFor(user, { trial = false } = {}) {
  const t = tier(user);
  const l = { ...LIMITS[t], tier: t };
  if (user && user.bonus_ai && t !== 'pro') l.plan += Math.min(20, user.bonus_ai);
  if (trial) Object.assign(l, { maxDays: LIMITS.pro.maxDays, tripEdits: null, trial: true });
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
    // Without a database: a per-instance daily counter that only counts successful results (see commit).
    const cap = kind === 'plan' ? NO_DB_CAP.plan : NO_DB_CAP.edit;
    const used = memUsed(`${u.key}:${kind}`);
    return { ok: used < cap, used, limit: cap, tier: u.limits.tier, key: u.key, period: u.period, mem: `${u.key}:${kind}` };
  }
  return { ok: u[kind] < limit, used: u[kind], limit, tier: u.limits.tier, key: u.key, period: u.period };
}

async function commit(c, kind) {
  if (c && c.mem) { memAdd(c.mem); return; }
  if (!db.hasDb() || !c || !c.key) return;
  try {
    await db.q(`insert into usage(user_key,period,kind,count) values($1,$2,$3,1)
      on conflict(user_key,period,kind) do update set count=usage.count+1`, [c.key, c.period, kind]);
  } catch {}
}

// AI changes on one trip. Returns {ok, used, limit}; commit() it like any other check.
async function checkTrip(user, req, tripId, limit) {
  if (limit == null) return { ok: true, used: 0, limit: null };
  tripId = tripId || 'none';
  const key = 't:' + (user ? user.id : ipKey(req)) + ':' + String(tripId).slice(0, 48);
  if (!db.hasDb()) { const used = memUsed(key); return { ok: used < limit, used, limit, mem: key }; }
  let used = 0;
  try { const r = await db.one(`select count from usage where user_key=$1 and period='trip' and kind='edit'`, [key]); used = r ? r.count : 0; } catch {}
  return { ok: used < limit, used, limit, key, period: 'trip' };
}

module.exports = { LIMITS, tier, limitsFor, trialAvailable, tripIsPro, usage, check, checkTrip, commit };
