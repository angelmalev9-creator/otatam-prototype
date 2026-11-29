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

const GENERIC = new Set(['international', 'airport', 'airfield', 'aeroport', 'aeroportul', 'regional', 'national', 'airbase', 'base', 'the']);
const distinct = s => norm(s).split(' ').filter(w => w.length >= 3 && !GENERIC.has(w));
/** True when a linked airport (possibly an older name or redirect) is the same airport as the article title. */
function sameAirport(linkTitle, destTitle) {
  const a = distinct(linkTitle), b = new Set(distinct(destTitle));
  return a.length > 0 && a.some(w => w.length >= 4) && a.every(w => b.has(w));
}
const decode = s => String(s || '').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'").replace(/&nbsp;|&#160;/g, ' ');
const text = h => decode(String(h || '').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();

/** Parses the rendered passenger "Airlines and destinations" table into [{ airline, dests:[{title,label,seasonal,charter}] }]. */
function parseRoutes(html) {
  const cargo = html.search(/id="Cargo"/i);
  if (cargo > 0) html = html.slice(0, cargo);
  const out = [];
  for (const row of html.split(/<tr[\s>]/i).slice(1)) {
    const cells = row.split(/<td[\s>]/i).slice(1);
    if (cells.length < 2) continue;
    const al = cells[0].match(/<a [^>]*title="([^"]+)"/i);
    const airline = decode(al ? al[1] : text(cells[0])).replace(/\s*\(.*\)$/, '').trim();
    if (!airline || airline.length > 60) continue;
    const cell = cells[1], dests = [];
    const re = /<a [^>]*href="\/wiki\/[^"]+"[^>]*title="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
    let m;
    while ((m = re.exec(cell))) {
      const before = text(cell.slice(0, m.index)).toLowerCase();
      dests.push({ title: decode(m[1]), label: text(m[2]), seasonal: /seasonal/.test(before), charter: /charter/.test(before) });
    }
    if (dests.length) out.push({ airline, dests });
  }
  return out;
}

async function routesHtml(title) {
  const api = 'https://en.wikipedia.org/w/api.php?';
  const s = await getJSON(api + new URLSearchParams({ action: 'parse', page: title, prop: 'sections', redirects: '1', format: 'json', formatversion: '2', origin: '*' }), { timeout: 6000 });
  const secs = s.parse?.sections || [];
  const main = secs.find(x => /airlines and destinations/i.test(x.line || ''));
  if (!main) return '';
  const pass = secs.find(x => /^passenger/i.test(text(x.line)) && String(x.number).startsWith(main.number + '.'));
  const h = await getJSON(api + new URLSearchParams({ action: 'parse', page: title, prop: 'text', section: String((pass || main).index), redirects: '1', disableeditsection: '1', disablelimitreport: '1', format: 'json', formatversion: '2', origin: '*' }), { timeout: 8000 });
  return h.parse?.text || '';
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
  const to = dests.map(x => ({ code: x.a.code, name: titles.get(x.a.code) || x.a.name, city: x.a.city_code, km: Math.round(x.d), airlines: [], via: [] }));
  // Both sides are read in parallel: the origin airport's list of destinations and each nearby airport's list,
  // because editors don't always update both articles.
  const add = (dest, airline, o, seasonal, charter, title) => {
    if (!dest.airlines.some(a => a.name === airline && a.from === o)) dest.airlines.push({ name: airline, seasonal, charter, from: o });
    dest.source = dest.source || 'https://en.wikipedia.org/wiki/' + encodeURIComponent(title.replace(/ /g, '_'));
  };
  const read = title => routesHtml(title).then(parseRoutes).catch(e => { console.error('[routes]', title, e.message); return []; });
  const oJobs = origins.filter(o => titles.get(o.code)).map(o => read(titles.get(o.code)).then(rows => ({ o, rows })));
  const dJobs = to.slice(0, 4).filter(d => titles.get(d.code)).map(d => read(titles.get(d.code)).then(rows => ({ d, rows })));
  const [oRes, dRes] = await Promise.all([Promise.all(oJobs), Promise.all(dJobs)]);
  for (const { o, rows } of oRes) for (const r of rows) for (const x of r.dests) {
    const dest = to.find(d => titles.get(d.code) && sameAirport(x.title, titles.get(d.code)));
    if (dest) add(dest, r.airline, o.code, x.seasonal, x.charter, titles.get(o.code));
  }
  for (const { d, rows } of dRes) for (const r of rows) for (const x of r.dests) {
    const o = origins.find(o => titles.get(o.code) && sameAirport(x.title, titles.get(o.code)));
    if (o) add(d, r.airline, o.code, x.seasonal, x.charter, titles.get(d.code));
  }
  const data = { from: origins.map(a => ({ code: a.code, name: titles.get(a.code) || a.name })), to, checked: !!origins.some(o => titles.get(o.code)) };
  if (CACHE.size > 300) CACHE.clear();
  CACHE.set(key, { at: Date.now(), data });
  return data;
}

module.exports = { airportData, directRoutes, parseRoutes, sameAirport };
