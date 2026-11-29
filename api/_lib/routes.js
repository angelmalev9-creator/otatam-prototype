// Which airlines fly directly between two places — free and without keys.
// Airports come from the public Travelpayouts airport list; scheduled routes come from each airport's
// Wikipedia article ("Airlines and destinations"), which editors keep current. No prices: those belong to
// the airlines, so OTATAM links to the comparison sites for each route.
const { getJSON } = require('./http');

let airportsP = null;
function airportData() {
  if (!airportsP) airportsP = getJSON('https://api.travelpayouts.com/data/en/airports.json', { timeout: 10000 }).catch(e => { airportsP = null; throw e; });
  return airportsP;
}
function km(a, b, c, d) { const R = 6371, to = x => x * Math.PI / 180, dl = to(c - a), dn = to(d - b), q = Math.sin(dl / 2) ** 2 + Math.cos(to(a)) * Math.cos(to(c)) * Math.sin(dn / 2) ** 2; return 2 * R * Math.asin(Math.sqrt(q)); }
const usable = a => a && a.flightable === true && a.iata_type === 'airport' && a.code && a.coordinates && Number.isFinite(Number(a.coordinates.lat));
const norm = s => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/_/g, ' ').replace(/[^a-z0-9]+/g, ' ').trim();

async function articles(codes) {
  const sparql = `SELECT ?iata ?article WHERE { VALUES ?iata { ${codes.map(c => `"${c}"`).join(' ')} } ?a wdt:P238 ?iata. ?article schema:about ?a; schema:isPartOf <https://en.wikipedia.org/>. }`;
  const d = await getJSON('https://query.wikidata.org/sparql?format=json&query=' + encodeURIComponent(sparql), { timeout: 7000, headers: { accept: 'application/sparql-results+json' } });
  const out = new Map();
  for (const b of d.results?.bindings || []) {
    const title = decodeURIComponent(b.article.value.split('/wiki/')[1] || '').replace(/_/g, ' ');
    if (title && !out.has(b.iata.value)) out.set(b.iata.value, title);
  }
  return out;
}

/** Parses the passenger "Airlines and destinations" table of an airport article into [{ airline, dests:[{title,label,seasonal,charter}] }]. */
function parseRoutes(wikitext) {
  const start = wikitext.search(/==\s*Airlines and destinations\s*==/i);
  if (start < 0) return [];
  let sec = wikitext.slice(start);
  const next = sec.slice(5).search(/\n==[^=]/);
  if (next > 0) sec = sec.slice(0, next + 5);
  const cargo = sec.search(/===\s*Cargo\s*===/i);
  if (cargo > 0) sec = sec.slice(0, cargo);
  const rows = sec.split(/\n\|-/).slice(1);
  const out = [];
  for (const row of rows) {
    const cells = row.replace(/\n\|\}[\s\S]*$/, '').split(/\n\||\|\|/).map(c => c.trim()).filter(c => c && !/^[!{]/.test(c) && !/^(style|class|rowspan|colspan)=/.test(c));
    if (cells.length < 2) continue;
    const al = cells[0].match(/\[\[([^\]|#]+)(?:\|([^\]]+))?\]\]/);
    const airline = al ? (al[2] || al[1]).trim() : cells[0].replace(/<[^>]+>|'''?|\{\{[^}]*\}\}/g, '').trim();
    if (!airline || airline.length > 60) continue;
    const cell = cells[1];
    const dests = [];
    const re = /\[\[([^\]|#]+)(?:\|([^\]]+))?\]\]/g;
    let m;
    while ((m = re.exec(cell))) {
      const before = cell.slice(0, m.index).toLowerCase();
      dests.push({ title: m[1].trim(), label: (m[2] || m[1]).trim(), seasonal: /seasonal/.test(before), charter: /charter/.test(before) });
    }
    if (dests.length) out.push({ airline, dests });
  }
  return out;
}

async function wikitext(title) {
  const d = await getJSON('https://en.wikipedia.org/w/api.php?' + new URLSearchParams({ action: 'parse', page: title, prop: 'wikitext', format: 'json', formatversion: '2', redirects: '1', origin: '*' }), { timeout: 8000 });
  return d.parse?.wikitext || '';
}

const CACHE = new Map();
/**
 * Direct flights from the origin (an airport or city IATA code) to the airports around the destination.
 * Returns { from:[{code,name}], to:[{code,name,km,airlines:[{name,seasonal,charter}], source}] } or null.
 */
async function directRoutes(originCode, dest) {
  const key = `${originCode}|${Number(dest.lat).toFixed(2)},${Number(dest.lon).toFixed(2)}`;
  const hit = CACHE.get(key);
  if (hit && Date.now() - hit.at < 12 * 3600e3) return hit.data;
  const all = (await airportData()).filter(usable);
  const origins = all.filter(a => a.code === originCode || a.city_code === originCode).slice(0, 3);
  if (!origins.length) return null;
  const originSet = new Set(origins.map(a => a.code));
  const dests = all.filter(a => !originSet.has(a.code))
    .map(a => ({ a, d: km(Number(dest.lat), Number(dest.lon), Number(a.coordinates.lat), Number(a.coordinates.lon)) }))
    .filter(x => x.d <= 230).sort((x, y) => x.d - y.d).slice(0, 5);
  if (!dests.length) return { from: origins.map(a => ({ code: a.code, name: a.name })), to: [] };
  const titles = await articles([...origins.map(a => a.code), ...dests.map(x => x.a.code)]);
  const destTitle = new Map(dests.map(x => [x.a.code, norm(titles.get(x.a.code) || '')]));
  const to = dests.map(x => ({ code: x.a.code, name: titles.get(x.a.code) || x.a.name, city: x.a.city_code, km: Math.round(x.d), airlines: [], via: [] }));
  for (const o of origins) {
    const title = titles.get(o.code);
    if (!title) continue;
    let rows = [];
    try { rows = parseRoutes(await wikitext(title)); } catch { continue; }
    for (const r of rows) for (const d of r.dests) {
      const t = norm(d.title);
      const hitDest = to.find(x => destTitle.get(x.code) && (destTitle.get(x.code) === t));
      if (!hitDest) continue;
      if (!hitDest.airlines.some(a => a.name === r.airline && a.from === o.code)) hitDest.airlines.push({ name: r.airline, seasonal: d.seasonal, charter: d.charter, from: o.code });
      hitDest.source = 'https://en.wikipedia.org/wiki/' + encodeURIComponent(title.replace(/ /g, '_'));
    }
  }
  const data = { from: origins.map(a => ({ code: a.code, name: titles.get(a.code) || a.name })), to, checked: !!origins.some(o => titles.get(o.code)) };
  if (CACHE.size > 300) CACHE.clear();
  CACHE.set(key, { at: Date.now(), data });
  return data;
}

module.exports = { airportData, directRoutes, parseRoutes };
