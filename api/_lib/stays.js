// Real places to stay near a trip's stops, from OpenStreetMap (free, no key): hotels, guesthouses, hostels,
// apartments. OSM has no prices, so OTATAM shows the place itself and links to its price for the trip dates.
const { getJSON } = require('./http');
const { overpass, km } = require('./geo');

const TYPES = ['hotel', 'guest_house', 'hostel', 'apartment', 'motel', 'chalet'];
const CACHE = new Map();

const commonsThumb = file => `https://commons.wikimedia.org/wiki/Special:FilePath/${encodeURIComponent(String(file).replace(/^File:/i, '').trim())}?width=640`;
function imageOf(tags) {
  const img = String(tags.image || '');
  if (/^https:\/\/upload\.wikimedia\.org\//.test(img)) return img;
  if (/^https:\/\/commons\.wikimedia\.org\/wiki\/File:/.test(img)) return commonsThumb(decodeURIComponent(img.split('/wiki/')[1]));
  if (/^File:/i.test(tags.wikimedia_commons || '')) return commonsThumb(tags.wikimedia_commons);
  return null;
}
const site = t => { const u = t.website || t['contact:website'] || t.url || ''; return /^https?:\/\//i.test(u) ? u : (u && /^[\w.-]+\.[a-z]{2,}/i.test(u) ? 'https://' + u : ''); };

async function wikidataImages(qids) {
  if (!qids.length) return new Map();
  const sparql = `SELECT ?item ?img WHERE { VALUES ?item { ${qids.map(q => 'wd:' + q).join(' ')} } ?item wdt:P18 ?img. }`;
  const d = await getJSON('https://query.wikidata.org/sparql?format=json&query=' + encodeURIComponent(sparql), { timeout: 6000, headers: { accept: 'application/sparql-results+json' } });
  const out = new Map();
  for (const b of d.results?.bindings || []) {
    const q = b.item.value.split('/').pop(), file = decodeURIComponent(b.img.value.split('/').pop());
    if (!out.has(q)) out.set(q, commonsThumb(file));
  }
  return out;
}

async function query(c, radiusKm) {
  const r = Math.round(radiusKm * 1000);
  const q = `[out:json][timeout:20];(nwr["tourism"~"^(${TYPES.join('|')})$"]["name"](around:${r},${c.lat},${c.lon}););out center tags 150;`;
  const d = await overpass(q);
  return (d.elements || []).map(e => {
    const t = e.tags || {}, lat = e.lat ?? e.center?.lat, lon = e.lon ?? e.center?.lon;
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || !t.name) return null;
    const stars = parseFloat(String(t.stars || '').replace(',', '.'));
    return {
      id: `osm-${e.type}-${e.id}`, name: String(t['name:en'] && /[^\u0000-ɏ]/.test(t.name) ? t['name:en'] : t.name).slice(0, 90),
      type: t.tourism, stars: Number.isFinite(stars) && stars > 0 && stars <= 7 ? Math.round(stars) : null,
      website: site(t), phone: String(t.phone || t['contact:phone'] || '').slice(0, 40),
      address: [t['addr:street'], t['addr:housenumber']].filter(Boolean).join(' ').slice(0, 80),
      rooms: Number(t.rooms) || null, wikidata: /^Q\d+$/.test(t.wikidata || '') ? t.wikidata : null,
      image: imageOf(t), lat, lon, km: Math.round(km(c.lat, c.lon, lat, lon) * 10) / 10,
      osm: `https://www.openstreetmap.org/${e.type}/${e.id}`
    };
  }).filter(Boolean);
}

/** Places to stay around the centre of the plan, the best documented and closest first. */
async function staysNear(c, { limit = 30 } = {}) {
  const key = `${Number(c.lat).toFixed(3)},${Number(c.lon).toFixed(3)}`;
  const hit = CACHE.get(key);
  if (hit && Date.now() - hit.at < 6 * 3600e3) return hit.list;
  let list = await query(c, 2.5);
  if (list.length < 8) list = await query(c, 7);
  const seen = new Set();
  list = list.filter(x => { const k = x.name.toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; });
  list.sort((a, b) => (a.km - (a.stars ? 0.35 : 0) - (a.website ? 0.35 : 0) - (a.wikidata ? 0.5 : 0)) - (b.km - (b.stars ? 0.35 : 0) - (b.website ? 0.35 : 0) - (b.wikidata ? 0.5 : 0)));
  list = list.slice(0, limit);
  const need = [...new Set(list.filter(x => !x.image && x.wikidata).map(x => x.wikidata))].slice(0, 40);
  try { const imgs = await wikidataImages(need); list.forEach(x => { if (!x.image && x.wikidata && imgs.has(x.wikidata)) x.image = imgs.get(x.wikidata); }); } catch {}
  if (CACHE.size > 300) CACHE.clear();
  CACHE.set(key, { at: Date.now(), list });
  return list;
}

module.exports = { staysNear };
