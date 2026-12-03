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
    // Backfill photos for stops saved before photo search existed.
    if (!memoryLimit(ipKey(req) + ':photos', 30, 60000)) return fail(res, 429, 'RATE', 'Too many requests');
    const b = req.body && typeof req.body === 'object' ? req.body : {};
    const items = (Array.isArray(b.items) ? b.items : []).slice(0, 24)
      .map(x => ({ id: String(x.id || ''), name: String(x.name || '').slice(0, 120), lat: geo.num(x.lat), lon: geo.num(x.lon), wikidata: /^Q\d+$/.test(x.wikidata || '') ? x.wikidata : null, wiki: x.wiki ? String(x.wiki).slice(0, 160) : null, q: x.q ? String(x.q).slice(0, 160) : null, kind: String(x.kind || '').slice(0, 20), image: /^https:\/\/(upload|thumb)\.wikimedia\.org\//.test(x.image || '') ? String(x.image).slice(0, 400) : null }))
      .filter(x => x.id && x.name && x.lat != null && x.lon != null);
    await geo.enrichImages(items, { budgetMs: 9000 });
    const photos = {};
    items.forEach(x => { if (x.imgV === 3) photos[x.id] = { image: x.image || null, imageSource: x.imageSource || null, imagePage: x.imagePage || null, imageBy: x.imageBy || null, imgV: 3 }; });
    return send(res, 200, { photos });
  }
  if (req.method !== 'GET') return fail(res, 405, 'METHOD', 'GET only');
  if (!memoryLimit(ipKey(req) + ':search', 120, 60000)) return fail(res, 429, 'RATE', 'Too many requests');
  const type = q(req, 'type');
  try {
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
    if (type === 'xdiag' && (process.env.VERCEL_ENV !== 'production' || q(req, 'k') === 'a8d7efbd474b832b')) {
      const probe = async (name, url, opts = {}) => { const t0 = Date.now(); try { const r = await fetch(url, { headers: { 'user-agent': 'OTATAM/2.0 (+https://otatam-prod.vercel.app)', accept: 'application/json', ...(opts.headers || {}) }, method: opts.method || 'GET', body: opts.body, signal: AbortSignal.timeout(12000) }); const txt = await r.text(); return { name, status: r.status, ms: Date.now() - t0, len: txt.length, head: txt.slice(0, 160) }; } catch (e) { return { name, err: String(e.message || e), ms: Date.now() - t0 }; } };
      const OQ = '[out:json][timeout:15];(nwr["amenity"~"^(restaurant|cafe)$"]["name"](around:1500,44.3166,23.7976););out center tags 200;';
      const form = { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', accept: '*/*' }, body: 'data=' + encodeURIComponent(OQ) };
      const out = await Promise.all([
        probe('photon', 'https://photon.komoot.io/api/?q=restaurant&lat=44.3166&lon=23.7976&limit=5&osm_tag=amenity:restaurant'),
        probe('nominatim-cat', 'https://nominatim.openstreetmap.org/search?format=jsonv2&q=' + encodeURIComponent('[amenity=restaurant]') + '&viewbox=23.7876,44.3236,23.8076,44.3096&bounded=1&limit=20&extratags=1'),
        ...['https://maps.mail.ru/osm/tools/overpass/api/interpreter', 'https://overpass.openstreetmap.fr/api/interpreter', 'https://overpass.osm.jp/api/interpreter', 'https://z.overpass-api.de/api/interpreter', 'https://lz4.overpass-api.de/api/interpreter', 'https://overpass.nchc.org.tw/api/interpreter', 'https://overpass.kumi.systems/api/interpreter', 'https://overpass.private.coffee/api/interpreter'].map(u => probe(u.split('/')[2], u, form))
      ]);
      return send(res, 200, { region: process.env.VERCEL_REGION, out });
    }
    if (type === 'xrate' && process.env.VERCEL_ENV !== 'production') {
      const gap = Number(q(req, 'gap')) || 0, n = Math.min(30, Number(q(req, 'n')) || 20), par = Number(q(req, 'par')) || 1;
      const words = ['museum', 'church', 'park', 'square', 'theatre', 'bridge', 'castle', 'garden', 'market', 'library', 'station', 'gallery', 'tower', 'palace', 'monument'];
      const out = []; const t0 = Date.now(); let i = 0;
      const one = async k => { const t = Date.now(); try { const r = await fetch('https://photon.komoot.io/api/?q=' + words[k % words.length] + '&lat=44.32&lon=23.79&limit=3', { headers: { 'user-agent': 'OTATAM/2.0 (+https://otatam-prod.vercel.app)' } }); await r.text(); out.push(`${k}:${r.status}:${Date.now() - t}`); } catch (e) { out.push(`${k}:ERR ${e.cause && e.cause.code}:${Date.now() - t}`); } };
      const worker = async () => { while (i < n) { const k = i++; await one(k); if (gap) await new Promise(r => setTimeout(r, gap)); } };
      await Promise.all(Array.from({ length: par }, worker));
      return send(res, 200, { ms: Date.now() - t0, out });
    }
    if (type === 'xnear' && process.env.VERCEL_ENV !== 'production') {
      const P = require('./_lib/places');
      const c = { lat: Number(q(req, 'lat')) || 44.3166, lon: Number(q(req, 'lon')) || 23.7976 };
      const t0 = Date.now();
      const near = (dx, dy) => ({ lat: c.lat + dy, lon: c.lon + dx });
      const needs = [['restaurant'], ['restaurant'], ['cafe', 'pastry'], ['souvenir', 'market', 'mercado', 'markt'], ['viewpoint', 'mirador', 'miradouro', 'belvedere'], ['bar'], ['restaurant'], ['restaurant']].map((cats, i) => ({ cats, c: near((i % 3) * 0.004, (i % 2) * 0.003), maxKm: 2.5 }));
      const pre = P.prefetch(c, 3); await pre; const t05 = Date.now();
      const picks = await P.forNeeds(needs, { pre });
      const r = picks.map((p, i) => needs[i].cats[0] + ': ' + (p ? `${p.name} | ${p.osm} | ${p.hours || ''} | ${p.cuisine || ''}` : '—'));
      const t1 = Date.now();
      const nom = {};
      for (const tag of ['shop=gift', 'shop=souvenir', 'amenity=marketplace', 'tourism=viewpoint']) { try { const d = await require('./_lib/http').getJSON('https://nominatim.openstreetmap.org/search?' + new URLSearchParams({ q: `[${tag}]`, format: 'jsonv2', viewbox: [c.lon - 0.04, c.lat + 0.03, c.lon + 0.04, c.lat - 0.03].join(','), bounded: '1', limit: '10' })); nom[tag] = d.map(x => x.name).filter(Boolean).slice(0, 5); } catch (e) { nom[tag] = 'ERR ' + e.message; } }
      const raw = '';
      return send(res, 200, { ms: t1 - t0, preMs: t05 - t0, r, nom, nomMs: Date.now() - t1 });
    }
    if (type === 'xgen' && process.env.VERCEL_ENV !== 'production') {
      const ai = require('./_lib/ai');
      const lang = q(req, 'lang') || 'bg';
      const sug = await geo.citySuggest(q(req, 'dest') || 'Lisbon', lang).catch(e => ({ err: e.message }));
      const g = await geo.geocode(q(req, 'dest') || 'Lisbon', lang).catch(e => ({ err: e.message }));
      if (q(req, 'only') === 'geo') return send(res, 200, { sug: Array.isArray(sug) ? sug.slice(0, 5) : sug, g });
      const dest = g;
      const params = { dest, days: 3, startDate: '2026-12-20', travellers: 2, party: 'couple', pace: 'balanced', style: 'value', interests: ['culture', 'food'], notes: '', lang };
      const { system, user } = ai.planPrompt(params);
      const t0 = Date.now();
      const plan = await ai.chatJSON(req, { system, user, schema: ai.planSchema, name: 'itinerary', maxTokens: 12000 });
      const flat = [];
      plan.days.forEach((d, di) => (d.stops || []).forEach(s => flat.push({ ...s, _d: di })));
      const ver = await geo.verifyStops(flat, dest, { maxKm: 70 });
      return send(res, 200, { ms: Date.now() - t0, dest: { name: dest.name, lat: dest.lat, lon: dest.lon, country: dest.country }, stops: flat.map((s, i) => ({ n: s.name, wiki: s.wiki, q: s.q, lat: s.lat, lon: s.lon, kind: s.kind, slot: s.slot, ok: ver[i] ? ver[i].verified : null })) });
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
      const hits = await geo.photon(term, lat, lon, 10);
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
