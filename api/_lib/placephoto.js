// More real photos for places that have none on Wikimedia (most cafés, restaurants, bars and shops).
//
// ownPhoto: photos that belong to the place itself, in this order:
//   1. its OpenStreetMap entry: a Commons file or category (wikimedia_commons), an image link (image) or
//      a Wikidata item with an image (wikidata);
//   2. the preview picture its own website publishes for sharing (og:image / twitter:image), the image
//      link previews in chat apps show. Social networks, delivery and booking sites are not its website.
//      Only a real landscape photo passes (no logos, icons or small pictures), and never one whose page
//      or file name points to nudity, violence or a press office;
//   3. its chain (brand:wikidata) when it has one: a photo of the chain, labelled as such in the app.
// nearPhoto: when the place has no photo at all, the nearest Wikipedia place with a free photo (within 1 km).
// The app labels it with that place's name and distance, so it never passes for the place itself.
// Every Commons photo goes through the same safety check as the rest of the app (photos.urlStatus).
const { getJSON } = require('./http');
const P = require('./photos');

const UA = 'OTATAM/2.0 (+https://otatam-prod.vercel.app)';
const BAD_HOST = /(^|\.)(facebook|fb|instagram|tiktok|twitter|x|threads|linktr|linkin|tripadvisor|booking|google|goo|g|yelp|zomato|talabat|deliveroo|ubereats|wolt|glovo|foodpanda|careem|noon|foursquare|wa|t|telegram|youtube|youtu|bit|tinyurl|linkedin|pinterest|vk|ok|airbnb|expedia|thefork|opentable|happycow|quandoo|bolt|uber|doordash|grubhub|justeat|takeaway|lieferando|sites|wixsite|business)\.[a-z.]+$/i;
const NOT_PICTURE = /(logo|favicon|apple-touch|icon[-_.]|[-_/]icons?[-_./]|placeholder|no[-_]?image|default[-_]?(og|share|image|thumb)|share[-_]?default|og[-_]?default|sprite|avatar|badge|qr[-_]?code|\.svg|\.gif)/i;
const NO_PROMO = new Set(['stripclub', 'brothel', 'love_hotel', 'swingerclub', 'casino', 'gambling', 'adult_gaming_centre', 'erotic', 'sex']);

// A web address we may fetch: http(s), a real host name (not an IP address, not this machine), default port.
function okUrl(u) {
  try {
    const x = new URL(u);
    if (!/^https?:$/.test(x.protocol) || x.username || x.password || (x.port && !['80', '443'].includes(x.port))) return null;
    const h = x.hostname.toLowerCase();
    if (!h.includes('.') || h.endsWith('.local') || h.endsWith('.internal') || h === 'localhost' || /^[\d.]+$/.test(h) || h.includes(':') || h.startsWith('[')) return null;
    return x;
  } catch { return null; }
}

async function fetchCapped(url, { accept, max, ms, range } = {}) {
  let u = okUrl(url);
  for (let hop = 0; u && hop < 4; hop++) {
    const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), ms);
    try {
      const r = await fetch(u.href, { redirect: 'manual', signal: ctl.signal, headers: { 'user-agent': UA, accept, ...(range ? { range: `bytes=0-${max - 1}` } : {}) } });
      if (r.status >= 300 && r.status < 400 && r.headers.get('location')) { u = okUrl(new URL(r.headers.get('location'), u).href); continue; }
      if (!r.ok && r.status !== 206) return null;
      const chunks = [];
      let n = 0;
      const rd = r.body && r.body.getReader ? r.body.getReader() : null;
      if (!rd) return null;
      while (n < max) {
        const { done, value } = await rd.read();
        if (done) break;
        chunks.push(value); n += value.length;
        if (accept.startsWith('text') && Buffer.concat(chunks).toString('latin1').includes('</head>')) break;
      }
      try { rd.cancel(); } catch {}
      return { url: u.href, type: String(r.headers.get('content-type') || '').toLowerCase(), body: Buffer.concat(chunks).subarray(0, max) };
    } catch { return null; } finally { clearTimeout(timer); }
  }
  return null;
}

// Width and height from the first bytes of a JPEG, PNG or WebP file.
function dims(b) {
  if (!b || b.length < 30) return null;
  if (b[0] === 0x89 && b.toString('latin1', 1, 4) === 'PNG') return { w: b.readUInt32BE(16), h: b.readUInt32BE(20), t: 'png' };
  if (b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') {
    const k = b.toString('latin1', 12, 16);
    if (k === 'VP8 ') return { w: b.readUInt16LE(26) & 0x3fff, h: b.readUInt16LE(28) & 0x3fff, t: 'webp' };
    if (k === 'VP8L') { const v = b.readUInt32LE(21); return { w: (v & 0x3fff) + 1, h: ((v >> 14) & 0x3fff) + 1, t: 'webp' }; }
    if (k === 'VP8X') return { w: 1 + b.readUIntLE(24, 3), h: 1 + b.readUIntLE(27, 3), t: 'webp' };
    return null;
  }
  if (b[0] === 0xff && b[1] === 0xd8) {
    let i = 2;
    while (i + 9 < b.length) {
      if (b[i] !== 0xff) { i++; continue; }
      const m = b[i + 1];
      if (m >= 0xc0 && m <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(m)) return { w: b.readUInt16BE(i + 7), h: b.readUInt16BE(i + 5), t: 'jpeg' };
      if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { i += 2; continue; }
      i += 2 + b.readUInt16BE(i + 2);
    }
  }
  return null;
}

const decode = s => String(s || '').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'").replace(/&#x2F;/gi, '/').replace(/&lt;/g, '<').replace(/&gt;/g, '>').trim();
function metaTags(html) {
  const out = { images: [] };
  for (const tag of html.match(/<meta\b[^>]*>/gi) || []) {
    const km = tag.match(/\b(?:property|name|itemprop)\s*=\s*(?:["']([^"']+)["']|([^\s"'>]+))/i);
    const vm = tag.match(/\bcontent\s*=\s*(?:["']([^"']*)["']|([^\s"'>]+))/i);
    const key = km && (km[1] || km[2]), val = vm && (vm[1] != null ? vm[1] : vm[2]);
    if (!key || val == null) continue;
    const k = key.toLowerCase(), v = decode(val);
    // Every picture a page offers, in its order: the first one may be a logo, the next one the dining room.
    if (['og:image:secure_url', 'og:image', 'og:image:url', 'twitter:image', 'twitter:image:src', 'image'].includes(k) && v) out.images.push(v);
    if (!(k in out)) out[k] = v;
  }
  const link = (html.match(/<link\b[^>]*rel\s*=\s*["']image_src["'][^>]*>/i) || [])[0];
  if (link) out.image_src = decode((link.match(/\bhref\s*=\s*["']([^"']+)["']/i) || [])[1]);
  out.title = decode((html.match(/<title[^>]*>([^<]{0,300})/i) || [])[1]);
  return out;
}

/** A web image that is a real landscape photo (checked from its first bytes): { url, w, h } or null. */
async function webPicture(url, text = '') {
  if (!okUrl(url) || NOT_PICTURE.test(url) || P.unsafeText(text + ' ' + url)) return null;
  const r = await fetchCapped(url, { accept: 'image/webp,image/jpeg,image/png;q=0.9,*/*;q=0.5', max: 98304, ms: 4500, range: true });
  if (!r || (r.type && !/^image\/(jpeg|jpg|pjpeg|png|webp)/.test(r.type))) return null;
  const d = dims(r.body);
  if (!d || d.w < 480 || d.h < 270) return null;
  const ratio = d.w / d.h;
  if (ratio < 1.05 || ratio > 2.6) return null; // square and tall pictures are mostly logos and posters
  return { url: r.url, w: d.w, h: d.h };
}

/** The photo a place's own website shows when it is shared: { image, imagePage, imageBy } or null. */
async function sitePhoto(site) {
  const u = okUrl(site);
  if (!u || BAD_HOST.test(u.hostname)) return null;
  const page = await fetchCapped(u.href, { accept: 'text/html,application/xhtml+xml', max: 350000, ms: 5000 });
  if (!page || (page.type && !/html/.test(page.type))) return null;
  const pu = okUrl(page.url);
  if (!pu || BAD_HOST.test(pu.hostname)) return null; // the site moved to a social network page
  const meta = metaTags(page.body.toString('utf8'));
  const text = [meta['og:title'], meta['og:description'], meta.description, meta.title, meta['og:image:alt']].filter(Boolean).join(' ');
  if (P.unsafeText(text)) return null;
  const cands = [...meta.images, meta.image_src]
    .filter(Boolean).map(x => { try { return new URL(x, pu).href; } catch { return null; } }).filter(Boolean);
  for (const c of [...new Set(cands)].slice(0, 3)) {
    const pic = await webPicture(c, text).catch(() => null);
    if (pic) return { image: pic.url, imagePage: pu.href, imageBy: pu.hostname.replace(/^www\./, '') };
  }
  return null;
}

const commonsOut = (f, source, extra = '') => ({
  image: f.url, imageSource: source, imagePage: 'https://commons.wikimedia.org/wiki/' + encodeURIComponent(f.title.replace(/ /g, '_')),
  imageBy: [extra, f.by, f.license].filter(Boolean).join(' · ').slice(0, 120), imageScore: 0, imgV: P.PHOTO_V
});
const goodFile = (f, source) => f && f.w >= 480 && f.h >= 300 && !/\b(logo|map|plan|flag|coat of arms|seal|emblem|icon|svg|menu)\b/i.test(f.title) && ['', 'people-ok'].includes(P.unsafe(f, source));
async function commonsTitle(name, source) {
  const t = 'File:' + String(name).replace(/^(File|Image):/i, '').trim();
  const fs = await P.files({ titles: t }).catch(() => []);
  return fs.find(f => goodFile(f, source)) || null;
}

/** OpenStreetMap tags (extratags) for stops that carry an OSM id ("node/123"), one Nominatim request. */
async function osmTags(stops) {
  const ids = [...new Set(stops.map(s => s.osm).filter(x => /^(node|way|relation)\/\d+$/.test(x || '')))].slice(0, 50);
  if (!ids.length) return new Map();
  const T = { node: 'N', way: 'W', relation: 'R' };
  const d = await getJSON('https://nominatim.openstreetmap.org/lookup?' + new URLSearchParams({ osm_ids: ids.map(x => T[x.split('/')[0]] + x.split('/')[1]).join(','), format: 'jsonv2', extratags: '1' }), { timeout: 6000 }).catch(() => []);
  const by = new Map();
  (Array.isArray(d) ? d : []).forEach(x => by.set(`${x.osm_type}/${x.osm_id}`, Object.assign({}, x.extratags || {}, { _type: x.type, _cat: x.category })));
  return by;
}

/**
 * A photo that belongs to the place: from its OpenStreetMap entry, its own website or its chain.
 * s: a stop ({ name, kind, wikidata, website, osm }); tags: its OSM extratags (or {}).
 * Returns { image, imageSource ('osm' | 'p18' | 'site' | 'brand'), imagePage, imageBy, imageScore, imgV } or null.
 */
async function ownPhoto(s, tags = {}) {
  if (NO_PROMO.has(String(tags._type || '').toLowerCase()) || NO_PROMO.has(String(tags.amenity || tags.shop || '').toLowerCase())) return null;
  // 1. The place's own entry on OpenStreetMap.
  const wc = String(tags.wikimedia_commons || '').split(';')[0].trim();
  if (/^(File|Image):/i.test(wc)) { const f = await commonsTitle(wc, 'osm'); if (f) return commonsOut(f, 'osm'); }
  if (/^Category:/i.test(wc)) {
    const fs = await P.files({ generator: 'categorymembers', gcmtitle: wc, gcmtype: 'file', gcmlimit: '20' }).catch(() => []);
    const f = fs.filter(x => goodFile(x, 'cat')).sort((a, b) => (b.w / b.h >= 1.2) - (a.w / a.h >= 1.2) || b.w - a.w)[0];
    if (f) return commonsOut(f, 'osm');
  }
  const img = String(tags.image || '').split(';')[0].trim();
  const cf = P.commonsFile(img);
  if (cf) { const f = await commonsTitle(cf, 'osm'); if (f) return commonsOut(f, 'osm'); }
  const qid = /^Q\d+$/.test(tags.wikidata || '') && tags.wikidata !== s.wikidata ? tags.wikidata : null;
  if (qid) {
    const d = await getJSON(`https://www.wikidata.org/w/api.php?action=wbgetclaims&format=json&property=P18&entity=${qid}`, { timeout: 4000 }).catch(() => null);
    const p18 = d && d.claims && d.claims.P18 && d.claims.P18[0] && d.claims.P18[0].mainsnak.datavalue && d.claims.P18[0].mainsnak.datavalue.value;
    if (p18) { const f = await commonsTitle(p18, 'p18'); if (f) return commonsOut(f, 'p18'); }
  }
  if (img && !cf) {
    const pic = await webPicture(img, s.name).catch(() => null);
    if (pic) return { image: pic.url, imageSource: 'site', imagePage: img, imageBy: new URL(pic.url).hostname.replace(/^www\./, ''), imageScore: -2, imgV: P.PHOTO_V };
  }
  // 2. The picture its own website shares.
  const site = tags.website || tags['contact:website'] || tags.url || s.website;
  if (site) {
    const p = await sitePhoto(site).catch(() => null);
    if (p) return Object.assign(p, { imageSource: 'site', imageScore: -2, imgV: P.PHOTO_V });
  }
  // 3. Its chain.
  const brand = /^Q\d+$/.test(tags['brand:wikidata'] || '') ? tags['brand:wikidata'] : null;
  if (brand) {
    const d = await getJSON(`https://www.wikidata.org/w/api.php?action=wbgetclaims&format=json&property=P18&entity=${brand}`, { timeout: 4000 }).catch(() => null);
    const p18 = d && d.claims && d.claims.P18 && d.claims.P18[0] && d.claims.P18[0].mainsnak.datavalue && d.claims.P18[0].mainsnak.datavalue.value;
    if (p18) { const f = await commonsTitle(p18, 'search'); if (f) return Object.assign(commonsOut(f, 'brand', String(tags.brand || '').slice(0, 40)), { imageScore: -4 }); }
  }
  return null;
}

/**
 * Wikipedia places with a free photo near a stop (within 1.5 km), nearest first, up to 6:
 * [{ image, title, titleBg, dist (m), page }]. Several, so that the app can give every stop a different one.
 * Shown only with the place's name and distance, for stops that have no photo of their own.
 */
async function nearPhoto(s) {
  const lat = Number(s.lat), lon = Number(s.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  const d = await getJSON('https://en.wikipedia.org/w/api.php?' + new URLSearchParams({
    action: 'query', format: 'json', formatversion: '2', generator: 'geosearch', ggscoord: `${lat}|${lon}`, ggsradius: '1500', ggslimit: '40',
    prop: 'pageimages|coordinates|pageprops|langlinks', piprop: 'thumbnail|name', pithumbsize: '960', pilicense: 'free', ppprop: 'wikibase_item', lllang: 'bg', lllimit: '25', origin: '*'
  }), { timeout: 5000 }).catch(() => null);
  const own = P.isBusiness(s) ? '' : String(s.wiki || '').toLowerCase();
  const pages = ((d && d.query && d.query.pages) || [])
    .filter(p => p.thumbnail && p.coordinates && p.coordinates[0] && p.pageimage && !/\b(map|locator|logo|flag|coat of arms|seal|emblem|location|svg)\b|\.svg$/i.test(p.pageimage.replace(/_/g, ' ')))
    .filter(p => !/^(list|lists|timeline|history) of\b/i.test(p.title) && p.thumbnail.width / p.thumbnail.height >= 0.72)
    .filter(p => !(s.wikidata && p.pageprops && p.pageprops.wikibase_item === s.wikidata) && p.title.toLowerCase() !== own)
    .map(p => ({ p, m: Math.round(P.km(lat, lon, p.coordinates[0].lat, p.coordinates[0].lon) * 1000) }))
    .sort((a, b) => a.m - b.m);
  // One photo per Wikipedia place, and one place per photo (two articles can share a picture).
  const seen = new Set(), uniq = pages.filter(x => { const k = x.p.pageimage.toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; }).slice(0, 10);
  if (!uniq.length) return null;
  const ok = await P.urlStatus(uniq.map(x => x.p.thumbnail.source), 'nearby').catch(() => uniq.map(() => null));
  const list = uniq.filter((x, i) => ok[i] === true).slice(0, 6).map(({ p, m }) => {
    const bg = p.langlinks && p.langlinks[0] && (p.langlinks[0].title || p.langlinks[0]['*']);
    return { image: p.thumbnail.source, title: p.title.slice(0, 90), ...(bg ? { titleBg: String(bg).slice(0, 90) } : {}), dist: m, page: 'https://en.wikipedia.org/wiki/' + encodeURIComponent(p.title.replace(/ /g, '_')) };
  });
  return list.length ? list : null;
}

module.exports = { ownPhoto, osmTags, nearPhoto, sitePhoto, webPicture, dims, metaTags, okUrl };
