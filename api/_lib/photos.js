// Picks the most beautiful real photo of a place from Wikimedia Commons, Wikidata and Wikipedia.
//
// Candidates: the Wikidata image (P18), the Wikipedia lead image, files in the place's own Commons
// category (P373), a Commons search for "<name> <city>" and the same search limited to pictures the
// Commons community has rated (Featured, Quality and Valued images).
// A photo must belong to the place. Restaurants, cafés, bars and shops only get a photo tied to that exact
// place (its Wikidata image, Wikipedia lead image or own Commons category), never one found by text search:
// a café called "Life" would otherwise pull in any photo that mentions the word. A search hit for a sight
// must be taken near it (or, without a location, name both the place and the city) and must not be a
// photo of people at an event.
// Each candidate is scored on those community ratings, landscape framing, resolution, whether it shows
// the place itself (not a plaque, statue detail, interior shot, map or drawing) and whether it is a
// modern colour photo. Nothing is generated or retouched: every photo is a real file with its author.
const { getJSON } = require('./http');

const API = 'https://commons.wikimedia.org/w/api.php?';
const norm = s => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9а-яё]+/gi, ' ').trim();
function km(a, b, c, d) {
  const R = 6371, to = x => x * Math.PI / 180, dl = to(c - a), dn = to(d - b);
  const q = Math.sin(dl / 2) ** 2 + Math.cos(to(a)) * Math.cos(to(c)) * Math.sin(dn / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(q));
}

const GENERIC = new Set(['the', 'and', 'bar', 'cafe', 'caffe', 'restaurant', 'ristorante', 'restaurante', 'taberna', 'tavern', 'pub', 'museum', 'museo', 'muzeul', 'park', 'parc', 'parcul', 'parque', 'church', 'chiesa', 'iglesia', 'igreja', 'eglise', 'kirche', 'biserica', 'market', 'mercado', 'mercato', 'marche', 'del', 'della', 'des', 'der', 'die', 'das', 'los', 'las', 'les', 'city', 'old', 'new', 'square', 'place', 'plaza', 'piazza', 'praca', 'street', 'via', 'rua', 'calle', 'house', 'casa', 'palace', 'palazzo', 'palacio', 'garden', 'gardens', 'national', 'art', 'gallery', 'tower', 'castle', 'bridge', 'cathedral', 'with', 'from', 'view', 'centre', 'center', 'district', 'quarter', 'town']);
const tokens = name => norm(name).split(' ').filter(t => t.length >= 4 && !GENERIC.has(t));

const QUALITY = [[/featured pictures/i, 9, 'featured'], [/pictures? of the (day|year)/i, 5, 'potd'], [/quality images/i, 6, 'quality'], [/valued images?/i, 4, 'valued']];
const NOT_PHOTO = /\b(map|maps|karte|plan|plans|diagram|logo|seal|coat of arms|wappen|flag|emblem|drawing|drawings|engraving|engravings|lithograph|lithographs|painting|paintings|watercolou?r|illustration|illustrations|postcard|postcards|stamp|stamps|coin|coins|banknote|poster|posters|document|documents|manuscript|screenshot|rendering|render|3d model|sketch|chart|locator|svg)\b/;
const DETAIL = /\b(mosaic|mosaique|mosaik|mozaika|detail|details|detaliu|detalii|dettaglio|detalle|detalhe|detal|plaque|plaques|sign|signs|signboard|inscription|inscriptions|tablet|label|ticket|tickets|close up|closeup|macro|door handle|keyhole|graffiti|manhole)\b/;
const STATUE = /\b(statue|statues|statuia|statua|estatua|socha|sochy|pomnik|sculpture|sculptures|bust|busts|bustul|busto|relief|reliefs|figure|figures|figurine)\b/;
const INTERIOR = /\b(interior|interiors|interier|interieur|interiorul|interno|innenraum|innenansicht|wnetrze|inside|innen|nave|altar|altars|organ|ceiling|ceilings|fresco|frescoes|vault|crypt|choir stalls|stained glass|exhibition|exhibits|exhibit|showcase|vitrine|staircase|corridor)\b/;
const EVENT = /\b(people|crowd|crowds|protest|protests|demonstration|concert|festival|parade|wedding|portrait|selfie|tourists|marathon|ceremony|meeting|visit of|rally|police|football|stadium|versus|match|fc|guard|guards|soldier|soldiers|changing of the guard)\b/;
const WORKS = /\b(construction|under construction|scaffold|scaffolding|renovation|restoration works|demolition|repair works|roadworks)\b/;
const COLLAGE = /\b(collage|colaj|montage|montaje|montagem|kolaz|composite|mosaic of|collection of)\b/;
const OLD = /\b(black and white photographs?|monochrome photographs?|photochrom|historical images|old photographs|sepia)\b/;
const SCENIC = /\b(view|views|panorama|panoramic|skyline|aerial|from above|drone|sunset|sunrise|golden hour|blue hour|exterior|facade|facades|overview|general view|cityscape|landscape|seen from)\b/;
const EATS = new Set(['food', 'cafe', 'nightlife']);
// Businesses: never matched by free text search.
const BUSINESS_KINDS = new Set(['food', 'cafe', 'nightlife', 'shopping']);
const BUSINESS_ROLES = new Set(['breakfast', 'lunch', 'dinner', 'coffee', 'evening', 'shopping']);
const isBusiness = s => BUSINESS_KINDS.has(s.kind) || BUSINESS_ROLES.has(s.role);
// Photos of people (portraits, officials, award ceremonies, press events) are never a photo of a place.
const PEOPLE = /\b(portraits?|people of|men of|women of|politicians?|presidents? of|prime ministers?|ministers? of|journalists?|actors?|actresses|singers?|musicians?|athletes|footballers?|(football|basketball|tennis|hockey|volleyball) players|recipients of|awards?|award ceremon\w*|ceremon(y|ies)|press conferences?|meetings? (with|of)|official visits?|state visits?|delegations?|inaugurations?)\b/;
// Official press-office photos (such as kremlin.ru) show officials, not places.
const PRESS = /press[- ]?(service|office)|пресс-служб|прес-служб|presidential executive office|kremlin\.ru|government press/i;
// Never shown, from any source: nudity or sexual content, and violence, injury or death.
const NSFW = /\b(nud(e|es|ity|ism|ist|ists)|naked|topless|bare breasts?|breasts?|nipples?|genitals?|penis|vagina|vulva|buttocks|erotic|erotica|porn\w*|sex|sexual|sexuality|lingerie|bikinis?|swimwear|underwear|strippers?|striptease|brothels?|prostitut\w*|fetish\w*|bdsm)\b|голот|гола жена|голи жени|гол мъж|еротик|порн|секс|бельо/;
const GORE = /\b(corpses?|dead bod(y|ies)|cadavers?|bloody|gore|wounded|injur(y|ies|ed)|mutilat\w*|executions?|executed|beheading|massacres?|war crimes?|atrocit(y|ies)|genocide|mass graves?|autopsy|car crash(es)?|accident victims?|terror(ist)? attacks?|bombing victims?|murder(ed|s)?|killed)\b|труп|обезглав|убит|убийств|кръвопрол|масово убийство/;
const PHOTO_V = 8; // 6: photos from a place's OSM entry or website; 7: stricter website photos, no chain photos;
// 8: no panoramas or tall strips (blurry when cropped into a card), street-level photos from Mapillary
/** Why a file must not be shown ('unsafe' for anyone, 'people' for photos of people), or '' when it's fine. */
function unsafe(f, source) {
  const text = norm(String(f.title || '').replace(/^File:/i, '').replace(/\.[a-z0-9]+$/i, '')) + ' ' + norm(String(f.cats || '').replace(/\|/g, ' / '));
  if (NSFW.test(text) || GORE.test(text) || PRESS.test((f.by || '') + ' ' + (f.title || ''))) return 'unsafe';
  if (PEOPLE.test(text)) return source === 'p18' || source === 'lead' ? 'people-ok' : 'people';
  return '';
}
/** True when a text (a page title, description or file name) points to nudity, violence or a press office. */
const unsafeText = t => { const x = norm(t); return NSFW.test(x) || GORE.test(x) || PRESS.test(String(t || '')); };
const CITY_VIEW = /\b(view|views|panorama|panoramic|skyline|aerial|from above|drone|cityscape|overview|seen from|old town|rooftops|bird s eye|vista|veduta|blick|pohled|vedere|изглед)\b/;
const ONE_BUILDING = /\b(cathedral|cathedrale|catedral|duomo|church|igreja|iglesia|chiesa|eglise|kirche|kostel|biserica|crkva|basilica|chapel|capela|mosque|synagogue|facade|portal|door|window|altar|tomb|statue|monument|museum|station|hotel|restaurant)\b/;
const REGION = /\b(province|provincia|region|oblast|county|district|municipality|surroundings|near)\b/;

const strip = html => String(html || '').replace(/<[^>]*>/g, ' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#039;|&apos;/g, "'").replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();

async function files(params, timeout = 6000) {
  const p = new URLSearchParams({ action: 'query', format: 'json', formatversion: '2', prop: 'imageinfo|coordinates', iiprop: 'url|size|mime|extmetadata', iiextmetadatafilter: 'Categories|DateTimeOriginal|Artist|LicenseShortName', iiurlwidth: '960', colimit: 'max', origin: '*', ...params });
  const d = await getJSON(API + p, { timeout });
  return (d.query?.pages || []).map(x => {
    const ii = x.imageinfo?.[0] || {}, m = ii.extmetadata || {};
    return {
      title: x.title || '', url: ii.thumburl || '', mime: ii.mime || '', w: ii.width || 0, h: ii.height || 0,
      cats: String(m.Categories?.value || ''), date: String(m.DateTimeOriginal?.value || ''),
      by: strip(m.Artist?.value).slice(0, 80), license: strip(m.LicenseShortName?.value).slice(0, 40),
      c: x.coordinates?.[0] || null
    };
  }).filter(x => x.url && /image\/(jpeg|png|webp)/.test(x.mime));
}
const search = (q, limit = 20) => files({ generator: 'search', gsrnamespace: '6', gsrlimit: String(limit), gsrsearch: q });

async function claim(qid, prop) {
  const d = await getJSON(`https://www.wikidata.org/w/api.php?action=wbgetclaims&format=json&property=${prop}&entity=${encodeURIComponent(qid)}`, { timeout: 4000 });
  return d.claims?.[prop]?.[0]?.mainsnak?.datavalue?.value || null;
}

/** File name of a Commons upload URL (thumbnail or original), or null for local/non-Commons files. */
function commonsFile(url) {
  const u = String(url || '');
  const m = u.match(/(?:upload|thumb)\.wikimedia\.org\/wikipedia\/commons\/(?:thumb\/)?[0-9a-f]\/[0-9a-f]{2}\/([^/?#]+)/i)
    || u.match(/commons\.wikimedia\.org\/wiki\/(?:Special:FilePath\/|File:)([^/?#]+)/i);
  if (!m) return null;
  try { return decodeURIComponent(m[1]).replace(/_/g, ' ').replace(/^File:/i, ''); } catch { return null; }
}

/**
 * Safety of image URLs: true (fine to show), false (must not be shown) or null (couldn't be checked now).
 * Commons files are judged by title, categories and author. Images hosted by a Wikipedia itself (article
 * lead images, curated by its editors) pass; images from any other host don't.
 */
async function urlStatus(urls, source = 'search') {
  const names = urls.map(commonsFile);
  const titles = [...new Set(names.filter(Boolean).map(n => 'File:' + n))];
  const meta = new Map(), failed = new Set();
  for (let i = 0; i < titles.length; i += 40) {
    const part = titles.slice(i, i + 40);
    const fs = await files({ titles: part.join('|') }).catch(() => null);
    if (!fs) { part.forEach(t => failed.add(norm(t))); continue; }
    fs.forEach(f => meta.set(norm(f.title), f));
  }
  return urls.map((u, i) => {
    if (!names[i]) return /^https:\/\/upload\.wikimedia\.org\/wikipedia\/[a-z-]+\//.test(String(u)) && !/\/wikipedia\/commons\//.test(String(u));
    const k = norm('File:' + names[i]);
    if (failed.has(k)) return null;
    const f = meta.get(k);
    if (!f) return false;
    const bad = unsafe(f, source);
    return bad === '' || bad === 'people-ok';
  });
}
/** Only the URLs that are safe to show; anything that couldn't be checked is left out. */
async function safeUrls(urls, source = 'search') {
  const st = await urlStatus(urls, source);
  return urls.filter((u, i) => st[i] === true);
}

function score(f, ctx) {
  if (f.w < 640 || f.h < 400) return -99;
  const title = norm(f.title.replace(/^File:/i, '').replace(/\.[a-z0-9]+$/i, ''));
  const cats = norm(f.cats.replace(/\|/g, ' / '));
  const text = title + ' ' + cats;
  const why = [];
  let s = ctx.prior[f.source] || 0;

  for (const [re, pts, tag] of QUALITY) if (re.test(f.cats)) { s += pts; why.push(tag); }

  const r = f.w / f.h;
  // A panorama or a tall strip cropped into a card's frame is a blurry slice of it.
  if (r > 2.3 || r < 0.6) return -99;
  if (r >= 1.3 && r <= 1.85) s += 2; else if (r >= 1.1 && r <= 2.3) s += 1; else if (r < 0.9) s -= 2.5; else if (r > 2.6) s -= 2;
  if (f.w >= 3000) s += 1.5; else if (f.w >= 2000) s += 1; else if (f.w < 1000) s -= 2;

  if (NOT_PHOTO.test(title) || /\b(maps|drawings|paintings|engravings|lithographs|postcards|coats of arms)\b/.test(cats)) s -= 12;
  if (DETAIL.test(title)) s -= 5;
  if (STATUE.test(title) && !ctx.isStatue) s -= 4;
  if (INTERIOR.test(title) || /\binteriors? of\b/.test(cats)) s -= ctx.indoorOk ? 1 : 4;
  if (EVENT.test(title)) s -= 3;
  const bad = unsafe(f, f.source);
  if (bad === 'unsafe' || bad === 'people') return -99;
  if (bad === 'people-ok') s -= 4;
  if (COLLAGE.test(title)) s -= 9;
  if (WORKS.test(text)) s -= 4;
  if (OLD.test(cats)) s -= 5;
  const year = Number((f.date.match(/\b(1[89]\d\d|20\d\d)\b/) || [])[1]);
  if (year && year < 1990) s -= 5; else if (year >= 2012) s += 0.5;
  if (SCENIC.test(title)) s += 1.5;

  const tHit = ctx.toks.some(k => title.includes(k)), cHit = ctx.toks.some(k => cats.includes(k));
  const inCat = ctx.cat && f.cats.split('|').some(c => norm(c) === norm(ctx.cat));
  if (tHit) s += 3; else if (inCat) s += 2.5; else if (cHit) s += 1.5;
  if (f.source === 'search' && !tHit && !cHit && !inCat) return -99;
  // A text-search hit needs proof it shows this place: taken nearby, or naming the place and the city.
  if (f.source === 'search' && !f.c && !(tHit && ctx.cityToks.some(k => text.includes(k)))) return -99;

  if (f.c && Number.isFinite(ctx.lat)) {
    const d = km(ctx.lat, ctx.lon, f.c.lat, f.c.lon);
    if (d > ctx.maxKm) return -99;
    if (d > ctx.maxKm * 0.4) s -= 1;
  }
  f.why = why;
  return s;
}

function best(cands, ctx) {
  const seen = new Set(), ranked = [];
  for (const f of cands) {
    if (!f || seen.has(f.title)) continue;
    seen.add(f.title);
    const sc = score(f, ctx);
    if (sc > -50) ranked.push({ ...f, score: Math.round(sc * 10) / 10 });
  }
  ranked.sort((a, b) => b.score - a.score);
  return ranked;
}

const out = f => ({
  image: f.url.replace(/\?utm_[^#]*$/, ''), imageSource: f.source, imagePage: 'https://commons.wikimedia.org/wiki/' + encodeURIComponent(f.title.replace(/ /g, '_')),
  imageBy: [f.by, f.license].filter(Boolean).join(' · ').slice(0, 120), imageScore: f.score, imgV: PHOTO_V
});
// The photo a stop already has is trusted only when it came from the place itself (Wikipedia/Wikidata
// at planning time, or a tied source later), not from an earlier text search or a "nearby" guess.
const trustedImage = s => s.image && (!s.imageSource || ['lead', 'p18', 'cat'].includes(s.imageSource));

/**
 * Best photo for a stop. s: { name, wiki, q, lat, lon, wikidata, kind, image }.
 * Returns { image, imageSource, imagePage, imageBy, imageScore, imgV } or null.
 */
async function bestPhoto(s, { debug = false } = {}) {
  const q = String(s.q || '');
  const city = q.split(',').slice(1).join(' ').replace(/\s+/g, ' ').trim();
  const latin = [...new Set([s.wiki, q.split(',')[0], s.name].map(x => String(x || '').replace(/\s*\(.*\)$/, '').trim()).filter(x => x && /[a-z]/i.test(x)))];
  const cityToks = new Set(tokens(city));
  let toks = [...new Set([...latin, s.name].flatMap(tokens))].filter(t => !cityToks.has(t));
  // "Craiova Art Museum": once the city is removed only generic words are left, so match the phrase instead.
  if (!toks.length) toks = [...new Set(latin.map(n => norm(n).split(' ').filter(w => !cityToks.has(w)).join(' ')).filter(p => p.length >= 6))];
  const lat = Number(s.lat), lon = Number(s.lon);
  const eats = EATS.has(s.kind), business = isBusiness(s);
  // Short names ("Life", "Лайф") match far too much text; only a longer, distinctive word may drive a search.
  const searchable = !business && toks.some(t => t.replace(/ /g, '').length >= 5);
  const ctx = {
    toks, lat, lon, maxKm: s.wide ? 25 : 3, cityToks: [...cityToks],
    isStatue: /\b(statue|monument|memorial|sculpture|fountain)\b/i.test(latin.join(' ')),
    indoorOk: eats || /museum|church|cathedral|gallery|library|basilica|mosque|synagogue|theatre|theater|hall|market/i.test(latin.join(' ') + ' ' + (s.kind || '')),
    prior: { p18: 2.5, lead: 2, cat: 1, search: 0 }, cat: null
  };
  const name = latin[0] || s.name;
  const term = `${name}${city && !norm(name).includes(norm(city)) ? ' ' + city : ''}`.replace(/["]/g, '');

  const [p18, cat, hits, rated] = await Promise.all([
    s.wikidata ? claim(s.wikidata, 'P18').catch(() => null) : null,
    s.wikidata ? claim(s.wikidata, 'P373').catch(() => null) : null,
    searchable ? search(`${term} filetype:bitmap`, 20).catch(() => []) : [],
    searchable && !eats ? search(`${term} filetype:bitmap incategory:Quality_images|Featured_pictures_on_Wikimedia_Commons`, 12).catch(() => []) : []
  ]);
  // A Commons category is only trusted when it is plainly about this place.
  ctx.cat = cat && (toks.some(k => norm(cat).includes(k)) || latin.some(n => norm(cat).includes(norm(n)) || norm(n).includes(norm(cat)))) ? cat : null;
  const cur = commonsFile(s.image), lead = trustedImage(s) ? cur : null;
  const named = [p18 && 'File:' + p18, cur && 'File:' + cur].filter(Boolean);
  const [fixed, inCat] = await Promise.all([
    named.length ? files({ titles: [...new Set(named)].join('|') }).catch(() => []) : [],
    ctx.cat ? search(`incategory:"${ctx.cat.replace(/"/g, '')}" filetype:bitmap`, 30).catch(() => []) : []
  ]);
  const p18Title = p18 && norm('File:' + p18), leadTitle = lead && norm('File:' + lead), curTitle = cur && norm('File:' + cur);
  // The photo the stop shows now: if it is unsafe it goes, whatever else is found.
  const curFile = curTitle && fixed.find(f => norm(f.title) === curTitle);
  const curBad = !!(curFile && unsafe(curFile, lead ? 'lead' : 'search') === 'unsafe');
  const cands = [
    ...fixed.filter(f => norm(f.title) === p18Title || (lead && norm(f.title) === leadTitle)).map(f => ({ ...f, source: norm(f.title) === p18Title ? 'p18' : 'lead' })),
    ...inCat.map(f => ({ ...f, source: 'cat' })),
    ...rated.map(f => ({ ...f, source: 'search' })),
    ...hits.map(f => ({ ...f, source: 'search' }))
  ];
  const ranked = best(cands, ctx);
  if (debug) return { term, toks, business, searchable, cat: ctx.cat, p18, lead, curBad, ranked: ranked.slice(0, 8).map(f => ({ t: f.title, s: f.score, src: f.source, why: f.why, w: f.w, h: f.h })) };
  const top = ranked[0];
  if (!top || top.score < (top.source === 'search' ? 1 : -3)) return curBad ? NONE() : null;
  return out(top);
}
const NONE = () => ({ image: null, imageSource: null, imagePage: null, imageBy: null, imgV: PHOTO_V });

/** Most beautiful wide photo of a whole city or region, for trip covers. d: { name, country, lat, lon, wikidata } */
async function destPhoto(d, { debug = false } = {}) {
  const name = String(d.name || '').trim();
  if (!name || !/[a-z]/i.test(name)) return null;
  const lat = Number(d.lat), lon = Number(d.lon);
  const ctx = { toks: tokens(name).length ? tokens(name) : [norm(name)], cityToks: tokens(name), lat, lon, maxKm: d.wide ? 90 : 30, isStatue: false, indoorOk: false, prior: { p18: 2, lead: 1, cat: 0, search: 0 }, cat: null };
  const country = String(d.country || '').trim();
  if (!d.wikidata) {
    try {
      const w = await getJSON('https://en.wikipedia.org/w/api.php?' + new URLSearchParams({ action: 'query', format: 'json', formatversion: '2', redirects: '1', prop: 'pageprops', ppprop: 'wikibase_item', titles: name, origin: '*' }), { timeout: 4000 });
      d = { ...d, wikidata: w.query?.pages?.[0]?.pageprops?.wikibase_item || null };
    } catch {}
  }
  const [p18, rated, views, general] = await Promise.all([
    d.wikidata ? claim(d.wikidata, 'P18').catch(() => null) : null,
    search(`${name} ${country} filetype:bitmap incategory:Quality_images|Featured_pictures_on_Wikimedia_Commons`, 30).catch(() => []),
    search(`${name} panorama OR skyline OR view OR aerial filetype:bitmap`, 25).catch(() => []),
    search(`${name} ${country} filetype:bitmap`, 25).catch(() => [])
  ]);
  const fixed = p18 ? await files({ titles: 'File:' + p18 }).catch(() => []) : [];
  const cands = [...fixed.map(f => ({ ...f, source: 'p18' })), ...rated.map(f => ({ ...f, source: 'search' })), ...views.map(f => ({ ...f, source: 'search' })), ...general.map(f => ({ ...f, source: 'search' }))];
  // A city cover has to show the city: only the curated Wikidata image, community-rated pictures and
  // titled views qualify, and wide landscape frames win.
  const ranked = best(cands, ctx)
    .filter(f => f.source === 'p18' || f.why.length || CITY_VIEW.test(norm(f.title)))
    // Same-named places elsewhere (Varna in Bulgaria and in Italy): a photo must be located near the city,
    // or name the country when it carries no location.
    .filter(f => f.source === 'p18' || f.c || (country && norm(f.title + ' ' + f.cats).includes(norm(country))))
    .map(f => {
      const tt = norm(f.title), far = f.c && Number.isFinite(lat) && km(lat, lon, f.c.lat, f.c.lon) > (d.wide ? 40 : 7);
      return { ...f, score: f.score + (CITY_VIEW.test(tt) ? 4 : 0) - (ONE_BUILDING.test(tt) && !CITY_VIEW.test(tt) ? 4 : 0) - (REGION.test(tt) ? 4 : 0) - (far ? 5 : 0) + (f.w / f.h >= 1.4 ? 1 : 0) };
    })
    .sort((a, b) => b.score - a.score);
  if (debug) return { p18, n: [rated.length, views.length, general.length], ranked: ranked.slice(0, 8).map(f => ({ t: f.title, s: f.score, src: f.source, why: f.why })) };
  const top = ranked[0];
  if (!top || top.score < 2) return null;
  return out(top);
}

module.exports = { bestPhoto, destPhoto, commonsFile, isBusiness, trustedImage, safeUrls, urlStatus, unsafe, unsafeText, files, km, PHOTO_V };
