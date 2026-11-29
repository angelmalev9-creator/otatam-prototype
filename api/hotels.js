// Places to stay shown inside OTATAM, filtered by the traveller's own nightly budget.
// Providers: Google Hotels via SerpApi (live prices, photos, ratings, location), then Amadeus.
// Without either, the response says so and carries Booking.com / Airbnb / Google Hotels links with the
// dates, guests and the nightly budget already filled in. Prices always come from a provider response.
const BASE = (process.env.AMADEUS_BASE_URL || 'https://test.api.amadeus.com').replace(/\/$/, '');
const CACHE = new Map();
const TTL = 20 * 60 * 1000;
const isDate = v => /^\d{4}-\d{2}-\d{2}$/.test(String(v || ''));
function km(lat1, lon1, lat2, lon2) { const R = 6371, to = x => x * Math.PI / 180, dLat = to(lat2 - lat1), dLon = to(lon2 - lon1), q = Math.sin(dLat / 2) ** 2 + Math.cos(to(lat1)) * Math.cos(to(lat2)) * Math.sin(dLon / 2) ** 2; return 2 * R * Math.asin(Math.sqrt(q)); }
const nightsOf = b => Math.max(1, Math.round((Date.parse(b.returnDate) - Date.parse(b.departureDate)) / 86400000) || 1);

async function serpHotels(b) {
  const key = process.env.SERPAPI_KEY; if (!key) return null;
  const adults = Math.max(1, Math.min(9, Number(b.adults) || 1));
  const q = new URLSearchParams({ engine: 'google_hotels', q: `${b.to || ''} hotels`, check_in_date: b.departureDate, check_out_date: b.returnDate, adults: String(adults), currency: 'EUR', hl: 'en', gl: 'bg', api_key: key });
  if (b.maxNight > 0) q.set('max_price', String(Math.round(b.maxNight)));
  if (b.sort === 'price') q.set('sort_by', '3');
  if (b.sort === 'rating') q.set('sort_by', '8');
  const r = await fetch('https://serpapi.com/search.json?' + q), d = await r.json();
  if (!r.ok || d.error) {
    if (/hasn't returned any results/i.test(d.error || '')) return { configured: true, live: true, provider: 'Google Hotels', via: 'SerpApi', results: [] };
    throw new Error(d.error || 'Google Hotels search failed');
  }
  const nights = nightsOf(b);
  const results = (d.properties || []).slice(0, 20).map((x, i) => {
    const night = x.rate_per_night?.extracted_lowest ?? null, total = x.total_rate?.extracted_lowest ?? (night != null ? night * nights : null);
    const g = x.gps_coordinates || {};
    return {
      id: x.property_token || `h${i}`, name: x.name || 'Stay', type: x.type || '',
      stars: Number(x.extracted_hotel_class) || null, rating: x.overall_rating ?? null, reviews: x.reviews ?? null, locationRating: x.location_rating ?? null,
      night: night != null ? Number(night) : null, total: total != null ? Number(total) : null, currency: 'EUR',
      image: x.images?.[0]?.thumbnail || x.images?.[0]?.original_image || '',
      lat: Number.isFinite(Number(g.latitude)) ? Number(g.latitude) : null, lon: Number.isFinite(Number(g.longitude)) ? Number(g.longitude) : null,
      amenities: (x.amenities || []).slice(0, 4), sources: [...new Set((x.prices || []).map(p => p.source).filter(Boolean))].slice(0, 3),
      link: x.link || `https://www.google.com/travel/search?q=${encodeURIComponent((x.name || '') + ' ' + (b.to || ''))}`
    };
  }).filter(x => Number.isFinite(x.total) && x.total > 0);
  return { configured: true, live: true, provider: 'Google Hotels', via: 'SerpApi', results };
}

async function token() { const id = process.env.AMADEUS_CLIENT_ID, secret = process.env.AMADEUS_CLIENT_SECRET; if (!id || !secret) return null; const body = new URLSearchParams({ grant_type: 'client_credentials', client_id: id, client_secret: secret }); const r = await fetch(BASE + '/v1/security/oauth2/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body }); if (!r.ok) throw new Error('Amadeus authentication failed'); return (await r.json()).access_token; }
async function amadeusHotels(b) {
  const t = await token(); if (!t) return null;
  const c = b.center && Number.isFinite(Number(b.center.lat)) ? b.center : b.destination || {};
  if (!Number.isFinite(Number(c.lat))) return { configured: true, live: true, provider: 'Amadeus', via: 'Amadeus', results: [] };
  const adults = Math.max(1, Math.min(9, Number(b.adults) || 1));
  const lq = new URLSearchParams({ latitude: String(c.lat), longitude: String(c.lon), radius: '5', radiusUnit: 'KM', hotelSource: 'ALL' });
  const lr = await fetch(BASE + '/v1/reference-data/locations/hotels/by-geocode?' + lq, { headers: { authorization: 'Bearer ' + t } }), ld = await lr.json();
  if (!lr.ok) throw new Error(ld.errors?.[0]?.detail || 'Hotel list failed');
  const list = (ld.data || []).slice(0, 20), ids = list.map(x => x.hotelId).filter(Boolean);
  if (!ids.length) return { configured: true, live: true, provider: 'Amadeus', via: 'Amadeus', results: [] };
  const q = new URLSearchParams({ hotelIds: ids.join(','), adults: String(adults), checkInDate: b.departureDate, checkOutDate: b.returnDate, roomQuantity: '1', currency: 'EUR', bestRateOnly: 'true' });
  if (b.maxNight > 0) q.set('priceRange', `0-${Math.round(b.maxNight * nightsOf(b))}`);
  const r = await fetch(BASE + '/v3/shopping/hotel-offers?' + q, { headers: { authorization: 'Bearer ' + t } }), d = await r.json();
  if (!r.ok) throw new Error(d.errors?.[0]?.detail || 'Hotel search failed');
  const nights = nightsOf(b);
  const results = (d.data || []).map((x, i) => {
    const o = x.offers?.[0] || {}, total = Number(o.price?.total);
    return { id: x.hotel?.hotelId || `m${i}`, name: x.hotel?.name || 'Hotel', type: 'hotel', stars: null, rating: null, reviews: null, night: Number.isFinite(total) ? Math.round(total / nights * 100) / 100 : null, total, currency: o.price?.currency || 'EUR', image: '', lat: Number(x.hotel?.latitude) || null, lon: Number(x.hotel?.longitude) || null, amenities: [], sources: ['Amadeus'], link: `https://www.google.com/travel/search?q=${encodeURIComponent((x.hotel?.name || '') + ' ' + (b.to || ''))}` };
  }).filter(x => Number.isFinite(x.total) && x.total > 0);
  return { configured: true, live: true, provider: 'Amadeus', via: 'Amadeus', results };
}

function deepLinks(b) {
  const city = String(b.to || '').trim(), adults = Math.max(1, Math.min(16, Number(b.adults) || 2)), ci = b.departureDate || '', co = b.returnDate || '', max = Math.round(Number(b.maxNight) || 0);
  const booking = new URLSearchParams({ ss: city, group_adults: String(adults), no_rooms: '1', group_children: '0', selected_currency: 'EUR' });
  if (ci) booking.set('checkin', ci); if (co) booking.set('checkout', co);
  if (max > 0) booking.set('nflt', `price=EUR-min-${max}-1`);
  if (process.env.BOOKING_AID) booking.set('aid', process.env.BOOKING_AID);
  const air = new URLSearchParams({ adults: String(adults), currency: 'EUR' });
  if (ci) air.set('checkin', ci); if (co) air.set('checkout', co);
  if (max > 0) air.set('price_max', String(max));
  const g = new URLSearchParams({ q: `hotels in ${city}` });
  return [
    { provider: 'Booking.com', url: 'https://www.booking.com/searchresults.html?' + booking },
    { provider: 'Airbnb', url: `https://www.airbnb.com/s/${encodeURIComponent(city)}/homes?` + air },
    { provider: 'Google Hotels', url: 'https://www.google.com/travel/hotels?' + g }
  ];
}

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' });
  const b = req.body || {};
  if (!isDate(b.departureDate) || !isDate(b.returnDate)) return res.status(400).json({ error: 'Pick the trip dates first.' });
  b.maxNight = Math.max(0, Number(b.maxNight) || 0);
  const key = JSON.stringify([b.to, b.departureDate, b.returnDate, b.adults, b.maxNight, b.sort]).toLowerCase();
  const c = b.center && Number.isFinite(Number(b.center.lat)) ? { lat: Number(b.center.lat), lon: Number(b.center.lon) } : null;
  const withDistance = data => !c ? data : { ...data, results: (data.results || []).map(x => ({ ...x, km: x.lat != null ? Math.round(km(c.lat, c.lon, x.lat, x.lon) * 10) / 10 : null })) };
  const hit = CACHE.get(key);
  if (hit && Date.now() - hit.at < TTL) return res.status(200).json(withDistance({ ...hit.data, checkedAt: new Date(hit.at).toISOString(), cached: true }));
  const errors = [];
  for (const run of [serpHotels, amadeusHotels]) {
    try {
      const data = await run(b);
      if (!data) continue;
      const at = Date.now();
      if (CACHE.size > 200) CACHE.clear();
      CACHE.set(key, { at, data });
      return res.status(200).json(withDistance({ ...data, nights: nightsOf(b), checkedAt: new Date(at).toISOString() }));
    } catch (e) { errors.push(e.message); }
  }
  if (errors.length) return res.status(502).json({ configured: true, error: errors[0], links: deepLinks(b) });
  return res.status(200).json({ configured: false, nights: nightsOf(b), links: deepLinks(b) });
};
