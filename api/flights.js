// Flight search shown inside OTATAM.
// Providers, in order: Google Flights via SerpApi (live prices + price history), Aviasales via Travelpayouts
// (prices travellers found in the last 48 hours + a cheapest-day calendar), Amadeus. Without any of them the
// response says so and carries a Google Flights link with the exact route, dates and travellers.
// Prices are never estimated or made up: every number comes from a provider response.
const BASE = (process.env.AMADEUS_BASE_URL || 'https://test.api.amadeus.com').replace(/\/$/, '');
const CACHE = new Map();
const TTL = 20 * 60 * 1000;

let airportDataPromise = null;
const norm = (v = '') => String(v).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
function km(lat1, lon1, lat2, lon2) { const R = 6371, to = x => x * Math.PI / 180, dLat = to(lat2 - lat1), dLon = to(lon2 - lon1), q = Math.sin(dLat / 2) ** 2 + Math.cos(to(lat1)) * Math.cos(to(lat2)) * Math.sin(dLon / 2) ** 2; return 2 * R * Math.asin(Math.sqrt(q)); }
async function airportData() { if (!airportDataPromise) airportDataPromise = fetch('https://api.travelpayouts.com/data/en/airports.json').then(r => { if (!r.ok) throw new Error('Airport dataset failed'); return r.json(); }).catch(e => { airportDataPromise = null; throw e; }); return airportDataPromise; }
async function nearestAirport(lat, lon, countryCode) {
  const all = await airportData();
  const good = all.filter(x => x.flightable === true && x.iata_type === 'airport' && x.code && x.coordinates && Number.isFinite(Number(x.coordinates.lat)) && Number.isFinite(Number(x.coordinates.lon)));
  const ranked = good.map(x => ({ ...x, _km: km(Number(lat), Number(lon), Number(x.coordinates.lat), Number(x.coordinates.lon)) })).sort((a, b) => a._km - b._km);
  const same = countryCode ? ranked.find(x => x.country_code === String(countryCode).toUpperCase() && x._km <= 350) : null;
  return same || ranked[0] || null;
}
async function iata(name, hint = {}) {
  const q = new URLSearchParams({ term: name || '', locale: 'en' });
  q.append('types[]', 'city'); q.append('types[]', 'airport');
  const r = await fetch('https://autocomplete.travelpayouts.com/places2?' + q);
  if (!r.ok) throw new Error('Airport lookup failed');
  const a = await r.json(), wanted = norm(name);
  const exact = a.find(v => v.code && (norm(v.name) === wanted || norm(v.city_name) === wanted || norm(v.name_translations?.en) === wanted));
  if (exact) return { code: exact.code || exact.city_code, name: exact.name || exact.city_name || name, city: exact.city_name || exact.name || name, country: exact.country_code || '', distanceKm: 0 };
  if (Number.isFinite(Number(hint.lat)) && Number.isFinite(Number(hint.lon))) {
    const near = await nearestAirport(Number(hint.lat), Number(hint.lon), hint.countryCode);
    if (near) return { code: near.code, name: near.name || near.code, city: near.city_code || near.code, country: near.country_code || '', distanceKm: Math.round(near._km) };
  }
  const best = a.find(v => v.code) || a.find(v => v.city_code);
  const code = best?.code || best?.city_code;
  if (!code) throw new Error('Airport code not found for ' + name);
  return { code, name: best?.name || name, city: best?.city_name || name, country: best?.country_code || '', distanceKm: null };
}
const mins = v => { const n = Number(v) || 0, h = Math.floor(n / 60), m = n % 60; return [h ? `${h}h` : null, m ? `${m}m` : null].filter(Boolean).join(' ') || '—'; };
const isDate = v => /^\d{4}-\d{2}-\d{2}$/.test(String(v || ''));

/* Google Flights deep link (protobuf "tfs" parameter) with route, dates and travellers filled in. */
function vInt(n) { const a = []; n = Math.max(0, Number(n) || 0); do { let b = n & 127; n = Math.floor(n / 128); if (n) b |= 128; a.push(b); } while (n); return a; }
const pVar = (field, value) => [...vInt(field * 8), ...vInt(value)];
const pBytes = (field, bytes) => [...vInt(field * 8 + 2), ...vInt(bytes.length), ...bytes];
const pText = (field, text) => pBytes(field, [...Buffer.from(String(text), 'utf8')]);
const airportPb = code => pText(2, String(code).toUpperCase());
const legPb = (date, from, to) => [...pText(2, date), ...pBytes(13, airportPb(from)), ...pBytes(14, airportPb(to))];
function googleFlightsUrl(origin, destination, b) {
  const adults = Math.max(1, Math.min(9, Number(b.adults) || 1)), parts = [];
  parts.push(...pBytes(3, legPb(b.departureDate, origin, destination)));
  if (b.returnDate) parts.push(...pBytes(3, legPb(b.returnDate, destination, origin)));
  for (let n = 0; n < adults; n++) parts.push(...pVar(8, 1));
  parts.push(...pVar(9, 1));
  parts.push(...pVar(19, b.returnDate ? 1 : 2));
  const tfs = Buffer.from(parts).toString('base64');
  return 'https://www.google.com/travel/flights/search?' + new URLSearchParams({ tfs, tfu: 'EgQIABABIgA', hl: b.lang === 'bg' ? 'bg' : 'en', curr: 'EUR' });
}

/* ---------------- Google Flights via SerpApi (live) ---------------- */
async function serpFlights(b, origin, destination) {
  const key = process.env.SERPAPI_KEY; if (!key) return null;
  const adults = Math.max(1, Math.min(9, Number(b.adults) || 1));
  const q = new URLSearchParams({ engine: 'google_flights', departure_id: origin, arrival_id: destination, outbound_date: b.departureDate, currency: 'EUR', hl: 'en', gl: 'bg', adults: String(adults), type: b.returnDate ? '1' : '2', api_key: key });
  if (b.returnDate) q.set('return_date', b.returnDate);
  if (b.direct) q.set('stops', '1');
  const r = await fetch('https://serpapi.com/search.json?' + q), d = await r.json();
  if (!r.ok || d.error) throw new Error(d.error || 'Google Flights search failed');
  const bookUrl = d.search_metadata?.google_flights_url || googleFlightsUrl(origin, destination, b);
  const raw = [...(d.best_flights || []).map(x => ({ ...x, _best: true })), ...(d.other_flights || [])];
  const results = raw.slice(0, 16).map((o, i) => {
    const fs = o.flights || [], first = fs[0] || {}, last = fs[fs.length - 1] || {};
    const airlines = [...new Set(fs.map(x => x.airline).filter(Boolean))];
    return {
      id: `g${i}`, carrier: airlines.join(' + ') || 'Flight', logo: o.airline_logo || first.airline_logo || '',
      from: first.departure_airport?.id || origin, to: last.arrival_airport?.id || destination,
      departure: first.departure_airport?.time || '', arrival: last.arrival_airport?.time || '',
      durationMin: Number(o.total_duration) || null, duration: mins(o.total_duration),
      stops: Math.max(0, fs.length - 1), via: (o.layovers || []).map(l => l.id || l.name).filter(Boolean),
      flightNumbers: fs.map(x => x.flight_number).filter(Boolean),
      price: Number(o.price), pricePer: 'total', currency: 'EUR', best: !!o._best, link: bookUrl
    };
  }).filter(x => Number.isFinite(x.price) && x.price > 0);
  const pi = d.price_insights || null;
  const insights = pi ? {
    lowest: Number(pi.lowest_price) || null, level: pi.price_level || null,
    typical: Array.isArray(pi.typical_price_range) ? pi.typical_price_range.map(Number) : null,
    history: Array.isArray(pi.price_history) ? pi.price_history.slice(-60).map(([ts, p]) => [Number(ts) * 1000, Number(p)]) : []
  } : null;
  return { configured: true, live: true, provider: 'Google Flights', via: 'SerpApi', results, insights, calendar: null, bookUrl };
}

/* ---------------- Aviasales via Travelpayouts (prices seen in the last 48 hours) ---------------- */
async function tp(path, params) {
  const q = new URLSearchParams({ currency: 'eur', ...params });
  const r = await fetch(`https://api.travelpayouts.com${path}?` + q, { headers: { 'X-Access-Token': process.env.TRAVELPAYOUTS_TOKEN, 'Accept-Encoding': 'gzip, deflate' } });
  const d = await r.json().catch(() => ({}));
  if (!r.ok || d.success === false) throw new Error(d.error || 'Aviasales search failed');
  return d.data;
}
function aviaLink(link) {
  if (!link) return '';
  const u = new URL(link.startsWith('http') ? link : 'https://www.aviasales.com' + (link.startsWith('/') ? '' : '/') + link);
  if (process.env.TRAVELPAYOUTS_MARKER) u.searchParams.set('marker', process.env.TRAVELPAYOUTS_MARKER);
  return u.toString();
}
async function travelpayoutsFlights(b, origin, destination, originPlace) {
  if (!process.env.TRAVELPAYOUTS_TOKEN) return null;
  const markets = [...new Set([String(originPlace?.country || '').toLowerCase(), 'us'].filter(m => /^[a-z]{2}$/.test(m)))];
  const base = { origin, destination, departure_at: b.departureDate, sorting: 'price', limit: '30', one_way: b.returnDate ? 'false' : 'true', direct: b.direct ? 'true' : 'false' };
  if (b.returnDate) base.return_at = b.returnDate;
  let rows = [], market = markets[0];
  for (const m of markets) { rows = await tp('/aviasales/v3/prices_for_dates', { ...base, market: m }).catch(() => []); if (Array.isArray(rows) && rows.length) { market = m; break; } }
  const month = String(b.departureDate).slice(0, 7);
  const cal = await tp('/aviasales/v3/grouped_prices', { origin, destination, departure_at: month, group_by: 'departure_at', direct: b.direct ? 'true' : 'false', market }).catch(() => null);
  const results = (Array.isArray(rows) ? rows : []).map((x, i) => ({
    id: `a${i}`, carrier: x.airline || 'Flight', logo: x.airline ? `https://pics.avs.io/120/40/${encodeURIComponent(x.airline)}.png` : '',
    from: x.origin_airport || origin, to: x.destination_airport || destination,
    departure: String(x.departure_at || '').replace('T', ' ').slice(0, 16), arrival: '',
    returnDeparture: String(x.return_at || '').replace('T', ' ').slice(0, 16),
    durationMin: Number(x.duration_to || x.duration) || null, duration: mins(x.duration_to || x.duration),
    stops: Number(x.transfers) || 0, returnStops: x.return_transfers != null ? Number(x.return_transfers) : null, via: [],
    flightNumbers: x.flight_number ? [`${x.airline || ''} ${x.flight_number}`.trim()] : [],
    price: Number(x.price), pricePer: 'person', currency: 'EUR', link: aviaLink(x.link)
  })).filter(x => Number.isFinite(x.price) && x.price > 0);
  const calendar = cal && typeof cal === 'object' ? Object.entries(cal).map(([date, v]) => ({ date: String(date).slice(0, 10), price: Number(v?.price), stops: Number(v?.transfers) || 0, airline: v?.airline || '', link: aviaLink(v?.link) })).filter(x => isDate(x.date) && Number.isFinite(x.price)).sort((a, z) => a.date.localeCompare(z.date)) : null;
  return { configured: true, live: false, provider: 'Aviasales', via: 'Travelpayouts', note: 'cached48h', results, insights: null, calendar, bookUrl: results[0]?.link || googleFlightsUrl(origin, destination, b) };
}

/* ---------------- Amadeus ---------------- */
async function token() { const id = process.env.AMADEUS_CLIENT_ID, secret = process.env.AMADEUS_CLIENT_SECRET; if (!id || !secret) return null; const body = new URLSearchParams({ grant_type: 'client_credentials', client_id: id, client_secret: secret }); const r = await fetch(BASE + '/v1/security/oauth2/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body }); if (!r.ok) throw new Error('Amadeus authentication failed'); return (await r.json()).access_token; }
function duration(x = '') { const h = (x.match(/(\d+)H/) || [])[1], m = (x.match(/(\d+)M/) || [])[1]; return { text: [h ? `${h}h` : null, m ? `${m}m` : null].filter(Boolean).join(' '), min: (Number(h) || 0) * 60 + (Number(m) || 0) }; }
async function amadeusFlights(b, origin, destination) {
  const t = await token(); if (!t) return null;
  const adults = Math.max(1, Math.min(9, Number(b.adults) || 1));
  const q = new URLSearchParams({ originLocationCode: origin, destinationLocationCode: destination, departureDate: b.departureDate, adults: String(adults), currencyCode: 'EUR', max: '12' });
  if (b.returnDate) q.set('returnDate', b.returnDate);
  if (b.direct) q.set('nonStop', 'true');
  const r = await fetch(BASE + '/v2/shopping/flight-offers?' + q, { headers: { authorization: 'Bearer ' + t } }), d = await r.json();
  if (!r.ok) throw new Error(d.errors?.[0]?.detail || 'Flight search failed');
  const carriers = d.dictionaries?.carriers || {}, bookUrl = googleFlightsUrl(origin, destination, b);
  const results = (d.data || []).map((o, i) => {
    const it = o.itineraries?.[0], segs = it?.segments || [], first = segs[0], last = segs[segs.length - 1], code = o.validatingAirlineCodes?.[0] || first?.carrierCode || '', du = duration(it?.duration);
    return { id: `m${i}`, carrier: carriers[code] || code, logo: code ? `https://pics.avs.io/120/40/${code}.png` : '', from: first?.departure?.iataCode || origin, to: last?.arrival?.iataCode || destination, departure: first?.departure?.at?.replace('T', ' ').slice(0, 16) || '', arrival: last?.arrival?.at?.replace('T', ' ').slice(0, 16) || '', durationMin: du.min || null, duration: du.text || '—', stops: Math.max(0, segs.length - 1), via: segs.slice(0, -1).map(s => s.arrival?.iataCode).filter(Boolean), flightNumbers: segs.map(s => `${s.carrierCode} ${s.number}`), price: Number(o.price?.grandTotal || o.price?.total), pricePer: 'total', currency: o.price?.currency || 'EUR', link: bookUrl };
  }).filter(x => Number.isFinite(x.price) && x.price > 0);
  return { configured: true, live: true, provider: 'Amadeus', via: 'Amadeus', results, insights: null, calendar: null, bookUrl };
}

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' });
  const b = req.body || {};
  if (!isDate(b.departureDate)) return res.status(400).json({ error: 'Pick the trip dates first.' });
  if (b.returnDate && !isDate(b.returnDate)) b.returnDate = '';
  const key = JSON.stringify([b.from, b.to, b.departureDate, b.returnDate, b.adults, !!b.direct]).toLowerCase();
  const hit = CACHE.get(key);
  if (hit && Date.now() - hit.at < TTL) return res.status(200).json({ ...hit.data, checkedAt: new Date(hit.at).toISOString(), cached: true });
  let originPlace, destinationPlace;
  try {
    [originPlace, destinationPlace] = await Promise.all([iata(b.from || 'Sofia'), iata(b.to || '', b.destination || {})]);
  } catch { return res.status(200).json({ configured: false, error: 'AIRPORT' }); }
  const origin = originPlace.code, destination = destinationPlace.code;
  const meta = { origin, destination, originPlace, destinationPlace };
  if (origin === destination) return res.status(200).json({ ...meta, configured: false, error: 'SAME' });
  const errors = [];
  for (const run of [serpFlights, travelpayoutsFlights, amadeusFlights]) {
    try {
      const data = await run(b, origin, destination, originPlace);
      if (!data) continue;
      const out = { ...meta, ...data };
      const at = Date.now();
      if (CACHE.size > 200) CACHE.clear();
      CACHE.set(key, { at, data: out });
      return res.status(200).json({ ...out, checkedAt: new Date(at).toISOString() });
    } catch (e) { errors.push(e.message); }
  }
  const fallbackUrl = googleFlightsUrl(origin, destination, b);
  if (errors.length) return res.status(502).json({ ...meta, configured: true, error: errors[0], fallbackUrl });
  return res.status(200).json({ ...meta, configured: false, fallbackUrl });
};
