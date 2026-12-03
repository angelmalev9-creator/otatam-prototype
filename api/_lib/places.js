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

async function photonCat(cat, c, limit = 20) {
  const def = CATS[cat];
  const p = new URLSearchParams({ q: def.q, lat: String(c.lat), lon: String(c.lon), limit: String(limit), lang: 'en' });
  def.tags.forEach(t => p.append('osm_tag', t));
  const d = await getJSON('https://photon.komoot.io/api/?' + p, { timeout: 6000 });
  return (d.features || []).map(f => {
    const pr = f.properties || {}, [lon, lat] = f.geometry?.coordinates || [];
    if (!pr.name || !Number.isFinite(lat) || !Number.isFinite(lon)) return null;
    return {
      name: String(pr.name).slice(0, 120), lat, lon, kind: def.kind, cat,
      address: [pr.street, pr.housenumber].filter(Boolean).join(' ') || null,
      osm: OSM_TYPE[pr.osm_type] && pr.osm_id ? `${OSM_TYPE[pr.osm_type]}/${pr.osm_id}` : null,
      km: km(c.lat, c.lon, lat, lon)
    };
  }).filter(x => x && !CHAINS.test(x.name) && x.name.length > 2);
}

/** Closest real places of these categories to c, skipping names already used. */
async function nearby(cats, c, { used = new Set(), maxKm = 1.6 } = {}) {
  const lists = await Promise.allSettled(cats.map(cat => photonCat(cat, c)));
  lists.forEach((r, i) => { if (r.status === 'rejected') console.error('[places]', cats[i], r.reason && r.reason.message); });
  const all = lists.flatMap(r => (r.status === 'fulfilled' ? r.value : []));
  const seen = new Set();
  const out = all.filter(x => { const k = x.name.toLowerCase(); if (used.has(k) || seen.has(k)) return false; seen.add(k); return true; }).sort((a, b) => a.km - b.km);
  const close = out.filter(x => x.km <= maxKm);
  return close.length ? close : out.filter(x => x.km <= maxKm * 2.5);
}

const CUISINE = s => String(s || '').split(';').map(x => x.trim().replace(/_/g, ' ')).filter(Boolean).slice(0, 3).join(', ');

/** Opening hours, cuisine, website and phone from OpenStreetMap for stops that carry an OSM id (one request). */
async function details(stops) {
  const withId = stops.filter(s => s && /^(node|way|relation)\/\d+$/.test(s.osm || '')).slice(0, 50);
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

module.exports = { nearby, details, CHAINS };
