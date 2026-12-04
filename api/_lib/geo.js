// Real-world data layer: geocoding, weather, place verification and place discovery.
// Every place that reaches a traveller is tied to Wikipedia/Wikidata or OpenStreetMap coordinates.
const { getJSON } = require('./http');

const CAPITALS = { BG: 'Sofia', IT: 'Rome', FR: 'Paris', ES: 'Madrid', AT: 'Vienna', RO: 'Bucharest', GR: 'Athens', PT: 'Lisbon', CZ: 'Prague', HU: 'Budapest', DE: 'Berlin', NL: 'Amsterdam', BE: 'Brussels', HR: 'Zagreb', SI: 'Ljubljana', SK: 'Bratislava', PL: 'Warsaw', DK: 'Copenhagen', SE: 'Stockholm', NO: 'Oslo', FI: 'Helsinki', IE: 'Dublin', GB: 'London', CH: 'Bern', RS: 'Belgrade', MK: 'Skopje', AL: 'Tirana', ME: 'Podgorica', BA: 'Sarajevo', IS: 'Reykjavik', EE: 'Tallinn', LV: 'Riga', LT: 'Vilnius', CY: 'Nicosia', MT: 'Valletta', LU: 'Luxembourg', TR: 'Istanbul', US: 'New York', CA: 'Toronto', AU: 'Sydney', NZ: 'Auckland', JP: 'Tokyo', KR: 'Seoul', CN: 'Beijing', IN: 'New Delhi', BR: 'Rio de Janeiro', AR: 'Buenos Aires', MX: 'Mexico City', AE: 'Dubai', TH: 'Bangkok', SG: 'Singapore', ID: 'Bali', MY: 'Kuala Lumpur', ZA: 'Cape Town', EG: 'Cairo', MA: 'Marrakesh', GE: 'Tbilisi', AM: 'Yerevan', IL: 'Jerusalem', JO: 'Amman', VN: 'Hanoi', RU: 'Moscow', UA: 'Kyiv', BY: 'Minsk', MD: 'Chisinau', AZ: 'Baku', KZ: 'Almaty', UZ: 'Samarkand', SA: 'Riyadh', QA: 'Doha', OM: 'Muscat', KW: 'Kuwait City', BH: 'Manama', LB: 'Beirut', IR: 'Isfahan', PK: 'Lahore', NP: 'Kathmandu', LK: 'Colombo', MV: 'Male', BD: 'Dhaka', PH: 'Manila', TW: 'Taipei', HK: 'Hong Kong', MO: 'Macau', KH: 'Siem Reap', LA: 'Luang Prabang', MM: 'Yangon', MN: 'Ulaanbaatar', TN: 'Tunis', DZ: 'Algiers', KE: 'Nairobi', TZ: 'Zanzibar City', ET: 'Addis Ababa', NG: 'Lagos', GH: 'Accra', SN: 'Dakar', NA: 'Windhoek', BW: 'Gaborone', MU: 'Port Louis', SC: 'Victoria', MG: 'Antananarivo', CL: 'Santiago', PE: 'Cusco', CO: 'Cartagena', EC: 'Quito', BO: 'La Paz', UY: 'Montevideo', PY: 'Asuncion', VE: 'Caracas', CU: 'Havana', DO: 'Santo Domingo', JM: 'Kingston', CR: 'San Jose', PA: 'Panama City', GT: 'Antigua Guatemala', PR: 'San Juan' };

const norm = s => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9а-яё]+/gi, ' ').trim();

function km(a, b, c, d) {
  const R = 6371, to = x => x * Math.PI / 180, dl = to(c - a), dn = to(d - b);
  const q = Math.sin(dl / 2) ** 2 + Math.cos(to(a)) * Math.cos(to(c)) * Math.sin(dn / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(q));
}
const num = v => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v))) ? null : Number(v);

/* ---------------- Geocoding ---------------- */

async function geoSearch(name, language, count = 10) {
  const u = 'https://geocoding-api.open-meteo.com/v1/search?name=' + encodeURIComponent(name) + `&count=${count}&language=${language}&format=json`;
  return (await getJSON(u, { timeout: 6000 })).results || [];
}

function scoreGeo(x, q) {
  const n = norm(q), name = norm(x.name), country = norm(x.country);
  let s = 0;
  if (name === n) s += 160;
  if (country === n) s += 130;
  if (x.feature_code === 'PCLI') s += 110;
  if (x.feature_code === 'PPLC') s += 95;
  if (/^PPLA/.test(x.feature_code || '')) s += 65;
  if (x.population) s += Math.min(35, Math.log10(Number(x.population) + 1) * 5);
  if (name.includes(n) || n.includes(name)) s += 20;
  return s;
}

function shapeGeo(x, alias) {
  return {
    name: x.name,
    searchName: (alias && alias.name) || x.name,
    country: x.country || '',
    countryCode: x.country_code || '',
    admin: x.admin1 || '',
    lat: x.latitude,
    lon: x.longitude,
    timezone: x.timezone || 'auto',
    population: x.population || null
  };
}

async function geocode(name, lang = 'en') {
  const hasCyr = /[а-я]/i.test(name);
  const langs = hasCyr ? ['bg', 'en'] : (lang === 'bg' ? ['en', 'bg'] : ['en']);
  const results = (await Promise.all(langs.map(l => geoSearch(name, l).catch(() => [])))).flat();
  if (!results.length) throw Object.assign(new Error('Destination not found'), { status: 404, code: 'DEST_NOT_FOUND' });
  const ranked = results.slice().sort((a, b) => scoreGeo(b, name) - scoreGeo(a, name));
  let x = ranked[0];
  if (x.feature_code === 'PCLI') {
    const cap = CAPITALS[x.country_code];
    if (cap) {
      const capRes = (await geoSearch(cap, 'en').catch(() => [])).filter(r => r.country_code === x.country_code);
      if (capRes[0]) x = capRes[0];
    }
  }
  const alias = results.find(r => r.id === x.id && /[A-Za-z]/.test(r.name));
  const out = shapeGeo(x, alias);
  if (lang === 'bg' && !hasCyr) {
    const local = (await geoSearch(out.searchName, 'bg', 5).catch(() => [])).find(r => r.id === x.id);
    if (local) { out.localName = local.name; out.localCountry = local.country; }
  }
  return out;
}

/* Country names a traveller may type, in English and Bulgarian (from the runtime's own country names, plus the
   common and older names), so "Turkey" means the country and not a village called Turkey in Texas. */
const COUNTRY_ALIASES = {
  TR: ['turkey', 'turkiye', 'турция'], US: ['usa', 'us', 'america', 'united states of america', 'сащ', 'америка'], GB: ['uk', 'britain', 'great britain', 'england', 'scotland', 'wales', 'англия', 'великобритания', 'шотландия'],
  AE: ['uae', 'emirates', 'оаэ', 'емирствата'], CZ: ['czech republic', 'чехия'], NL: ['holland', 'холандия'], KR: ['korea', 'корея'], RU: ['russia', 'русия'],
  CI: ['ivory coast'], MK: ['macedonia', 'македония'], CV: ['cape verde'], MM: ['burma'], SZ: ['swaziland'], VA: ['vatican'], BA: ['bosnia', 'босна']
};
let COUNTRIES = null;
function countryIndex() {
  if (COUNTRIES) return COUNTRIES;
  COUNTRIES = new Map();
  const codes = Object.keys(CAPITALS).concat(Object.keys(COUNTRY_ALIASES));
  let en = null, bg = null;
  try { en = new Intl.DisplayNames(['en'], { type: 'region' }); bg = new Intl.DisplayNames(['bg'], { type: 'region' }); } catch {}
  for (const cc of new Set(codes)) {
    const names = [...(COUNTRY_ALIASES[cc] || [])];
    if (en) { try { names.push(en.of(cc)); } catch {} }
    if (bg) { try { names.push(bg.of(cc)); } catch {} }
    names.filter(Boolean).forEach(n => COUNTRIES.set(norm(n), cc));
  }
  return COUNTRIES;
}
const countryName = (cc, lang) => { try { return new Intl.DisplayNames([lang === 'bg' ? 'bg' : 'en'], { type: 'region' }).of(cc); } catch { return cc; } };

async function citySuggest(q, lang = 'en') {
  const L = lang === 'bg' ? 'bg' : 'en';
  const cc = countryIndex().get(norm(q));
  const rows = await geoSearch(q, L, 8);
  let list = rows
    .filter(r => r.latitude != null)
    .sort((a, b) => (b.population || 0) - (a.population || 0) + (scoreGeo(b, q) - scoreGeo(a, q)) * 1000)
    .map(r => ({ name: r.name, country: r.country || '', countryCode: r.country_code || '', admin: r.admin1 || '', lat: r.latitude, lon: r.longitude, timezone: r.timezone || 'auto', population: r.population || null, featureCode: r.feature_code || '' }));
  if (cc) {
    // The traveller typed a country: offer the country first (the trip starts in its best-known city), and
    // drop villages elsewhere that merely share its name.
    list = list.filter(r => r.countryCode === cc || (r.population || 0) >= 50000);
    if (!list.some(r => r.countryCode === cc && /^PCL/.test(r.featureCode))) {
      const city = CAPITALS[cc];
      const c = city ? (await geoSearch(city, L, 5).catch(() => [])).find(r => r.country_code === cc) : null;
      if (c) list.unshift({ name: countryName(cc, L), country: countryName(cc, L), countryCode: cc, admin: '', lat: c.latitude, lon: c.longitude, timezone: c.timezone || 'auto', population: null, featureCode: 'PCLI', startCity: c.name });
    }
  }
  // A country entry says where the trip starts.
  for (const r of list) if (/^PCL/.test(r.featureCode) && !r.startCity && CAPITALS[r.countryCode]) {
    const c = (await geoSearch(CAPITALS[r.countryCode], L, 5).catch(() => [])).find(x => x.country_code === r.countryCode);
    if (c) r.startCity = c.name;
  }
  // The geocoder can list the same town twice (two records for one place): show it once.
  const seen = new Set();
  list = list.filter(r => { const k = [r.name, r.admin, r.countryCode].join('|').toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; });
  return list.slice(0, 6);
}

/* ---------------- Weather ---------------- */

const dayISO = d => d.toISOString().slice(0, 10);
function addDays(iso, n) { const d = new Date(iso + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return dayISO(d); }

async function weather(lat, lon, start, days) {
  const today = dayISO(new Date());
  const startISO = /^\d{4}-\d{2}-\d{2}$/.test(start || '') ? start : today;
  const end = addDays(startISO, Math.max(1, days) - 1);
  const horizon = addDays(today, 15);
  const out = { mode: 'none', current: null, daily: [] };
  const base = `latitude=${lat}&longitude=${lon}&timezone=auto`;
  const jobs = [];
  if (startISO <= horizon && end >= today) {
    const s = startISO < today ? today : startISO, e = end > horizon ? horizon : end;
    jobs.push(getJSON(`https://api.open-meteo.com/v1/forecast?${base}&current=temperature_2m,apparent_temperature,weather_code,wind_speed_10m&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,sunset&start_date=${s}&end_date=${e}`, { timeout: 7000 })
      .then(d => {
        out.mode = e < end || s > startISO ? 'partial' : 'forecast';
        const c = d.current || {};
        out.current = { temp: c.temperature_2m, feels: c.apparent_temperature, code: c.weather_code, wind: c.wind_speed_10m };
        const D = d.daily || {};
        out.daily = (D.time || []).map((t, i) => ({ date: t, max: D.temperature_2m_max?.[i], min: D.temperature_2m_min?.[i], code: D.weather_code?.[i], pop: D.precipitation_probability_max?.[i], sunset: D.sunset?.[i] || null, source: 'forecast' }));
      }).catch(() => {}));
  } else {
    jobs.push(getJSON(`https://api.open-meteo.com/v1/forecast?${base}&current=temperature_2m,apparent_temperature,weather_code,wind_speed_10m`, { timeout: 6000 })
      .then(d => { const c = d.current || {}; out.current = { temp: c.temperature_2m, feels: c.apparent_temperature, code: c.weather_code, wind: c.wind_speed_10m }; }).catch(() => {}));
    if (startISO > horizon) {
      const ly = s => (Number(s.slice(0, 4)) - 1) + s.slice(4);
      const lyEnd = ly(end) > addDays(today, -6) ? addDays(today, -6) : ly(end);
      jobs.push(getJSON(`https://archive-api.open-meteo.com/v1/archive?${base}&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_sum,sunset&start_date=${ly(startISO)}&end_date=${lyEnd}`, { timeout: 8000 })
        .then(d => {
          const D = d.daily || {};
          if ((D.time || []).length) out.mode = 'last-year';
          out.daily = (D.time || []).map((t, i) => ({ date: addDays(startISO, i), refDate: t, max: D.temperature_2m_max?.[i], min: D.temperature_2m_min?.[i], code: D.weather_code?.[i], rain: D.precipitation_sum?.[i], sunset: D.sunset?.[i] ? D.sunset[i].replace(/^\d{4}-\d{2}-\d{2}/, addDays(startISO, i)) : null, source: 'last-year' }));
        }).catch(() => {}));
    }
  }
  await Promise.all(jobs);
  return out;
}

/* ---------------- Verification ---------------- */

const BAD_IMAGE = /(?:map|karte|locator|location|district|bezirk|borough|coat.of.arms|wappen|flag|plan|diagram|logo|seal|emblem|\.svg)/i;

async function wikiBatch(titles, lang = 'en') {
  const out = new Map();
  const uniq = [...new Set(titles.filter(Boolean).map(t => String(t).trim()).filter(t => t && t.length < 200))];
  for (let i = 0; i < uniq.length; i += 50) {
    const chunk = uniq.slice(i, i + 50);
    const params = new URLSearchParams({ action: 'query', format: 'json', formatversion: '2', redirects: '1', prop: 'coordinates|pageimages|pageprops|description', piprop: 'thumbnail', pithumbsize: '960', ppprop: 'wikibase_item', titles: chunk.join('|'), origin: '*' });
    let d;
    try { d = await getJSON(`https://${lang}.wikipedia.org/w/api.php?` + params, { timeout: 8000 }); } catch { continue; }
    const map = new Map(chunk.map(t => [t, t]));
    (d.query?.normalized || []).forEach(n => { for (const [k, v] of map) if (v === n.from) map.set(k, n.to); });
    (d.query?.redirects || []).forEach(r => { for (const [k, v] of map) if (v === r.from) map.set(k, r.to); });
    const pages = new Map((d.query?.pages || []).map(p => [p.title, p]));
    for (const [orig, final] of map) {
      const p = pages.get(final);
      if (!p || p.missing || p.invalid) continue;
      const c = p.coordinates?.[0];
      const img = p.thumbnail?.source && !BAD_IMAGE.test(p.thumbnail.source) ? p.thumbnail.source : null;
      out.set(orig, { title: p.title, lat: c?.lat ?? null, lon: c?.lon ?? null, image: img, wikidata: p.pageprops?.wikibase_item || null, description: p.description || '' });
    }
  }
  return out;
}

function nameMatch(a, b) {
  const A = norm(a), B = norm(b);
  if (!A || !B) return false;
  if (A === B || A.includes(B) || B.includes(A)) return true;
  const ta = new Set(A.split(' ').filter(x => x.length > 2)), tb = new Set(B.split(' ').filter(x => x.length > 2));
  if (!ta.size || !tb.size) return false;
  let hit = 0; for (const t of ta) if (tb.has(t)) hit++;
  return hit / Math.min(ta.size, tb.size) >= 0.5;
}

async function photon(q, lat, lon, limit = 6, lang = 'en') {
  const p = new URLSearchParams({ q, limit: String(limit) });
  if (lat != null && lon != null) { p.set('lat', lat); p.set('lon', lon); }
  if (['en', 'de', 'fr', 'it'].includes(lang)) p.set('lang', lang);
  const d = await getJSON('https://photon.komoot.io/api/?' + p, { timeout: 6000 });
  return (d.features || []).map(f => {
    const pr = f.properties || {}, [x, y] = f.geometry?.coordinates || [];
    return {
      name: pr.name || '', lat: y, lon: x, osmType: pr.osm_type, osmId: pr.osm_id, key: pr.osm_key, value: pr.osm_value,
      street: [pr.street, pr.housenumber].filter(Boolean).join(' '), city: pr.city || pr.town || pr.village || pr.county || '', country: pr.country || ''
    };
  }).filter(r => r.name && Number.isFinite(r.lat) && Number.isFinite(r.lon));
}

async function pool(items, n, fn) {
  const out = new Array(items.length); let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) { const k = i++; try { out[k] = await fn(items[k], k); } catch { out[k] = null; } }
  }));
  return out;
}

/**
 * Verify AI-proposed stops against Wikipedia coordinates, then OpenStreetMap (Photon).
 * Unverifiable stops are dropped — OTATAM never shows a place it cannot locate.
 */
/** The planner's own coordinates are only a hint: ignore them when they are far from the destination
 *  (and fix them when latitude and longitude came back swapped). */
function guessOf(s, dest, maxKm) {
  let a = num(s.lat), b = num(s.lon);
  if (a == null || b == null) return [null, null];
  if (km(dest.lat, dest.lon, a, b) <= maxKm) return [a, b];
  if (Math.abs(b) <= 90 && km(dest.lat, dest.lon, b, a) <= maxKm) return [b, a];
  return [null, null];
}

const nameList = s => [s.name, s.wiki, String(s.q || '').split(',')[0]].filter(Boolean);

// Each country's own Wikipedia knows its small museums and churches far better than English Wikipedia.
const WIKI_LANG = { RO: 'ro', BG: 'bg', PT: 'pt', BR: 'pt', ES: 'es', MX: 'es', AR: 'es', IT: 'it', FR: 'fr', BE: 'fr', MA: 'fr', TN: 'fr', DE: 'de', AT: 'de', CH: 'de', GR: 'el', CY: 'el', TR: 'tr', NL: 'nl', PL: 'pl', CZ: 'cs', SK: 'sk', HU: 'hu', HR: 'hr', RS: 'sr', ME: 'sr', BA: 'bs', SI: 'sl', MK: 'mk', AL: 'sq', GE: 'ka', SE: 'sv', NO: 'no', DK: 'da', FI: 'fi', IS: 'is', EE: 'et', LV: 'lv', LT: 'lt', UA: 'uk', RU: 'ru', JP: 'ja', CN: 'zh', KR: 'ko', TH: 'th', VN: 'vi', EG: 'ar', AE: 'ar', JO: 'ar' };
const FOODISH = ['food', 'cafe', 'nightlife'];

function boxOf(c, r) {
  const dLat = r / 111, dLon = r / (111 * Math.max(0.2, Math.cos(c.lat * Math.PI / 180)));
  return { s: c.lat - dLat, n: c.lat + dLat, w: c.lon - dLon, e: c.lon + dLon };
}

/** Full-text search on one Wikipedia, limited to articles with coordinates near the point. */
async function wikiNear(lang, text, c, r) {
  const params = new URLSearchParams({ action: 'query', format: 'json', formatversion: '2', generator: 'search', gsrsearch: `${text} nearcoord:${Math.max(1, Math.round(r))}km,${c.lat.toFixed(5)},${c.lon.toFixed(5)}`, gsrlimit: '5', gsrnamespace: '0', prop: 'coordinates|pageimages|pageprops|description', piprop: 'thumbnail', pithumbsize: '960', ppprop: 'wikibase_item', origin: '*' });
  const d = await getJSON(`https://${lang}.wikipedia.org/w/api.php?` + params, { timeout: 6000 });
  return (d.query?.pages || []).sort((x, y) => (x.index || 0) - (y.index || 0)).map(p => {
    const co = p.coordinates?.[0];
    return co ? { title: p.title, lat: co.lat, lon: co.lon, image: p.thumbnail?.source && !BAD_IMAGE.test(p.thumbnail.source) ? p.thumbnail.source : null, wikidata: p.pageprops?.wikibase_item || null, description: p.description || '' } : null;
  }).filter(Boolean);
}

/** One place by name in OpenStreetMap through Nominatim, inside a box around the hint. */
async function nominatimFind(text, c, r) {
  const b = boxOf(c, r);
  const d = await getJSON('https://nominatim.openstreetmap.org/search?' + new URLSearchParams({ q: text, format: 'jsonv2', viewbox: [b.w, b.n, b.e, b.s].map(v => v.toFixed(5)).join(','), bounded: '1', limit: '5', extratags: '1', addressdetails: '1', 'accept-language': 'en' }), { timeout: 7000 });
  return (Array.isArray(d) ? d : []).map(x => {
    const t = x.extratags || {}, a = x.address || {}, web = t.website || t['contact:website'];
    return {
      name: x.name || String(x.display_name || '').split(',')[0], lat: Number(x.lat), lon: Number(x.lon), key: x.category, value: x.type,
      street: [a.road || a.pedestrian, a.house_number].filter(Boolean).join(' '), osm: x.osm_type && x.osm_id ? `${x.osm_type}/${x.osm_id}` : null,
      hours: t.opening_hours || null, cuisine: t.cuisine ? String(t.cuisine).split(';').map(v => v.trim().replace(/_/g, ' ')).slice(0, 3).join(', ') : null,
      website: web && /^https?:\/\//i.test(web) ? web : null, phone: (t.phone || t['contact:phone'] || '').split(';')[0] || null, wikidata: t.wikidata || null
    };
  }).filter(h => h.name && Number.isFinite(h.lat) && Number.isFinite(h.lon));
}

/**
 * Verify planner-proposed stops: English Wikipedia by title, then a nearby full-text search on English and
 * the country's own Wikipedia, then OpenStreetMap by name (Nominatim and Photon side by side, gently).
 * A stop that cannot be located is dropped — OTATAM never shows a place it cannot find on a map.
 */
async function verifyStops(stops, dest, { maxKm = 70, budgetMs = 24000 } = {}) {
  const until = Date.now() + budgetMs;
  const local = WIKI_LANG[String(dest.countryCode || '').toUpperCase()];
  const out = new Array(stops.length).fill(null);
  const wiki = await wikiBatch(stops.map(s => s.wiki));
  const meta = stops.map(s => { const [gLat, gLon] = guessOf(s, dest, maxKm); return { gLat, gLon, names: nameList(s) }; });
  const okPlace = (k, lat, lon, far = 3.5) => { const m = meta[k]; return km(dest.lat, dest.lon, lat, lon) <= maxKm && (m.gLat == null || km(m.gLat, m.gLon, lat, lon) <= far); };
  const fromWiki = (s, w, lang) => ({ ...s, lat: w.lat, lon: w.lon, image: w.image, wikidata: w.wikidata, wiki: lang === 'en' ? w.title : (s.wiki && wiki.get(String(s.wiki).trim()) ? s.wiki : null), summary: w.description, verified: 'wikipedia' });
  const fromOsm = (s, h, k) => ({ ...s, lat: h.lat, lon: h.lon, image: null, wikidata: h.wikidata || null, wiki: null, address: h.street || null, osm: h.osm, ...(h.hours ? { hours: h.hours } : {}), ...(h.cuisine ? { cuisine: h.cuisine } : {}), ...(h.website ? { website: h.website } : {}), ...(h.phone ? { phone: h.phone } : {}), verified: 'osm' });
  const pick = (k, hits, title = h => h.name) => {
    const m = meta[k];
    return hits.find(h => okPlace(k, h.lat, h.lon) && m.names.some(n => nameMatch(title(h), n))) ||
      (m.gLat != null ? hits.slice(0, 1).find(h => km(m.gLat, m.gLon, h.lat, h.lon) <= 0.35 && km(dest.lat, dest.lon, h.lat, h.lon) <= maxKm) : null);
  };

  // 1. Wikipedia: exact titles, then nearby full-text search (English and local), for sights.
  const osmQueue = [];
  await pool(stops, 6, async (s, k) => {
    const m = meta[k];
    const w = s.wiki ? wiki.get(String(s.wiki).trim()) : null;
    if (w && w.lat != null) {
      const fromDest = km(dest.lat, dest.lon, w.lat, w.lon), fromGuess = m.gLat != null ? km(m.gLat, m.gLon, w.lat, w.lon) : 0;
      if (fromDest <= maxKm && (fromGuess <= 15 || m.gLat == null || m.names.some(n => nameMatch(w.title, n)))) { out[k] = fromWiki(s, w, 'en'); return; }
    }
    if (!FOODISH.includes(s.kind) && Date.now() < until) {
      const c = m.gLat != null ? { lat: m.gLat, lon: m.gLon } : dest, r = m.gLat != null ? 3 : Math.min(maxKm, 30);
      const langs = ['en', ...(local && local !== 'en' ? [local] : [])];
      const found = await Promise.all(langs.map(l => wikiNear(l, String(s.name).slice(0, 100), c, r).catch(() => [])));
      for (const [i, hits] of found.entries()) { const h = pick(k, hits, x => x.title); if (h) { out[k] = fromWiki(s, h, langs[i]); return; } }
    }
    osmQueue.push(k);
  });

  // 2. OpenStreetMap by name: two gentle lanes share the queue; a lane that is refused hands its work back.
  const tried = osmQueue.map(() => new Set());
  const pos = new Map(osmQueue.map((k, i) => [k, i]));
  const queue = [...osmQueue];
  let inflight = 0;
  const lane = async (name, find) => {
    while (Date.now() < until) {
      const at = queue.findIndex(k => !tried[pos.get(k)].has(name));
      if (at < 0) { if (!inflight) return; await new Promise(r => setTimeout(r, 120)); continue; }
      const k = queue.splice(at, 1)[0], s = stops[k], m = meta[k];
      tried[pos.get(k)].add(name);
      inflight++;
      const c = m.gLat != null ? { lat: m.gLat, lon: m.gLon } : dest;
      try {
        const h = pick(k, await find(String(s.q || s.name).split(',')[0].slice(0, 100), c, m.gLat != null ? 3 : Math.min(maxKm, 30)));
        if (h) { out[k] = fromOsm(s, h, k); continue; }
      } catch (e) { if (e.busy) { tried[pos.get(k)].delete(name); queue.unshift(k); return; } }
      finally { inflight--; }
      if (tried[pos.get(k)].size < 2) queue.push(k); // let the other lane try its source
    }
  };
  await Promise.all([
    lane('nominatim', nominatimFind),
    lane('photon', async (text, c) => (await photon(text, c.lat, c.lon, 6)).map(h => ({ ...h, osm: h.osmType && h.osmId ? `${{ N: 'node', W: 'way', R: 'relation' }[h.osmType] || 'node'}/${h.osmId}` : null })))
  ]);
  return out;
}

/* ---------------- Discovery fallback (no AI) ---------------- */

const OVERPASS = ['https://overpass-api.de/api/interpreter', 'https://overpass.kumi.systems/api/interpreter', 'https://overpass.private.coffee/api/interpreter', 'https://maps.mail.ru/osm/tools/overpass/api/interpreter'];

function kindFromTags(t = {}) {
  if (t.tourism === 'museum' || t.tourism === 'gallery') return 'museum';
  if (t.tourism === 'viewpoint') return 'viewpoint';
  if (['restaurant', 'food_court', 'marketplace'].includes(t.amenity)) return 'food';
  if (t.amenity === 'cafe') return 'cafe';
  if (['bar', 'pub', 'nightclub'].includes(t.amenity)) return 'nightlife';
  if (['park', 'garden', 'nature_reserve'].includes(t.leisure)) return 'park';
  if (t.natural === 'beach') return 'beach';
  if (t.natural) return 'nature';
  if (t.tourism === 'zoo' || t.tourism === 'aquarium' || t.tourism === 'theme_park') return 'experience';
  return 'sight';
}

async function overpass(query, { timeout = 12000 } = {}) {
  // Race all public mirrors; the first good answer wins. Some mirrors reject a strict Accept header (406).
  return Promise.any(OVERPASS.map(url => getJSON(url, { timeout, method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', accept: '*/*' }, body: 'data=' + encodeURIComponent(query) })));
}

// Wikidata classes that make good stops, mapped to OTATAM kinds.
const WD_CLASSES = {
  Q570116: 'sight', Q2319498: 'sight', Q4989906: 'sight', Q575759: 'sight', Q12518: 'sight', Q483453: 'sight', Q12280: 'sight', Q174782: 'sight', Q839954: 'sight', Q1785071: 'sight', Q23413: 'sight', Q16560: 'sight', Q44613: 'sight', Q16970: 'sight', Q2977: 'sight', Q32815: 'sight', Q34627: 'sight', Q24398318: 'sight', Q108325: 'sight', Q39614: 'sight', Q1060829: 'experience', Q24354: 'experience', Q153562: 'experience', Q43501: 'experience', Q2281788: 'experience',
  Q33506: 'museum', Q207694: 'museum', Q17431399: 'museum', Q1007870: 'museum', Q588140: 'museum', Q2772772: 'museum',
  Q22698: 'park', Q1107656: 'park', Q167346: 'park', Q46169: 'nature', Q8502: 'nature', Q34038: 'nature', Q23397: 'nature', Q40080: 'beach', Q6017969: 'viewpoint',
  Q11707: 'food', Q30022: 'cafe', Q330284: 'food', Q1076486: 'experience'
};

async function wikidataNearby(dest, radiusKm, limit) {
  const values = Object.keys(WD_CLASSES).map(q => 'wd:' + q).join(' ');
  const sparql = `SELECT ?item ?itemLabel ?lat ?lon ?links ?cls ?article WHERE {
    SERVICE wikibase:around { ?item wdt:P625 ?loc . bd:serviceParam wikibase:center "Point(${dest.lon} ${dest.lat})"^^geo:wktLiteral . bd:serviceParam wikibase:radius "${radiusKm}" . }
    ?item wdt:P31 ?cls . VALUES ?cls { ${values} }
    ?item wikibase:sitelinks ?links . FILTER(?links >= 4)
    OPTIONAL { ?article schema:about ?item ; schema:isPartOf <https://en.wikipedia.org/> . }
    BIND(geof:latitude(?loc) AS ?lat) BIND(geof:longitude(?loc) AS ?lon)
    SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }
  } ORDER BY DESC(?links) LIMIT ${limit * 3}`;
  const d = await getJSON('https://query.wikidata.org/sparql?format=json&query=' + encodeURIComponent(sparql), { timeout: 8000, headers: { accept: 'application/sparql-results+json' } });
  const seen = new Set(), out = [];
  for (const b of d.results?.bindings || []) {
    const id = b.item.value.split('/').pop(), name = b.itemLabel?.value;
    if (!name || /^Q\d+$/.test(name) || seen.has(id) || seen.has(norm(name))) continue;
    seen.add(id); seen.add(norm(name));
    const article = b.article?.value ? decodeURIComponent(b.article.value.split('/wiki/')[1] || '').replace(/_/g, ' ') : null;
    out.push({ name, lat: Number(b.lat.value), lon: Number(b.lon.value), wikidata: id, wiki: article, popularity: Number(b.links.value), kind: WD_CLASSES[b.cls.value.split('/').pop()] || 'sight', osm: null });
  }
  return out.slice(0, limit);
}

// Notable places near a point from Wikipedia itself: articles with coordinates, ranked by how often people read them.
const WIKI_SKIP = /\b(sovereign state|historical state|former state|country in|organi[sz]ation|news outlet|media outlet|agency|institute|political party|broadcaster|radio station|newspaper|uprising|battle of|siege|riot|protests?|massacre|terrorist attack|disaster|flood|election|festival|history of|treaty|cadastral|administrative|district|neighbou?rhood|municipality|borough|street in|avenue|metro station|railway station|tram stop|bus station|university|faculty|school|hospital|embassy|ministry|company|hotel|bank|office building|residential|stadium|arena|constituency|village|town in|city in|capital of|airport|road|highway|motorway)\b/i;
const WIKI_KIND = [[/museum|gallery/i, 'museum'], [/church|cathedral|basilica|monastery|synagogue|mosque|temple|chapel|abbey/i, 'sight'], [/park|garden|forest|zoo/i, 'park'], [/castle|palace|fortress|tower|bridge|monument|memorial|gate|square|clock|ruins/i, 'sight'], [/viewpoint|lookout|hill/i, 'viewpoint'], [/market/i, 'food'], [/theatre|theater|opera|concert/i, 'experience'], [/beach/i, 'beach']];
async function wikiNearby(dest, radiusKm = 6, limit = 60) {
  // Wikipedia returns the nearest articles first, so search a 3×3 grid around the centre.
  const off = Math.min(1.6, radiusKm / 3) / 111;
  const lonOff = off / Math.max(0.2, Math.cos(dest.lat * Math.PI / 180));
  const centres = [];
  for (const a of [-1, 0, 1]) for (const b of [-1, 0, 1]) centres.push([dest.lat + a * off, dest.lon + b * lonOff]);
  const byId = new Map();
  const add = p => {
    const prev = byId.get(p.pageid) || {};
    byId.set(p.pageid, { ...prev, ...p, pageviews: { ...(prev.pageviews || {}), ...(p.pageviews || {}) }, coordinates: p.coordinates || prev.coordinates, thumbnail: p.thumbnail || prev.thumbnail, description: p.description || prev.description, pageprops: p.pageprops || prev.pageprops });
  };
  await Promise.all(centres.map(async ([la, lo]) => {
    const base = { action: 'query', format: 'json', formatversion: '2', generator: 'geosearch', ggscoord: `${la}|${lo}`, ggsradius: String(Math.round(Math.min(10000, radiusKm * 1000))), ggslimit: '80', prop: 'coordinates|pageimages|description|info|pageprops', coprop: 'type', colimit: 'max', pilimit: 'max', piprop: 'thumbnail', pithumbsize: '960', ppprop: 'wikibase_item', origin: '*' };
    let cont = {};
    for (let i = 0; i < 4; i++) {
      let d;
      try { d = await getJSON('https://en.wikipedia.org/w/api.php?' + new URLSearchParams({ ...base, ...cont }), { timeout: 8000 }); } catch { return; }
      (d.query?.pages || []).forEach(add);
      if (!d.continue) break;
      cont = d.continue;
    }
  }));
  const pages = [...byId.values()];
  const items = [];
  for (const p of pages) {
    const c = p.coordinates?.[0]; if (!c || km(dest.lat, dest.lon, c.lat, c.lon) > radiusKm * 1.2) continue;
    if (c.type && !/^(landmark|mountain|waterbody|forest|isle|glacier)$/.test(c.type)) continue;
    const desc = p.description || '';
    if (WIKI_SKIP.test(desc) || WIKI_SKIP.test(p.title) || /^List of|\(disambiguation\)/.test(p.title)) continue;
    // Well-known landmarks have long articles and a photo; rank by article length.
    const views = p.length || 0;
    if (!desc || !p.thumbnail || views < 6000) continue;
    const kind = (WIKI_KIND.find(([re]) => re.test(desc) || re.test(p.title)) || [, 'sight'])[1];
    const img = p.thumbnail?.source && !BAD_IMAGE.test(p.thumbnail.source) ? p.thumbnail.source : null;
    if (!img) continue;
    items.push({ name: p.title.replace(/\s*\(.*\)$/, ''), lat: c.lat, lon: c.lon, kind, wiki: p.title, wikidata: p.pageprops?.wikibase_item || null, image: img, summary: desc, popularity: 0, views });
  }
  items.sort((a, b) => b.views - a.views);
  return items.slice(0, limit);
}

/** Sights from the country's own Wikipedia around the centre, kept only when Wikidata says they are a
 *  sight, museum, park or similar, and ranked by how many Wikipedias cover them. */
async function localNearby(dest, lang, radiusKm = 6, limit = 40) {
  const d = await getJSON(`https://${lang}.wikipedia.org/w/api.php?` + new URLSearchParams({ action: 'query', format: 'json', formatversion: '2', generator: 'geosearch', ggscoord: `${dest.lat}|${dest.lon}`, ggsradius: String(Math.round(Math.min(10000, radiusKm * 1000))), ggslimit: '100', prop: 'coordinates|pageimages|pageprops', piprop: 'thumbnail', pithumbsize: '960', pilimit: 'max', colimit: 'max', ppprop: 'wikibase_item', origin: '*' }), { timeout: 7000 });
  const pages = (d.query?.pages || []).filter(p => p.coordinates?.[0] && p.pageprops?.wikibase_item);
  const ids = [...new Set(pages.map(p => p.pageprops.wikibase_item))];
  const ent = {};
  await Promise.all([0, 50].filter(i => i < ids.length).map(async i => {
    const w = await getJSON('https://www.wikidata.org/w/api.php?' + new URLSearchParams({ action: 'wbgetentities', format: 'json', ids: ids.slice(i, i + 50).join('|'), props: 'claims|labels|sitelinks', languages: 'en', origin: '*' }), { timeout: 7000 }).catch(() => ({}));
    Object.assign(ent, w.entities || {});
  }));
  const out = [];
  for (const p of pages) {
    const e = ent[p.pageprops.wikibase_item]; if (!e) continue;
    const cls = (e.claims?.P31 || []).map(c => c.mainsnak?.datavalue?.value?.id).find(id => WD_CLASSES[id]);
    if (!cls) continue;
    const links = Object.keys(e.sitelinks || {}).length, c = p.coordinates[0];
    if (links < 2) continue;
    const en = e.sitelinks?.enwiki?.title || null;
    out.push({ name: e.labels?.en?.value || p.title.replace(/\s*\(.*\)$/, ''), lat: c.lat, lon: c.lon, kind: WD_CLASSES[cls], wiki: en, wikidata: e.id, image: p.thumbnail?.source && !BAD_IMAGE.test(p.thumbnail.source) ? p.thumbnail.source : null, popularity: links, osm: null });
  }
  return out.sort((x, y) => y.popularity - x.popularity).slice(0, limit);
}

/** Names of Wikidata items in the reader's language (e.g. Bulgarian), for places that came from data. */
async function labels(ids, lang) {
  const out = new Map(), uniq = [...new Set(ids.filter(x => /^Q\d+$/.test(x || '')))];
  for (let i = 0; i < uniq.length; i += 50) {
    const w = await getJSON('https://www.wikidata.org/w/api.php?' + new URLSearchParams({ action: 'wbgetentities', format: 'json', ids: uniq.slice(i, i + 50).join('|'), props: 'labels', languages: lang, origin: '*' }), { timeout: 6000 }).catch(() => ({}));
    for (const [id, e] of Object.entries(w.entities || {})) { const l = e.labels?.[lang]?.value; if (l) out.set(id, l); }
  }
  return out;
}

async function discover(dest, opts = {}) {
  const { radiusKm = 6, limit = 60 } = opts;
  let items = [];
  const local = WIKI_LANG[String(dest.countryCode || '').toUpperCase()];
  const [en, loc] = await Promise.all([
    wikiNearby(dest, radiusKm, limit).catch(e => { console.error('[discover] wikipedia:', e.message); return []; }),
    local && local !== 'en' ? localNearby(dest, local, radiusKm).catch(e => { console.error('[discover] local wikipedia:', e.message); return []; }) : []
  ]);
  items = en;
  const seenWd = new Set(items.map(x => x.wikidata).filter(Boolean));
  loc.forEach(x => { if (!seenWd.has(x.wikidata) && !items.some(y => km(y.lat, y.lon, x.lat, x.lon) < 0.06)) items.push(x); });
  if (items.length < 8) {
    try { const more = await wikidataNearby(dest, radiusKm, limit); const seen = new Set(items.map(x => x.wikidata)); more.forEach(x => { if (!x.wikidata || !seen.has(x.wikidata)) items.push(x); }); } catch (e) { console.error('[discover] wikidata:', e.message); }
  }
  if (items.length < 5) {
    try { const more = await discoverOsm(dest, opts); const seen = new Set(items.map(x => x.wikidata)); more.forEach(x => { if (!seen.has(x.wikidata)) items.push(x); }); }
    catch (e) { console.error('[discover] overpass:', e.message); }
  }
  items = items.slice(0, limit);
  const wiki = await wikiBatch(items.map(x => x.wiki)).catch(() => new Map());
  items.forEach(x => { const w = x.wiki && wiki.get(x.wiki); if (w) { x.image = w.image; x.summary = w.description; x.wiki = w.title; } });
  if (!items.length) throw new Error('No mapped places found nearby');
  return items;
}

async function discoverOsm(dest, { interests = [], radiusKm = 6, limit = 60 } = {}) {
  const r = Math.round(radiusKm * 1000), at = `(around:${r},${dest.lat},${dest.lon})`;
  const food = interests.includes('food'), night = interests.includes('nightlife'), nature = interests.includes('nature');
  const q = `[out:json][timeout:9];(
    nwr["tourism"~"^(attraction|museum|gallery|viewpoint|zoo|aquarium)$"]["wikidata"]${at};
    nwr["historic"~"^(castle|monument|memorial|ruins|archaeological_site|fort|palace|city_gate|tower|monastery)$"]["wikidata"]${at};
    nwr["amenity"~"^(place_of_worship|theatre|marketplace)$"]["wikidata"]${at};
    nwr["leisure"~"^(park|garden${nature ? '|nature_reserve' : ''})$"]["wikidata"]${at};
    ${nature ? `nwr["natural"~"^(beach|peak|cliff|waterfall)$"]["wikidata"](around:${r * 3},${dest.lat},${dest.lon});` : ''}
    ${food ? `nwr["amenity"~"^(restaurant|cafe|food_court)$"]["wikidata"]${at};` : ''}
    ${night ? `nwr["amenity"~"^(bar|pub|nightclub)$"]["wikidata"]${at};` : ''}
  );out center tags 500;`;
  const d = await overpass(q, { timeout: 8000 });
  const seen = new Set(), items = [];
  for (const e of d.elements || []) {
    const t = e.tags || {}, name = t['name:en'] || t.name, lat = e.lat ?? e.center?.lat, lon = e.lon ?? e.center?.lon;
    if (!name || lat == null || !t.wikidata || seen.has(t.wikidata) || seen.has(norm(name))) continue;
    seen.add(t.wikidata); seen.add(norm(name));
    items.push({ name, lat, lon, wikidata: t.wikidata, kind: kindFromTags(t), osm: `${e.type}/${e.id}`, website: t.website || t['contact:website'] || null });
  }
  // Popularity = number of Wikipedia language editions (Wikidata sitelinks). A real, public signal.
  const ids = items.map(x => x.wikidata);
  const pop = new Map(), enTitle = new Map();
  await pool(Array.from({ length: Math.ceil(ids.length / 50) }, (_, i) => ids.slice(i * 50, i * 50 + 50)), 3, async chunk => {
    const w = await getJSON('https://www.wikidata.org/w/api.php?action=wbgetentities&format=json&props=sitelinks&ids=' + chunk.join('|'), { timeout: 9000 });
    for (const [id, ent] of Object.entries(w.entities || {})) {
      const links = ent.sitelinks || {};
      pop.set(id, Object.keys(links).filter(k => k.endsWith('wiki') && k !== 'commonswiki').length);
      if (links.enwiki) enTitle.set(id, links.enwiki.title);
    }
  });
  items.forEach(x => { x.popularity = pop.get(x.wikidata) || 0; x.wiki = enTitle.get(x.wikidata) || null; });
  return items.filter(x => x.popularity >= 2).sort((a, b) => b.popularity - a.popularity).slice(0, limit);
}

/* Cluster places into N geographic days (balanced k-means) and order each day by walking proximity. */
function clusterDays(places, nDays, perDay) {
  const pts = places.slice(0, nDays * perDay);
  if (!pts.length) return [];
  const k = Math.min(nDays, pts.length);
  let centers = [pts[0]];
  while (centers.length < k) {
    let best = null, bestD = -1;
    for (const p of pts) { const d = Math.min(...centers.map(c => km(p.lat, p.lon, c.lat, c.lon))); if (d > bestD) { bestD = d; best = p; } }
    centers.push(best);
  }
  centers = centers.map(c => ({ lat: c.lat, lon: c.lon }));
  let groups = [];
  for (let it = 0; it < 8; it++) {
    groups = centers.map(() => []);
    const cap = Math.ceil(pts.length / k);
    const order = pts.map(p => ({ p, d: centers.map(c => km(p.lat, p.lon, c.lat, c.lon)) }))
      .sort((a, b) => Math.min(...a.d) - Math.min(...b.d));
    for (const { p, d } of order) {
      const pref = d.map((v, i) => [v, i]).sort((a, b) => a[0] - b[0]);
      const slot = pref.find(([, i]) => groups[i].length < cap) || pref[0];
      groups[slot[1]].push(p);
    }
    centers = groups.map((g, i) => g.length ? { lat: g.reduce((s, p) => s + p.lat, 0) / g.length, lon: g.reduce((s, p) => s + p.lon, 0) / g.length } : centers[i]);
  }
  return groups.filter(g => g.length).map(orderByProximity);
}

function orderByProximity(stops) {
  if (stops.length < 3) return stops.slice();
  const rest = stops.slice();
  rest.sort((a, b) => (b.popularity || 0) - (a.popularity || 0));
  const out = [rest.shift()];
  while (rest.length) {
    const last = out[out.length - 1];
    let bi = 0, bd = Infinity;
    rest.forEach((p, i) => { const d = km(last.lat, last.lon, p.lat, p.lon); if (d < bd) { bd = d; bi = i; } });
    out.push(rest.splice(bi, 1)[0]);
  }
  return out;
}

/* ---------------- Photos ---------------- */
const GENERIC = new Set(['the', 'and', 'bar', 'cafe', 'caffe', 'café', 'restaurant', 'ristorante', 'restaurante', 'taberna', 'tavern', 'pub', 'museum', 'museo', 'park', 'parc', 'parque', 'church', 'chiesa', 'iglesia', 'igreja', 'eglise', 'kirche', 'market', 'mercado', 'mercato', 'marche', 'del', 'della', 'des', 'der', 'die', 'das', 'los', 'las', 'les', 'city', 'old', 'new', 'square', 'place', 'plaza', 'piazza', 'praca', 'street', 'via', 'rua', 'calle']);
function tokens(name) { return norm(name).split(' ').filter(t => t.length >= 4 && !GENERIC.has(t)); }

async function commons(params) {
  const p = new URLSearchParams({ action: 'query', format: 'json', formatversion: '2', prop: 'imageinfo|coordinates', iiprop: 'url|mime|size', iiurlwidth: '960', origin: '*', ...params });
  const d = await getJSON('https://commons.wikimedia.org/w/api.php?' + p, { timeout: 5000 });
  return (d.query?.pages || []).map(x => ({ title: x.title || '', info: x.imageinfo?.[0] || {}, c: x.coordinates?.[0] || null }))
    .filter(x => /image\/(jpeg|png|webp)/.test(x.info.mime || '') && x.info.thumburl && !BAD_IMAGE.test(x.title) && (x.info.width || 0) >= 400);
}

/** Best real photo for a place — see photos.js: every candidate from Wikidata, Wikipedia and Commons is scored
 *  and the most beautiful one wins. Falls back to a photo taken right next to a sight that names it.
 *  A photo that doesn't clearly belong to the place is dropped: the card then shows a map of the spot. */
const EATS = new Set(['food', 'cafe', 'nightlife']);
async function photoFor(s) {
  const P = require('./photos'), V = P.PHOTO_V;
  // Cafés, restaurants, bars and shops rarely have a photo of their own: their street photo is looked up
  // alongside the other sources instead of after them (it is slow), and used only if nothing better turns up.
  const street = () => require('./street').streetPhoto(Number(s.lat), Number(s.lon), { V }).catch(e => { console.error('[photo] street:', e.message); return null; });
  const streetP = P.isBusiness(s) ? street() : null;
  let p = null;
  try { p = await P.bestPhoto(s); } catch {}
  if (p) return p;
  if (s.image && P.trustedImage(s)) return { imgV: V };
  // No Wikimedia photo: one from the place's OpenStreetMap entry, its own website or its chain.
  try { const own = await require('./placephoto').ownPhoto(s, s._tags || {}); if (own) return own; } catch {}
  if (!P.isBusiness(s)) {
    try {
      const toks = [...new Set([s.wiki, s.name, String(s.q || '').split(',')[0]].filter(Boolean).flatMap(tokens))].filter(k => k.length >= 5);
      const near = toks.length ? await P.files({ generator: 'geosearch', ggsnamespace: '6', ggsradius: '120', ggscoord: `${s.lat}|${s.lon}`, ggslimit: '8' }) : [];
      // Only a photo whose title names the place, and never an unsafe one: the nearest random photo can show anything.
      const best = near.find(h => { const t = norm(h.title); return h.w >= 800 && h.w / h.h <= 2.3 && h.w / h.h >= 0.6 && !BAD_IMAGE.test(h.title) && !P.unsafe(h, 'nearby') && toks.some(k => t.includes(k)); });
      if (best) return { image: best.url, imageSource: 'nearby', imagePage: 'https://commons.wikimedia.org/wiki/' + encodeURIComponent(best.title.replace(/ /g, '_')), imageBy: [best.by, best.license].filter(Boolean).join(' · ').slice(0, 120) || null, imgV: V };
    } catch {}
  }
  // Still nothing: a street-level photo taken right in front of it (Mapillary, when switched on).
  const st = await (streetP || street());
  if (st) return st;
  // An earlier guess (text search or nearest photo) that no longer passes is removed.
  return { image: null, imageSource: null, imagePage: null, imageBy: null, imgV: V };
}

/** Finds or upgrades photos. Stops already checked with the current method are skipped. */
async function enrichImages(stops, { budgetMs = 7000, concurrency = 6 } = {}) {
  const V = require('./photos').PHOTO_V;
  const todo = stops.filter(s => s && s.imgV !== V && Number.isFinite(Number(s.lat)));
  if (!todo.length) return stops;
  // Their OpenStreetMap tags (photo links, website, chain), in one request, for the places without a Wikimedia photo.
  const t0 = Date.now();
  const tags = await Promise.race([require('./placephoto').osmTags(todo).catch(() => new Map()), new Promise(r => setTimeout(() => r(new Map()), Math.min(3000, budgetMs / 3)))]);
  todo.forEach(s => { Object.defineProperty(s, '_tags', { value: tags.get(s.osm) || {}, enumerable: false, configurable: true }); });
  const work = pool(todo, concurrency, async s => { const p = await photoFor(s); if (p) Object.assign(s, p); });
  await Promise.race([work, new Promise(r => setTimeout(r, Math.max(1000, budgetMs - (Date.now() - t0))))]);
  return stops;
}

module.exports = { nominatimFind, labels, overpass, CAPITALS, wikiNearby, enrichImages, photoFor, norm, km, num, geocode, citySuggest, weather, wikiBatch, photon, verifyStops, discover, clusterDays, orderByProximity, addDays, nameMatch };
