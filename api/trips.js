const crypto = require('crypto');
const { send, fail, body, q, sameOrigin } = require('./_lib/http');
const auth = require('./_lib/auth');
const db = require('./_lib/db');
const { track } = require('./_lib/events');
const plans = require('./_lib/plans');

const MAX_BYTES = 900000;
const uuid = s => /^[0-9a-f-]{36}$/i.test(String(s || ''));

function meta(trip) {
  const days = Array.isArray(trip.days) ? trip.days : [];
  const withImg = days.flatMap(d => d.stops || []).filter(s => s && s.image);
  const best = withImg.slice().sort((a, b) => (Number(b.imageScore) || 0) - (Number(a.imageScore) || 0))[0];
  const cover = (trip.destination && typeof trip.destination.image === 'string' && trip.destination.image) || (best && best.image) || null;
  return {
    title: String(trip.title || 'Trip').slice(0, 120),
    destination: String(trip.destination?.name || '').slice(0, 80),
    start: /^\d{4}-\d{2}-\d{2}$/.test(trip.startDate || '') ? trip.startDate : null,
    days: days.length,
    cover
  };
}

function clean(trip) {
  if (!trip || typeof trip !== 'object' || !Array.isArray(trip.days)) throw Object.assign(new Error('Invalid trip'), { status: 400 });
  const json = JSON.stringify(trip);
  if (json.length > MAX_BYTES) throw Object.assign(new Error('Trip is too large'), { status: 413 });
  return json;
}

function row(r) {
  return { id: r.id, title: r.title, destination: r.destination, startDate: r.start_date, days: r.days, cover: r.cover, shareId: r.share_id, updatedAt: r.updated_at, createdAt: r.created_at };
}

async function rewardReferral(user) {
  // The referrer earns 30 days of Pro once a referred friend saves their first trip (max 6 rewards).
  try {
    const ref = await db.one(`select * from referrals where referred=$1 and rewarded=false`, [user.id]);
    if (!ref) return;
    const done = await db.one(`select count(*)::int as n from referrals where referrer=$1 and rewarded=true`, [ref.referrer]);
    await db.q(`update referrals set rewarded=true where referred=$1`, [user.id]);
    if (done.n >= 6) return;
    await db.q(`update users set pro_until = greatest(coalesce(pro_until, now()), now()) + interval '30 days' where id=$1`, [ref.referrer]);
  } catch {}
}

function shareId() { return crypto.randomBytes(8).toString('base64url'); }

module.exports = async function handler(req, res) {
  try {
    if (!db.hasDb()) return fail(res, 503, 'NO_DB', 'Saving to an account is not available yet.');
    const user = await auth.currentUser(req);
    if (!user) return fail(res, 401, 'AUTH', 'Please sign in to save trips.');
    const id = q(req, 'id');
    const action = q(req, 'action');
    if (req.method !== 'GET' && !sameOrigin(req)) return fail(res, 403, 'ORIGIN', 'Cross-site request blocked');

    if (req.method === 'GET') {
      if (id) {
        if (!uuid(id)) return fail(res, 404, 'NOT_FOUND', 'Trip not found');
        const r = await db.one(`select * from trips where id=$1 and user_id=$2`, [id, user.id]);
        if (!r) return fail(res, 404, 'NOT_FOUND', 'Trip not found');
        return send(res, 200, { ...row(r), trip: r.data });
      }
      const rows = await db.q(`select id,title,destination,start_date,days,cover,share_id,updated_at,created_at from trips where user_id=$1 order by updated_at desc limit 200`, [user.id]);
      return send(res, 200, { trips: rows.map(row) });
    }

    if (req.method === 'POST' && !action) {
      const trip = body(req).trip;
      const json = clean(trip);
      const m = meta(trip);
      const newId = crypto.randomUUID();
      const r = await db.one(`insert into trips(id,user_id,title,destination,start_date,days,cover,data) values($1,$2,$3,$4,$5,$6,$7,$8::jsonb) returning *`,
        [newId, user.id, m.title, m.destination, m.start, m.days, m.cover, json]);
      const count = await db.one(`select count(*)::int as n from trips where user_id=$1`, [user.id]);
      if (count.n === 1) await rewardReferral(user);
      track('trip_saved', { user, props: { dest: m.destination, first: count.n === 1 } });
      return send(res, 200, row(r));
    }

    if (req.method === 'POST' && action === 'import') {
      const list = (body(req).trips || []).slice(0, 25);
      const out = [];
      for (const trip of list) {
        try {
          const json = clean(trip), m = meta(trip);
          const r = await db.one(`insert into trips(id,user_id,title,destination,start_date,days,cover,data) values($1,$2,$3,$4,$5,$6,$7,$8::jsonb) returning *`,
            [crypto.randomUUID(), user.id, m.title, m.destination, m.start, m.days, m.cover, json]);
          out.push({ localId: trip.id, ...row(r) });
        } catch {}
      }
      if (out.length) await rewardReferral(user);
      return send(res, 200, { imported: out });
    }

    if (req.method === 'POST' && action === 'copy') {
      const sid = String(body(req).shareId || '');
      const src = await db.one(`select * from trips where share_id=$1`, [sid]);
      if (!src) return fail(res, 404, 'NOT_FOUND', 'Shared trip not found');
      const data = { ...src.data, id: 't_' + crypto.randomBytes(4).toString('hex'), budget: { ...(src.data.budget || {}), expenses: [] }, bookings: [], copiedFrom: sid };
      const m = meta(data);
      const r = await db.one(`insert into trips(id,user_id,title,destination,start_date,days,cover,data) values($1,$2,$3,$4,$5,$6,$7,$8::jsonb) returning *`,
        [crypto.randomUUID(), user.id, m.title, m.destination, m.start, m.days, m.cover, JSON.stringify(data)]);
      return send(res, 200, row(r));
    }

    if (!uuid(id)) return fail(res, 404, 'NOT_FOUND', 'Trip not found');

    if (req.method === 'POST' && (action === 'share' || action === 'unshare')) {
      const existing = await db.one(`select share_id from trips where id=$1 and user_id=$2`, [id, user.id]);
      if (!existing) return fail(res, 404, 'NOT_FOUND', 'Trip not found');
      const sid = action === 'share' ? (existing.share_id || shareId()) : null;
      await db.q(`update trips set share_id=$1 where id=$2 and user_id=$3`, [sid, id, user.id]);
      if (action === 'share') track('trip_shared', { user });
      return send(res, 200, { shareId: sid });
    }

    // A free account's first-trip Pro, used on a trip that already exists (one made before signing up,
    // or before first-trip Pro existed). Once per account; the trip keeps it.
    if (req.method === 'POST' && action === 'trial') {
      if (!plans.trialAvailable(user)) return fail(res, 409, 'TRIAL_USED', 'First-trip Pro is already in use on another trip.', { trialTrip: user.trial_trip || null });
      const r = await db.one(`select data from trips where id=$1 and user_id=$2`, [id, user.id]);
      if (!r) return fail(res, 404, 'NOT_FOUND', 'Trip not found');
      let tid = r.data && typeof r.data.id === 'string' ? r.data.id.slice(0, 40) : '';
      if (!tid) {
        tid = 't_' + crypto.randomBytes(4).toString('hex');
        await db.q(`update trips set data = jsonb_set(data, '{id}', to_jsonb($1::text)) where id=$2 and user_id=$3`, [tid, id, user.id]);
      }
      const u = await db.one(`update users set trial_trip=$1, trial_at=now() where id=$2 and trial_trip is null returning trial_trip`, [tid, user.id]);
      if (!u) return fail(res, 409, 'TRIAL_USED', 'First-trip Pro is already in use on another trip.');
      track('trial_started', { user, props: { dest: String(r.data?.destination?.name || '').slice(0, 80), existing: true } });
      return send(res, 200, { trialTrip: u.trial_trip });
    }

    if (req.method === 'PUT') {
      const trip = body(req).trip;
      const json = clean(trip), m = meta(trip);
      const r = await db.one(`update trips set title=$1,destination=$2,start_date=$3,days=$4,cover=$5,data=$6::jsonb,updated_at=now() where id=$7 and user_id=$8 returning *`,
        [m.title, m.destination, m.start, m.days, m.cover, json, id, user.id]);
      if (!r) return fail(res, 404, 'NOT_FOUND', 'Trip not found');
      return send(res, 200, row(r));
    }

    if (req.method === 'DELETE') {
      await db.q(`delete from trips where id=$1 and user_id=$2`, [id, user.id]);
      return send(res, 200, { ok: true });
    }
    return fail(res, 405, 'METHOD', 'Method not allowed');
  } catch (e) {
    if (e.status) return fail(res, e.status, 'INVALID', e.message);
    return fail(res, 500, 'SERVER', 'Something went wrong. Please try again.');
  }
};
