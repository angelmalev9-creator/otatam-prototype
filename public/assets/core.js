/* OTATAM core: i18n, API client, auth state, icons, toasts, modals, analytics. Shared by every page. */
(function () {
  const OT = (window.OT = window.OT || {});
  const LS = {
    get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch { return false; } },
    del(k) { try { localStorage.removeItem(k); } catch {} }
  };
  OT.LS = LS;

  /* ---------- i18n ---------- */
  function detectLang() {
    const u = new URL(location.href);
    const qp = u.searchParams.get('lang');
    if (qp === 'bg' || qp === 'en') return qp;
    if (location.pathname === '/bg' || location.pathname.startsWith('/bg/')) return 'bg';
    const saved = LS.get('otatam_lang', null);
    if (saved === 'bg' || saved === 'en') return saved;
    return /^bg\b/i.test(navigator.language || '') ? 'bg' : 'en';
  }
  OT.lang = detectLang();
  document.documentElement.lang = OT.lang;
  OT.t = function (s, vars) {
    let out = (OT.lang === 'bg' && OT.BG && OT.BG[s]) || s;
    if (vars) out = out.replace(/\{(\w+)\}/g, (m, k) => (vars[k] != null ? vars[k] : m));
    return out;
  };
  const PL = {
    day: ['day', 'days', 'ден', 'дни'], stop: ['stop', 'stops', 'спирка', 'спирки'], traveller: ['traveller', 'travellers', 'пътешественик', 'пътешественици'],
    plan: ['trip plan', 'trip plans', 'план', 'плана'], edit: ['plan edit', 'plan edits', 'промяна', 'промени'], night: ['night', 'nights', 'нощувка', 'нощувки'],
    trip: ['trip', 'trips', 'пътуване', 'пътувания'], min: ['min', 'min', 'мин', 'мин'],
    check: ['check', 'checks', 'проверка', 'проверки'], option: ['option', 'options', 'вариант', 'варианта'], guest: ['guest', 'guests', 'гост', 'гости'],
    stop: ['stop', 'stops', 'спирка', 'спирки'], place: ['place', 'places', 'място', 'места']
  };
  OT.pl = function (n, key) {
    const f = PL[key] || [key, key + 's', key, key];
    const bg = OT.lang === 'bg';
    return `${n} ${bg ? (n === 1 ? f[2] : f[3]) : (n === 1 ? f[0] : f[1])}`;
  };
  OT.applyI18n = function (root = document) {
    root.querySelectorAll('[data-t]').forEach(el => { if (!el.dataset.en) el.dataset.en = el.textContent.trim(); el.textContent = OT.t(el.dataset.en); });
    root.querySelectorAll('[data-t-html]').forEach(el => { if (!el.dataset.en) el.dataset.en = el.innerHTML.trim(); el.innerHTML = OT.t(el.dataset.en); });
    root.querySelectorAll('[data-t-ph]').forEach(el => { if (!el.dataset.enPh) el.dataset.enPh = el.getAttribute('placeholder') || ''; el.setAttribute('placeholder', OT.t(el.dataset.enPh)); });
    root.querySelectorAll('[data-t-aria]').forEach(el => { if (!el.dataset.enAria) el.dataset.enAria = el.getAttribute('aria-label') || ''; el.setAttribute('aria-label', OT.t(el.dataset.enAria)); });
    root.querySelectorAll('.lang-switch button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.lang === OT.lang)));
  };
  OT.setLang = function (l) {
    if (l !== 'en' && l !== 'bg') return;
    OT.lang = l; LS.set('otatam_lang', l); document.documentElement.lang = l;
    OT.applyI18n();
    OT.track('language_switch', { lang: l });
    document.dispatchEvent(new CustomEvent('ot:lang'));
    if (OT.user) OT.api('/api/auth?action=update', { method: 'POST', body: { lang: l } }).catch(() => {});
  };
  document.addEventListener('click', e => {
    const b = e.target.closest('.lang-switch button');
    if (b) OT.setLang(b.dataset.lang);
  });

  /* ---------- utils ---------- */
  OT.esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  OT.uid = (p = 'x') => p + '_' + Math.random().toString(36).slice(2, 8) + Date.now().toString(36).slice(-3);
  OT.debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
  OT.locale = () => (OT.lang === 'bg' ? 'bg-BG' : 'en-GB');
  OT.money = (n, cur = 'EUR', digits = 0) => new Intl.NumberFormat(OT.locale(), { style: 'currency', currency: cur, maximumFractionDigits: digits, minimumFractionDigits: digits }).format(Number(n) || 0);
  OT.date = (iso, opts = { weekday: 'short', day: 'numeric', month: 'short' }) => { if (!iso) return ''; const d = new Date(iso + 'T12:00:00'); return isNaN(d) ? '' : new Intl.DateTimeFormat(OT.locale(), opts).format(d); };
  OT.addDays = (iso, n) => { const d = new Date((iso || new Date().toISOString().slice(0, 10)) + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
  OT.today = () => { const d = new Date(); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };
  OT.km = (a, b, c, d) => { const R = 6371, to = x => x * Math.PI / 180, dl = to(c - a), dn = to(d - b); const q = Math.sin(dl / 2) ** 2 + Math.cos(to(a)) * Math.cos(to(c)) * Math.sin(dn / 2) ** 2; return 2 * R * Math.asin(Math.sqrt(q)); };

  /* ---------- icons ---------- */
  const P = {
    pin: '<path d="M12 21s-7-6.2-7-11.5A7 7 0 0 1 19 9.5C19 14.8 12 21 12 21z"/><circle cx="12" cy="9.5" r="2.5"/>',
    sight: '<path d="M5 21V4M5 4h12l-2.5 4L17 12H5"/>',
    museum: '<path d="M3 21h18M5 21v-9M19 21v-9M9.7 21v-9M14.3 21v-9M2 10l10-6 10 6z"/>',
    food: '<path d="M7 3v7a2 2 0 0 0 4 0V3M9 12v9M17 3c-2 0-3 2.2-3 5.5S15 13 17 13v8"/>',
    cafe: '<path d="M4 9h13v4a5 5 0 0 1-5 5H9a5 5 0 0 1-5-5zM17 10h1.5a2.5 2.5 0 0 1 0 5H17M8 3.5v2.5M12 3.5v2.5"/>',
    park: '<path d="M12 22v-5M7 17h10l-3-4.5h2L12 4l-4 8.5h2z"/>',
    viewpoint: '<path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
    nightlife: '<path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z"/>',
    shopping: '<path d="M5 8h14l-1 13H6zM9 8V6a3 3 0 0 1 6 0v2"/>',
    experience: '<path d="M4 6h16v4a2 2 0 0 0 0 4v4H4v-4a2 2 0 0 0 0-4z"/><path d="M14 7v10" stroke-dasharray="1.5 2.5"/>',
    beach: '<path d="M2 19c2 0 2 1.5 4 1.5S8 19 10 19s2 1.5 4 1.5 2-1.5 4-1.5 2 1.5 4 1.5M12 15V5M4 10a8 8 0 0 1 16 0z"/>',
    nature: '<path d="M3 20l6.5-11 4 6.5L16 12l5 8z"/>',
    neighbourhood: '<path d="M3 21V9l6-4v16M9 21V5l6 3v13M15 21v-9l6 2v7M2 21h20"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    trash: '<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/>',
    up: '<path d="M6 15l6-6 6 6"/>', down: '<path d="M6 9l6 6 6-6"/>', left: '<path d="M15 18l-6-6 6-6"/>', right: '<path d="M9 6l6 6-6 6"/>',
    share: '<circle cx="18" cy="5" r="2.6"/><circle cx="6" cy="12" r="2.6"/><circle cx="18" cy="19" r="2.6"/><path d="M8.4 13.3l7.2 4.2M15.6 6.5l-7.2 4.2"/>',
    calendar: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/>',
    download: '<path d="M12 4v12M7 11l5 5 5-5M4 20h16"/>',
    sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>', moon: '<path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z"/>',
    partly: '<path d="M8 3v1.5M3.5 8H5M4.8 4.8l1 1M12.2 4.8l-1 1"/><path d="M5.5 10.5A3.5 3.5 0 0 1 11.6 7"/><path d="M9 20h9a3.5 3.5 0 0 0 .4-7A5.2 5.2 0 0 0 8.4 12 4 4 0 0 0 9 20z"/>',
    cloud: '<path d="M7 18h10a4 4 0 0 0 .5-8A6 6 0 0 0 6 9.5 4.3 4.3 0 0 0 7 18z"/>',
    rain: '<path d="M7 14h10a4 4 0 0 0 .5-8A6 6 0 0 0 6 5.5 4.3 4.3 0 0 0 7 14zM8 17l-1 3M12 17l-1 3M16 17l-1 3"/>',
    snow: '<path d="M7 14h10a4 4 0 0 0 .5-8A6 6 0 0 0 6 5.5 4.3 4.3 0 0 0 7 14z"/><path d="M8 18h.01M12 18h.01M16 18h.01M10 21h.01M14 21h.01" stroke-width="3"/>',
    storm: '<path d="M7 14h10a4 4 0 0 0 .5-8A6 6 0 0 0 6 5.5 4.3 4.3 0 0 0 7 14zM12 14l-2 4h4l-2 4"/>',
    fog: '<path d="M4 10h16M6 14h12M8 18h8M7 6h10"/>',
    user: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',
    wallet: '<path d="M3 7a2 2 0 0 1 2-2h13v4M3 7v11a2 2 0 0 0 2 2h15V9H5a2 2 0 0 1-2-2z"/><circle cx="16" cy="14.5" r="1.2"/>',
    list: '<path d="M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01"/>',
    map: '<path d="M9 4L3 6v14l6-2 6 2 6-2V4l-6 2zM9 4v14M15 6v14"/>',
    spark: '<path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z"/><path d="M19 15l.7 1.8 1.8.7-1.8.7L19 20l-.7-1.8-1.8-.7 1.8-.7z"/>',
    nav: '<path d="M3 11l18-8-8 18-2-8z"/>',
    check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
    x: '<path d="M6 6l12 12M18 6L6 18"/>',
    edit: '<path d="M4 20h4L19 9l-4-4L4 16zM14 6l4 4"/>',
    clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    walk: '<circle cx="13" cy="4" r="2"/><path d="M10 21l2-6-3-3 1-5 4 3 3 1M9 12l-3 2"/>',
    bus: '<rect x="5" y="3" width="14" height="14" rx="3"/><path d="M5 11h14M8 17l-2 3M16 17l2 3M8.5 14h.01M15.5 14h.01"/>',
    ext: '<path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/>',
    globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c3 3.5 3 14.5 0 18M12 3c-3 3.5-3 14.5 0 18"/>',
    lock: '<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
    dots: '<path d="M5 12h.01M12 12h.01M19 12h.01" stroke-width="3.2"/>',
    route: '<circle cx="6" cy="19" r="2"/><circle cx="18" cy="5" r="2"/><path d="M8 19h7.5a3.5 3.5 0 0 0 0-7h-7a3.5 3.5 0 0 1 0-7H16"/>',
    plane: '<path d="M2.5 13.5l7-1.5 4.5 7.5 2-.6-1.6-8.2 4.9-1.2a1.6 1.6 0 0 0-.7-3.1l-5 1L8.4 2.4l-2 .5 2.3 6.4-4.7 1-1.8-1.7-1.3.4z"/>',
    bed: '<path d="M3 19V6M3 14h18v5M21 14a3 3 0 0 0-3-3h-7v3"/><circle cx="7" cy="11" r="1.6"/>',
    note: '<path d="M5 3h10l4 4v14H5zM14 3v5h5M8 12h8M8 16h6"/>',
    gift: '<rect x="3" y="8" width="18" height="5" rx="1"/><path d="M5 13v8h14v-8M12 8v13M12 8C10 4 6 5 7.5 8M12 8c2-4 6-3 4.5 0"/>',
    target: '<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="3"/>',
    logout: '<path d="M15 4h4v16h-4M10 17l5-5-5-5M15 12H3"/>',
    copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3"/>',
    info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/>',
    send: '<path d="M4 12l16-8-6 16-2.5-6.5z"/>',
    undo: '<path d="M9 7L4 12l5 5M4 12h11a5 5 0 0 1 0 10h-2"/>',
    home: '<path d="M3 11l9-7 9 7v9a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z"/>',
    search: '<circle cx="11" cy="11" r="7"/><path d="M20 20l-4-4"/>',
    print: '<path d="M7 9V3h10v6M7 17H4v-6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v6h-3M7 14h10v7H7z"/>',
    star: '<path d="M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1-4.4-4.3 6.1-.9z"/>',
    heart: '<path d="M12 20s-7-4.4-9-9c-1.2-2.9.7-6 3.8-6 2 0 3.3 1.1 4.2 2.6C11.9 6.1 13.2 5 15.2 5c3.1 0 5 3.1 3.8 6-2 4.6-7 9-7 9z"/>',
    sunset: '<path d="M3 18h18M5.6 18a6.4 6.4 0 0 1 12.8 0M12 4v4M4.9 9.9l1.4 1.4M19.1 9.9l-1.4 1.4M8 21h8"/>',
    menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
    users: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0M16 4.5a3.5 3.5 0 0 1 0 7M18 13.5a6.5 6.5 0 0 1 3.5 6"/>',
    ticket: '<path d="M4 6h16v4a2 2 0 0 0 0 4v4H4v-4a2 2 0 0 0 0-4z"/>',
    camera: '<path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5"/>',
    bell: '<path d="M6 9a6 6 0 0 1 12 0c0 6 2.5 8 2.5 8h-17S6 15 6 9"/><path d="M10.2 20.5a2 2 0 0 0 3.6 0"/>'
  };
  OT.icon = (name, cls = '') => `<svg class="ic ${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${P[name] || P.pin}</svg>`;

  /* ---------- photos ---------- */
  // Wikimedia thumbnails come in standard widths; request a light one for cards and a larger one only where it is shown big.
  OT.thumb = (url, w) => {
    if (!url) return url;
    if (/upload\.wikimedia\.org|thumb\.wikimedia\.org/.test(url) && /\/\d+px-/.test(url)) return url.replace(/\/\d+px-/, `/${w}px-`);
    // Pictures from a place's own website go through wsrv.nl, a free image cache (no key): resized, and served
    // with the cross-origin header the map pins need to draw them.
    if (/^https?:\/\//i.test(url) && !/^https:\/\/[a-z0-9.-]*(wikimedia|wikipedia)\.org\//i.test(url) && !/^https:\/\/wsrv\.nl\//.test(url)) return `https://wsrv.nl/?url=${encodeURIComponent(url)}&w=${w}&we&output=webp&q=80`;
    return url;
  };
  // A small real map of the exact spot, for places without a photo (OpenStreetMap tiles, the point in the centre).
  OT.mapTiles = (lat, lon, { grid = 3, z = 16, icon = 'pin' } = {}) => {
    lat = Number(lat); lon = Number(lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return '';
    const n = 2 ** z, S = 200, r = lat * Math.PI / 180;
    const fx = (lon + 180) / 360 * n, fy = (1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2 * n;
    const half = Math.floor(grid / 2), tx0 = Math.floor(fx) - half, ty0 = Math.floor(fy) - half;
    let tiles = '';
    for (let j = 0; j < grid; j++) for (let i = 0; i < grid; i++) tiles += `<img src="https://tile.openstreetmap.org/${z}/${((tx0 + i) % n + n) % n}/${ty0 + j}.png" alt="" loading="lazy" decoding="async" onerror="this.style.visibility='hidden'" style="left:${i * S}px;top:${j * S}px">`;
    return `<div class="ph-map" aria-hidden="true"><div class="ph-tiles" style="width:${grid * S}px;height:${grid * S}px;left:calc(50% - ${((fx - tx0) * S).toFixed(1)}px);top:calc(50% - ${((fy - ty0) * S).toFixed(1)}px)">${tiles}</div><span class="ph-pin">${OT.icon(icon)}</span><small class="ph-osm">© OpenStreetMap</small></div>`;
  };
  OT.photoFail = img => {
    const w = img.parentNode; img.remove();
    const note = w && w.querySelector('.ph-note'); if (note) note.remove();
    if (w && w.dataset.geo && !w.querySelector('.ph-map')) { const [la, lo] = w.dataset.geo.split(','); w.insertAdjacentHTML('beforeend', OT.mapTiles(la, lo, { grid: w.dataset.big ? 5 : 3, icon: w.dataset.kind })); w.classList.add('has-map'); }
  };
  OT.photo = (url, kind, { cls = '', attrs = '', sizes = '320px', big = false, icon, geo, note = '' } = {}) => {
    const k = kind || 'sight';
    const g = geo && Number.isFinite(Number(geo[0])) && Number.isFinite(Number(geo[1])) ? `${Number(geo[0]).toFixed(6)},${Number(geo[1]).toFixed(6)}` : '';
    const img = url ? `<img src="${OT.esc(OT.thumb(url, big ? 960 : 500))}" srcset="${OT.esc(OT.thumb(url, 500))} 500w, ${OT.esc(OT.thumb(url, 960))} 960w" sizes="${sizes}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer" onload="this.classList.add('ok')" onerror="OT.photoFail(this)">` : '';
    const mapHtml = !url && g ? OT.mapTiles(geo[0], geo[1], { grid: big ? 5 : 3, icon: icon || k }) : '';
    return `<div class="ph-wrap k-${k} ${cls}${mapHtml ? ' has-map' : ''}" ${g ? `data-geo="${g}" data-kind="${OT.esc(icon || k)}"${big ? ' data-big="1"' : ''}` : ''} ${attrs}>${OT.icon(icon || k)}${img}${mapHtml}${url && note ? `<span class="ph-note" title="${OT.esc(note)}">${OT.icon('pin')}${OT.esc(note)}</span>` : ''}</div>`;
  };

  // A 360° street photo (Mapillary) carries "#pan=0.37": where the place sits across the panorama. Wherever such
  // a picture fills a frame, it is turned so that spot is in the middle instead of whatever was straight ahead.
  document.addEventListener('load', e => {
    const img = e.target;
    if (!(img instanceof HTMLImageElement)) return;
    const m = /#pan=([\d.]+)/.exec(img.currentSrc || img.src || '');
    if (!m) return;
    const W = img.clientWidth, H = img.clientHeight, r = img.naturalWidth / img.naturalHeight;
    if (!W || !H || !r) return;
    const iw = Math.max(W, H * r); // its width as drawn, filling the frame
    if (iw <= W + 1) return;
    const x = Number(m[1]) * iw - W / 2;
    img.style.objectPosition = `${Math.max(0, Math.min(100, (x / (iw - W)) * 100)).toFixed(1)}% 50%`;
  }, true);

  /* ---------- weather codes (WMO) ---------- */
  OT.wx = code => {
    const c = Number(code);
    if (c === 0) return { icon: 'sun', label: OT.t('Clear') };
    if (c <= 2) return { icon: 'partly', label: OT.t('Partly cloudy') };
    if (c === 3) return { icon: 'cloud', label: OT.t('Cloudy') };
    if (c === 45 || c === 48) return { icon: 'fog', label: OT.t('Fog') };
    if ((c >= 71 && c <= 77) || c === 85 || c === 86) return { icon: 'snow', label: OT.t('Snow') };
    if (c >= 95) return { icon: 'storm', label: OT.t('Thunderstorms') };
    if (c >= 51) return { icon: 'rain', label: OT.t('Rain') };
    return { icon: 'cloud', label: OT.t('Cloudy') };
  };
  OT.isWet = code => { const c = Number(code); return (c >= 51 && c <= 67) || (c >= 80 && c <= 82) || c >= 95 || (c >= 71 && c <= 77); };

  /* ---------- API ---------- */
  OT.api = async function (path, { method = 'GET', body, timeout = 30000 } = {}) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeout);
    let r;
    try {
      r = await fetch(path, { method, signal: ctl.signal, credentials: 'same-origin', headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
    } catch (e) {
      clearTimeout(timer);
      throw Object.assign(new Error(e.name === 'AbortError' ? OT.t('This is taking too long. Check your connection and try again.') : OT.t('You seem to be offline. Check your connection and try again.')), { code: 'NETWORK' });
    }
    clearTimeout(timer);
    let data = {};
    try { data = await r.json(); } catch {}
    if (!r.ok) throw Object.assign(new Error(OT.t(data.error || 'Request failed')), { code: data.code, status: r.status, data });
    return data;
  };

  let cfgP = null;
  OT.config = () => (cfgP = cfgP || OT.api('/api/public?action=config').catch(() => ({ accounts: false, billing: false, email: false, pricing: { month: 5.99, year: 39, trialDays: 7, currency: 'EUR' }, limits: null })));

  OT.user = null; OT.usage = null; OT.referrals = null;
  let meP = null;
  OT.me = function (force) {
    if (!meP || force) {
      meP = OT.api('/api/auth?action=me').then(d => { OT.user = d.user; OT.usage = d.usage || null; OT.referrals = d.referrals || null; document.dispatchEvent(new CustomEvent('ot:user')); return d.user; }).catch(() => { OT.user = null; return null; });
    }
    return meP;
  };
  OT.isPro = () => !!(OT.user && OT.user.plan === 'pro');

  /* ---------- referral + analytics ---------- */
  (function captureRef() {
    const ref = new URL(location.href).searchParams.get('ref');
    if (ref && /^[a-z0-9]{5,12}$/.test(ref)) LS.set('otatam_ref', { code: ref, at: Date.now() });
  })();
  OT.ref = () => { const r = LS.get('otatam_ref', null); return r && Date.now() - r.at < 60 * 86400000 ? r.code : null; };
  OT.anon = (() => { let a = LS.get('otatam_anon', null); if (!a) { a = Math.random().toString(36).slice(2) + Date.now().toString(36); LS.set('otatam_anon', a); } return a; })();
  OT.track = function (name, props) {
    try {
      const body = JSON.stringify({ name, props: props || null, anon: OT.anon });
      if (navigator.sendBeacon) navigator.sendBeacon('/api/public?action=event', new Blob([body], { type: 'application/json' }));
      else fetch('/api/public?action=event', { method: 'POST', headers: { 'content-type': 'application/json' }, body, keepalive: true });
      if (window.va) window.va('event', { name, data: props || {} });
    } catch {}
  };

  /* ---------- toasts ---------- */
  OT.toast = function (msg, { action, onAction, bad, ms = 4200 } = {}) {
    let host = document.querySelector('.toast-host');
    if (!host) { host = document.createElement('div'); host.className = 'toast-host'; host.setAttribute('role', 'status'); host.setAttribute('aria-live', 'polite'); document.body.appendChild(host); }
    const el = document.createElement('div');
    el.className = 'toast' + (bad ? ' bad' : '');
    el.innerHTML = `<span style="flex:1">${OT.esc(msg)}</span>${action ? `<button class="btn btn-go btn-sm">${OT.esc(action)}</button>` : ''}`;
    if (action) el.querySelector('button').onclick = () => { el.remove(); onAction && onAction(); };
    host.appendChild(el);
    setTimeout(() => el.remove(), ms);
  };

  /* ---------- modal ---------- */
  /* ---------- Calendar in the OTATAM style (replaces the browser's date picker) ---------- */
  const esc = (...a) => OT.esc(...a), t = (...a) => OT.t(...a);
  const isoOf = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const dateOf = s => { const [y, m, d] = String(s).split('-').map(Number); return new Date(y, (m || 1) - 1, d || 1); };
  // Renders an inline month calendar. o: { value, min, max, span, months, onPick }
  OT.calendar = (el, o = {}) => {
    o = Object.assign({ span: 1, months: 1 }, o);
    let view = dateOf(o.value || o.min || OT.today()); view.setDate(1);
    let focusIso = o.value || OT.today();
    const fmt = (opts, d) => new Intl.DateTimeFormat(OT.locale(), opts).format(d);
    const monthTitle = d => { const s = fmt({ month: 'long', year: 'numeric' }, d).replace(/\s*г\.?$/, ''); return s.charAt(0).toUpperCase() + s.slice(1); };
    const draw = () => {
      const wd = Array.from({ length: 7 }, (_, i) => fmt({ weekday: 'short' }, new Date(2024, 0, 1 + i)));
      const start = o.value ? dateOf(o.value) : null;
      const end = start ? new Date(start.getFullYear(), start.getMonth(), start.getDate() + Math.max(1, o.span) - 1) : null;
      const min = o.min ? dateOf(o.min) : null, max = o.max ? dateOf(o.max) : null;
      const today = OT.today();
      const canPrev = !min || new Date(view.getFullYear(), view.getMonth(), 0) >= min;
      let html = `<div class="cal-nav"><button type="button" class="cal-arrow" data-cal-nav="-1" aria-label="${esc(t('Previous month'))}"${canPrev ? '' : ' disabled'}>${OT.icon('left')}</button><button type="button" class="cal-arrow" data-cal-nav="1" aria-label="${esc(t('Next month'))}">${OT.icon('right')}</button></div><div class="cal-months">`;
      for (let k = 0; k < o.months; k++) {
        const m0 = new Date(view.getFullYear(), view.getMonth() + k, 1);
        const y = m0.getFullYear(), mo = m0.getMonth(), dim = new Date(y, mo + 1, 0).getDate(), lead = (m0.getDay() + 6) % 7;
        html += `<div class="cal-month"><div class="cal-title" aria-live="polite">${esc(monthTitle(m0))}</div><div class="cal-grid" role="grid" aria-label="${esc(monthTitle(m0))}">${wd.map(w => `<span class="cal-wd" aria-hidden="true">${esc(w)}</span>`).join('')}${'<span class="cal-c"></span>'.repeat(lead)}`;
        for (let d = 1; d <= dim; d++) {
          const day = new Date(y, mo, d), iso = isoOf(day), dow = (day.getDay() + 6) % 7;
          const dis = (min && day < min) || (max && day > max);
          const inR = start && day >= start && day <= end, isS = start && +day === +start, isE = end && +day === +end;
          const cls = ['cal-c', inR && 'in', isS && 's', isE && 'e', inR && (dow === 0 || d === 1) && 'rs', inR && (dow === 6 || d === dim) && 're', iso === today && 'today', dis && 'dis'].filter(Boolean).join(' ');
          html += `<span class="${cls}" role="gridcell"><button type="button" class="cal-d" data-iso="${iso}" tabindex="${iso === focusIso ? 0 : -1}" aria-label="${esc(fmt({ weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }, day))}" aria-pressed="${!!inR}"${dis ? ' disabled' : ''}>${d}</button></span>`;
        }
        html += '</div></div>';
      }
      el.innerHTML = html + '</div>';
      el.classList.add('cal');
      el.style.setProperty('--months', o.months);
    };
    const showFocus = () => {
      const f = dateOf(focusIso), first = new Date(view.getFullYear(), view.getMonth(), 1), last = new Date(view.getFullYear(), view.getMonth() + o.months, 0);
      if (f < first || f > last) { view = new Date(f.getFullYear(), f.getMonth() - (f > last ? o.months - 1 : 0), 1); }
      draw();
      const b = el.querySelector(`[data-iso="${focusIso}"]`); if (b) b.focus();
    };
    el.onclick = e => {
      const nav = e.target.closest('[data-cal-nav]');
      if (nav) { view = new Date(view.getFullYear(), view.getMonth() + Number(nav.dataset.calNav), 1); draw(); return; }
      const b = e.target.closest('[data-iso]');
      if (b && !b.disabled) { o.value = focusIso = b.dataset.iso; draw(); const nb = el.querySelector(`[data-iso="${focusIso}"]`); if (nb) nb.focus(); if (o.onPick) o.onPick(o.value); }
    };
    el.onkeydown = e => {
      const b = e.target.closest('[data-iso]'); if (!b) return;
      const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[e.key];
      const f = dateOf(focusIso);
      if (step) { e.preventDefault(); f.setDate(f.getDate() + step); }
      else if (e.key === 'PageUp' || e.key === 'PageDown') { e.preventDefault(); f.setMonth(f.getMonth() + (e.key === 'PageUp' ? -1 : 1)); }
      else if (e.key === 'Home' || e.key === 'End') { e.preventDefault(); f.setDate(f.getDate() + (e.key === 'Home' ? -((f.getDay() + 6) % 7) : 6 - (f.getDay() + 6) % 7)); }
      else return;
      if (o.min && f < dateOf(o.min)) return;
      focusIso = isoOf(f); showFocus();
    };
    draw();
    return {
      set(v) { o.value = focusIso = v; view = dateOf(v); view.setDate(1); draw(); },
      span(n) { o.span = n; draw(); },
      months(n) { if (n !== o.months) { o.months = n; draw(); } },
      focus() { showFocus(); }
    };
  };
  // Opens the calendar next to a field (a bottom sheet on phones).
  OT.pickDate = (anchor, { value, min, onPick }) => {
    document.querySelectorAll('.cal-pop').forEach(p => p.remove());
    const sheet = matchMedia('(max-width: 640px)').matches;
    const pop = document.createElement('div');
    pop.className = 'cal-pop' + (sheet ? ' sheet' : '');
    pop.innerHTML = `<div class="cal-pop-in" role="dialog" aria-modal="${sheet}" aria-label="${esc(t('Choose a date'))}"><div class="cal-host"></div><div class="cal-foot"><button type="button" class="btn btn-line btn-sm" data-today>${esc(t('Today'))}</button><button type="button" class="btn btn-sm" data-close>${esc(t('Close'))}</button></div></div>`;
    document.body.appendChild(pop);
    const box = pop.firstElementChild;
    const close = () => { pop.remove(); removeEventListener('resize', close); document.removeEventListener('keydown', onKey, true); document.removeEventListener('pointerdown', onDown, true); anchor.focus(); };
    const place = () => {
      if (sheet) return;
      const r = anchor.getBoundingClientRect(), h = box.offsetHeight, w = box.offsetWidth;
      const below = innerHeight - r.bottom > h + 12 || r.top < h + 12;
      box.style.top = Math.round(below ? r.bottom + 8 : r.top - h - 8) + 'px';
      box.style.left = Math.round(Math.max(12, Math.min(r.left, innerWidth - w - 12))) + 'px';
    };
    const cal = OT.calendar(pop.querySelector('.cal-host'), { value, min, onPick: v => { onPick(v); close(); } });
    pop.querySelector('[data-today]').onclick = () => { onPick(OT.today()); close(); };
    pop.querySelector('[data-close]').onclick = close;
    const onKey = e => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
    const onDown = e => { if (!box.contains(e.target) && e.target !== anchor && !anchor.contains(e.target)) close(); };
    document.addEventListener('keydown', onKey, true);
    document.addEventListener('pointerdown', onDown, true);
    addEventListener('resize', close);
    place(); cal.focus();
    return close;
  };
  // Every <input type="date"> becomes a field that opens the OTATAM calendar.
  OT.enhanceDate = inp => {
    if (inp.dataset.cal) return;
    inp.dataset.cal = '1';
    const min = inp.getAttribute('min');
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'input date-btn';
    btn.style.cssText = inp.style.cssText;
    btn.setAttribute('aria-haspopup', 'dialog');
    const show = () => { btn.innerHTML = `${OT.icon('calendar')}<span>${inp.value ? esc(OT.date(inp.value, Object.assign({ weekday: 'short', day: 'numeric', month: 'long' }, inp.value.slice(0, 4) !== OT.today().slice(0, 4) ? { year: 'numeric' } : {}))) : `<em>${esc(t('Pick a date'))}</em>`}</span>${OT.icon('down', 'chev')}`; };
    inp.type = 'hidden';
    inp.after(btn);
    show();
    btn.onclick = () => OT.pickDate(btn, { value: inp.value, min, onPick: v => { inp.value = v; show(); inp.dispatchEvent(new Event('input', { bubbles: true })); inp.dispatchEvent(new Event('change', { bubbles: true })); } });
  };
  const enhanceAll = root => root.querySelectorAll && root.querySelectorAll('input[type="date"]:not([data-cal])').forEach(OT.enhanceDate);
  new MutationObserver(list => list.forEach(m => m.addedNodes.forEach(n => n.nodeType === 1 && (n.matches('input[type="date"]') ? OT.enhanceDate(n) : enhanceAll(n))))).observe(document.documentElement, { childList: true, subtree: true });
  document.addEventListener('DOMContentLoaded', () => enhanceAll(document));

  OT.modal = function (html, { wide = false, onClose, label = '' } = {}) {
    const back = document.createElement('div');
    back.className = 'modal-back';
    back.innerHTML = `<div class="modal${wide ? ' wide' : ''}" role="dialog" aria-modal="true" aria-label="${OT.esc(label)}"><button class="icon-btn modal-x" data-close aria-label="${OT.esc(OT.t('Close'))}">${OT.icon('x')}</button>${html}</div>`;
    const prev = document.activeElement;
    const close = () => { back.remove(); document.removeEventListener('keydown', onKey); document.body.style.overflow = ''; prev && prev.focus && prev.focus(); onClose && onClose(); };
    const onKey = e => { if (e.key === 'Escape') close(); };
    back.addEventListener('click', e => { if (e.target === back || e.target.closest('[data-close]')) close(); });
    document.addEventListener('keydown', onKey);
    document.body.appendChild(back);
    document.body.style.overflow = 'hidden';
    const first = back.querySelector('input,textarea,select,button:not([data-close])');
    setTimeout(() => first && first.focus(), 30);
    return { el: back.querySelector('.modal'), close };
  };

  /* ---------- auth modal (shared) ---------- */
  OT.authModal = async function ({ mode = 'signup', reason = '' } = {}) {
    const cfg = await OT.config();
    if (!cfg.accounts) { OT.toast(OT.t('Accounts are being switched on. Your trips stay saved on this device meanwhile.')); return null; }
    return new Promise(resolve => {
      let done = false;
      const m = OT.modal(`<div class="auth">
        <h2>${OT.esc(mode === 'login' ? OT.t('Welcome back') : OT.t('Create your free account'))}</h2>
        <p class="muted small" style="margin:0 0 16px">${OT.esc(reason || (mode === 'login' ? OT.t('Sign in to see your saved trips on any device.') : OT.t('Save trips, open them on any device and share them with your travel companions.')))}</p>
        <form class="stack" novalidate>
          <label class="field" data-signup><span>${OT.esc(OT.t('Name'))}</span><input class="input" name="name" autocomplete="given-name" maxlength="60"></label>
          <label class="field"><span>${OT.esc(OT.t('Email'))}</span><input class="input" name="email" type="email" autocomplete="email" required></label>
          <label class="field"><span>${OT.esc(OT.t('Password'))}</span><input class="input" name="password" type="password" autocomplete="${mode === 'login' ? 'current-password' : 'new-password'}" minlength="8" required><small class="hint" data-signup>${OT.esc(OT.t('At least 8 characters.'))}</small></label>
          <p class="err" role="alert" hidden></p>
          <button class="btn btn-ink btn-lg" type="submit" style="width:100%">${OT.esc(mode === 'login' ? OT.t('Sign in') : OT.t('Create account'))}</button>
          <div class="auth-alt small">
            <button type="button" class="link" data-switch>${OT.esc(mode === 'login' ? OT.t('New here? Create an account') : OT.t('Already have an account? Sign in'))}</button>
            ${cfg.email && mode === 'login' ? `<button type="button" class="link" data-forgot>${OT.esc(OT.t('Forgot password?'))}</button>` : ''}
          </div>
        </form></div>`, { label: OT.t('Account'), onClose: () => { if (!done) resolve(null); } });
      const f = m.el.querySelector('form');
      if (mode === 'login') m.el.querySelectorAll('[data-signup]').forEach(x => x.remove());
      m.el.querySelector('[data-switch]').onclick = () => { done = true; m.close(); OT.authModal({ mode: mode === 'login' ? 'signup' : 'login', reason }).then(resolve); };
      const fg = m.el.querySelector('[data-forgot]');
      if (fg) fg.onclick = async () => {
        const email = f.email.value.trim();
        const err = f.querySelector('.err');
        if (!email) { err.hidden = false; err.textContent = OT.t('Enter your email first, then tap “Forgot password?”.'); return; }
        try { await OT.api('/api/auth?action=forgot', { method: 'POST', body: { email } }); err.hidden = false; err.style.color = 'var(--ok)'; err.textContent = OT.t('If an account exists for this email, a reset link is on its way.'); } catch (e) { err.hidden = false; err.textContent = e.message; }
      };
      f.onsubmit = async e => {
        e.preventDefault();
        const err = f.querySelector('.err'); err.hidden = true;
        const btn = f.querySelector('button[type=submit]'); btn.disabled = true;
        try {
          const body = { email: f.email.value.trim(), password: f.password.value, name: f.name ? f.name.value.trim() : undefined, lang: OT.lang, ref: OT.ref() };
          const d = await OT.api('/api/auth?action=' + (mode === 'login' ? 'login' : 'signup'), { method: 'POST', body });
          OT.user = d.user; done = true; m.close();
          await OT.me(true);
          if (OT.user && OT.user.lang && OT.user.lang !== OT.lang && mode === 'login') OT.setLang(OT.user.lang);
          resolve(OT.user);
        } catch (ex) { err.hidden = false; err.textContent = ex.message; btn.disabled = false; }
      };
    });
  };

  /* ---------- checkout ---------- */
  OT.startCheckout = async function (interval = 'year') {
    const cfg = await OT.config();
    if (!cfg.billing) { OT.toast(OT.t('Payments are being switched on. Please check back very soon.')); return; }
    if (!OT.user) { const u = await OT.authModal({ mode: 'signup', reason: OT.t('Create a free account first — then you can start your Pro trial.') }); if (!u) return; }
    if (OT.isPro()) { location.href = '/app#/account'; return; }
    try {
      const d = await OT.api('/api/billing?action=checkout', { method: 'POST', body: { interval } });
      location.href = d.url;
    } catch (e) { OT.toast(e.message, { bad: true }); }
  };

  /* ---------- header behaviour ---------- */
  OT.bindHeader = function () {
    const bar = document.querySelector('.topbar');
    if (bar) { const on = () => bar.classList.toggle('scrolled', scrollY > 8); on(); addEventListener('scroll', on, { passive: true }); }
  };

  // Text about paid plans (trial, card charges) only shows once payments are switched on.
  OT.hidePaidText = async function () {
    const cfg = await OT.config().catch(() => null);
    if (cfg && !cfg.billing) document.querySelectorAll('[data-billing]').forEach(el => { el.hidden = true; });
  };

  document.addEventListener('DOMContentLoaded', () => { OT.applyI18n(); OT.bindHeader(); if (document.querySelector('[data-billing]')) OT.hidePaidText(); });
})();
