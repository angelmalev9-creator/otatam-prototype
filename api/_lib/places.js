// Real places of a given kind near a point (restaurants, cafés, souvenir shops, markets, viewpoints),
// from OpenStreetMap through Photon (free, no key), plus opening hours, cuisine and website for chosen
// places through one Nominatim lookup. Used to complete a day when the planner's own suggestion for a
// meal or a shop could not be verified.
const { getJSON } = require('./http');
const { km } = require('./geo');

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
const ALIAS = { mercado: 'market', markt: 'market', mirador: 'viewpoint', miradouro: 'viewpoint', belvedere: 'viewpoint' };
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

async function nominatimCat(cat, box, limit = 40) {
  const def = CATS[cat], tags = NOMI[ALIAS[cat] || cat] || [];
  const out = [];
  for (const tag of tags) {
    const d = await getJSON('https://nominatim.openstreetmap.org/search?' + new URLSearchParams({ q: `[${tag}]`, format: 'jsonv2', viewbox: [box.w, box.n, box.e, box.s].map(v => v.toFixed(5)).join(','), bounded: '1', limit: String(limit), extratags: '1', addressdetails: '1' }), { timeout: 7000 });
    for (const x of Array.isArray(d) ? d : []) {
      const lat = Number(x.lat), lon = Number(x.lon), t = x.extratags || {}, a = x.address || {};
      if (!x.name || !Number.isFinite(lat) || !Number.isFinite(lon)) continue;
      const web = t.website || t['contact:website'];
      out.push({
        name: String(x.name).slice(0, 120), lat, lon, kind: def.kind, cat,
        address: [a.road || a.pedestrian, a.house_number].filter(Boolean).join(' ') || null,
        osm: x.osm_type && x.osm_id ? `${x.osm_type}/${x.osm_id}` : null,
        ...(t.opening_hours ? { hours: String(t.opening_hours).slice(0, 160) } : {}),
        ...(t.cuisine ? { cuisine: CUISINE(t.cuisine).slice(0, 80) } : {}),
        ...(web && /^https?:\/\//i.test(web) ? { website: String(web).slice(0, 300) } : {}),
        ...(t.phone || t['contact:phone'] ? { phone: String(t.phone || t['contact:phone']).split(';')[0].slice(0, 40) } : {})
      });
    }
  }
  return out.filter(keep);
}

/** Every place of one category in an area: Photon first, Nominatim when Photon fails or finds almost nothing. */
async function catIn(cat, c, r) {
  const box = boxAround(c, r);
  let list = [];
  try { list = await photonCat(cat, c, { box }); } catch (e) { console.error('[places] photon', cat, e.message, e.detail || ''); }
  if (list.length < 3 && NOMI[cat]) { // aliases (mercado, mirador…) share their main category's fallback
    try { list = list.concat(await nominatimCat(cat, box)); } catch (e) { console.error('[places] nominatim', cat, e.message, e.detail || ''); }
  }
  return list;
}

/**
 * Real places for many needs at once. Needs that sit close together share one search per category, so a
 * whole city trip costs a handful of requests. Each need gets the closest place not used yet.
 * needs: [{ cats, c, maxKm }] → array of places (or null) in the same order.
 */
async function forNeeds(needs, { used = new Set() } = {}) {
  const areas = [];
  for (const n of needs) {
    let a = areas.find(x => km(x.c.lat, x.c.lon, n.c.lat, n.c.lon) <= 3);
    if (!a) { a = { c: n.c, pts: [], cats: new Set() }; areas.push(a); }
    a.pts.push(n.c); n.cats.forEach(k => a.cats.add(k)); n.area = a;
  }
  const jobs = [];
  for (const a of areas) {
    const c = { lat: a.pts.reduce((s, p) => s + p.lat, 0) / a.pts.length, lon: a.pts.reduce((s, p) => s + p.lon, 0) / a.pts.length };
    const r = Math.min(6, 2.6 + Math.max(0, ...a.pts.map(p => km(c.lat, c.lon, p.lat, p.lon))));
    a.lists = {};
    for (const cat of a.cats) jobs.push(catIn(cat, c, r).then(l => { a.lists[cat] = l; }));
  }
  await Promise.all(jobs);
  const taken = new Set([...used].map(x => String(x).toLowerCase()));
  return needs.map(n => {
    const pool = n.cats.flatMap(cat => n.area.lists[cat] || []).filter(p => !taken.has(p.name.toLowerCase()) && !(p.osm && taken.has(p.osm)));
    const best = pool.map(p => ({ p, d: km(n.c.lat, n.c.lon, p.lat, p.lon) })).filter(x => x.d <= (n.maxKm || 1.6)).sort((x, y) => x.d - y.d)[0];
    if (!best) return null;
    taken.add(best.p.name.toLowerCase());
    if (best.p.osm) taken.add(best.p.osm);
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

module.exports = { nearby, forNeeds, details, CHAINS };
