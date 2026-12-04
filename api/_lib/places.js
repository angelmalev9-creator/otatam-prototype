// Real places of a given kind near a point (restaurants, cafés, souvenir shops, markets, viewpoints),
// from OpenStreetMap through Photon (free, no key), plus opening hours, cuisine and website for chosen
// places through one Nominatim lookup. Used to complete a day when the planner's own suggestion for a
// meal or a shop could not be verified.
const { getJSON, busy } = require('./http');
const { km, overpass } = require('./geo');

const CHAINS = /\b(mc ?donald'?s|burger king|kfc|subway|starbucks|domino'?s|pizza hut|telepizza|vapiano|five guys|costa coffee|dunkin|tim hortons|wendy'?s|taco bell|popeyes|nando'?s|hard rock|papa john'?s|little caesars|carl'?s jr|wok to walk|happy|spar|lidl|aldi|carrefour|tesco|billa|kaufland|7-eleven)\b/i;
const CATS = {
  restaurant: { q: 'restaurant', tags: ['amenity:restaurant'], kind: 'food' },
  cafe: { q: 'cafe', tags: ['amenity:cafe'], kind: 'cafe' },
  pastry: { q: 'pastry', tags: ['shop:pastry', 'shop:confectionery'], kind: 'cafe' },
  souvenir: { q: 'souvenir', tags: ['shop:gift', 'shop:souvenir', 'shop:craft', 'shop:art'], kind: 'shopping' },
  market: { q: 'market', tags: ['amenity:marketplace'], kind: 'shopping' },
  mercado: { q: 'mercado', tags: ['amenity:marketplace'], kind: 'shopping' },
  markt: { q: 'markt', tags: ['amenity:marketplace'], kind: 'shopping' },
  viewpoint: { q: 'viewpoint', tags: ['tourism:viewpoint'], kind: 'viewpoint' },
  mirador: { q: 'mirador', tags: ['tourism:viewpoint'], kind: 'viewpoint' },
  miradouro: { q: 'miradouro', tags: ['tourism:viewpoint'], kind: 'viewpoint' },
  belvedere: { q: 'belvedere', tags: ['tourism:viewpoint'], kind: 'viewpoint' },
  bar: { q: 'bar', tags: ['amenity:bar', 'amenity:pub'], kind: 'nightlife' }
};
const OSM_TYPE = { N: 'node', W: 'way', R: 'relation' };

// Nominatim category tags used when Photon is unavailable (one tag per request, one request per second).
const NOMI = { restaurant: ['amenity=restaurant'], cafe: ['amenity=cafe'], pastry: ['shop=pastry'], souvenir: ['shop=gift', 'shop=souvenir'], market: ['amenity=marketplace'], viewpoint: ['tourism=viewpoint'], bar: ['amenity=bar'] };
const CUISINE = s => String(s || '').split(';').map(x => x.trim().replace(/_/g, ' ')).filter(Boolean).slice(0, 3).join(', ');

function boxAround(c, r) {
  const dLat = r / 111, dLon = r / (111 * Math.max(0.2, Math.cos(c.lat * Math.PI / 180)));
  return { s: c.lat - dLat, n: c.lat + dLat, w: c.lon - dLon, e: c.lon + dLon };
}
const keep = x => x && x.name && x.name.length > 2 && !CHAINS.test(x.name);

async function photonCat(cat, c, { limit = 30, box } = {}) {
  const def = CATS[cat];
  const p = new URLSearchParams({ q: def.q, lat: String(c.lat), lon: String(c.lon), limit: String(limit), lang: 'en' });
  def.tags.forEach(t => p.append('osm_tag', t));
  if (box) p.set('bbox', [box.w, box.s, box.e, box.n].map(v => v.toFixed(5)).join(','));
  const d = await getJSON('https://photon.komoot.io/api/?' + p, { timeout: 6000 });
  return (d.features || []).map(f => {
    const pr = f.properties || {}, [lon, lat] = f.geometry?.coordinates || [];
    if (!pr.name || !Number.isFinite(lat) || !Number.isFinite(lon)) return null;
    return {
      name: String(pr.name).slice(0, 120), lat, lon, kind: def.kind, cat,
      address: [pr.street, pr.housenumber].filter(Boolean).join(' ') || null,
      osm: OSM_TYPE[pr.osm_type] && pr.osm_id ? `${OSM_TYPE[pr.osm_type]}/${pr.osm_id}` : null
    };
  }).filter(keep);
}

async function nominatimTag(tag, box, limit = 40) {
  const d = await getJSON('https://nominatim.openstreetmap.org/search?' + new URLSearchParams({ q: `[${tag}]`, format: 'jsonv2', viewbox: [box.w, box.n, box.e, box.s].map(v => v.toFixed(5)).join(','), bounded: '1', limit: String(limit), extratags: '1', addressdetails: '1' }), { timeout: 7000 });
  const out = [];
  for (const x of Array.isArray(d) ? d : []) {
    const lat = Number(x.lat), lon = Number(x.lon), t = x.extratags || {}, a = x.address || {};
    if (!x.name || !Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    const web = t.website || t['contact:website'];
    out.push({
      name: String(x.name).slice(0, 120), lat, lon,
      address: [a.road || a.pedestrian, a.house_number].filter(Boolean).join(' ') || null,
      osm: x.osm_type && x.osm_id ? `${x.osm_type}/${x.osm_id}` : null,
      ...(t.opening_hours ? { hours: String(t.opening_hours).slice(0, 160) } : {}),
      ...(t.cuisine ? { cuisine: CUISINE(t.cuisine).slice(0, 80) } : {}),
      ...(web && /^https?:\/\//i.test(web) ? { website: String(web).slice(0, 300) } : {}),
      ...(t.phone || t['contact:phone'] ? { phone: String(t.phone || t['contact:phone']).split(';')[0].slice(0, 40) } : {}),
      ...(t.wikidata ? { wikidata: t.wikidata } : {}),
      ...(t.image || t.wikimedia_commons || t['image:0'] ? { pic: true } : {})
    });
  }
  return out.filter(keep);
}
async function nominatimCat(cat, box) {
  const def = CATS[cat], out = [];
  for (const tag of NOMI[cat] || []) (await nominatimTag(tag, box)).forEach(x => out.push({ ...x, kind: def.kind, cat }));
  return out;
}

/** Every place of one category in an area: OpenStreetMap's own category search (Nominatim, with hours and
 *  cuisine); Photon only when Nominatim fails and Photon is not resting. */
async function catIn(cat, c, r) {
  const box = boxAround(c, r);
  if (NOMI[cat]) {
    try { return await nominatimCat(cat, box); } catch (e) { console.error('[places] nominatim', cat, e.message, e.detail || ''); }
  }
  if (busy('photon.komoot.io')) return [];
  return photonCat(cat, c, { box }).catch(e => { console.error('[places] photon', cat, e.message, e.detail || ''); return []; });
}

// Lists for a destination are fetched once, while the planner is still thinking, and kept for a few hours.
const PRE = new Map();
const PRE_CATS = ['restaurant', 'cafe', 'pastry', 'souvenir', 'market', 'viewpoint', 'bar'];
function prefetch(c, r = 3.5) {
  const key = `${c.lat.toFixed(2)},${c.lon.toFixed(2)},${r}`;
  const hit = PRE.get(key);
  if (hit && Date.now() - hit.at < 6 * 3600e3) return hit.p;
  const lists = {};
  const p = Promise.all(PRE_CATS.map(cat => catIn(cat, c, r).then(l => { lists[cat] = l; }))).then(() => ({ c, r, lists }));
  PRE.set(key, { at: Date.now(), p });
  if (PRE.size > 200) PRE.delete(PRE.keys().next().value);
  p.then(x => { if (!Object.values(x.lists).some(l => l.length)) PRE.delete(key); }).catch(() => PRE.delete(key));
  return p;
}

const plain = n => String(n || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9\u0400-\u04ff]+/g, '');
// Signals that a place is established and well kept on the map: its own Wikidata entry, a website, hours, cuisine.
// Local food first: a tour operator sends guests to the country's own kitchen, not to the nearest sushi bar.
const LOCAL = { PT: 'portuguese', ES: 'spanish|tapas|catalan|basque|andalusian', IT: 'italian|pizza|pasta|trattoria', FR: 'french|crepe|bistro', GR: 'greek', TR: 'turkish|kebab', BG: 'bulgarian', RO: 'romanian', RS: 'serbian|balkan', HR: 'croatian|balkan', HU: 'hungarian', CZ: 'czech', AT: 'austrian', DE: 'german|bavarian', PL: 'polish', GB: 'british|pub|fish_and_chips|english|scottish', IE: 'irish', NL: 'dutch', BE: 'belgian', CH: 'swiss', MA: 'moroccan', EG: 'egyptian', JP: 'japanese|sushi|ramen', CN: 'chinese', TH: 'thai', VN: 'vietnamese', IN: 'indian', MX: 'mexican', US: 'american|burger|bbq', GE: 'georgian', AL: 'albanian', ME: 'montenegrin|balkan', MK: 'macedonian|balkan', SI: 'slovenian', CY: 'cypriot|greek', MT: 'maltese' };
const FAST = /\b(sushi|burger|kebab|pizza|fast|chicken|asian|chinese|wok|noodle|indian|nepal|thai|poke|bubble)/i;
function quality(p, cc) {
  let q = (p.wikidata ? 2 : 0) + (p.website ? 1 : 0) + (p.hours ? 1 : 0) + (p.cuisine ? 0.5 : 0);
  if (p.kind === 'food' && p.cuisine) {
    const local = LOCAL[cc] ? new RegExp(LOCAL[cc], 'i') : null;
    if (/regional|local|traditional/i.test(p.cuisine) || (local && local.test(p.cuisine))) q += 1.5;
    else if (FAST.test(p.cuisine)) q -= 1.5;
  }
  return q;
}

// Same rules as the plan page: only the common simple forms; anything else counts as unknown.
// Shared with the browser so the plan and the app agree on what is open (public holidays included).
const { hoursOn, openBetween } = require('../../public/assets/calendar.js');

/**
 * Real places for many needs at once. Needs close to each other share one search per category (or the
 * destination's prefetched lists); each need gets a close, well-documented place that is not used yet.
 * needs: [{ cats, c, maxKm }] → array of places (or null) in the same order.
 */
// With `many`, each need gets a list of up to that many places instead of one, the ones most likely to have a
// photo of their own first (a photo or Wikidata entry on OpenStreetMap, then a website), nearer ones before farther.
// Local food and well-kept entries still count, so a vegan burger bar doesn't win Christmas dinner on its website alone.
const photoLikely = (p, d, cc) => (p.pic ? 4 : 0) + (p.wikidata ? 2 : 0) + (p.website ? 1.5 : 0) + quality(p, cc) * 0.6 - d * 1.5;
async function forNeeds(needs, { used = new Set(), pre = null, cc = '', avoid = [], many = 0 } = {}) {
  const base = pre ? await pre.catch(() => null) : null;
  const areas = [];
  for (const n of needs) {
    if (base && km(base.c.lat, base.c.lon, n.c.lat, n.c.lon) <= base.r * 0.6) { n.area = base; continue; }
    let a = areas.find(x => km(x.c.lat, x.c.lon, n.c.lat, n.c.lon) <= 3);
    if (!a) { a = { c: n.c, pts: [], cats: new Set() }; areas.push(a); }
    a.pts.push(n.c); n.cats.forEach(k => a.cats.add(k)); n.area = a;
  }
  await Promise.all(areas.map(async a => {
    const c = { lat: a.pts.reduce((s, p) => s + p.lat, 0) / a.pts.length, lon: a.pts.reduce((s, p) => s + p.lon, 0) / a.pts.length };
    const r = Math.min(5, 2.2 + Math.max(0, ...a.pts.map(p => km(c.lat, c.lon, p.lat, p.lon))));
    a.lists = {};
    await Promise.all([...a.cats].map(cat => catIn(cat, c, r).then(l => { a.lists[cat] = l; })));
  }));
  const taken = [...used].map(x => String(x));
  const names = new Set(taken.map(plain)), ids = new Set(taken.filter(x => /^(node|way|relation)\//.test(x)));
  const picked = avoid.filter(p => Number.isFinite(p.lat) && Number.isFinite(p.lon)).map(p => ({ lat: p.lat, lon: p.lon })); // same spot = same place under another name
  return needs.map(n => {
    const lim = n.maxKm || 1.6;
    const pool = n.cats.flatMap(cat => (n.area.lists && n.area.lists[cat]) || [])
      .filter(p => !names.has(plain(p.name)) && !(p.osm && ids.has(p.osm)) && !picked.some(o => km(o.lat, o.lon, p.lat, p.lon) < 0.04))
      .filter(p => {
        if (!n.date || !p.hours) return !n.needHours; // on a public holiday shops must show they open
        const h = hoursOn(p.hours, n.date, !!n.holiday);
        if (!h) return !n.needHours;
        if (h.closed) return false; // not on a day it is closed
        return !n.window || !h.open || openBetween(h.open, n.window[0], n.window[1], n.window[2]); // open when the meal is
      })
      .map(p => ({ p, d: km(n.c.lat, n.c.lon, p.lat, p.lon) })).filter(x => x.d <= lim);
    if (many) {
      const list = pool.sort((x, y) => photoLikely(y.p, y.d, cc) - photoLikely(x.p, x.d, cc)).slice(0, many).map(x => x.p);
      list.forEach(p => { names.add(plain(p.name)); if (p.osm) ids.add(p.osm); picked.push(p); });
      return list;
    }
    // Close matters most; a better-documented place may be a little further away.
    const best = pool.sort((x, y) => (x.d - quality(x.p, cc) * 0.25) - (y.d - quality(y.p, cc) * 0.25))[0];
    if (!best) return null;
    names.add(plain(best.p.name)); if (best.p.osm) ids.add(best.p.osm); picked.push(best.p);
    return best.p;
  });
}

/** Closest real places of these categories to c, skipping names already used. */
async function nearby(cats, c, { used = new Set(), maxKm = 1.6 } = {}) {
  const lists = await Promise.all(cats.map(cat => catIn(cat, c, maxKm * 1.5)));
  const seen = new Set();
  return lists.flat().map(x => ({ ...x, km: km(c.lat, c.lon, x.lat, x.lon) })).filter(x => { const k = x.name.toLowerCase(); if (used.has(k) || seen.has(k)) return false; seen.add(k); return x.km <= maxKm * 1.5; }).sort((a, b) => a.km - b.km);
}


/** Opening hours, cuisine, website and phone from OpenStreetMap for stops that carry an OSM id (one request). */
async function details(stops) {
  const withId = stops.filter(s => s && !s.hours && /^(node|way|relation)\/\d+$/.test(s.osm || '')).slice(0, 50);
  if (!withId.length) return;
  const ids = withId.map(s => s.osm.replace(/^node\//, 'N').replace(/^way\//, 'W').replace(/^relation\//, 'R'));
  const d = await getJSON('https://nominatim.openstreetmap.org/lookup?' + new URLSearchParams({ osm_ids: ids.join(','), format: 'jsonv2', extratags: '1', addressdetails: '1' }), { timeout: 6000 });
  const by = new Map((Array.isArray(d) ? d : []).map(x => [`${x.osm_type}/${x.osm_id}`, x]));
  for (const s of withId) {
    const x = by.get(s.osm);
    if (!x) continue;
    const t = x.extratags || {}, a = x.address || {};
    if (t.opening_hours) s.hours = String(t.opening_hours).slice(0, 160);
    if (t.cuisine) s.cuisine = CUISINE(t.cuisine).slice(0, 80);
    const web = t.website || t['contact:website'] || t.url;
    if (web && /^https?:\/\//i.test(web)) s.website = String(web).slice(0, 300);
    const ph = t.phone || t['contact:phone'];
    if (ph) s.phone = String(ph).split(';')[0].slice(0, 40);
    if (!s.address && (a.road || a.pedestrian)) s.address = [a.road || a.pedestrian, a.house_number].filter(Boolean).join(' ').slice(0, 120);
  }
}

/**
 * Opening hours from OpenStreetMap for stops found through Wikipedia: they carry a Wikidata id rather than an
 * OSM id, and museums and monuments mapped in OSM usually name that Wikidata id. One request around the stops.
 */
async function hoursByWikidata(stops) {
  const want = stops.filter(s => s && !s.hours && /^Q\d+$/.test(s.wikidata || '') && Number.isFinite(s.lat) && Number.isFinite(s.lon));
  if (!want.length) return 0;
  const lats = want.map(s => s.lat), lons = want.map(s => s.lon);
  const bb = [Math.min(...lats) - 0.02, Math.min(...lons) - 0.02, Math.max(...lats) + 0.02, Math.max(...lons) + 0.02].map(x => x.toFixed(4)).join(',');
  const ids = [...new Set(want.map(s => s.wikidata))].slice(0, 60);
  // Exact-value lookups are far lighter for the public servers than one pattern; they are often busy, so
  // one retry after a short pause, and the caller gives up after a few seconds (this is best effort).
  const query = `[out:json][timeout:10];(${ids.map(id => `nwr["wikidata"="${id}"]["opening_hours"](${bb});`).join('')});out tags;`;
  let d = null;
  for (let attempt = 0; attempt < 2 && !d; attempt++) {
    try { d = await overpass(query, { timeout: 7000 }); }
    catch (e) { if (attempt) throw e; await new Promise(r => setTimeout(r, 1500)); }
  }
  const by = new Map();
  for (const e of (d && d.elements) || []) { const t = e.tags || {}; if (t.wikidata && t.opening_hours && !by.has(t.wikidata)) by.set(t.wikidata, String(t.opening_hours).slice(0, 160)); }
  let n = 0;
  for (const s of want) { const h = by.get(s.wikidata); if (h) { s.hours = h; n++; } }
  return n;
}

module.exports = { nearby, forNeeds, prefetch, details, hoursByWikidata, hoursOn, CHAINS };
