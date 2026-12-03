// Lookups: city autocomplete, place search near a destination, weather for trip dates.
const { send, fail, q, memoryLimit, ipKey, getJSON } = require('./_lib/http');
const geo = require('./_lib/geo');

const KIND_FROM_OSM = (k, v) => {
  if (k === 'tourism' && (v === 'museum' || v === 'gallery')) return 'museum';
  if (k === 'tourism' && v === 'viewpoint') return 'viewpoint';
  if (k === 'amenity' && ['restaurant', 'fast_food', 'food_court', 'marketplace'].includes(v)) return 'food';
  if (k === 'amenity' && v === 'cafe') return 'cafe';
  if (k === 'amenity' && ['bar', 'pub', 'nightclub', 'biergarten'].includes(v)) return 'nightlife';
  if (k === 'leisure' && ['park', 'garden', 'nature_reserve'].includes(v)) return 'park';
  if (k === 'natural' && v === 'beach') return 'beach';
  if (k === 'natural') return 'nature';
  if (k === 'shop') return 'shopping';
  return 'sight';
};

module.exports = async function handler(req, res) {
  if (req.method === 'POST' && q(req, 'type') === 'photos') {
    // Backfill photos for stops saved before photo search existed, and re-check photos chosen by an older method.
    if (!memoryLimit(ipKey(req) + ':photos', 30, 60000)) return fail(res, 429, 'RATE', 'Too many requests');
    const b = req.body && typeof req.body === 'object' ? req.body : {};
    const items = (Array.isArray(b.items) ? b.items : []).slice(0, 24)
      .map(x => ({ id: String(x.id || ''), name: String(x.name || '').slice(0, 120), lat: geo.num(x.lat), lon: geo.num(x.lon), wikidata: /^Q\d+$/.test(x.wikidata || '') ? x.wikidata : null, wiki: x.wiki ? String(x.wiki).slice(0, 160) : null, q: x.q ? String(x.q).slice(0, 160) : null, kind: String(x.kind || '').slice(0, 20), role: String(x.role || '').slice(0, 20), imageSource: ['lead', 'p18', 'cat', 'search', 'nearby', 'osm', 'site', 'brand'].includes(x.imageSource) ? x.imageSource : null, image: /^https:\/\/(upload|thumb)\.wikimedia\.org\//.test(x.image || '') ? String(x.image).slice(0, 400) : null, osm: /^(node|way|relation)\/\d{1,12}$/.test(x.osm || '') ? x.osm : null, website: typeof x.website === 'string' && /^https?:\/\//i.test(x.website) ? x.website.slice(0, 300) : null, needNear: !!x.needNear }))
      .filter(x => x.id && x.name && x.lat != null && x.lon != null);
    // Trip covers (city photos) get the same safety check: true = fine, false = remove, null = try later.
    const covers = [...new Set((Array.isArray(b.covers) ? b.covers : []).filter(u => typeof u === 'string' && /^https:\/\//.test(u)).map(u => u.slice(0, 500)))].slice(0, 24);
    const P = require('./_lib/photos'), V = P.PHOTO_V;
    const [, coverSt] = await Promise.all([
      items.length ? geo.enrichImages(items, { budgetMs: 12000 }) : null,
      covers.length ? P.urlStatus(covers, 'p18').catch(() => covers.map(() => null)) : []
    ]);
    // Still no photo of the place itself (or one another stop already shows): nearby Wikipedia places with
    // photos, nearest first, so the app can give every stop a different one (shown with name and distance).
    const near = {}, NP = require('./_lib/placephoto');
    const lacking = items.filter(x => x.needNear || (x.imgV === V && !x.image)).slice(0, 24);
    await Promise.race([
      Promise.all(lacking.map(x => NP.nearPhoto(x).then(n => { near[x.id] = n; }).catch(() => {}))),
      new Promise(r => setTimeout(r, 6000))
    ]);
    const photos = {}, coverOk = {};
    items.forEach(x => {
      if (x.imgV === V) photos[x.id] = { image: x.image || null, imageSource: x.imageSource || null, imagePage: x.imagePage || null, imageBy: x.imageBy || null, imgV: V };
      if (x.id in near) (photos[x.id] = photos[x.id] || {}).near = near[x.id] || false;
    });
    covers.forEach((u, i) => { coverOk[u] = coverSt[i]; });
    return send(res, 200, { photos, coverOk, v: V });
  }
  if (req.method !== 'GET') return fail(res, 405, 'METHOD', 'GET only');
  if (!memoryLimit(ipKey(req) + ':search', 120, 60000)) return fail(res, 429, 'RATE', 'Too many requests');
  const type = q(req, 'type');
  try {
    if (type === 'route') {
      // Street route through a day's stops, for browsers that can't reach the FOSSGIS router directly.
      // Same request the browser would make; the CDN keeps the answer, so each day is asked for once.
      const c = String(q(req, 'c') || '');
      const P = '-?\\d{1,3}(?:\\.\\d{1,7})?,-?\\d{1,2}(?:\\.\\d{1,7})?';
      if (!new RegExp(`^${P}(?:;${P}){1,24}$`).test(c)) return fail(res, 400, 'BAD_INPUT', 'Bad coordinates');
      if (!memoryLimit('route:all', 40, 60000)) return fail(res, 429, 'RATE', 'Too many requests');
      let d;
      try {
        d = await getJSON('https://routing.openstreetmap.de/routed-foot/route/v1/driving/' + c + '?overview=full&geometries=geojson&alternatives=false', { timeout: 12000, retries: 1 });
      } catch (e) {
        // The router answers 400 when there is no route (an island, a stop off the network): remember that too.
        if (/ 400$/.test(e.message)) return send(res, 200, { code: 'NoRoute' }, { 'cache-control': 'public, max-age=3600, s-maxage=604800' });
        return fail(res, 502, 'PROVIDER', 'Router unavailable');
      }
      const r = d && d.code === 'Ok' && Array.isArray(d.routes) && d.routes[0];
      if (!r || !r.geometry || !Array.isArray(d.waypoints)) return send(res, 200, { code: (d && d.code) || 'NoRoute' }, { 'cache-control': 'public, max-age=3600, s-maxage=86400' });
      return send(res, 200, { code: 'Ok', routes: [{ geometry: r.geometry }], waypoints: d.waypoints.map(w => ({ location: w.location })) }, { 'cache-control': 'public, max-age=86400, s-maxage=2592000, stale-while-revalidate=2592000' });
    }
    if (type === 'destphoto') {
      let name = String(q(req, 'name') || '').trim().slice(0, 80), country = String(q(req, 'country') || '').slice(0, 60);
      let lat = geo.num(q(req, 'lat')), lon = geo.num(q(req, 'lon'));
      if (name.length < 2) return send(res, 200, { photo: null });
      if (lat == null || lon == null) {
        // Without a position, photos of a same-named town elsewhere could slip in, so locate the city first.
        const top = (await geo.citySuggest(name, /[a-z]/i.test(name) ? 'en' : 'bg').catch(() => []))[0];
        if (!top) return send(res, 200, { photo: null });
        lat = top.lat; lon = top.lon;
        if (!country && /[a-z]/i.test(top.country || '')) country = top.country;
      }
      if (!/[a-z]/i.test(name)) {
        // Commons is searched in English: "Прага" → "Prague" through the Wikipedia article's English link.
        let en = null;
        for (const wl of ['bg', 'ru', 'uk']) {
          try {
            const d = await getJSON(`https://${wl}.wikipedia.org/w/api.php?` + new URLSearchParams({ action: 'query', format: 'json', formatversion: '2', redirects: '1', prop: 'langlinks|coordinates', lllang: 'en', titles: name, origin: '*' }), { timeout: 4000 });
            const pg = d.query?.pages?.[0], c = pg?.coordinates?.[0];
            const link = pg?.langlinks?.[0]?.title;
            if (link && (lat == null || !c || geo.km(lat, lon, c.lat, c.lon) < 60)) { en = link.replace(/\s*\(.*\)$/, '').replace(/,.*$/, ''); break; }
          } catch {}
        }
        if (!en) return send(res, 200, { photo: null });
        name = en; country = /[a-z]/i.test(country) ? country : '';
      }
      const photo = await require('./_lib/photos').destPhoto({ name, country, lat, lon, wikidata: /^Q\d+$/.test(q(req, 'wikidata') || '') ? q(req, 'wikidata') : null }).catch(() => null);
      return send(res, 200, { photo }, { 'cache-control': 's-maxage=604800, stale-while-revalidate=2592000' });
    }
    if (type === 'city') {
      const term = String(q(req, 'q') || '').trim().slice(0, 60);
      if (term.length < 2) return send(res, 200, { results: [] });
      const results = await geo.citySuggest(term, q(req, 'lang') === 'bg' ? 'bg' : 'en');
      return send(res, 200, { results }, { 'cache-control': 's-maxage=86400, stale-while-revalidate=604800' });
    }
    if (type === 'place') {
      const term = String(q(req, 'q') || '').trim().slice(0, 80);
      const lat = geo.num(q(req, 'lat')), lon = geo.num(q(req, 'lon'));
      if (term.length < 2 || lat == null || lon == null) return send(res, 200, { results: [] });
      // Photon answers fastest; when it is resting, OpenStreetMap's Nominatim answers the same question.
      const hits = await geo.photon(term, lat, lon, 10).catch(() => geo.nominatimFind(term, { lat, lon }, 30).catch(() => []));
      const results = hits
        .map(h => ({ ...h, distanceKm: Math.round(geo.km(lat, lon, h.lat, h.lon) * 10) / 10, kind: KIND_FROM_OSM(h.key, h.value) }))
        .filter(h => h.distanceKm < 80)
        .sort((a, b) => a.distanceKm - b.distanceKm)
        .slice(0, 8);
      // Attach Wikipedia images where a place has an article with the same name nearby.
      const wiki = await geo.wikiBatch(results.map(r => r.name)).catch(() => new Map());
      results.forEach(r => { const w = wiki.get(r.name); if (w && w.lat != null && geo.km(r.lat, r.lon, w.lat, w.lon) < 1.5) { r.image = w.image; r.wiki = w.title; r.wikidata = w.wikidata; r.summary = w.description; } });
      await geo.enrichImages(results, { budgetMs: 4000 });
      return send(res, 200, { results }, { 'cache-control': 's-maxage=3600, stale-while-revalidate=86400' });
    }
    if (type === 'weather') {
      const lat = geo.num(q(req, 'lat')), lon = geo.num(q(req, 'lon'));
      if (lat == null || lon == null) return fail(res, 400, 'BAD_INPUT', 'Missing coordinates');
      const days = Math.max(1, Math.min(21, Number(q(req, 'days')) || 3));
      const w = await geo.weather(lat, lon, q(req, 'start'), days);
      return send(res, 200, w, { 'cache-control': 's-maxage=1800, stale-while-revalidate=3600' });
    }
    return fail(res, 404, 'UNKNOWN', 'Unknown search type');
  } catch (e) {
    return fail(res, 502, 'PROVIDER', 'Lookup failed. Please try again.');
  }
};
