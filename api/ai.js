// AI itinerary generation and AI editing. Every stop is verified against Wikipedia or OpenStreetMap.
const crypto = require('crypto');
const { send, fail, body, q, sameOrigin } = require('./_lib/http');
const { currentUser } = require('./_lib/auth');
const plans = require('./_lib/plans');
const geo = require('./_lib/geo');
const ai = require('./_lib/ai');
const { track } = require('./_lib/events');

const rid = p => p + '_' + crypto.randomBytes(4).toString('hex');
const clamp = (n, a, b) => Math.max(a, Math.min(b, n));
const PACE = { relaxed: 3, balanced: 4, fast: 5 };
const INTERESTS = ['culture', 'history', 'architecture', 'food', 'nature', 'art', 'photo', 'nightlife', 'shopping', 'beaches', 'hidden', 'family', 'romance', 'wellness', 'adventure'];

const ROLE_KIND = { lunch: 'food', dinner: 'food', breakfast: 'cafe', coffee: 'cafe', shopping: 'shopping', sunset: 'viewpoint', evening: 'nightlife' };
function cleanStop(s, i, lang) {
  let kind = ai.KINDS.includes(s.kind) ? s.kind : 'sight';
  const role = ai.ROLES.includes(s.role) ? s.role : (kind === 'food' ? (s.slot === 'evening' ? 'dinner' : 'lunch') : kind === 'cafe' ? 'coffee' : kind === 'shopping' ? 'shopping' : 'visit');
  if (role !== 'visit' && ['sight', 'neighbourhood'].includes(kind) && ROLE_KIND[role] && role !== 'sunset' && role !== 'evening') kind = ROLE_KIND[role];
  const slot = ai.SLOTS.includes(s.slot) ? s.slot : role === 'lunch' ? 'lunch' : ['dinner', 'sunset', 'evening'].includes(role) ? 'evening' : ['morning', 'lunch', 'afternoon', 'evening'][Math.min(3, i)];
  return {
    id: s.id || rid('s'),
    name: String(s.name || '').slice(0, 120),
    lat: Number(s.lat), lon: Number(s.lon),
    kind, role, romantic: !!s.romantic, slot,
    minutes: clamp(Math.round(Number(s.minutes) || 60), 15, 360),
    why: String(s.why || '').slice(0, 220),
    tip: String(s.tip || '').slice(0, 220),
    book: !!s.book,
    image: s.image || null,
    wiki: s.wiki || null,
    q: s.q ? String(s.q).slice(0, 160) : null,
    wikidata: s.wikidata || null,
    summary: s.summary || '',
    address: s.address || null,
    osm: s.osm || null,
    verified: s.verified || 'osm',
    note: s.note || '',
    source: s.verified === 'wikipedia' ? 'Wikipedia' : 'OpenStreetMap',
    ...(s.hours ? { hours: String(s.hours).slice(0, 160) } : {}),
    ...(s.cuisine ? { cuisine: String(s.cuisine).slice(0, 80) } : {}),
    ...(s.website ? { website: String(s.website).slice(0, 300) } : {}),
    ...(s.phone ? { phone: String(s.phone).slice(0, 40) } : {}),
    ...(s.filled ? { filled: true } : {})
  };
}

/* ---------------- Complete each day like a tour operator would ---------------- */
// After the planner's suggestions are verified, every day gets lunch and dinner, most days a coffee break,
// the trip gets its souvenir and market stops, and couples get a sunset spot. Anything the planner did not
// provide (or that could not be verified) is filled with the closest real place from OpenStreetMap.
const SLOT_RANK = { morning: 0, lunch: 1, afternoon: 2, evening: 3 };
const EVENING_RANK = { sunset: 0, visit: 1, shopping: 1, coffee: 1, dinner: 2, evening: 3 };
function orderDay(stops) {
  return stops.map((s, i) => ({ s, i })).sort((a, b) => (SLOT_RANK[a.s.slot] - SLOT_RANK[b.s.slot]) || (a.s.slot === 'evening' ? (EVENING_RANK[a.s.role] ?? 1) - (EVENING_RANK[b.s.role] ?? 1) : 0) || a.i - b.i).map(x => x.s);
}
const meters = (a, b) => { const m = geo.km(a.lat, a.lon, b.lat, b.lon) * 1000; return m < 1000 ? `${Math.max(50, Math.round(m / 50) * 50)} m` : `${(m / 1000).toFixed(1)} km`; };
const FILL = {
  lunch: { cats: ['restaurant'], slot: 'lunch', minutes: 75, en: d => `Restaurant ${d} from your morning stops — an easy place for lunch.`, bg: d => `Ресторант на ${d} от сутрешните ви спирки — удобен за обяд.` },
  dinner: { cats: ['restaurant'], slot: 'evening', minutes: 90, en: d => `Restaurant ${d} from where the day ends — for dinner.`, bg: d => `Ресторант на ${d} от мястото, където завършва денят — за вечеря.` },
  coffee: { cats: ['cafe', 'pastry'], slot: 'afternoon', minutes: 30, en: d => `Café ${d} off your route for a coffee or something sweet.`, bg: d => `Кафене на ${d} от маршрута — за кафе или нещо сладко.` },
  shopping: { cats: ['souvenir', 'market', 'mercado', 'markt'], slot: 'afternoon', minutes: 45, en: d => `Market or shop ${d} from your route for souvenirs and local products.`, bg: d => `Пазар или магазин на ${d} от маршрута — за сувенири и местни продукти.` },
  sunset: { cats: ['viewpoint', 'mirador', 'miradouro', 'belvedere'], slot: 'evening', minutes: 45, en: d => `Viewpoint ${d} away for the evening light before dinner.`, bg: d => `Панорамна точка на ${d} — за залеза преди вечеря.` }
};

async function completeDays(days, dest, { party, pace, lang, wantShops }) {
  const places = require('./_lib/places');
  const used = new Set(days.flatMap(d => d.stops.map(s => s.name.toLowerCase())));
  let shops = days.reduce((n, d) => n + d.stops.filter(s => s.role === 'shopping').length, 0);
  const needs = [];
  days.forEach((d, di) => {
    const has = r => d.stops.some(s => s.role === r);
    const visits = d.stops.filter(s => s.role === 'visit');
    const anchor = list => (list.length ? centroid(list) : d.stops.length ? centroid(d.stops) : dest);
    const morning = d.stops.filter(s => s.slot === 'morning'), later = d.stops.filter(s => s.slot === 'afternoon' || s.slot === 'evening');
    if (!has('lunch')) needs.push({ d, role: 'lunch', c: anchor(morning.length ? morning : visits) });
    if (!has('dinner')) needs.push({ d, role: 'dinner', c: anchor(later.length ? later : visits) });
    if (!has('coffee') && !has('breakfast') && pace !== 'relaxed') needs.push({ d, role: 'coffee', c: anchor(visits) });
    if (party === 'couple' && !has('sunset') && !d.stops.some(s => s.romantic)) needs.push({ d, role: 'sunset', c: anchor(later.length ? later : visits) });
    if (shops < wantShops && !has('shopping') && (di % 2 === 1 || di === days.length - 1)) { needs.push({ d, role: 'shopping', c: anchor(visits) }); shops++; }
  });
  // Look everything up at once, then hand out places one by one so no place is used twice.
  const lists = await Promise.all(needs.map(n => places.nearby(FILL[n.role].cats, n.c, { maxKm: n.role === 'sunset' || n.role === 'shopping' ? 2.5 : 1.6 }).catch(e => { console.error('[complete]', n.role, e.message); return []; })));
  console.log('[complete]', JSON.stringify(needs.map((n, k) => n.role[0] + lists[k].length)));
  needs.forEach((n, k) => {
    const f = FILL[n.role], p = lists[k].find(x => !used.has(x.name.toLowerCase()));
    if (!p) return;
    used.add(p.name.toLowerCase());
    n.d.stops.push(cleanStop({ ...p, role: n.role, slot: f.slot, minutes: f.minutes, romantic: n.role === 'sunset' && party === 'couple', why: (lang === 'bg' ? f.bg : f.en)(meters(n.c, p)), tip: '', verified: 'osm', filled: true }, n.d.stops.length, lang));
  });
  days.forEach(d => { d.stops = orderDay(d.stops); });
  try { await places.details(days.flatMap(d => d.stops)); } catch (e) { console.error('[complete] details:', e.message); }
}

function fallbackWhy(p, dest, lang) {
  const n = p.popularity || 0;
  if (lang === 'bg') return n ? `Едно от най-документираните места в ${dest.localName || dest.name} — описано в ${n} езикови издания на Wikipedia.` : `Регистрирано място с точни координати в ${dest.localName || dest.name}.`;
  return n ? `One of the most documented places in ${dest.name} — covered by ${n} Wikipedia language editions.` : `A mapped, verifiable place in ${dest.name}.`;
}

function centroid(stops) {
  return { lat: stops.reduce((s, x) => s + x.lat, 0) / stops.length, lon: stops.reduce((s, x) => s + x.lon, 0) / stops.length };
}

async function generate(req, res, user) {
  const b = body(req);
  const lang = b.lang === 'bg' ? 'bg' : 'en';
  const lim = plans.limitsFor(user);
  const wantDays = clamp(Math.round(Number(b.days) || 3), 1, 21);
  if (wantDays > lim.maxDays) return fail(res, 402, 'DAYS_LIMIT', `Trips longer than ${lim.maxDays} days need ${lim.tier === 'guest' ? 'a free account' : 'OTATAM Pro'}.`, { maxDays: lim.maxDays, tier: lim.tier });
  const quota = await plans.check(user, req, 'plan');
  if (!quota.ok) return fail(res, 429, 'QUOTA', 'Plan limit reached for this period.', { tier: quota.tier, limit: quota.limit });

  const pace = PACE[b.pace] ? b.pace : 'balanced';
  const style = ['save', 'value', 'comfort'].includes(b.style) ? b.style : 'value';
  const interests = (Array.isArray(b.interests) ? b.interests : []).filter(x => INTERESTS.includes(x)).slice(0, 8);
  const travellers = clamp(Math.round(Number(b.travellers) || 2), 1, 20);
  const startDate = /^\d{4}-\d{2}-\d{2}$/.test(b.startDate || '') ? b.startDate : geo.addDays(new Date().toISOString().slice(0, 10), 21);

  let dest;
  try {
    const p = b.place;
    if (p && p.name && geo.num(p.lat) != null && geo.num(p.lon) != null) {
      dest = { name: String(p.name).slice(0, 80), searchName: String(p.name).slice(0, 80), country: String(p.country || '').slice(0, 80), countryCode: String(p.countryCode || '').slice(0, 4), lat: Number(p.lat), lon: Number(p.lon), timezone: p.timezone || 'auto' };
      const fc = String(p.featureCode || '');
      // A whole country: plan around its capital or best-known city instead of the country's geographic centre.
      if (/^PCL/.test(fc) || (dest.country && dest.name.toLowerCase() === dest.country.toLowerCase())) {
        const cap = geo.CAPITALS[dest.countryCode];
        const c = cap ? await geo.geocode(cap, lang).catch(() => null) : null;
        if (c && (!dest.countryCode || c.countryCode === dest.countryCode)) dest = { ...c, name: lang === 'bg' && c.localName ? c.localName : c.name };
        else return fail(res, 400, 'COUNTRY', lang === 'bg' ? 'Изберете град в тази държава, например столицата.' : 'Pick a city in this country, for example its capital.');
      } else if (/^(ADM|ISL|RGN|AREA|PEN|MT)/.test(fc)) dest.wide = true; // regions and islands spread further
      // Places picked in Bulgarian arrive with Cyrillic names; look up the English name so searches and checks work.
      if (/[а-я]/i.test(dest.name) && !dest.searchName.match(/[a-z]/i)) {
        const en = await geo.geocode(dest.name, lang).catch(() => null);
        if (en && geo.km(en.lat, en.lon, dest.lat, dest.lon) < 40) { dest.searchName = en.searchName || en.name; dest.population = en.population; dest.localName = dest.name; }
      }
    } else {
      if (!b.destination || String(b.destination).trim().length < 2) return fail(res, 400, 'NO_DEST', 'Tell us where you want to go.');
      dest = await geo.geocode(String(b.destination).trim().slice(0, 80), lang);
    }
  } catch (e) {
    return fail(res, e.status || 502, e.code || 'GEO', e.status === 404 ? 'We could not find that destination. Try a city name.' : 'Destination lookup failed. Please try again.');
  }

  const params = { dest, days: wantDays, startDate, travellers, party: String(b.party || '').slice(0, 40), pace, style, interests, notes: String(b.notes || '').slice(0, 600), lang };
  const per = PACE[pace];
  const t0 = Date.now();
  const weatherP = geo.weather(dest.lat, dest.lon, startDate, wantDays).catch(() => ({ mode: 'none', daily: [] }));
  const coverP = Promise.race([require('./_lib/photos').destPhoto({ name: dest.searchName || dest.name, country: dest.country, lat: dest.lat, lon: dest.lon, wide: !!dest.wide }).catch(() => null), new Promise(r => setTimeout(() => r(null), 12000))]);

  let plan = null, aiError = null;
  try {
    const { system, user: prompt } = ai.planPrompt(params);
    plan = await ai.chatJSON(req, { system, user: prompt, schema: ai.planSchema, name: 'itinerary', maxTokens: Math.min(32000, 6000 + wantDays * (per + 5) * 300), model: quota.tier === 'pro' ? ai.PRO_MODEL : ai.MODEL });
  } catch (e) { aiError = e.message; console.error('[ai.generate] AI failed:', e.message); }

  let days = [];
  let generatedBy = 'ai';
  if (plan && Array.isArray(plan.days)) {
    const flat = [];
    plan.days.slice(0, wantDays).forEach((d, di) => (d.stops || []).slice(0, per + 7).forEach((s, si) => flat.push({ ...s, _d: di, _i: si })));
    const verified = await geo.verifyStops(flat, dest, { maxKm: dest.wide ? 180 : 70 });
    days = plan.days.slice(0, wantDays).map((d, di) => ({
      id: rid('d'), title: String(d.title || '').replace(/^\s*(day|ден)\s*\d+\s*[:\-–—.·]\s*/i, '').slice(0, 90), area: String(d.area || '').slice(0, 90), notes: '',
      stops: verified.filter((v, k) => v && flat[k]._d === di).map((s, i) => cleanStop(s, i, lang))
    }));
  }

  const verifiedCount = days.reduce((n, d) => n + d.stops.length, 0);
  console.log('[ai.generate]', JSON.stringify({ dest: dest.name, ai: !!plan, proposed: plan ? (plan.days || []).reduce((n, d) => n + (d.stops || []).length, 0) : 0, verified: verifiedCount, ms: Date.now() - t0 }));
  if (verifiedCount < wantDays * 2) {
    // Fill gaps with popularity-ranked, mapped places (OpenStreetMap + Wikidata).
    try {
      const radius = dest.wide ? 25 : dest.population && dest.population > 1500000 ? 9 : 6;
      const found = await geo.discover(dest, { interests, radiusKm: radius, limit: wantDays * per + 10 });
      const used = new Set(days.flatMap(d => d.stops.map(s => geo.norm(s.name))));
      const pool = found.filter(p => !used.has(geo.norm(p.name)));
      if (!days.length || verifiedCount === 0) {
        generatedBy = 'data';
        const groups = geo.clusterDays(pool, wantDays, per);
        days = groups.map((g, di) => ({
          id: rid('d'),
          title: lang === 'bg' ? `Ден ${di + 1}` : `Day ${di + 1}`,
          area: '', notes: '',
          stops: g.map((p, i) => cleanStop({ ...p, slot: p.kind === 'food' ? 'lunch' : (i < Math.ceil(g.length / 2) ? 'morning' : (i === g.length - 1 && g.length > 3 ? 'evening' : 'afternoon')), why: fallbackWhy(p, dest, lang), tip: '', verified: p.wiki ? 'wikipedia' : 'osm', minutes: p.kind === 'museum' ? 120 : p.kind === 'food' ? 75 : 60 }, i, lang))
        }));
      } else {
        generatedBy = 'ai+data';
        for (const d of days) {
          while (d.stops.length < Math.min(per, 2) && pool.length) {
            const c = d.stops.length ? centroid(d.stops) : dest;
            pool.sort((a, b) => geo.km(c.lat, c.lon, a.lat, a.lon) - geo.km(c.lat, c.lon, b.lat, b.lon));
            const p = pool.shift();
            d.stops.push(cleanStop({ ...p, slot: 'afternoon', why: fallbackWhy(p, dest, lang), tip: '', verified: p.wiki ? 'wikipedia' : 'osm' }, d.stops.length, lang));
          }
        }
      }
    } catch (e) { console.error('[ai.generate] discover failed:', e.message); if (!verifiedCount) aiError = aiError || e.message; }
  }

  days = days.filter(d => d.stops.length);
  if (days.length) {
    try { await Promise.race([completeDays(days, dest, { party: params.party, pace, lang, wantShops: Math.max(1, Math.ceil(wantDays / 2)) }), new Promise(r => setTimeout(r, 15000))]); }
    catch (e) { console.error('[ai.generate] complete failed:', e.message); }
    console.log('[ai.generate] roles', JSON.stringify(days.map(d => d.stops.map(s => s.role[0] + (s.filled ? '*' : '')).join(''))));
    await geo.enrichImages(days.flatMap(d => d.stops));
  }
  if (!days.length) {
    track('trip_generate_failed', { user, props: { dest: dest.name, err: String(aiError || '').slice(0, 200) } });
    return fail(res, 502, 'NO_PLACES', 'We could not verify enough real places for this destination right now. Please try again in a minute or try a nearby city.');
  }

  const weather = await weatherP;
  await plans.commit(quota, 'plan');
  const destOut = { name: dest.name, localName: dest.localName || null, country: dest.localCountry || dest.country, countryCode: dest.countryCode, lat: dest.lat, lon: dest.lon, timezone: dest.timezone };
  const cover = await coverP;
  if (cover) Object.assign(destOut, { image: cover.image, imagePage: cover.imagePage, imageBy: cover.imageBy });
  const now = new Date().toISOString();
  const trip = {
    v: 2,
    id: rid('t'),
    title: (plan && plan.title ? String(plan.title).slice(0, 80) : null) || (lang === 'bg' ? `${wantDays} дни в ${dest.localName || dest.name}` : `${wantDays} days in ${dest.name}`),
    lang,
    destination: destOut,
    startDate, travellers, party: params.party, pace, style, interests, notes: params.notes,
    departure: String(b.departure || '').slice(0, 60),
    summary: plan && plan.summary ? String(plan.summary).slice(0, 500) : '',
    tips: plan && Array.isArray(plan.tips) ? plan.tips.slice(0, 4).map(t => String(t).slice(0, 220)) : [],
    days,
    weather,
    budget: { total: Math.max(0, Math.round(Number(b.budget) || 0)), currency: 'EUR', targets: null, expenses: [] },
    bookings: [],
    checklist: null,
    generatedBy,
    createdAt: now, updatedAt: now
  };
  track('trip_generated', { user, props: { dest: dest.name, days: wantDays, by: generatedBy, ms: Date.now() - t0, stops: days.reduce((n, d) => n + d.stops.length, 0) } });
  if (req.query && req.query.xsum && process.env.VERCEL_ENV === 'preview') return send(res, 200, { ms: Date.now() - t0, by: generatedBy, days: trip.days.map(d => [d.title, ...d.stops.map(s => `${s.role}${s.filled ? '*' : ''}${s.romantic ? '♥' : ''} | ${s.name} | ${s.kind} | ${s.cuisine || ''} | ${s.hours || ''} | ${s.tip || ''}`)]) }); // XDIAG
  return send(res, 200, { trip, usage: { used: quota.used + 1, limit: quota.limit, tier: quota.tier } });
}

async function edit(req, res, user) {
  const b = body(req);
  const lang = b.lang === 'bg' ? 'bg' : 'en';
  const trip = b.trip;
  const instruction = String(b.instruction || '').trim();
  if (!trip || !Array.isArray(trip.days) || !trip.destination || !instruction) return fail(res, 400, 'BAD_INPUT', 'Missing trip or request.');
  if (trip.days.length > 21) return fail(res, 400, 'BAD_INPUT', 'Trip is too long.');
  const quota = await plans.check(user, req, 'edit');
  if (!quota.ok) return fail(res, 429, 'QUOTA', 'Edit limit reached for this period.', { tier: quota.tier, limit: quota.limit });

  const byId = new Map();
  trip.days.forEach(d => (d.stops || []).forEach(s => byId.set(String(s.id), s)));
  const dest = { name: trip.destination.name, searchName: trip.destination.name, lat: Number(trip.destination.lat), lon: Number(trip.destination.lon) };
  if (!Number.isFinite(dest.lat) || !Number.isFinite(dest.lon)) return fail(res, 400, 'BAD_INPUT', 'Trip destination is missing coordinates.');

  let out;
  try {
    const { system, user: prompt } = ai.editPrompt({ trip, instruction, lang });
    out = await ai.chatJSON(req, { system, user: prompt, schema: ai.editSchema, name: 'itinerary_edit', maxTokens: Math.min(24000, 6000 + trip.days.length * 6 * 260), temperature: 0.3, model: quota.tier === 'pro' ? ai.PRO_MODEL : ai.MODEL });
  } catch (e) {
    console.error('[ai.edit] AI failed:', e.message);
    return fail(res, 502, 'AI_FAILED', 'The assistant is unavailable right now. Your trip was not changed.');
  }
  if (!out || !Array.isArray(out.days) || out.changed === false) {
    await plans.commit(quota, 'edit');
    return send(res, 200, { reply: String(out?.reply || ''), changed: false, days: null });
  }

  const fresh = [];
  out.days.forEach((d, di) => (d.stops || []).forEach((s, si) => { if (!s.keep || !byId.has(String(s.keep))) fresh.push({ ...s, _d: di, _i: si }); }));
  const verified = fresh.length ? await geo.verifyStops(fresh, dest) : [];
  const vmap = new Map(fresh.map((s, k) => [`${s._d}:${s._i}`, verified[k]]));
  const dropped = fresh.filter((s, k) => !verified[k]).map(s => s.name);
  await geo.enrichImages(verified.filter(Boolean));

  const days = out.days.slice(0, 21).map((d, di) => {
    const orig = trip.days[di] || {};
    const stops = [];
    (d.stops || []).forEach((s, si) => {
      if (s.keep && byId.has(String(s.keep))) {
        const o = byId.get(String(s.keep));
        stops.push({ ...o, slot: ai.SLOTS.includes(s.slot) ? s.slot : o.slot });
      } else {
        const v = vmap.get(`${di}:${si}`);
        if (v) stops.push({ ...cleanStop(v, si, lang), added: 'ai' });
      }
    });
    return { id: orig.id || rid('d'), title: String(d.title || orig.title || '').slice(0, 90), area: String(d.area || orig.area || '').slice(0, 90), notes: orig.notes || '', stops };
  });

  await plans.commit(quota, 'edit');
  track('ai_edit', { user, props: { dest: dest.name, dropped: dropped.length } });
  return send(res, 200, { reply: String(out.reply || '').slice(0, 600), changed: true, days, dropped, usage: { used: quota.used + 1, limit: quota.limit, tier: quota.tier } });
}

module.exports = async function handler(req, res) {
  const xdiag = req.method === 'GET' && process.env.VERCEL_ENV === 'preview' && req.query && req.query.xbody; // XDIAG preview only
  if (xdiag) { req.body = JSON.parse(req.query.xbody); req.method = 'POST'; }
  if (req.method !== 'POST') return fail(res, 405, 'METHOD', 'POST only');
  if (!xdiag && !sameOrigin(req)) return fail(res, 403, 'ORIGIN', 'Cross-site request blocked');
  try {
    const user = await currentUser(req);
    const action = q(req, 'action') || 'generate';
    if (action === 'generate') return await generate(req, res, user);
    if (action === 'edit') return await edit(req, res, user);
    return fail(res, 404, 'UNKNOWN', 'Unknown action');
  } catch (e) {
    return fail(res, 500, 'SERVER', 'Something went wrong. Please try again.');
  }
};
