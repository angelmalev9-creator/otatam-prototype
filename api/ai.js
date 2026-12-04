// AI itinerary generation and AI editing. Every stop is verified against Wikipedia or OpenStreetMap.
const crypto = require('crypto');
const { send, fail, body, q, sameOrigin, ipKey, memoryLimit } = require('./_lib/http');
const { currentUser } = require('./_lib/auth');
const plans = require('./_lib/plans');
const geo = require('./_lib/geo');
const ai = require('./_lib/ai');
const db = require('./_lib/db');
const cal = require('./_lib/days');
const CAL = require('../public/assets/calendar.js');
const { track } = require('./_lib/events');
const sleep = (ms, v) => new Promise(r => setTimeout(() => r(v), ms));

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
  breakfast: { cats: ['cafe', 'pastry'], maxKm: 1.2, slot: 'morning', minutes: 45, en: d => `Café ${d} from your first stop — for breakfast.`, bg: d => `Кафене на ${d} от първата спирка — за закуска.` },
  lunch: { cats: ['restaurant'], maxKm: 2, slot: 'lunch', minutes: 75, en: d => `Restaurant ${d} from your morning stops — an easy place for lunch.`, bg: d => `Ресторант на ${d} от сутрешните ви спирки — удобен за обяд.` },
  dinner: { cats: ['restaurant'], maxKm: 2, slot: 'evening', minutes: 90, en: d => `Restaurant ${d} from where the day ends — for dinner.`, bg: d => `Ресторант на ${d} от мястото, където завършва денят — за вечеря.` },
  coffee: { cats: ['cafe', 'pastry'], maxKm: 1.6, slot: 'afternoon', minutes: 30, en: d => `Café ${d} off your route for a coffee or something sweet.`, bg: d => `Кафене на ${d} от маршрута — за кафе или нещо сладко.` },
  shopping: { cats: ['souvenir', 'market'], maxKm: 2.5, slot: 'afternoon', minutes: 45, en: d => `Market or shop ${d} from your route for souvenirs and local products.`, bg: d => `Пазар или магазин на ${d} от маршрута — за сувенири и местни продукти.` },
  sunset: { cats: ['viewpoint'], maxKm: 3, slot: 'evening', minutes: 45, en: d => `Viewpoint ${d} away for the evening light before dinner.`, bg: d => `Панорамна точка на ${d} — за залеза преди вечеря.` },
  evening: { cats: ['bar'], maxKm: 1.5, slot: 'evening', minutes: 75, en: d => `Bar ${d} from dinner for a drink to end the day.`, bg: d => `Бар на ${d} от вечерята — за едно питие в края на деня.` }
};

async function completeDays(days, dest, { party, pace, lang, wantShops, pre, startDate, others = [] }) {
  const places = require('./_lib/places');
  const all = days.flatMap(d => d.stops).concat(others);
  const used = new Set(all.flatMap(s => [String(s.name || '').toLowerCase(), s.osm].filter(Boolean)));
  let shops = all.filter(s => s.role === 'shopping').length;
  let sunsets = all.filter(s => s.role === 'sunset').length;
  const night = party === 'couple' || party === 'friends';
  const needs = [];
  days.forEach((d, di) => {
    const has = r => d.stops.some(s => s.role === r);
    const visits = d.stops.filter(s => s.role === 'visit');
    const anchor = list => (list.length ? centroid(list) : d.stops.length ? centroid(d.stops) : dest);
    const morning = d.stops.filter(s => s.slot === 'morning'), later = d.stops.filter(s => s.slot === 'afternoon' || s.slot === 'evening');
    const date = startDate ? geo.addDays(startDate, di) : null;
    const need = (role, c) => needs.push({ d, role, c, date, cats: FILL[role].cats, maxKm: FILL[role].maxKm });
    if (!has('lunch')) need('lunch', anchor(morning.length ? morning : visits));
    if (!has('dinner')) need('dinner', anchor(later.length ? later : visits));
    if (!has('coffee') && !has('breakfast') && pace !== 'relaxed') need('coffee', anchor(visits));
    const wantSunset = party === 'couple' ? !has('sunset') : (!sunsets && di === Math.min(1, days.length - 1));
    if (wantSunset) { need('sunset', anchor(later.length ? later : visits)); sunsets++; }
    if (shops < wantShops && !has('shopping') && (di % 2 === 1 || di === days.length - 1)) { need('shopping', anchor(visits)); shops++; }
    if (night && !has('evening') && di < days.length - 1 && di % 2 === 0) need('evening', anchor(later.length ? later : visits));
  });
  if (!needs.length) return;
  // Needs close to each other share one search per category; each gets the closest place not used yet.
  const picks = await places.forNeeds(needs, { used, pre, cc: String(dest.countryCode || '').toUpperCase(), avoid: all.filter(s => s.role !== 'visit') });
  console.log('[complete]', JSON.stringify(needs.map((n, k) => n.role.slice(0, 2) + (picks[k] ? '+' : '-'))));
  needs.forEach((n, k) => {
    const f = FILL[n.role], p = picks[k];
    if (!p) return;
    n.d.stops.push(cleanStop({ ...p, role: n.role, slot: f.slot, minutes: f.minutes, romantic: n.role === 'sunset' && party === 'couple', why: (lang === 'bg' ? f.bg : f.en)(meters(n.c, p)), tip: '', verified: 'osm', filled: true }, n.d.stops.length, lang));
  });
  days.forEach(d => { d.stops = orderDay(d.stops); });
  try { await places.details(days.flatMap(d => d.stops)); } catch (e) { console.error('[complete] details:', e.message); }
}

/* ---------------- Check the finished days against the calendar ---------------- */
// Closed that day (weekly closing day or public holiday), lunch where only dinner is served, the same restaurant
// twice, a sunset stop after dark: fixed here, after planning and after every edit, so the traveller never
// finds out on the spot. A meal, break or shop that has to go is replaced by the closest real place of the
// same kind that is open then.
async function repair(days, calDays, { dest, lang, pre = null, minVisits = 2, waitMs = 8000, hours = null }) {
  const cc = String(dest.countryCode || '').toUpperCase();
  // Sights found through Wikipedia have no hours yet: look them up on OpenStreetMap by their Wikidata id
  // (generation starts this early and passes the promise in; an edit looks them up here).
  try { const n = await Promise.race([hours || require('./_lib/places').hoursByWikidata(days.flatMap(d => d.stops)), sleep(Math.min(9000, waitMs), 'timeout')]); console.log('[repair] hours from OSM:', n); }
  catch (e) { console.error('[repair] hours:', e.message); }
  const r = cal.check(days, calDays, { cc, minVisits });
  let replaced = 0;
  // On a public holiday shops stay shut, so a closed shop is not swapped for another shop.
  const want = r.removed.filter(x => FILL[x.role] && !(x.role === 'shopping' && x.holiday));
  if (want.length) {
    const places = require('./_lib/places');
    const all = days.flatMap(d => d.stops);
    const gone = r.removed.map(x => x.s);
    const used = new Set(all.concat(gone).flatMap(s => [String(s.name || '').toLowerCase(), s.osm].filter(Boolean)));
    const needs = want.map(x => ({ role: x.role, c: { lat: x.s.lat, lon: x.s.lon }, date: x.date, holiday: x.holiday, window: cal.windowOf(x.role, cc), cats: FILL[x.role].cats, maxKm: FILL[x.role].maxKm }));
    let picks = [];
    try { picks = await Promise.race([places.forNeeds(needs, { used, pre, cc, avoid: all.filter(s => s.role !== 'visit').concat(gone) }), sleep(waitMs, [])]); }
    catch (e) { console.error('[repair] refill:', e.message); }
    // Put each replacement where the old stop was; latest removal first so earlier positions stay right.
    for (let k = want.length - 1; k >= 0; k--) {
      const x = want[k], p = picks[k], f = FILL[x.role];
      if (!p) continue;
      x.d.stops.splice(Math.min(x.at, x.d.stops.length), 0, cleanStop({ ...p, role: x.role, slot: x.s.slot || f.slot, minutes: x.s.minutes || f.minutes, romantic: !!x.s.romantic, why: (lang === 'bg' ? f.bg : f.en)(meters(x.s, p)), tip: '', verified: 'osm', filled: true }, x.at, lang));
      replaced++;
    }
  }
  const sunsets = cal.fixSunsets(days, calDays, cc);
  const timed = cal.fitTimes(days, calDays, cc);
  const out = { removed: r.removed.length, replaced, moved: r.moved.length + timed.length, dropped: r.dropped.length, sunsets: sunsets.length };
  if (out.removed || out.moved || out.dropped || out.sunsets) console.log('[repair]', JSON.stringify({ ...out, why: r.removed.map(x => `${x.role}:${x.why}`).concat(r.moved.map(m => `visit:${m.why}`), r.dropped.map(m => `drop:${m.why}`)) }));
  return out;
}
/* ---------------- Every meal and break with a real photo ---------------- */
// A café, restaurant, bar, shop or viewpoint that has no photo of its own (Wikimedia, its OpenStreetMap entry or
// its own website) is swapped for the closest place of the same kind that does: same role, same time of day,
// open then, within walking distance. Up to five candidates per stop, likeliest to have a photo first, checked together.
// A stop is only kept without a photo when nothing nearby has one.
async function photoSwap(days, { dest, lang, pre = null, calDays = [], budgetMs = 8000, only = null }) {
  const t0 = Date.now();
  const left = () => budgetMs - (Date.now() - t0);
  const todo = [];
  days.forEach((d, di) => d.stops.forEach((s, at) => {
    if (!s.image && FILL[s.role] && Number.isFinite(Number(s.lat)) && (!only || only.has(s.id))) todo.push({ d, di, s });
  }));
  if (!todo.length) return { swapped: 0, left: 0, swaps: [] };
  const places = require('./_lib/places');
  const cc = String(dest.countryCode || '').toUpperCase();
  const all = days.flatMap(d => d.stops);
  const used = new Set(all.flatMap(s => [String(s.name || '').toLowerCase(), s.osm].filter(Boolean)));
  const avoid = all.filter(s => s.role !== 'visit');
  // One search: up to five places per stop, the likeliest to have a photo first; their photos are checked together.
  const needs = todo.map(x => {
    const c = calDays[x.di] || {};
    return { role: x.s.role, c: { lat: Number(x.s.lat), lon: Number(x.s.lon) }, date: c.date || null, holiday: !!c.holiday, window: cal.windowOf(x.s.role, cc), cats: FILL[x.s.role].cats, maxKm: Math.min(FILL[x.s.role].maxKm, 1.4) };
  });
  let lists = [];
  try { lists = await Promise.race([places.forNeeds(needs, { used, pre, cc, avoid, many: 5 }), sleep(Math.max(1000, budgetMs * 0.4), [])]); }
  catch (e) { console.error('[photoSwap] candidates:', e.message); }
  const cands = todo.map((x, k) => (lists[k] || []).map(p => {
    const f = FILL[x.s.role];
    return cleanStop({ ...p, role: x.s.role, slot: x.s.slot || f.slot, minutes: x.s.minutes || f.minutes, romantic: !!x.s.romantic, why: (lang === 'bg' ? f.bg : f.en)(meters(x.s, p)), tip: '', verified: 'osm', filled: true }, 0, lang);
  }));
  const flat = cands.flat();
  if (flat.length && left() > 800) await Promise.race([geo.enrichImages(flat, { budgetMs: Math.max(800, left() - 300), concurrency: 12 }), sleep(Math.max(800, left()))]);
  const V = require('./_lib/photos').PHOTO_V;
  const swaps = [];
  todo.forEach((x, k) => {
    const pick = cands[k].find(c => c.image);
    // Every nearby candidate was checked and none has a photo: don't offer this swap again later.
    if (!pick) { if (cands[k].length && cands[k].every(c => c.imgV === V)) x.s.noSwap = true; return; }
    const at = x.d.stops.indexOf(x.s);
    if (at < 0) return;
    pick.id = x.s.id; // the stop keeps its place in the day (and its notes, done mark and bookings on the client)
    x.d.stops[at] = pick;
    swaps.push({ id: x.s.id, from: x.s.name, stop: pick });
  });
  const out = { swapped: swaps.length, left: todo.length - swaps.length, swaps };
  console.log('[photoSwap]', JSON.stringify({ todo: todo.length, cands: flat.length, withPhoto: flat.filter(c => c.image).length, swapped: out.swapped, ms: Date.now() - t0 }));
  return out;
}

function repairNote(fix, lang) {
  const bg = lang === 'bg', parts = [];
  if (fix.replaced) parts.push(bg ? `смених ${fix.replaced} ${fix.replaced === 1 ? 'място, затворено' : 'места, затворени'} по това време` : `replaced ${fix.replaced} ${fix.replaced === 1 ? 'place that is' : 'places that are'} closed at that time`);
  if (fix.moved) parts.push(bg ? `преместих ${fix.moved} ${fix.moved === 1 ? 'спирка' : 'спирки'} в ден или час, когато е отворено` : `moved ${fix.moved} ${fix.moved === 1 ? 'stop' : 'stops'} to a day or time when ${fix.moved === 1 ? 'it is' : 'they are'} open`);
  if (fix.sunsets) parts.push(bg ? 'нагласих спирките за залез спрямо истинския залез' : 'timed the sunset stops to the real sunset');
  if (fix.removed > fix.replaced && !fix.replaced) parts.push(bg ? 'махнах места, които са затворени тогава' : 'removed places that are closed then');
  return parts.length ? (bg ? ' Проверих и работното време: ' : ' I also checked opening hours: ') + parts.join(bg ? '; ' : '; ') + '.' : '';
}

// The same place can come back twice under different names (local and English), from the planner and from
// the gap filler. Keep the first: same Wikidata item, same map object, or two sights a few steps apart.
function dedupe(days) {
  const seen = [];
  for (const d of days) {
    d.stops = d.stops.filter(s => {
      const dup = seen.some(o => (s.wikidata && s.wikidata === o.wikidata) || (s.osm && s.osm === o.osm) || geo.norm(s.name) === geo.norm(o.name) ||
        (s.role === 'visit' && o.role === 'visit' && geo.km(s.lat, s.lon, o.lat, o.lon) < 0.06));
      if (!dup) seen.push(s);
      return !dup;
    });
  }
}

// A day worth showing: at least three stops, two of them more than a meal or a drink, one a real sight.
const MEAL_ROLES = new Set(['breakfast', 'lunch', 'dinner', 'coffee', 'evening']);
const sightsOf = d => d.stops.filter(s => !MEAL_ROLES.has(s.role)).length;
const fullDay = d => d.stops.length >= 3 && sightsOf(d) >= 2 && d.stops.some(s => s.role === 'visit');

// Add the nearest unused sights from `pool` to every day that has fewer than `want` visits.
function topUp(days, pool, want, dest, lang, others = []) {
  const visitsOf = d => d.stops.filter(s => s.role === 'visit').length;
  const have = days.flatMap(d => d.stops).concat(others);
  const used = new Set(have.flatMap(s => [geo.norm(s.name), s.wikidata, s.osm].filter(Boolean)));
  const sights = pool.filter(p => !['food', 'cafe', 'nightlife'].includes(p.kind) && !used.has(geo.norm(p.name)) && !(p.wikidata && used.has(p.wikidata)) && !(p.osm && used.has(p.osm)) && !have.some(s => geo.km(s.lat, s.lon, p.lat, p.lon) < 0.06));
  let added = 0;
  for (const d of days) {
    while (visitsOf(d) < want && sights.length) {
      const c = d.stops.length ? centroid(d.stops) : dest;
      sights.sort((a, b) => geo.km(c.lat, c.lon, a.lat, a.lon) - geo.km(c.lat, c.lon, b.lat, b.lon));
      const p = sights.shift();
      const slot = d.stops.some(s => s.slot === 'morning') ? 'afternoon' : 'morning';
      d.stops.push(cleanStop({ ...p, role: 'visit', kind: p.kind, slot, why: fallbackWhy(p, dest, lang), tip: '', verified: p.wiki ? 'wikipedia' : 'osm', minutes: p.kind === 'museum' ? 120 : 60 }, d.stops.length, lang));
      added++;
    }
    d.stops = orderDay(d.stops);
  }
  return added;
}

// A thin day borrows sights from the fullest day (the one closest to it) while that day keeps enough of its own.
function rebalance(days, keep) {
  for (const d of days) {
    let guard = 0;
    while (sightsOf(d) < 2 && guard++ < 4) {
      const rich = days.filter(o => o !== d && o.stops.filter(s => s.role === 'visit').length > keep).sort((a, b) => sightsOf(b) - sightsOf(a))[0];
      if (!rich) break;
      const c = d.stops.length ? centroid(d.stops) : centroid(rich.stops);
      const pick = rich.stops.filter(s => s.role === 'visit').sort((a, b) => geo.km(c.lat, c.lon, a.lat, a.lon) - geo.km(c.lat, c.lon, b.lat, b.lon))[0];
      rich.stops = rich.stops.filter(s => s !== pick);
      d.stops.push({ ...pick, slot: d.stops.some(s => s.slot === 'morning') ? 'afternoon' : 'morning' });
      d.stops = orderDay(d.stops);
    }
  }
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
  // A free account's first plan includes Pro (longer trips, no per-trip AI limit on that trip).
  const trial = plans.trialAvailable(user);
  const lim = plans.limitsFor(user, { trial });
  const wantDays = clamp(Math.round(Number(b.days) || 3), 1, 21);
  if (wantDays > lim.maxDays) return fail(res, 402, 'DAYS_LIMIT', `Trips longer than ${lim.maxDays} days need ${lim.tier === 'guest' ? 'a free account' : 'OTATAM Pro'}.`, { maxDays: lim.maxDays, tier: lim.tier, proDays: plans.LIMITS.pro.maxDays });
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
      dest = { name: String(p.name).slice(0, 80), searchName: String(p.name).slice(0, 80), admin: String(p.admin || '').slice(0, 80), country: String(p.country || '').slice(0, 80), countryCode: String(p.countryCode || '').slice(0, 4), lat: Number(p.lat), lon: Number(p.lon), timezone: p.timezone || 'auto', population: geo.num(p.population) };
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
  // Restaurants, cafés, shops and viewpoints around the centre load while the planner works.
  const preP = dest.wide ? null : require('./_lib/places').prefetch({ lat: dest.lat, lon: dest.lon }, dest.population && dest.population > 1500000 ? 4 : 3);
  if (preP) preP.catch(() => {});
  const coverP = Promise.race([require('./_lib/photos').destPhoto({ name: dest.searchName || dest.name, country: dest.country, lat: dest.lat, lon: dest.lon, wide: !!dest.wide }).catch(() => null), new Promise(r => setTimeout(() => r(null), 12000))]);

  // Weekday, public holiday and sunset of every day, so the planner can respect them. The weather service
  // knows the local sunset exactly; when it is slow, the sunset is computed from the coordinates.
  const calOf = wx => cal.calendar({ startDate, days: wantDays, cc: dest.countryCode, admin: dest.admin, lat: dest.lat, lon: dest.lon, tz: dest.timezone, weather: wx });
  params.calendar = cal.calendarLines(calOf(await Promise.race([weatherP, sleep(1500, null)])));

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
    // The planner wrote a trip for somewhere else (a village that shares a famous name, like Turkey in North
    // Carolina, read as the country): say so instead of showing a plan of the few places that happen to match.
    const far = flat.filter(s => geo.num(s.lat) != null && geo.num(s.lon) != null && Math.min(geo.km(dest.lat, dest.lon, +s.lat, +s.lon), Math.abs(+s.lon) <= 90 ? geo.km(dest.lat, dest.lon, +s.lon, +s.lat) : 1e9) > (dest.wide ? 400 : 250));
    if (flat.length >= 3 && far.length >= flat.length * 0.6) {
      console.log('[ai.generate] destination mismatch', JSON.stringify({ dest: [dest.name, dest.admin, dest.country], far: far.length, of: flat.length }));
      const where = [dest.name, dest.admin, dest.country].filter(Boolean).join(', ');
      return fail(res, 409, 'DEST_MISMATCH', lang === 'bg' ? `Избраната дестинация е ${where} — малко място със същото име. Върнете се и изберете правилното място (например държавата или голям град).` : `The destination you picked is ${where}, a small place with the same name. Go back and pick the right one (for example the country or a big city).`);
    }
    const verified = await geo.verifyStops(flat, dest, { maxKm: dest.wide ? 180 : 70, budgetMs: clamp(62000 - (Date.now() - t0), 8000, 24000) });
    days = plan.days.slice(0, wantDays).map((d, di) => ({
      id: rid('d'), title: String(d.title || '').replace(/^\s*(day|ден)\s*\d+\s*[:\-–—.·]\s*/i, '').slice(0, 90), area: String(d.area || '').slice(0, 90), notes: '',
      stops: verified.filter((v, k) => v && flat[k]._d === di).map((s, i) => cleanStop(s, i, lang))
    }));
  }
  // Opening hours of the verified sights load while the days are completed (checked in repair below).
  const hoursP = days.length ? require('./_lib/places').hoursByWikidata(days.flatMap(d => d.stops)).catch(e => { console.error('[ai.generate] hours:', e.message); return 0; }) : null;

  const verifiedCount = days.reduce((n, d) => n + d.stops.length, 0);
  console.log('[ai.generate]', JSON.stringify({ dest: dest.name, ai: !!plan, proposed: plan ? (plan.days || []).reduce((n, d) => n + (d.stops || []).length, 0) : 0, verified: verifiedCount, ms: Date.now() - t0 }));
  // Every day should have enough real sights; when the planner's picks could not all be verified, top the
  // day up with the best-documented places nearby.
  const minVisits = Math.max(2, per - 1);
  const visitsOf = d => d.stops.filter(s => s.role === 'visit').length;
  if (days.length && verifiedCount) while (days.length < wantDays) days.push({ id: rid('d'), title: '', area: '', notes: '', stops: [] });
  if (!days.length || days.some(d => visitsOf(d) < minVisits)) {
    // Fill gaps with popularity-ranked, mapped places (OpenStreetMap + Wikidata).
    try {
      const radius = dest.wide ? 25 : dest.population && dest.population > 1500000 ? 9 : 6;
      const found = await Promise.race([geo.discover(dest, { interests, radiusKm: radius, limit: wantDays * per + 10 }), new Promise((_, rej) => setTimeout(() => rej(new Error('discover took too long')), clamp(70000 - (Date.now() - t0), 4000, 20000)))]);
      const have = days.flatMap(d => d.stops);
      const used = new Set(have.flatMap(s => [geo.norm(s.name), s.wikidata].filter(Boolean)));
      const pool = found.filter(p => !used.has(geo.norm(p.name)) && !(p.wikidata && used.has(p.wikidata)) && !have.some(s => geo.km(s.lat, s.lon, p.lat, p.lon) < 0.06));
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
        days.forEach((d, di) => { if (!d.title) d.title = lang === 'bg' ? `Ден ${di + 1}` : `Day ${di + 1}`; });
        console.log('[ai.generate] topped up', topUp(days, pool, minVisits, dest, lang));
      }
    } catch (e) { console.error('[ai.generate] discover failed:', e.message); if (!verifiedCount) aiError = aiError || e.message; }
    // Still thin (a small town, or the first search came back short): look once more, further out.
    const radius = dest.wide ? 25 : dest.population && dest.population > 1500000 ? 9 : 6;
    if (days.length && days.some(d => visitsOf(d) < minVisits) && radius < 25 && Date.now() - t0 < 52000) {
      try {
        const wide = await Promise.race([geo.discover(dest, { interests, radiusKm: Math.min(25, radius * 2.5), limit: wantDays * per + 20 }), new Promise((_, rej) => setTimeout(() => rej(new Error('wider search took too long')), clamp(66000 - (Date.now() - t0), 3000, 12000)))]);
        console.log('[ai.generate] topped up wider', topUp(days, wide, minVisits, dest, lang));
      } catch (e) { console.error('[ai.generate] wider discover failed:', e.message); }
    }
    rebalance(days, Math.max(2, minVisits - 1));
  }

  dedupe(days);
  if (days.length && days.length < wantDays && generatedBy === 'data') while (days.length < wantDays) days.push({ id: rid('d'), title: lang === 'bg' ? `Ден ${days.length + 1}` : `Day ${days.length + 1}`, area: '', notes: '', stops: [] });
  // Places added from data carry English names; show them in Bulgarian where Wikidata has a Bulgarian name.
  if (lang !== 'en') {
    const fromData = days.flatMap(d => d.stops).filter(s => s.wikidata && !s.tip);
    if (fromData.length) {
      const names = await Promise.race([geo.labels(fromData.map(s => s.wikidata), lang), new Promise(r => setTimeout(() => r(new Map()), 5000))]);
      fromData.forEach(s => { const l = names.get(s.wikidata); if (l) s.name = l.slice(0, 120); });
    }
  }
  if (days.length) {
    try { await Promise.race([completeDays(days, dest, { party: params.party, pace, lang, wantShops: Math.max(1, Math.ceil(wantDays / 2)), pre: preP, startDate }), new Promise(r => setTimeout(r, clamp(78000 - (Date.now() - t0), 3000, 15000)))]); }
    catch (e) { console.error('[ai.generate] complete failed:', e.message); }
    try { await repair(days, calOf(await Promise.race([weatherP, sleep(2000, null)])), { dest, lang, pre: preP, minVisits, waitMs: clamp(80000 - (Date.now() - t0), 2000, 8000), hours: hoursP }); }
    catch (e) { console.error('[ai.generate] repair failed:', e.message); }
    console.log('[ai.generate] roles', JSON.stringify(days.map(d => d.stops.map(s => s.role[0] + (s.filled ? '*' : '')).join(''))));
    // Never hand over a day with one or two stops: say how many full days this place really has instead.
    const good = days.filter(fullDay).length;
    if (good < wantDays) {
      const where = dest.localName || dest.name;
      track('trip_generate_thin', { user, props: { dest: dest.name, want: wantDays, good } });
      if (!good) return fail(res, 422, 'THIN', lang === 'bg' ? `Около ${where} не намерихме достатъчно проверени места за цял ден. Изберете по-голям град наблизо или опитайте отново след малко.` : `Around ${where} we couldn't find enough verified places for a full day. Pick a bigger town nearby, or try again in a moment.`, { fitDays: 0 });
      return fail(res, 422, 'THIN', lang === 'bg' ? `Около ${where} има достатъчно проверени места за ${good === 1 ? '1 пълен ден' : good + ' пълни дни'}, не за ${wantDays}. Планирайте ${good === 1 ? '1 ден' : good + ' дни'} или изберете по-голям град наблизо.` : `Around ${where} there are enough verified places for ${good} full day${good === 1 ? '' : 's'}, not ${wantDays}. Plan ${good} day${good === 1 ? '' : 's'}, or pick a bigger place nearby.`, { fitDays: good });
    }
    await Promise.race([geo.enrichImages(days.flatMap(d => d.stops)), new Promise(r => setTimeout(r, clamp(84000 - (Date.now() - t0), 1500, 12000)))]);
    if (Date.now() - t0 < 79000) {
      try { await photoSwap(days, { dest, lang, pre: preP, calDays: calOf(await Promise.race([weatherP, sleep(500, null)])), budgetMs: clamp(85000 - (Date.now() - t0), 2000, 14000) }); }
      catch (e) { console.error('[ai.generate] photoSwap failed:', e.message); }
    }
  }
  if (!days.length) {
    track('trip_generate_failed', { user, props: { dest: dest.name, err: String(aiError || '').slice(0, 200) } });
    return fail(res, 502, 'NO_PLACES', 'We could not verify enough real places for this destination right now. Please try again in a minute or try a nearby city.');
  }

  const weather = await weatherP;
  await plans.commit(quota, 'plan');
  const destOut = { name: dest.name, localName: dest.localName || null, ...(dest.admin ? { admin: dest.admin } : {}), ...(dest.population ? { population: dest.population } : {}), ...(dest.wide ? { wide: true } : {}), country: dest.localCountry || dest.country, countryCode: dest.countryCode, lat: dest.lat, lon: dest.lon, timezone: dest.timezone };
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
  let trialTrip = null;
  if (trial) {
    try {
      const r = await db.one(`update users set trial_trip=$1, trial_at=now() where id=$2 and trial_trip is null returning trial_trip`, [trip.id, user.id]);
      if (r) { trialTrip = r.trial_trip; trip.pass = 'trial'; track('trial_started', { user, props: { dest: dest.name, days: wantDays } }); }
    } catch (e) { console.error('[ai.generate] trial:', e.message); }
  }
  return send(res, 200, { trip, trialTrip, usage: { used: quota.used + 1, limit: quota.limit, tier: quota.tier } });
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
  // Free plans include a few AI changes per trip; Pro (and a free account's first trip) has no per-trip limit.
  const tripKey = typeof trip.id === 'string' ? trip.id.slice(0, 40) : '';
  const tripLimit = plans.tripIsPro(user, tripKey) ? null : plans.LIMITS[plans.tier(user)].tripEdits;
  const tq = await plans.checkTrip(user, req, tripKey, tripLimit);
  if (!tq.ok) return fail(res, 429, 'TRIP_QUOTA', `This trip has used its ${tripLimit} free AI changes.`, { tier: quota.tier, limit: tripLimit, used: tq.used });

  const byId = new Map();
  trip.days.forEach(d => (d.stops || []).forEach(s => byId.set(String(s.id), s)));
  const dest = { name: trip.destination.name, searchName: trip.destination.name, lat: Number(trip.destination.lat), lon: Number(trip.destination.lon) };
  if (!Number.isFinite(dest.lat) || !Number.isFinite(dest.lon)) return fail(res, 400, 'BAD_INPUT', 'Trip destination is missing coordinates.');

  const td = trip.destination, cc = String(td.countryCode || '').toUpperCase();
  const calFor = n => cal.calendar({ startDate: /^\d{4}-\d{2}-\d{2}$/.test(trip.startDate || '') ? trip.startDate : null, days: n, cc, admin: td.admin, lat: dest.lat, lon: dest.lon, tz: td.timezone, weather: trip.weather });
  const cal0 = calFor(trip.days.length);
  const when = trip.days.map((d, di) => cal.times(d.stops || [], cal0[di] && cal0[di].sunset, cc));
  const stopInfo = (s, di) => {
    const c = cal0[di], i = (trip.days[di].stops || []).indexOf(s);
    const h = c && c.date ? CAL.hoursOn(s.hours, c.date, !!c.holiday) : null;
    return [h ? (h.closed ? 'CLOSED that day' : `open ${h.open}`) : '', i >= 0 && when[di][i] ? `≈${CAL.clock(when[di][i].start)}` : ''].filter(Boolean).join(' · ');
  };

  let out;
  try {
    const { system, user: prompt } = ai.editPrompt({ trip, instruction, lang, calendar: cal.calendarLines(cal0), stopInfo });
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

  // Whatever the assistant changed, the result must still be open on its days and reach the sunset in time.
  dedupe(days);
  let fix = { removed: 0, replaced: 0, moved: 0, dropped: 0, sunsets: 0 };
  try {
    fix = await repair(days, calFor(days.length), { dest: { ...dest, countryCode: cc }, lang, pre: null, waitMs: 9000 });
    const added = days.flatMap(d => d.stops).filter(s => s.filled && !s.image);
    if (added.length) await Promise.race([geo.enrichImages(added), sleep(6000)]);
  } catch (e) { console.error('[ai.edit] repair failed:', e.message); }
  try {
    const fresh = new Set(days.flatMap(d => d.stops).filter(s => s.added === 'ai' || s.filled).map(s => s.id));
    if (fresh.size) await photoSwap(days, { dest: { ...dest, countryCode: cc }, lang, calDays: calFor(days.length), budgetMs: 7000, only: fresh });
  } catch (e) { console.error('[ai.edit] photoSwap failed:', e.message); }

  await plans.commit(quota, 'edit');
  await plans.commit(tq, 'edit'); // only a change that reaches the trip counts towards its free changes
  track('ai_edit', { user, props: { dest: dest.name, dropped: dropped.length } });
  return send(res, 200, { reply: (String(out.reply || '').slice(0, 600) + repairNote(fix, lang)).trim(), changed: true, days, dropped, usage: { used: quota.used + 1, limit: quota.limit, tier: quota.tier, tripUsed: tq.limit == null ? null : tq.used + 1, tripLimit: tq.limit } });
}

/* ---------------- Photos for a saved trip ---------------- */
// Trips made before every meal and break had to have a photo: the traveller can swap the ones without for
// similar places nearby that have one (they press a button; nothing changes on its own).
async function photos(req, res, user) {
  if (!memoryLimit(ipKey(req) + ':photoswap', 6, 600000)) return fail(res, 429, 'RATE', 'Too many requests. Try again in a few minutes.');
  const b = body(req);
  const lang = b.lang === 'bg' ? 'bg' : 'en';
  const trip = b.trip;
  if (!trip || !Array.isArray(trip.days) || !trip.destination || trip.days.length > 21) return fail(res, 400, 'BAD_INPUT', 'Missing trip.');
  const td = trip.destination;
  const dest = { name: String(td.name || ''), lat: Number(td.lat), lon: Number(td.lon), countryCode: String(td.countryCode || '').toLowerCase(), admin: td.admin || null, timezone: td.timezone || null };
  if (!Number.isFinite(dest.lat) || !Number.isFinite(dest.lon)) return fail(res, 400, 'BAD_INPUT', 'Missing destination.');
  const days = trip.days.map(d => ({ stops: (Array.isArray(d.stops) ? d.stops : []).slice(0, 30).map(s => ({
    id: String(s.id || ''), name: String(s.name || '').slice(0, 120), lat: Number(s.lat), lon: Number(s.lon), role: String(s.role || ''), slot: s.slot, minutes: s.minutes,
    romantic: !!s.romantic, osm: s.osm || null, image: s.image || null
  })) }));
  const calDays = cal.calendar({ startDate: /^\d{4}-\d{2}-\d{2}$/.test(trip.startDate || '') ? trip.startDate : null, days: days.length, cc: dest.countryCode, admin: dest.admin, lat: dest.lat, lon: dest.lon, tz: dest.timezone });
  const r = await photoSwap(days, { dest, lang, calDays, budgetMs: 20000 });
  track('photo_swap', { user, props: { dest: dest.name, swapped: r.swapped, left: r.left } });
  return send(res, 200, { swaps: r.swaps.map(w => ({ id: w.id, from: w.from, stop: w.stop })), left: r.left });
}

/* ---------------- Swap one stop ---------------- */
// "Swap this stop": the traveller says what they would prefer (their own words and/or quick choices).
// OTATAM gathers real places of the same type around that point of the day — restaurants, cafés, bars,
// shops and viewpoints from OpenStreetMap, sights from Wikipedia — and the AI picks the one that fits
// best. The AI can only choose from that list, so the new stop is always a real place.
const SWAP_PREFS = {
  quiet: 'quieter, fewer crowds, more secluded', local: 'more local and authentic, where locals go', cheap: 'cheaper, good value',
  near: 'closer to the rest of the day', romantic: 'romantic, for a couple', kids: 'good with children', view: 'with a view',
  indoor: 'indoors (weather)', famous: 'better known, a classic', different: 'something different from the current place'
};
const ROLE_CATS = { lunch: ['restaurant'], dinner: ['restaurant'], breakfast: ['cafe', 'pastry'], coffee: ['cafe', 'pastry'], shopping: ['souvenir', 'market'], sunset: ['viewpoint'], evening: ['bar'] };
const swapSchema = {
  type: 'object', additionalProperties: false, required: ['pick', 'why', 'tip', 'reply'],
  properties: { pick: { type: 'integer' }, why: { type: 'string' }, tip: { type: 'string' }, reply: { type: 'string' } }
};
const okLL = s => s && Number.isFinite(Number(s.lat)) && Number.isFinite(Number(s.lon));

async function swap(req, res, user) {
  const places = require('./_lib/places');
  const b = body(req);
  const lang = b.lang === 'bg' ? 'bg' : 'en';
  const trip = b.trip, di = Number(b.day), si = Number(b.stop);
  const day = trip && Array.isArray(trip.days) && trip.days[di];
  const cur = day && Array.isArray(day.stops) && day.stops[si];
  if (!cur || !okLL(cur) || !trip.destination) return fail(res, 400, 'BAD_INPUT', 'Missing trip or stop.');
  const dest = { name: String(trip.destination.name || '').slice(0, 80), lat: Number(trip.destination.lat), lon: Number(trip.destination.lon), countryCode: String(trip.destination.countryCode || '').toUpperCase() };
  const prefText = String(b.prefs || '').replace(/\s+/g, ' ').trim().slice(0, 200);
  const chips = [...new Set((Array.isArray(b.chips) ? b.chips : []).filter(k => SWAP_PREFS[k]))].slice(0, 5);
  const exclude = (Array.isArray(b.exclude) ? b.exclude : []).map(x => String(x).toLowerCase().slice(0, 120)).slice(0, 30);
  const quota = await plans.check(user, req, 'edit');
  if (!quota.ok) return fail(res, 429, 'QUOTA', 'Edit limit reached for this period.', { tier: quota.tier, limit: quota.limit });

  const role = ai.ROLES.includes(cur.role) ? cur.role : 'visit';
  const c = { lat: Number(cur.lat), lon: Number(cur.lon) };
  const near = chips.includes('near');
  const used = new Set([...trip.days.flatMap(d => (d.stops || []).map(x => String(x.name || '').toLowerCase())), ...exclude]);
  const date = trip.startDate ? new Date(Date.parse(trip.startDate + 'T12:00:00Z') + di * 86400000).toISOString().slice(0, 10) : null;

  // Real candidates of the same type around this stop.
  let cands = [];
  try {
    if (ROLE_CATS[role]) {
      const maxKm = near ? 0.9 : (FILL[role] ? FILL[role].maxKm : 2) * 1.2;
      cands = (await places.nearby(ROLE_CATS[role], c, { used, maxKm }))
        .filter(p => !places.CHAINS.test(p.name))
        .filter(p => !(date && p.hours && (places.hoursOn(p.hours, date) || {}).closed))
        .map(p => ({ ...p, kind: p.kind || ROLE_KIND[role] }));
    } else {
      const list = await geo.wikiNearby(c, near ? 1.5 : 3.5, 50);
      cands = list.filter(p => !used.has(String(p.name).toLowerCase()) && geo.km(c.lat, c.lon, p.lat, p.lon) > 0.03)
        .map(p => ({ ...p, km: geo.km(c.lat, c.lon, p.lat, p.lon) }));
    }
  } catch (e) { console.error('[ai.swap] candidates:', e.message); }
  cands = cands.filter(okLL).sort((x, y) => x.km - y.km).slice(0, 18);
  if (!cands.length) {
    return send(res, 200, { stop: null, reply: lang === 'bg' ? 'Не намерих друго истинско място от този вид наблизо. Опитай с други предпочитания.' : 'I couldn’t find another real place of this kind nearby. Try other preferences.' });
  }

  // The AI chooses from the numbered list.
  const others = day.stops.map((x, i) => `${i + 1}. ${x.name} (${x.role || x.kind || 'visit'})${i === si ? '  ← to replace' : ''}`).join('\n');
  const listTxt = cands.map((p, i) => `${i}. ${p.name} — ${p.km.toFixed(1)} km from the current stop; ${[p.kind, p.cuisine, p.summary, p.hours && date ? (places.hoursOn(p.hours, date) || {}).open : '', p.website ? 'has a website' : '', p.wikidata ? 'documented on Wikidata' : ''].filter(Boolean).join('; ')}`).join('\n');
  const wants = [...chips.map(k => SWAP_PREFS[k]), prefText].filter(Boolean).join('; ') || 'a good alternative of the same kind';
  const system = `You are OTATAM's travel planner. Replace one stop of a day plan with the single best place from a numbered list of real places. Choose only from the list. Respect what the traveller prefers; otherwise keep the day's flow (similar distance, same purpose: a meal stays a meal). Never invent facts that are not in the list (no prices, ratings, awards or opening hours). Write "why" (one sentence, why it fits what they asked) and "tip" (one short practical tip) and "reply" (one short friendly sentence) in ${lang === 'bg' ? 'Bulgarian' : 'English'}.`;
  const prompt = `Destination: ${dest.name}${date ? `, day ${di + 1} (${date})` : `, day ${di + 1}`}.\nThe day:\n${others}\n\nStop to replace: ${cur.name} — purpose: ${role}${cur.kind ? `, kind: ${cur.kind}` : ''}.\nThe traveller prefers: ${wants}.\n\nReal places to choose from:\n${listTxt}\n\nReturn JSON with "pick" = the number of the chosen place.`;
  let pick = null, why = '', tip = '', reply = '';
  try {
    const out = await ai.chatJSON(req, { system, user: prompt, schema: swapSchema, name: 'stop_swap', maxTokens: 700, temperature: 0.4, timeout: 25000, model: quota.tier === 'pro' ? ai.PRO_MODEL : ai.MODEL });
    if (out && Number.isInteger(out.pick) && cands[out.pick]) { pick = cands[out.pick]; why = String(out.why || ''); tip = String(out.tip || ''); reply = String(out.reply || ''); }
  } catch (e) { console.error('[ai.swap] AI failed:', e.message); }
  if (!pick) {
    // Without the AI: closest well-documented place (or the best known one when asked for a classic).
    const famous = chips.includes('famous');
    pick = cands.slice().sort((x, y) => famous ? ((y.views || 0) - (x.views || 0)) : (x.km - (x.website ? 0.3 : 0) - (x.wikidata ? 0.4 : 0)) - (y.km - (y.website ? 0.3 : 0) - (y.wikidata ? 0.4 : 0)))[0];
    why = pick.summary || '';
  }

  const s = cleanStop({
    ...pick, id: rid('s'), role, slot: cur.slot, minutes: cur.minutes, romantic: chips.includes('romantic') || !!cur.romantic,
    why: why || pick.summary || '', tip, verified: pick.wiki ? 'wikipedia' : 'osm', q: `${pick.name}, ${dest.name}`,
    kind: pick.kind || cur.kind
  }, si, lang);
  try { await places.details([s]); } catch {}
  await geo.enrichImages([s], { budgetMs: 8000 });
  await plans.commit(quota, 'edit');
  track('ai_swap', { user, props: { dest: dest.name, role, chips: chips.join(','), ai: !!reply } });
  return send(res, 200, { stop: s, reply: reply.slice(0, 300), usage: { used: quota.used + 1, limit: quota.limit, tier: quota.tier } });
}

/* ---------------- Fill a thin day ---------------- */
// A saved day with one or two stops gets real sights around it (Wikipedia, Wikidata, OpenStreetMap; a wider
// circle when the first is short) and, like a new plan, lunch, dinner and a coffee break from OpenStreetMap.
// No AI: only mapped, verified places are added, never one the trip already has.
async function fill(req, res, user) {
  const b = body(req);
  const lang = b.lang === 'bg' ? 'bg' : 'en';
  const t0 = Date.now();
  const D = b.dest || {};
  const dest = { name: String(D.name || '').slice(0, 80), searchName: String(D.searchName || D.name || '').slice(0, 80), localName: D.localName ? String(D.localName).slice(0, 80) : null, countryCode: String(D.countryCode || '').slice(0, 4), lat: Number(D.lat), lon: Number(D.lon), population: geo.num(D.population), wide: !!D.wide };
  if (!dest.name || !Number.isFinite(dest.lat) || !Number.isFinite(dest.lon)) return fail(res, 400, 'BAD_INPUT', 'Trip destination is missing coordinates.');
  const clean = x => okLL(x) ? { id: String(x.id || ''), name: String(x.name || '').slice(0, 120), lat: Number(x.lat), lon: Number(x.lon), role: ai.ROLES.includes(x.role) ? x.role : 'visit', slot: ai.SLOTS.includes(x.slot) ? x.slot : 'afternoon', osm: x.osm ? String(x.osm).slice(0, 40) : null, wikidata: x.wikidata ? String(x.wikidata).slice(0, 20) : null } : null;
  const stops = (Array.isArray(b.stops) ? b.stops : []).slice(0, 30).map(clean).filter(Boolean);
  const others = (Array.isArray(b.others) ? b.others : []).slice(0, 400).map(clean).filter(Boolean);
  const nDays = clamp(Math.round(Number(b.days) || 1), 1, 21);
  const pace = PACE[b.pace] ? b.pace : 'balanced';
  const want = Math.max(2, PACE[pace] - 1);
  const interests = (Array.isArray(b.interests) ? b.interests : []).filter(x => INTERESTS.includes(x)).slice(0, 8);
  const date = /^\d{4}-\d{2}-\d{2}$/.test(b.date || '') ? b.date : null;
  const quota = await plans.check(user, req, 'edit');
  if (!quota.ok) return fail(res, 429, 'QUOTA', 'Edit limit reached for this period.', { tier: quota.tier, limit: quota.limit });

  const day = { stops: stops.map(x => ({ ...x })) };
  const c = day.stops.length ? centroid(day.stops) : dest;
  const around = { ...dest, lat: c.lat, lon: c.lon };
  const base = dest.wide ? 25 : dest.population && dest.population > 1500000 ? 9 : 6;
  const visits = () => day.stops.filter(x => x.role === 'visit').length;
  let added = 0;
  for (const r of [base, Math.min(25, base * 2.5)]) {
    if (visits() >= want || Date.now() - t0 > 30000) break;
    try {
      const found = await Promise.race([geo.discover(around, { interests, radiusKm: r, limit: 40 }), new Promise((_, rej) => setTimeout(() => rej(new Error('search took too long')), 15000))]);
      added += topUp([day], found, want, dest, lang, others);
    } catch (e) { console.error('[ai.fill] discover:', e.message); }
    if (r >= 25) break;
  }
  try {
    await Promise.race([completeDays([day], dest, { party: String(b.party || ''), pace, lang, wantShops: Math.max(1, Math.ceil(nDays / 2)), pre: null, startDate: date, others }), new Promise(r => setTimeout(r, clamp(50000 - (Date.now() - t0), 3000, 15000)))]);
  } catch (e) { console.error('[ai.fill] complete:', e.message); }
  const ids = new Set(stops.map(x => x.id));
  const fresh = day.stops.filter(x => !ids.has(x.id));
  if (!fresh.length) return send(res, 200, { added: [], order: stops.map(x => x.id) });
  if (lang !== 'en') {
    const fromData = fresh.filter(x => x.wikidata && !x.filled);
    if (fromData.length) {
      const names = await Promise.race([geo.labels(fromData.map(x => x.wikidata), lang), new Promise(r => setTimeout(() => r(new Map()), 5000))]);
      fromData.forEach(x => { const l = names.get(x.wikidata); if (l) x.name = l.slice(0, 120); });
    }
  }
  await Promise.race([geo.enrichImages(fresh), new Promise(r => setTimeout(r, clamp(80000 - (Date.now() - t0), 1500, 12000)))]);
  try {
    const r = await photoSwap([day], { dest, lang, calDays: [{ date, holiday: null }], budgetMs: clamp(85000 - (Date.now() - t0), 2000, 7000), only: new Set(fresh.map(x => x.id)) });
    r.swaps.forEach(w => { const k = fresh.findIndex(x => x.id === w.id); if (k >= 0) fresh[k] = w.stop; });
  } catch (e) { console.error('[ai.fill] photoSwap failed:', e.message); }
  await plans.commit(quota, 'edit');
  track('day_filled', { user, props: { dest: dest.name, added: fresh.length } });
  return send(res, 200, { added: fresh.map(x => ({ ...x, added: 'fill' })), order: day.stops.map(x => x.id), usage: { used: quota.used + 1, limit: quota.limit, tier: quota.tier } });
}

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') return fail(res, 405, 'METHOD', 'POST only');
  if (!sameOrigin(req)) return fail(res, 403, 'ORIGIN', 'Cross-site request blocked');
  try {
    const user = await currentUser(req);
    const action = q(req, 'action') || 'generate';
    if (action === 'generate') return await generate(req, res, user);
    if (action === 'edit') return await edit(req, res, user);
    if (action === 'swap') return await swap(req, res, user);
    if (action === 'fill') return await fill(req, res, user);
    if (action === 'photos') return await photos(req, res, user);
    return fail(res, 404, 'UNKNOWN', 'Unknown action');
  } catch (e) {
    return fail(res, 500, 'SERVER', 'Something went wrong. Please try again.');
  }
};

// For tests: the calendar check on its own.
module.exports.repair = repair;
module.exports.photoSwap = photoSwap;
