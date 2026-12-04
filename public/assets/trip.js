/* OTATAM trip workspace: itinerary editor, map, today mode, budget, bookings, checklist, AI assistant, sharing, exports. */
(function () {
  const OT = window.OT, A = OT.App, t = OT.t, esc = OT.esc, I = OT.icon;
  const $ = (s, r = document) => r.querySelector(s), $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const TILE = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';

  let T = null, TID = null, SHARE = null, tab = 'plan', root = null, readOnly = false, offline = false;
  let map = null, layer = null, rlayer = null, routeRedraw = 0, mapFilter = 'all', mapAuto = true, dayObserver = null, markers = new Map();
  // Vector map state: GL is null until we know whether this browser gets the branded map.
  let GL = null, glWait = false, glReady = false, glLang = '', glPop = null, glHl = '', glAnim = 0, glDraw = 0, glCard = null, glCardStop = null, pinTimer = 0;
  const PHOTO_V = A.PHOTO_V; // photo-matching method version; stops checked with an older one are re-checked
  const calm = () => !!(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches);
  const okLL = s => s && Number.isFinite(Number(s.lat)) && Number.isFinite(Number(s.lon));
  const mapResize = () => { if (map) { if (map.invalidateSize) map.invalidateSize(); else map.resize(); } };
  let saveTimer = null, saveState = 'saved', pendingSave = false;
  let undo = null, chat = [], gpsWatch = null, aiOpen = false;

  /* ---------------- data helpers ---------------- */
  function normalize(tr) {
    tr.days = (tr.days || []).map((d, i) => ({ id: d.id || OT.uid('d'), title: d.title || t('Day {n}', { n: i + 1 }), area: d.area || '', notes: d.notes || '', stops: (d.stops || []).map(s => ({ ...s, id: s.id || OT.uid('s') })) }));
    tr.budget = tr.budget || { total: 0, currency: 'EUR' };
    tr.budget.expenses = tr.budget.expenses || [];
    migrateBudget(tr.budget);
    if (tr.watch && typeof tr.watch !== 'object') tr.watch = null;
    tr.bookings = tr.bookings || [];
    if (!Array.isArray(tr.checklist)) tr.checklist = readOnly ? [] : seedChecklist(tr);
    tr.weather = tr.weather || { mode: 'none', daily: [] };
    return tr;
  }
  const dayDate = i => (T.startDate ? OT.addDays(T.startDate, i) : null);
  const dayWx = i => { const d = dayDate(i); return d && T.weather && (T.weather.daily || []).find(x => x.date === d); };
  const allStops = () => T.days.flatMap((d, di) => d.stops.map((s, si) => ({ s, di, si })));
  // Guests see the first days of a plan; the rest opens with a free account (only when accounts exist).
  const GUEST_DAYS = 2;
  const lockedDay = di => !readOnly && !OT.user && !!(A.cfg && A.cfg.accounts) && di >= GUEST_DAYS;
  const anyLocked = () => T.days.some((d, di) => lockedDay(di));
  // Pro on this trip: Pro itself, or a free account's first-trip Pro. Walls only appear when they can be opened.
  const walls = () => !!(A.cfg && A.cfg.accounts);
  const tripPro = () => !walls() || A.tripPro(T);
  const tierNow = () => OT.user ? (OT.isPro() ? 'pro' : 'free') : 'guest';
  const tripEditLimit = () => { if (A.tripPro(T)) return null; const l = ((A.cfg && A.cfg.limits) || {})[tierNow()]; return l && l.tripEdits != null ? l.tripEdits : null; };
  const canClaim = () => !!(OT.user && OT.user.trialAvailable && A.isUuid(TID));
  const proWall = (reason, feature) => A.upgrade(reason, feature, { onTrial: canClaim() ? claimTrial : null });
  async function claimTrial() {
    if (!canClaim()) throw new Error(t('Save this trip to your account first.'));
    const r = await OT.api('/api/trips?id=' + TID + '&action=trial', { method: 'POST', body: {} });
    OT.user.trialTrip = r.trialTrip; OT.user.trialAvailable = false;
    if (!T.id) T.id = r.trialTrip;
    OT.toast(t('Pro is on for this trip. Enjoy!'));
    render();
  }
  async function unlockDays() {
    const u = await OT.authModal({ mode: 'signup', reason: t('Create a free account to see the whole plan. Your first trip includes Pro.') });
    if (u) A.afterAuth();
  }
  const gmaps = (lat, lon) => `https://www.google.com/maps/search/?api=1&query=${lat},${lon}`;
  const gdir = (s, mode = 'walking') => `https://www.google.com/maps/dir/?api=1&destination=${s.lat},${s.lon}&travelmode=${mode}`;
  const ios = /iPad|iPhone|iPod|Macintosh/.test(navigator.userAgent) && 'ontouchend' in document;

  function legInfo(a, b) {
    const km = OT.km(a.lat, a.lon, b.lat, b.lon) * 1.3;
    if (km <= 2.2) return { mode: 'walking', icon: 'walk', min: Math.max(2, Math.round(km / 4.6 * 60)), km };
    return { mode: 'transit', icon: 'bus', min: Math.round(km / 18 * 60 + 8), km };
  }

  function seedChecklist(tr) {
    const L = [t('Passport or ID card'), t('Travel insurance'), t('Bank card that works abroad'), t('Phone charger and power bank')];
    (tr.days || []).flatMap(d => d.stops || []).filter(s => s.book).slice(0, 8).forEach(s => L.push(t(s.kind === 'food' || ['breakfast', 'lunch', 'dinner'].includes(s.role) ? 'Reserve a table: {x}' : 'Book tickets: {x}', { x: s.name })));
    if ((tr.weather?.daily || []).some(d => OT.isWet(d.code))) L.push(t('Umbrella or rain jacket'));
    L.push(t('Book your stay'));
    if (tr.departure) L.push(t('Book transport from {a} to {b}', { a: tr.departure, b: A.destName(tr.destination) }));
    return L.map(text => ({ id: OT.uid('c'), text, done: false }));
  }

  /* ---------------- saving ---------------- */
  function setSave(s) {
    saveState = s;
    const el = root && $('.save-state', root);
    if (!el) return;
    const map = { saving: [t('Saving…'), ''], saved: [t('Saved'), ''], error: [t('Not saved — retrying'), 'bad'], offline: [t('Offline — changes kept on this device'), 'bad'] };
    const [label, cls] = map[s] || map.saved;
    el.className = 'save-state ' + cls;
    el.hidden = s === 'saved';
    el.innerHTML = esc(label);
  }
  function scheduleSave() {
    if (readOnly) return;
    T.updatedAt = new Date().toISOString();
    pendingSave = true; setSave('saving');
    clearTimeout(saveTimer);
    saveTimer = setTimeout(flushSave, 900);
  }
  async function flushSave() {
    clearTimeout(saveTimer);
    if (!pendingSave || !T || readOnly) return;
    pendingSave = false;
    const id = TID, trip = T;
    try { await A.Store.save(id, trip); if (T === trip) setSave('saved'); }
    catch (e) {
      if (A.isUuid(id)) OT.LS.set('otatam_cache_' + id, { trip });
      setSave(e.code === 'NETWORK' ? 'offline' : 'error');
      pendingSave = true; saveTimer = setTimeout(flushSave, 8000);
    }
  }
  addEventListener('beforeunload', e => { if (pendingSave) { flushSave(); e.preventDefault(); e.returnValue = ''; } });
  function mutate(fn, { full = false, map: redraw = true } = {}) {
    fn(T);
    scheduleSave();
    if (full) render(); else renderMain();
    if (redraw) drawMap();
  }

  /* ---------------- entry points ---------------- */
  A.leaveTrip = function () {
    if (pendingSave) flushSave();
    stopGps();
    if (map) { map.remove(); map = null; layer = null; markers.clear(); }
    if (tour) { cancelAnimationFrame(tour.raf); tour = null; }
    glReady = false; glPop = null; glCard = null; cancelAnimationFrame(glAnim); cancelAnimationFrame(glDraw);
    aiOpen = false; root = null;
  };

  A.trip = async function (id, params) {
    const v = $('#view');
    v.innerHTML = A.loading(t('Opening your trip…'));
    readOnly = false; TID = id; travel = {}; tab = params.get('tab') || 'plan'; mapFilter = 'all'; mapAuto = true; chat = []; undo = null;
    autoTour = { key: id, fresh: params.get('new') === '1', tried: false };
    try {
      const r = await A.Store.get(id);
      T = normalize(r.trip); SHARE = r.shareId || null; offline = !!r.offline;
    } catch (e) {
      v.innerHTML = `<div class="page"><div class="empty-state"><h1 class="h2">${esc(e.status === 404 ? t('Trip not found') : t('This trip couldn’t be opened'))}</h1><p class="lead">${esc(e.status === 404 ? t('It may have been deleted, or it was saved on another device without an account.') : e.message)}</p><a class="btn btn-ink" href="#/">${esc(t('Back to my trips'))}</a></div></div>`;
      return;
    }
    document.title = `${T.title} — OTATAM`;
    render();
    if (params.get('new') === '1') {
      history.replaceState(null, '', '#/trip/' + id);
      OT.toast(t('Your trip is ready. Tap any stop to see details, or ask OTATAM to change something.'), { ms: 6000 });
    }
  };

  A.shared = async function (shareId) {
    const v = $('#view');
    v.innerHTML = A.loading();
    readOnly = true; TID = null; tab = 'plan'; mapFilter = 'all';
    autoTour = { key: 'shared:' + shareId, fresh: false, tried: false };
    try {
      const d = await OT.api('/api/public?action=shared&id=' + encodeURIComponent(shareId));
      if (!d || !d.trip) throw new Error('not shared');
      T = normalize(d.trip);
      if (d.ref && !OT.ref()) OT.LS.set('otatam_ref', { code: d.ref, at: Date.now() });
      document.title = `${T.title} — OTATAM`;
      render(d.author);
    } catch (e) {
      v.innerHTML = `<div class="page"><div class="empty-state"><h1 class="h2">${esc(t('This trip is no longer shared'))}</h1><p class="lead">${esc(t('Ask the person who sent it for a new link — or plan your own trip in under a minute.'))}</p><a class="btn btn-go btn-lg" href="/app#/new">${esc(t('Plan my own trip'))}</a></div></div>`;
    }
  };

  /* ---------------- shell ---------------- */
  const TABS = [['plan', 'Itinerary', 'route'], ['today', 'Today', 'target'], ['budget', 'Budget', 'wallet'], ['bookings', 'Bookings', 'ticket'], ['checklist', 'Checklist', 'list']];
  function render(author) {
    const v = $('#view');
    const end = T.startDate ? OT.addDays(T.startDate, Math.max(0, T.days.length - 1)) : null;
    const dates = T.startDate ? `${OT.date(T.startDate, { day: 'numeric', month: 'short' })} – ${OT.date(end, { day: 'numeric', month: 'short' })}` : '';
    const tabs = readOnly ? [['plan', 'Itinerary', 'route']] : TABS;
    v.innerHTML = `<div class="trip${tab === 'map' ? ' show-map' : ''}" data-on="${tab}">
      <div class="trip-head">
        ${readOnly ? '' : `<a class="icon-btn" href="#/" aria-label="${esc(t('My trips'))}">${I('left')}</a>`}
        <div style="flex:1;min-width:220px">
          ${readOnly ? `<h1>${esc(T.title)}</h1>` : `<button class="title-btn" data-act="edit-trip"><h1>${esc(T.title)}</h1>${I('edit')}</button>`}
          <div class="trip-meta">${esc([A.destName(T.destination), dates, OT.pl(T.travellers || 1, 'traveller'), author ? t('Shared by {n}', { n: author }) : ''].filter(Boolean).join(' · '))}</div>
        </div>
        <div class="row">${readOnly ? '' : `<span class="save-state"></span>${A.cfg && A.cfg.accounts === false ? '' : `<button class="btn btn-line btn-sm" data-act="share" aria-label="${esc(t('Share'))}">${I('share')}<span class="lbl">${esc(t('Share'))}</span></button>`}<button class="btn btn-line btn-sm" data-act="export" aria-label="${esc(t('Export'))}">${I('download')}<span class="lbl">${esc(t('Export'))}</span></button>`}</div>
      </div>
      <nav class="trip-tabs${readOnly ? ' solo' : ''}" role="tablist">${tabs.map(([k, l, ic]) => `<button role="tab" class="tab-${k}" aria-selected="${tab === k}" data-tab="${k}">${I(ic)}<span>${esc(t(l))}</span></button>` + (k === 'plan' ? `<button role="tab" class="map-tab" aria-selected="${tab === 'map'}" data-tab="map">${I('map')}<span>${esc(t('Map'))}</span></button>` : '')).join('')}${readOnly ? '' : `<button class="more-tab" data-act="more-tabs" aria-haspopup="dialog" aria-selected="${tab === 'bookings' || tab === 'checklist'}">${I('dots')}<span>${esc(t('More'))}</span></button>`}</nav>
      <div class="trip-body"><section class="trip-main" id="tmain"></section><aside class="trip-map" aria-label="${esc(t('Map'))}"><div class="map-filter"></div><div class="map" id="tmap"></div></aside></div>
      ${readOnly ? '' : `<button class="ai-fab" data-act="ai" aria-label="${esc(t('Ask OTATAM'))}">${I('spark')}<span class="lbl">${esc(t('Ask OTATAM'))}</span></button>`}
    </div>
    ${readOnly ? `<div class="shared-cta"><div class="wrap"><p>${esc(t('Like this plan? Make it yours, or plan your own trip in under a minute — free.'))}</p><button class="btn btn-line btn-sm" data-act="copy-shared" style="background:transparent;color:#fff;border-color:rgba(255,255,255,.4)">${esc(t('Copy to my trips'))}</button><a class="btn btn-go" href="/app#/new">${esc(t('Plan my own trip'))}</a></div></div>` : ''}`;
    root = $('.trip', v);
    root.addEventListener('click', onClick);
    root.addEventListener('change', onChange);
    root.addEventListener('input', onInput);
    bindDnD();
    $$('[data-tab]', root).forEach(b => b.onclick = () => switchTab(b.dataset.tab));
    setSave(offline ? 'offline' : 'saved');
    renderMain();
    drawMap();
    if (tab === 'map') requestAnimationFrame(() => { setMapTop(); mapResize(); });
    if (aiOpen) openAI();
    backfillPhotos();
  }

  // Trips made before photo search existed (or whose photo failed) get real photos fetched once.
  let photoRun = 0;
  // Finds photos for stops that have none, and upgrades stops picked before the photo ranking existed
  // (imgV < 3) to the most beautiful photo of that place. Each stop is asked about once per visit.
  const photoAsked = new Set();
  async function backfillPhotos() {
    const run = ++photoRun, trip = T;
    // The trip's cover (chosen when the plan was made) gets the same safety check, once per device.
    const cov = T.destination && T.destination.image;
    if (cov) A.checkPhotos([cov]).then(ok => {
      if (ok[cov] !== false || trip !== T || T.destination.image !== cov) return;
      delete T.destination.image;
      if (readOnly) renderMain(); else mutate(() => {}, { map: false });
    });
    for (let round = 0; round < 3; round++) {
      // Also stops still without any picture: they get the nearest Wikipedia place's photo, labelled as such.
      // A stop that got nothing is asked again after a few days (a source may have been slow or added since).
      const stale = s => s.imgTried === 2 && Date.now() - (Number(s.imgTriedAt) || 0) > 3 * 864e5;
      const need = allStops().map(x => x.s).filter(s => !photoAsked.has(s.id) && ((!s.image && (s.imgTried !== 2 || stale(s))) || (s.imgV !== PHOTO_V && s.imgTried !== PHOTO_V))).slice(0, 24);
      if (!need.length) return;
      need.forEach(s => photoAsked.add(s.id));
      let r;
      try {
        r = await OT.api('/api/search?type=photos', { method: 'POST', body: { items: need.map(s => ({ id: s.id, name: s.name, lat: s.lat, lon: s.lon, wikidata: s.wikidata, wiki: s.wiki, q: s.q || `${s.name}, ${T.destination.searchName || T.destination.name}`, kind: s.kind, role: s.role || null, image: s.image || null, imageSource: s.imageSource || null, osm: s.osm || null, website: s.website || null })) }, timeout: 30000 });
      } catch { return; }
      if (run !== photoRun || trip !== T) return;
      let changed = false;
      need.forEach(s => {
        const p = r.photos && r.photos[s.id];
        if (!p) { if (!s.image) { s.imgTried = 2; s.imgTriedAt = Date.now(); changed = true; } return; }
        if (s.near) { delete s.near; delete s.nearTried; changed = true; } // pictures of other places nearby are no longer shown
        if (p.imgV !== PHOTO_V) return;
        if (p.image && p.image !== s.image) { Object.assign(s, { image: p.image, imageSource: p.imageSource, imagePage: p.imagePage, imageBy: p.imageBy }); changed = true; }
        // The re-check found the old photo doesn't belong to the place: drop it (a 3D view of the spot shows instead).
        if (!p.image && s.image) { Object.assign(s, { image: null, imageSource: null, imagePage: null, imageBy: null }); changed = true; }
        if (s.imgV !== PHOTO_V) { s.imgV = PHOTO_V; changed = true; }
        if (!s.image && (s.imgTried !== 2 || stale(s))) { s.imgTried = 2; s.imgTriedAt = Date.now(); changed = true; }
      });
      if (changed) { if (readOnly) renderMain(); else mutate(() => {}, { map: false }); }
    }
  }
  // A photo much wider or taller than its frame (a panorama, a tall strip) would be cropped into a blurry slice:
  // it is shown whole instead, on a soft blurred copy of itself.
  document.addEventListener('load', e => {
    const img = e.target;
    if (!(img instanceof HTMLImageElement) || img.classList.contains('ph-shot') || !root || !root.contains(img)) return;
    const wrap = img.parentElement;
    if (!wrap || !wrap.classList.contains('ph-wrap') || !wrap.closest('.stop-pic')) return;
    if (/#pan=/.test(img.currentSrc || img.src || '')) return; // a 360° street photo, already turned towards the place
    const w = wrap.clientWidth, h = wrap.clientHeight;
    if (!img.naturalWidth || !img.naturalHeight || !w || !h) return;
    const r = img.naturalWidth / img.naturalHeight, b = w / h;
    const fit = r > b * 1.9 || r < b * 0.55;
    wrap.classList.toggle('fit', fit);
    if (fit) wrap.style.setProperty('--bg', `url("${String(img.currentSrc || img.src).replace(/"/g, '%22')}")`);
  }, true);
  document.addEventListener('error', e => {
    const img = e.target;
    if (!(img instanceof HTMLImageElement) || !T || !root || !root.contains(img)) return;
    const card = img.closest('[data-hl]');
    const f = card && findStop(card.dataset.hl);
    if (f && f.s.image && f.s.imgTried !== 2) { f.s.image = null; clearTimeout(backfillPhotos.t); backfillPhotos.t = setTimeout(backfillPhotos, 400); }
  }, true);

  function switchTab(k) {
    tab = k;
    $$('[data-tab]', root).forEach(b => b.setAttribute('aria-selected', String(b.dataset.tab === k)));
    const more = $('.more-tab', root); if (more) more.setAttribute('aria-selected', String(k === 'bookings' || k === 'checklist'));
    root.dataset.on = k;
    // On phones every tab starts at the top, and the map fills the space between the header and the tab bar.
    if (innerWidth <= 980) { scrollTo(0, 0); setMapTop(); }
    root.classList.toggle('show-map', k === 'map');
    if (k !== 'map') renderMain();
    if (map) setTimeout(() => { mapResize(); fitMap(); if (k === 'map') maybeAutoTour(); }, 60);
    if (k !== 'today') stopGps();
  }

  function setMapTop() {
    if (!root) return;
    const tabs = $('.trip-tabs', root), head = $('.trip-head', root);
    // Tabs sit under the header on tablets and at the bottom of the screen on phones.
    const above = tabs && getComputedStyle(tabs).position !== 'fixed' ? tabs : head;
    if (above) root.style.setProperty('--map-top', Math.max(0, Math.round(above.getBoundingClientRect().bottom)) + 'px');
  }
  addEventListener('resize', () => { if (root && root.isConnected && tab === 'map') { setMapTop(); mapResize(); } });

  // A field edited right before a click commits on blur; re-rendering then would swallow the click,
  // so while a pointer is down the redraw waits until the click has been handled.
  let rendering = false, pointerIsDown = false, renderLater = false;
  addEventListener('pointerdown', () => { pointerIsDown = true; }, true);
  addEventListener('pointerup', () => { pointerIsDown = false; setTimeout(() => { if (renderLater) { renderLater = false; renderMain(); } }, 0); }, true);
  addEventListener('pointercancel', () => { pointerIsDown = false; }, true);
  function renderMain() {
    if (pointerIsDown) { renderLater = true; return; }
    if (rendering) return;
    rendering = true;
    try { renderMainNow(); } finally { rendering = false; }
  }
  function renderMainNow() {
    const m = root && $('#tmain', root);
    if (!m) return;
    if (tab === 'plan' || tab === 'map') { m.innerHTML = planHTML(); watchDays(); }
    else if (tab === 'today') m.innerHTML = tripPro() ? todayHTML() : todayLockedHTML();
    // Stops without a photo of their own: a 3D view of their exact spot, drawn as each card comes into view.
    if (tab === 'plan' || tab === 'map' || tab === 'today') OT.hydrateShots && OT.hydrateShots(m);
    else if (tab === 'budget') m.innerHTML = budgetHTML();
    else if (tab === 'bookings') { m.innerHTML = bookingsHTML(); autoCheck(); }
    else if (tab === 'checklist') m.innerHTML = checklistHTML();
  }

  /* ---------------- PLAN ---------------- */
  function weatherStrip() {
    const w = T.weather || {};
    if (!w.daily || !w.daily.length) return '';
    const note = w.mode === 'last-year' ? t('Last year on these dates') : '';
    return `<div class="wx-strip" title="${esc(t('Source: Open-Meteo.'))}">${w.daily.slice(0, 14).map(d => { const x = OT.wx(d.code); return `<div class="wx-day ${OT.isWet(d.code) ? 'wet' : ''}" title="${esc(x.label)}"><span>${esc(OT.date(d.date, { weekday: 'short' }))}</span>${I(x.icon)}<b>${Math.round(d.max)}°</b></div>`; }).join('')}${note ? `<span class="wx-note">${esc(note)}</span>` : ''}</div>`;
  }

  const dur = m => { m = Number(m) || 60; const h = Math.floor(m / 60), r = m % 60; const H = OT.lang === 'bg' ? 'ч' : 'h', M = OT.lang === 'bg' ? 'мин' : 'min'; return h ? (r ? `${h} ${H} ${r} ${M}` : `${h} ${H}`) : `${r} ${M}`; };

  // What each stop is for in the day, as a tour operator would label it.
  const ROLE = { breakfast: ['Breakfast', 'cafe'], lunch: ['Lunch', 'food'], coffee: ['Coffee & dessert', 'cafe'], shopping: ['Souvenirs & markets', 'gift'], sunset: ['Sunset', 'sunset'], dinner: ['Dinner', 'food'], evening: ['Evening out', 'nightlife'] };
  const clockOf = m => `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(Math.round(m) % 60).padStart(2, '0')}`;
  const DINNER = { ES: 21 * 60, PT: 20 * 60, IT: 20 * 60, GR: 20 * 60 + 30, HR: 20 * 60, ME: 20 * 60, CY: 20 * 60 };
  function sunsetOf(di) { const w = dayWx(di); const m = w && /T(\d{2}):(\d{2})/.exec(w.sunset || ''); return m ? +m[1] * 60 + +m[2] : null; }
  /** A suggested time for every stop: the day starts at 9:30, walking or transit between stops is counted,
   *  lunch waits for 12:30, the sunset stop is timed to the real sunset and dinner to local habits. */
  function schedule(d, di) {
    const out = new Map(), sun = sunsetOf(di), cc = String(T.destination && T.destination.countryCode || '').toUpperCase();
    const anchor = s => s.role === 'breakfast' ? 8 * 60 + 30 : s.role === 'lunch' || s.slot === 'lunch' ? 12 * 60 + 30 : s.role === 'sunset' ? (sun ? sun - 35 : 17 * 60 + 30) : s.role === 'dinner' ? Math.max(DINNER[cc] || 19 * 60 + 30, sun ? sun + 30 : 0) : s.slot === 'evening' ? 18 * 60 : null;
    let clock = d.stops[0] && d.stops[0].role === 'breakfast' ? 8 * 60 + 30 : 9 * 60 + 30;
    d.stops.forEach((s, i) => {
      if (i) clock += legInfo(d.stops[i - 1], s).min + 5;
      const a = anchor(s);
      if (a != null && clock < a) clock = a;
      out.set(s.id, Math.round(clock / 5) * 5);
      clock += Number(s.minutes) || 60;
    });
    return out;
  }
  /** Opening hours on one date (public holidays at the destination included); shared with the planner. */
  const holidayOf = iso => window.OTCal ? OTCal.holidayOn(iso, T.destination && T.destination.countryCode, T.destination && T.destination.admin) : null;
  function hoursOn(spec, iso) {
    return window.OTCal ? OTCal.hoursOn(spec, iso, !!holidayOf(iso)) : null;
  }
  /** A stop's hours on its day. On Christmas Day and New Year's Day museums, markets and shops count as closed
   *  unless their hours name public holidays, the same rule the planner uses. */
  function stopHours(s, iso) {
    const h = hoursOn(s.hours, iso);
    if (window.OTCal && OTCal.bigClosure(iso) && (s.kind === 'museum' || s.kind === 'shopping' || s.role === 'shopping') && !(h && h.open && /\bPH\b/.test(s.hours || ''))) return { closed: true };
    return h;
  }

  function stopHTML(s, di, si, n, last, at) {
    const kind = A.KIND[s.kind] ? s.kind : 'sight';
    return `<li class="stop ${s.done ? 'done' : ''} ${last ? 'last' : ''}" ${readOnly ? '' : 'draggable="true"'} data-d="${di}" data-s="${si}" id="stop-${esc(s.id)}">
      <div class="rail"><i class="num">${n}</i></div>
      <article class="stop-card k-${kind}" data-hl="${esc(s.id)}">
        <div class="stop-pic">
          ${OT.photo((A.stopPic(s, T) || {}).url, kind, { cls: 'stop-media', note: (A.stopPic(s, T) || {}).note, attrs: `data-act="details" data-d="${di}" data-s="${si}" aria-hidden="true"`, sizes: '(max-width:640px) 100vw, 600px', geo: [s.lat, s.lon] })}
          <span class="pic-time">${at != null ? `≈${clockOf(at)}` : esc(t(A.SLOT[s.slot] || 'Anytime'))}</span>
          ${ROLE[s.role] ? `<span class="pic-role r-${esc(s.role)}">${I(ROLE[s.role][1])}${esc(t(ROLE[s.role][0]))}</span>` : ''}
        </div>
        <div class="stop-main">
          <button class="stop-name" data-act="details" data-d="${di}" data-s="${si}">${esc(s.name)}</button>
          <div class="stop-meta">${I('clock')}<span>${esc(dur(s.minutes))}</span>${s.book ? `<span class="book">${I('ticket')}${esc(t('Book ahead'))}</span>` : ''}</div>
          ${roleTags(s, di, true)}
          ${s.why ? `<p class="stop-why">${esc(s.why)}</p>` : ''}
          ${s.tip ? `<p class="stop-tip">${I('star')}<span>${esc(s.tip)}</span></p>` : ''}
          ${s.note ? `<p class="stop-note">${esc(s.note)}</p>` : ''}
          <div class="stop-actions">
            <a class="nav-link" href="${esc(gdir(s))}" target="_blank" rel="noopener">${I('nav')}${esc(t('Navigate'))}</a>
            <button class="more-link" data-act="details" data-d="${di}" data-s="${si}">${esc(t('Details'))}</button>
            ${readOnly ? '' : `<button class="icon-btn" data-act="stop-menu" data-d="${di}" data-s="${si}" aria-label="${esc(t('More options'))}" title="${esc(t('More options'))}">${I('dots')}</button>`}
          </div>
        </div>
      </article></li>`;
  }

  const CUISINE_BG = { regional: 'местна кухня', local: 'местна кухня', traditional: 'традиционна', portuguese: 'португалска', spanish: 'испанска', italian: 'италианска', french: 'френска', greek: 'гръцка', turkish: 'турска', bulgarian: 'българска', romanian: 'румънска', serbian: 'сръбска', balkan: 'балканска', croatian: 'хърватска', hungarian: 'унгарска', czech: 'чешка', austrian: 'австрийска', german: 'германска', polish: 'полска', british: 'британска', irish: 'ирландска', mediterranean: 'средиземноморска', seafood: 'морски дарове', fish: 'риба', tapas: 'тапас', pizza: 'пица', pasta: 'паста', burger: 'бургери', steak_house: 'стекхаус', 'steak house': 'стекхаус', grill: 'скара', barbecue: 'барбекю', vegetarian: 'вегетарианска', vegan: 'веганска', international: 'интернационална', asian: 'азиатска', chinese: 'китайска', japanese: 'японска', sushi: 'суши', indian: 'индийска', thai: 'тайландска', lebanese: 'ливанска', mexican: 'мексиканска', american: 'американска', coffee_shop: 'кафе', 'coffee shop': 'кафе', cake: 'торти', pastry: 'сладкарница', ice_cream: 'сладолед', 'ice cream': 'сладолед', crepe: 'палачинки', breakfast: 'закуска', brunch: 'брънч', wine: 'вино', fado: 'фадо' };
  const cuisineLabel = c => OT.lang === 'bg' ? String(c).split(',').map(x => CUISINE_BG[x.trim().toLowerCase()] || x.trim()).join(', ') : c;
  function roleTags(s, di, noRole) {
    const r = ROLE[s.role], h = stopHours(s, dayDate(di));
    const tags = [];
    if (r && !noRole) tags.push(`<span class="role-tag r-${esc(s.role)}">${I(r[1])}${esc(t(r[0]))}</span>`);
    if (s.romantic) tags.push(`<span class="role-tag r-love">${I('heart')}${esc(t('Romantic'))}</span>`);
    if (s.cuisine) tags.push(`<span class="role-tag r-plain">${esc(cuisineLabel(s.cuisine))}</span>`);
    if (h && h.closed) tags.push(`<span class="role-tag r-warn">${I('clock')}${esc(t('Closed on this day'))}</span>`);
    else if (h && h.open) tags.push(`<span class="role-tag r-plain">${I('clock')}${esc(h.open === '24/7' ? t('Open 24/7') : t('Open {h}', { h: h.open }))}</span>`);
    return tags.length ? `<div class="role-tags">${tags.join('')}</div>` : '';
  }

  // A day worth its name has at least three stops, two of them more than a meal or a drink, one a real sight (same rule as the server).
  const MEAL_ROLES = new Set(['breakfast', 'lunch', 'dinner', 'coffee', 'evening']);
  const thinDay = d => d.stops.length < 3 || d.stops.filter(s => !MEAL_ROLES.has(s.role)).length < 2 || !d.stops.some(s => !s.role || s.role === 'visit');

  // A trip planned before country names were recognised can sit in a small place that shares a country's name
  // (Turkey, North Carolina instead of Türkiye). Say so and offer to plan it again for the country.
  let COUNTRY_IDX = null;
  const normName = x => String(x || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-zа-я0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
  function countryOfName(name) {
    if (!COUNTRY_IDX) {
      COUNTRY_IDX = new Map(Object.entries({ turkey: 'TR', turkiye: 'TR', usa: 'US', america: 'US', 'united states of america': 'US', uk: 'GB', england: 'GB', scotland: 'GB', wales: 'GB', britain: 'GB', 'great britain': 'GB', uae: 'AE', emirates: 'AE', 'czech republic': 'CZ', holland: 'NL', 'south korea': 'KR', korea: 'KR', russia: 'RU', 'ivory coast': 'CI', macedonia: 'MK', 'cape verde': 'CV', burma: 'MM', swaziland: 'SZ', vatican: 'VA', bosnia: 'BA' }));
      try {
        const L = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', dn = ['en', 'bg'].map(l => new Intl.DisplayNames([l], { type: 'region' }));
        for (const a of L) for (const b of L) { const cc = a + b; for (const d of dn) { let v; try { v = d.of(cc); } catch { v = null; } if (v && v !== cc && !COUNTRY_IDX.has(normName(v))) COUNTRY_IDX.set(normName(v), cc); } }
      } catch {}
    }
    return COUNTRY_IDX.get(normName(name)) || null;
  }
  function destHint() {
    const D = T.destination || {};
    if (readOnly || T.destHintOff || !D.countryCode) return '';
    const cc = countryOfName(D.name) || countryOfName(D.localName);
    if (!cc || cc === String(D.countryCode).toUpperCase()) return '';
    let country = cc;
    try { country = new Intl.DisplayNames([OT.lang], { type: 'region' }).of(cc) || cc; } catch {}
    const here = [A.destName(D), D.admin, D.country].filter(Boolean).join(', ');
    return `<div class="banner banner-warn" data-dest-hint><p>${esc(t('This trip is planned around {here}, not the country {country}.', { here, country }))}</p><div class="row"><button class="btn btn-go btn-sm" data-act="replan-country" data-cc="${esc(cc)}" data-name="${esc(country)}">${esc(t('Plan it for {country}', { country }))}</button><button class="btn btn-quiet btn-sm" data-act="keep-dest">${esc(t('Keep it'))}</button></div></div>`;
  }

  const cleanDayTitle = x => String(x || '').replace(/^\s*(day|ден)\s*\d+\s*[:\-–—.·]\s*/i, '');
  function dayHTML(d, di) {
    const date = dayDate(di), wx = dayWx(di), c = A.dayColor(di), when = schedule(d, di), sun = sunsetOf(di);
    const items = d.stops.map((s, si) => {
      let leg = '';
      if (si < d.stops.length - 1) {
        const nx = d.stops[si + 1], L = legInfo(s, nx);
        leg = `<li class="leg"><div class="rail"></div><a class="info" href="https://www.google.com/maps/dir/?api=1&origin=${s.lat},${s.lon}&destination=${nx.lat},${nx.lon}&travelmode=${L.mode}" target="_blank" rel="noopener" title="${esc(t('Directions'))}">${I(L.icon)}${esc(L.mode === 'walking' ? t('~{m} min walk', { m: L.min }) : t('~{m} min by transit', { m: L.min }))}</a></li>`;
      }
      return stopHTML(s, di, si, si + 1, si === d.stops.length - 1, when.get(s.id)) + leg;
    }).join('');
    const hol = date ? holidayOf(date) : null;
    const sub = [date ? OT.date(date, { weekday: 'short', day: 'numeric', month: 'short' }) : '', hol ? t(hol) : '', d.area].filter(Boolean).map(esc).join(' · ');
    return `<section class="day" style="--c:${c}" id="day-${di}">
      <div class="day-head">
        <div class="day-badge">${di + 1}</div>
        <div class="day-info">
          ${readOnly ? `<h3 class="day-title">${esc(cleanDayTitle(d.title))}</h3>` : `<button class="day-title" data-act="day-title" data-d="${di}">${esc(cleanDayTitle(d.title))}</button>`}
          <div class="day-sub">${sub}${wx && Number.isFinite(Number(wx.max)) ? `<span class="wx">${I(OT.wx(wx.code).icon)}${Math.round(wx.max)}°</span>` : ''}${sun != null ? `<span class="wx" title="${esc(t('Sunset'))}">${I('sunset')}${clockOf(sun)}</span>` : ''}</div>
        </div>
        ${readOnly ? '' : `<button class="icon-btn" data-act="day-menu" data-d="${di}" title="${esc(t('More options for this day'))}" aria-label="${esc(t('More options for this day'))}">${I('dots')}</button>`}
      </div>
      ${d.stops.length ? `<ol class="stops" data-d="${di}">${items}</ol>` : `<div class="day-empty" data-drop="${di}"><span>${esc(t('No stops yet.'))}</span>${readOnly ? '' : `<button class="btn btn-go btn-sm" data-act="fill-day" data-d="${di}">${I('spark')}${esc(t('Fill the day'))}</button>`}</div>`}
      ${!readOnly && d.stops.length && thinDay(d) ? `<div class="day-thin"><span>${I('info')}${esc(t('Only {n} on this day. OTATAM can add verified sights and places to eat around it.', { n: OT.pl(d.stops.length, 'stop') }))}</span><button class="btn btn-go btn-sm" data-act="fill-day" data-d="${di}">${I('spark')}${esc(t('Fill the day'))}</button></div>` : ''}
      ${readOnly ? '' : `<button class="add-link" data-act="add" data-d="${di}">${I('plus')}${esc(t('Add a place'))}</button>`}
    </section>`;
  }

  function dayRouteUrl(d) {
    const s = d.stops;
    if (!s.length) return '#';
    if (s.length === 1) return gmaps(s[0].lat, s[0].lon);
    const way = s.slice(1, -1).slice(0, 8).map(x => `${x.lat},${x.lon}`).join('|');
    return `https://www.google.com/maps/dir/?api=1&origin=${s[0].lat},${s[0].lon}&destination=${s[s.length - 1].lat},${s[s.length - 1].lon}${way ? '&waypoints=' + encodeURIComponent(way) : ''}&travelmode=walking`;
  }

  function planHTML() {
    const guest = !readOnly && !A.isUuid(TID) && !(A.cfg && A.cfg.accounts === false);
    return `${guest ? `<div class="banner"><p>${esc(t('This trip is saved in this browser only. Create a free account to keep it safe, open it on your phone and share it.'))}</p><button class="btn btn-ink btn-sm" data-act="save-account">${esc(t('Save to my account'))}</button></div>` : ''}
      ${destHint()}
      <div class="overview">
        ${A.coverOf(T) ? OT.photo(A.coverOf(T), 'sight', { cls: 'ov-cover', sizes: '(max-width:640px) 92vw, 780px', big: true }) : ''}
        ${T.summary ? `<p class="summary">${esc(T.summary)}</p>` : ''}
        ${T.generatedBy === 'data' ? `<p class="trust-line">${I('info')}<span>${esc(t('Built from the most documented places nearby. Ask OTATAM to adjust it any time.'))}</span></p>` : ''}
        ${weatherStrip()}
        ${photoSwapHTML()}
        ${T.tips && T.tips.length ? `<details class="tips"><summary>${esc(t('Local tips for {city}', { city: A.destName(T.destination) }))}</summary><ul>${T.tips.map(x => `<li>${esc(x)}</li>`).join('')}</ul></details>` : ''}
      </div>
      ${T.days.map((d, di) => lockedDay(di) ? '' : dayHTML(d, di)).join('')}
      ${anyLocked() ? lockedDaysHTML() : ''}
      ${readOnly || anyLocked() ? '' : `<button class="add-link" data-act="add-day">${I('plus')}${esc(t('Add a day'))}</button>`}
      <p class="trust-line foot">${esc(t('Every stop is a real place checked on Wikipedia or OpenStreetMap. Hours and prices change — check before you go.'))}</p>`;
  }

  // Trips made before every meal and break had to have a photo: offer to swap the ones without for similar
  // places nearby that have one. Only on a press; places with nothing better nearby are left alone after.
  const photoless = () => readOnly || !T || T.photoSwapOff ? [] : allStops().map(x => x.s).filter(s => ROLE[s.role] && !s.image && s.imgTried === 2 && !s.noSwap);
  function photoSwapHTML() {
    const n = photoless().length;
    if (!n) return '';
    return `<div class="banner banner-photo"><span class="bp-ic">${I('camera')}</span><p>${esc(t('{n} in this plan have no photo yet. Swap them for similar places nearby that do?', { n: OT.pl(n, 'stop') }))}</p><div class="row"><button class="btn btn-go btn-sm" data-act="photo-swap">${esc(t('Swap for places with photos'))}</button><button class="btn btn-quiet btn-sm" data-act="photo-keep">${esc(t('Keep them'))}</button></div></div>`;
  }
  async function photoSwapRun(btn) {
    const list = photoless();
    if (!list.length) return;
    const ids = new Set(list.map(s => s.id));
    btn.disabled = true; btn.innerHTML = `<span class="spin"></span>${esc(t('Looking for places with photos…'))}`;
    const D = T.destination;
    const compact = { destination: { name: D.name, lat: D.lat, lon: D.lon, countryCode: D.countryCode, admin: D.admin, timezone: D.timezone }, startDate: T.startDate,
      days: T.days.map(d => ({ stops: d.stops.map(s => ({ id: s.id, name: s.name, lat: s.lat, lon: s.lon, role: s.role, slot: s.slot, minutes: s.minutes, romantic: !!s.romantic, osm: s.osm || null, image: s.image || null })) })) };
    let r;
    try { r = await OT.api('/api/ai?action=photos', { method: 'POST', body: { trip: compact, lang: OT.lang }, timeout: 45000 }); }
    catch (e) { btn.disabled = false; btn.textContent = t('Swap for places with photos'); OT.toast(e.message, { bad: true }); return; }
    const before = JSON.parse(JSON.stringify(T.days));
    const byId = new Map((r.swaps || []).map(w => [w.id, w.stop]));
    mutate(tr => {
      tr.days.forEach(d => { d.stops = d.stops.map(s => {
        const n = byId.get(s.id);
        if (n) return { ...n, id: s.id, note: s.note || '', done: !!s.done, swappedFrom: s.name };
        return ids.has(s.id) ? { ...s, noSwap: true } : s;
      }); });
    }, { full: true });
    const k = byId.size, left = ids.size - k;
    const msg = !k ? t('Nothing similar nearby has a photo, so these stay.') : left ? t('Swapped {n}. {m} had nothing similar nearby with a photo.', { n: OT.pl(k, 'stop'), m: left }) : t('Swapped {n} — every meal and break now has a photo.', { n: OT.pl(k, 'stop') });
    OT.toast(msg, k ? { action: t('Undo'), onAction: () => mutate(tr => { tr.days = before; }, { full: true }) } : {});
  }

  function lockedDaysHTML() {
    const idx = T.days.map((d, di) => di).filter(lockedDay);
    const from = idx[0] + 1, to = idx[idx.length - 1] + 1;
    return `<section class="day locked-days" aria-label="${esc(t('More days'))}">
      <div class="locked-peek" aria-hidden="true">${idx.map(di => `<div class="locked-day"><b style="color:${A.dayColor(di)}">${esc(t('Day {n}', { n: di + 1 }))}</b> ${esc(cleanDayTitle(T.days[di].title))}<ul>${T.days[di].stops.slice(0, 4).map(s => `<li>${esc(s.name)}</li>`).join('')}</ul></div>`).join('')}</div>
      <div class="locked-cta">
        ${I('lock')}
        <h3 class="h3">${esc(from === to ? t('Day {n} is ready', { n: from }) : t('Days {a}–{b} are ready', { a: from, b: to }))}</h3>
        <p class="muted">${esc(t('Create a free account to see the whole plan, keep it safe and open it on your phone. Your first trip includes Pro.'))}</p>
        <button class="btn btn-go" data-act="unlock-days">${esc(t('Show the whole plan — free'))}</button>
      </div>
    </section>`;
  }
  function todayLockedHTML() {
    const guest = !OT.user;
    return `<div class="pro-tease">
      <div class="pro-tease-peek" aria-hidden="true" inert>${todayHTML()}</div>
      <div class="pro-tease-card">
        <span class="lock">${I('star')} Pro</span>
        <h2 class="h3">${esc(t('Today mode'))}</h2>
        <p class="muted">${esc(t('On the days you travel: your next stop with directions, the weather, today’s reservations and what’s left for the day — in one screen.'))}</p>
        <button class="btn btn-go" data-act="${guest ? 'unlock-days' : canClaim() ? 'claim-trial' : 'pro'}" data-f="today">${esc(guest ? t('Create a free account — first trip includes Pro') : canClaim() ? t('Use my free Pro on this trip') : t('See OTATAM Pro'))}</button>
      </div>
    </div>`;
  }

  /* ---------------- TODAY ---------------- */
  function todayIndex() {
    if (!T.startDate) return { idx: 0, state: 'undated' };
    const today = OT.today();
    const diff = Math.round((new Date(today + 'T12:00:00') - new Date(T.startDate + 'T12:00:00')) / 86400000);
    if (diff < 0) return { idx: 0, state: 'before', daysTo: -diff };
    if (diff >= T.days.length) return { idx: T.days.length - 1, state: 'after' };
    return { idx: diff, state: 'during' };
  }
  function todayHTML() {
    const ti = todayIndex(), d = T.days[ti.idx];
    if (!d) return `<p>${esc(t('No days in this trip yet.'))}</p>`;
    const next = d.stops.find(s => !s.done);
    const wx = dayWx(ti.idx);
    const bookings = T.bookings.filter(b => b.date === dayDate(ti.idx));
    const head = ti.state === 'before' ? `<div><div class="countdown">${esc(t('In {n}', { n: OT.pl(ti.daysTo, 'day') }))}</div><p class="muted" style="margin:6px 0 0">${esc(t('Your trip starts on {d}. Here’s how day 1 looks.', { d: OT.date(T.startDate, { weekday: 'long', day: 'numeric', month: 'long' }) }))}</p></div>`
      : ti.state === 'after' ? `<div class="notice ok">${I('check')}<span>${esc(t('This trip is over. Hope it was a good one — plan the next one whenever you’re ready.'))}</span></div>`
      : `<h2 class="h3">${esc(t('Day {n} of {m}', { n: ti.idx + 1, m: T.days.length }))} — ${esc(d.title)}</h2>`;
    return `<div class="today">${head}
      ${wx ? `<div class="notice ${OT.isWet(wx.code) ? 'warn' : 'ok'}">${I(OT.wx(wx.code).icon)}<span>${esc(OT.wx(wx.code).label)}, ${Math.round(wx.max)}° / ${Math.round(wx.min)}°${wx.pop != null ? ' · ' + esc(t('{p}% chance of rain', { p: wx.pop })) : ''}. ${OT.isWet(wx.code) ? esc(t('Consider swapping outdoor stops — ask OTATAM to rework this day for rain.')) : ''}</span></div>` : ''}
      ${next ? `<div class="today-hero k-${A.KIND[next.kind] ? next.kind : 'sight'}">${OT.photo((A.stopPic(next, T) || {}).url, A.KIND[next.kind] ? next.kind : 'sight', { cls: 'img', note: (A.stopPic(next, T) || {}).note, geo: [next.lat, next.lon], big: true, sizes: '760px' })}<div class="body"><span class="tag tag-ok" style="justify-self:start">${esc(t('Next stop'))}</span><h2>${esc(next.name)}</h2>${next.why ? `<p>${esc(next.why)}</p>` : ''}<p class="gps-line" data-gps hidden></p>
        <div class="row"><a class="btn btn-ink" href="${esc(gdir(next))}" target="_blank" rel="noopener">${I('nav')}${esc(t('Navigate'))}</a>${ios ? `<a class="btn btn-line" href="https://maps.apple.com/?daddr=${next.lat},${next.lon}&dirflg=w" target="_blank" rel="noopener">${esc(t('Apple Maps'))}</a>` : ''}<button class="btn btn-line" data-act="gps" data-id="${esc(next.id)}">${I('target')}${esc(t('Distance from me'))}</button><button class="btn btn-line" data-act="done" data-id="${esc(next.id)}">${I('check')}${esc(t('Done'))}</button></div></div></div>`
      : `<div class="notice ok">${I('check')}<span>${esc(t('All stops for this day are done.'))}</span></div>`}
      ${bookings.length ? `<div class="stack"><h3 class="h3">${esc(t('Reservations today'))}</h3>${bookings.map(resHTML).join('')}</div>` : ''}
      <div class="stack" style="gap:8px"><h3 class="h3">${esc(t('Today’s stops'))}</h3>
      ${d.stops.map(s => `<label class="check-row ${s.done ? 'done' : ''}"><input type="checkbox" data-done="${esc(s.id)}" ${s.done ? 'checked' : ''}><span style="flex:1">${esc(s.name)}</span><span class="tag">${esc(t(A.SLOT[s.slot] || 'Anytime'))}</span></label>`).join('')}</div>
    </div>`;
  }
  function stopGps() { if (gpsWatch != null && navigator.geolocation) navigator.geolocation.clearWatch(gpsWatch); gpsWatch = null; }
  function startGps(stop, out) {
    if (!navigator.geolocation) { out.hidden = false; out.textContent = t('Location is not available in this browser.'); return; }
    stopGps(); out.hidden = false; out.textContent = t('Finding your location…');
    gpsWatch = navigator.geolocation.watchPosition(p => {
      const km = OT.km(p.coords.latitude, p.coords.longitude, stop.lat, stop.lon);
      out.textContent = t('{d} away · accuracy ±{a} m', { d: km < 1 ? Math.round(km * 1000) + ' m' : km.toFixed(1) + ' km', a: Math.round(p.coords.accuracy) });
    }, e => { out.textContent = e.code === 1 ? t('Location permission was denied. Allow it in your browser settings to see the distance.') : t('Your location could not be found. Try again outdoors.'); }, { enableHighAccuracy: true, maximumAge: 5000, timeout: 20000 });
  }

  /* ---------------- BUDGET ---------------- */
  // The plan splits the traveller's own budget by their spending style. It is arithmetic on their number,
  // not a price estimate: as soon as a real flight or stay is chosen, its price replaces the planned amount
  // and whatever is left is split again across the rest.
  const CATS = [['flights', 'Flights', 'plane'], ['stay', 'Stay', 'bed'], ['food', 'Food & drinks', 'food'], ['activities', 'Tickets & activities', 'ticket'], ['transport', 'Local transport', 'bus'], ['other', 'Buffer & other', 'note']];
  const SPLIT = {
    save: { flights: .28, stay: .28, food: .22, activities: .10, transport: .07, other: .05 },
    value: { flights: .25, stay: .34, food: .21, activities: .10, transport: .06, other: .04 },
    comfort: { flights: .22, stay: .40, food: .20, activities: .10, transport: .05, other: .03 }
  };
  const OLD_SPLIT = { flights: .25, stay: .35, food: .2, activities: .1, transport: .06, other: .04 };
  const catName = k => t((CATS.find(c => c[0] === k) || [, 'Other'])[1]);
  const r0 = n => Math.round(Number(n) || 0);
  function migrateBudget(b) {
    // Earlier versions froze a rounded split in b.targets; keep only the numbers the traveller changed.
    if (b.targets) {
      const manual = {};
      Object.entries(b.targets).forEach(([k, v]) => { if (OLD_SPLIT[k] != null && r0(v) !== r0((b.total || 0) * OLD_SPLIT[k])) manual[k] = r0(v); });
      b.manual = { ...manual, ...(b.manual || {}) };
      delete b.targets;
    }
    b.manual = b.manual || {};
  }
  const tripNights = () => Math.max(1, T.days.length);
  function budgetPlan() {
    const b = T.budget, total = Number(b.total) || 0;
    const people = Math.max(1, Number(T.travellers) || 1), days = Math.max(1, T.days.length), nights = tripNights();
    const spent = Object.fromEntries(CATS.map(([k]) => [k, 0]));
    b.expenses.forEach(e => { const k = e.category in spent ? e.category : 'other'; spent[k] += Number(e.amount) || 0; });
    const fixed = {};
    CATS.forEach(([k]) => {
      if (b.manual[k] != null) fixed[k] = Math.max(0, Number(b.manual[k]) || 0);
      else if ((k === 'flights' || k === 'stay') && spent[k] > 0) fixed[k] = spent[k];
    });
    const share = SPLIT[T.style] || SPLIT.value;
    const autos = CATS.map(c => c[0]).filter(k => !(k in fixed));
    const wsum = autos.reduce((a, k) => a + share[k], 0) || 1;
    const rest = total - Object.values(fixed).reduce((a, x) => a + x, 0);
    const target = Object.fromEntries(CATS.map(([k]) => [k, k in fixed ? fixed[k] : Math.max(0, rest) * share[k] / wsum]));
    const spentAll = Object.values(spent).reduce((a, x) => a + x, 0);
    const ground = ['food', 'activities', 'transport'];
    const groundTarget = ground.reduce((a, k) => a + target[k], 0), groundSpent = ground.reduce((a, k) => a + spent[k], 0);
    let daysLeft = days;
    if (T.startDate) { const i = Math.round((Date.parse(OT.today()) - Date.parse(T.startDate)) / 86400000); if (i >= 0 && i < days) daysLeft = days - i; }
    return { total, people, days, nights, spent, target, fixed, rest, spentAll, left: total - spentAll, booked: k => b.manual[k] == null && (k === 'flights' || k === 'stay') && spent[k] > 0, perDay: groundTarget / (people * days), perDayLeft: Math.max(0, groundTarget - groundSpent) / (people * daysLeft), daysLeft, groundSpent };
  }
  function unitLine(k, p) {
    const tv = p.target[k];
    if (!p.total && !p.fixed[k]) return '';
    switch (k) {
      case 'flights': return p.booked(k) ? t('Chosen: {x}', { x: OT.money(p.spent[k]) }) : t('Up to {x} per person, return', { x: OT.money(tv / p.people) });
      case 'stay': return p.booked(k) ? t('Chosen: {x} · {n}', { x: OT.money(p.spent[k]), n: OT.pl(p.nights, 'night') }) : t('Up to {x} a night · {n}', { x: OT.money(tv / p.nights), n: OT.pl(p.nights, 'night') });
      case 'food': case 'activities': case 'transport': return t('{x} per person a day', { x: OT.money(tv / (p.people * p.days)) });
      default: return t('Kept aside for surprises');
    }
  }
  function budgetHTML() {
    const b = T.budget, p = budgetPlan();
    const colors = { flights: '#235f4b', stay: '#4f9a78', food: '#d99a2b', activities: '#7b6fd0', transport: '#3d8cc4', other: '#a7b1ab' };
    const style = SPLIT[T.style] ? T.style : 'value';
    const plan = p.total ? `<section class="panel bplan">
        <div class="bp-head"><h3 class="h3">${esc(t('Where your money goes'))}</h3>
          <div class="seg seg-sm" role="group" aria-label="${esc(t('Spending style'))}">${[['save', 'Save money'], ['value', 'Best value'], ['comfort', 'Comfort']].map(([k, l]) => `<button aria-pressed="${style === k}" data-bstyle="${k}">${esc(t(l))}</button>`).join('')}</div></div>
        <div class="bp-bar" role="img" aria-label="${esc(CATS.map(([k]) => `${catName(k)} ${OT.money(p.target[k])}`).join(', '))}">${CATS.map(([k]) => p.target[k] > 0 ? `<i style="flex:${p.target[k].toFixed(2)};background:${colors[k]}" title="${esc(catName(k) + ' · ' + OT.money(p.target[k]))}"></i>` : '').join('')}</div>
        ${p.rest < 0 ? `<p class="bp-warn">${esc(t('Your fixed amounts already add up to {x} more than the budget. Raise the budget or lower one of them.', { x: OT.money(-p.rest) }))}</p>` : ''}
        <div class="bp-day"><b>${esc(OT.money(p.daysLeft < p.days && p.groundSpent ? p.perDayLeft : p.perDay))}</b><span>${esc(p.daysLeft < p.days && p.groundSpent ? t('per person a day for the {n} left — food, tickets and getting around', { n: OT.pl(p.daysLeft, 'day') }) : t('per person a day on the ground — food, tickets and getting around'))}</span></div>
        <div class="bp-rows">${CATS.map(([k, , ic]) => {
          const tv = p.target[k], sv = p.spent[k], pct = tv ? Math.min(100, sv / tv * 100) : (sv ? 100 : 0), manual = b.manual[k] != null;
          const action = k === 'flights' && !p.booked(k) ? `<button class="link-btn" data-act="go-flights">${esc(t('Find flights'))}</button>` : k === 'stay' && !p.booked(k) ? `<button class="link-btn" data-act="go-stays">${esc(t('Find stays up to {x} a night', { x: OT.money(tv / p.nights) }))}</button>` : '';
          return `<div class="bp-row"><span class="bp-ic" style="--c:${colors[k]}">${I(ic)}</span>
            <div class="bp-main"><div class="bp-name"><b>${esc(catName(k))}</b>${p.booked(k) ? `<span class="chip-ok">${esc(t('real price'))}</span>` : ''}</div><span class="small muted">${esc(unitLine(k, p))}</span>${action}
              <div class="bar"><i class="${tv && sv > tv + 0.5 ? 'over' : ''}" style="width:${pct}%;background:${colors[k]}"></i></div>
              <span class="tiny muted">${esc(t('{x} spent', { x: OT.money(sv) }))}${tv && sv > tv + 0.5 ? ' · ' + esc(t('{x} over', { x: OT.money(sv - tv) })) : ''}</span></div>
            <div class="bp-amt"><input type="number" min="0" step="10" inputmode="numeric" data-target="${k}" value="${r0(tv) || ''}" aria-label="${esc(t('Amount for {c}', { c: catName(k) }))}">${manual ? `<button class="link-btn tiny" data-act="reset-target" data-k="${k}">${esc(t('Back to auto'))}</button>` : `<span class="tiny muted">${esc(p.booked(k) ? t('from your choice') : t('auto'))}</span>`}</div></div>`;
        }).join('')}</div>
        <p class="tiny muted" style="margin:6px 0 0">${esc(t('This is your budget split by your spending style, not a price estimate. Type any amount to fix it; choosing a real flight or stay uses its price, and the rest is split again.'))}</p>
      </section>` : `<section class="panel bp-empty"><h3 class="h3">${esc(t('Set a budget to see where it goes'))}</h3><p class="small muted" style="margin:6px 0 0">${esc(t('OTATAM splits it into flights, stay, food, tickets and getting around for {p} and {d}, then finds flights and stays that fit.', { p: OT.pl(p.people, 'traveller'), d: OT.pl(p.days, 'day') }))}</p></section>`;
    return `<div class="budget">
      <div class="budget-top">
        <label class="stat"><span>${esc(t('Trip budget'))}</span><input class="input" type="number" min="0" step="10" inputmode="numeric" data-budget-total value="${esc(b.total || '')}" placeholder="${esc(t('Set a budget'))}" style="margin-top:6px;font-size:20px;font-weight:600"><small class="tiny muted">${esc(t('for {p} · {d}', { p: OT.pl(p.people, 'traveller'), d: OT.pl(p.days, 'day') }))}</small></label>
        <div class="stat"><b>${esc(OT.money(p.spentAll))}</b><span>${esc(t('Chosen and spent'))}${p.people > 1 && p.spentAll ? ' · ' + esc(t('{x} per person', { x: OT.money(p.spentAll / p.people) })) : ''}</span></div>
        <div class="stat ${p.left < 0 ? 'over' : ''}"><b>${p.total ? esc(OT.money(Math.abs(p.left))) : '—'}</b><span>${p.total ? esc(p.left < 0 ? t('Over budget') : t('Left to spend')) : esc(t('Set a budget to track this'))}</span></div>
      </div>
      ${plan}
      <section class="panel"><h3 class="h3" style="margin-bottom:12px">${esc(t('Expenses'))}</h3>
        <form class="exp-form" data-exp>
          <label class="field"><span>${esc(t('What'))}</span><input class="input" name="title" required maxlength="80" placeholder="${esc(t('e.g. Dinner at the market'))}"></label>
          <label class="field"><span>${esc(t('Amount €'))}</span><input class="input" name="amount" type="number" min="0" step="0.01" inputmode="decimal" required></label>
          <label class="field"><span>${esc(t('Category'))}</span><select class="select" name="category">${CATS.map(([k, l]) => `<option value="${k}" ${k === 'food' ? 'selected' : ''}>${esc(t(l))}</option>`).join('')}</select></label>
          <label class="field"><span>${esc(t('Date'))}</span><input class="input" name="date" type="date" value="${esc(OT.today())}"></label>
          <button class="btn btn-ink" type="submit">${I('plus')}${esc(t('Add'))}</button>
        </form>
        <div class="exp-list" style="margin-top:14px">${b.expenses.length ? b.expenses.slice().reverse().map(e => `<div class="exp"><div><b>${esc(e.title)}</b><br><small>${esc(catName(e.category))} · ${esc(OT.date(e.date, { day: 'numeric', month: 'short' }))}${e.source ? ' · ' + esc(e.source) : ''}${e.pick ? ' · ' + esc(t('chosen, not paid yet')) : ''}</small></div><b>${esc(OT.money(e.amount, 'EUR', 2))}</b><button class="icon-btn" data-act="del-exp" data-id="${esc(e.id)}" aria-label="${esc(t('Delete expense'))}">${I('trash')}</button></div>`).join('') : `<p class="muted small" style="margin:0">${esc(t('No expenses yet. Add them as you go — OTATAM splits the total per traveller.'))}</p>`}</div>
      </section></div>`;
  }

  /* ---------------- RESERVATIONS ---------------- */
  function resHTML(b) {
    const ic = { flight: 'plane', stay: 'bed', train: 'bus', activity: 'ticket', other: 'note' }[b.type] || 'note';
    return `<div class="res-item">${I(ic)}<div><b>${esc(b.title)}</b><br><span class="small muted">${esc([b.date ? OT.date(b.date) : '', b.time].filter(Boolean).join(' · '))}${b.ref ? ` · ${esc(t('Ref'))} <code>${esc(b.ref)}</code>` : ''}</span>${b.notes ? `<br><span class="small">${esc(b.notes)}</span>` : ''}</div>${readOnly ? '' : `<button class="icon-btn" data-act="del-res" data-id="${esc(b.id)}" aria-label="${esc(t('Delete reservation'))}">${I('trash')}</button>`}</div>`;
  }
  /* ---------------- BOOKINGS: flights and stays inside OTATAM ---------------- */
  // Search results live here for the session; a watched search is kept with the trip and re-checked when
  // Bookings is opened (at most every 3 hours). Every price shown comes from the provider response.
  let travel = {};
  const prefs = () => (T.travelPrefs = T.travelPrefs || {});
  const tripEnd = () => OT.addDays(T.startDate || OT.today(), T.days.length);
  function planCenter() {
    const pts = allStops().map(x => x.s).filter(s => Number.isFinite(Number(s.lat)));
    if (!pts.length) return { lat: T.destination.lat, lon: T.destination.lon };
    return { lat: pts.reduce((a, s) => a + Number(s.lat), 0) / pts.length, lon: pts.reduce((a, s) => a + Number(s.lon), 0) / pts.length };
  }
  function stayCap() {
    const v = Number(prefs().hmax);
    if (v > 0) return v;
    if (prefs().hmax === 0) return 0;
    const p = budgetPlan();
    return p.total && !p.booked('stay') ? Math.max(10, Math.round(p.target.stay / p.nights / 5) * 5) : 0;
  }
  function travelParams(kind) {
    const p = { from: T.departure || '', to: T.destination.name, destination: { lat: T.destination.lat, lon: T.destination.lon, countryCode: T.destination.countryCode }, departureDate: T.startDate, returnDate: tripEnd(), adults: T.travellers || 1, lang: OT.lang };
    if (kind === 'flights') p.direct = !!prefs().direct;
    else { p.maxNight = stayCap(); p.sort = prefs().hsort || 'best'; p.center = planCenter(); }
    return p;
  }
  const watchKey = (kind, p) => (kind === 'flights' ? [String(p.from).trim().toLowerCase(), p.to, p.departureDate, p.returnDate, p.adults, p.direct ? 1 : 0] : [p.to, p.departureDate, p.returnDate, p.adults, p.maxNight]).join('|');
  const people = () => Math.max(1, Number(T.travellers) || 1);
  const flTotal = x => (x.pricePer === 'person' ? x.price * people() : x.price);
  const cheapest = (kind, d) => { const v = (d.results || []).map(x => (kind === 'flights' ? flTotal(x) : x.total)).filter(n => n > 0); return v.length ? Math.min(...v) : null; };
  const hm = s => (String(s || '').match(/\b(\d{1,2}:\d{2})\b/) || [])[1] || '';
  const dpart = s => String(s || '').slice(0, 10);
  const linkOut = (href, label, cls = 'btn btn-line btn-sm') => href ? `<a class="${cls}" href="${esc(href)}" target="_blank" rel="noopener">${esc(label)} ${I('ext')}</a>` : '';

  function spark(points, { w = 140, h = 34, mark = true } = {}) {
    const pts = (points || []).filter(p => Number.isFinite(p[1]));
    if (pts.length < 2) return '';
    const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
    const x0 = Math.min(...xs), x1 = Math.max(...xs) || x0 + 1, y0 = Math.min(...ys), y1 = Math.max(...ys);
    const X = x => 2 + (x - x0) / ((x1 - x0) || 1) * (w - 4), Y = y => h - 3 - (y - y0) / ((y1 - y0) || 1) * (h - 6);
    const d = pts.map((p, i) => `${i ? 'L' : 'M'}${X(p[0]).toFixed(1)} ${Y(p[1]).toFixed(1)}`).join(' ');
    const last = pts[pts.length - 1];
    return `<svg class="spark" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" aria-hidden="true"><path d="${d}" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>${mark ? `<circle cx="${X(last[0]).toFixed(1)}" cy="${Y(last[1]).toFixed(1)}" r="3" fill="currentColor"/>` : ''}</svg>`;
  }

  function recordWatch(kind, key, d) {
    const w = T.watch && T.watch[kind];
    if (!w || w.key !== key || !d.configured) return;
    const price = cheapest(kind, d);
    if (price == null) return;
    const now = Date.now(), last = w.history[w.history.length - 1];
    if (last && Math.abs(last.price - price) < 0.5 && now - last.at < 3 * 3600e3) { last.checked = now; }
    else w.history.push({ at: now, price: Math.round(price * 100) / 100 });
    w.history = w.history.slice(-40);
    w.checked = now;
    scheduleSave();
  }
  function watchHTML(kind) {
    const st = travel[kind], w = T.watch && T.watch[kind], key = watchKey(kind, travelParams(kind));
    if (readOnly) return '';
    if (w && w.key === key && w.history.length) {
      const first = w.history[0], last = w.history[w.history.length - 1], diff = Math.round(last.price - first.price);
      return `<div class="tv-watch"><span class="tv-watch-ic">${I('bell')}</span>
        <div class="tv-watch-txt"><b>${esc(t('Watching the cheapest price'))}</b><span class="tiny muted">${esc(t('Since {d} · {n}', { d: OT.date(new Date(first.at).toISOString().slice(0, 10), { day: 'numeric', month: 'short' }), n: OT.pl(w.history.length, 'check') }))}</span></div>
        <div class="tv-watch-now"><b>${esc(OT.money(last.price))}</b>${diff ? `<span class="${diff < 0 ? 'down' : 'up'}">${diff < 0 ? '↓' : '↑'} ${esc(OT.money(Math.abs(diff)))} ${esc(t('since you started'))}</span>` : `<span class="tiny muted">${esc(t('no change yet'))}</span>`}</div>
        ${spark(w.history.map(h => [h.at, h.price]), { w: 96, h: 30 })}
        <button class="link-btn tiny" data-act="unwatch" data-kind="${kind}">${esc(t('Stop'))}</button></div>`;
    }
    if (w && w.key !== key) return `<div class="tv-watch muted small">${I('bell')}<span>${esc(t('You were watching a different search. Watch this one instead?'))}</span><button class="link-btn" data-act="watch" data-kind="${kind}">${esc(t('Watch this'))}</button></div>`;
    if (st && st.status === 'done' && st.data.configured && (st.data.results || []).length) return `<button class="btn btn-line btn-sm tv-watch-btn" data-act="watch" data-kind="${kind}">${I('bell')}${esc(t('Watch this price'))}</button>`;
    return '';
  }
  function chosenHTML(kind) {
    const cat = kind === 'flights' ? 'flights' : 'stay';
    const e = T.budget.expenses.slice().reverse().find(x => x.pick && x.category === cat);
    if (!e) return '';
    return `<div class="tv-chosen">${I('check')}<div><b>${esc(kind === 'flights' ? t('Your flight') : t('Your stay'))}: ${esc(e.title)}</b><span class="small muted">${esc(OT.money(e.amount))} · ${esc(t('in your budget, not paid yet'))}${e.source ? ' · ' + esc(e.source) : ''}</span></div>
      <div class="row" style="gap:6px">${linkOut(e.link, kind === 'flights' ? t('Book') : t('Book'), 'btn btn-go btn-sm')}<button class="btn btn-quiet btn-sm" data-act="del-exp" data-id="${esc(e.id)}">${esc(t('Remove'))}</button></div></div>`;
  }
  const loadingRows = n => `<div class="tv-loading" aria-live="polite"><span class="small muted">${esc(t('Checking prices for your dates…'))}</span>${'<i></i>'.repeat(n)}</div>`;

  // Without a fare provider key OTATAM shows no prices of its own: it opens the same search on the
  // providers' sites (route, dates, travellers and budget filled in) and lets the traveller add what they chose.
  const live = k => !!(A.cfg && A.cfg.travelLive && A.cfg.travelLive[k]);
  const yymmdd = d => String(d || '').slice(2).replace(/-/g, '');
  function flightLinks(o, d) {
    const p = travelParams('flights'), n = people(), dir = p.direct;
    const q = `Flights from ${o || p.from} to ${d || p.to} on ${p.departureDate} through ${p.returnDate}${n > 1 ? ` for ${n} adults` : ''}${dir ? ' nonstop' : ''}`;
    const out = [{ provider: 'Google Flights', url: (travel.flights && travel.flights.data && travel.flights.data.fallbackUrl) || `https://www.google.com/travel/flights?q=${encodeURIComponent(q)}&curr=EUR&hl=${OT.lang === 'bg' ? 'bg' : 'en'}` }];
    if (o && d) {
      out.push({ provider: 'Skyscanner', url: `https://www.skyscanner.net/transport/flights/${o.toLowerCase()}/${d.toLowerCase()}/${yymmdd(p.departureDate)}/${yymmdd(p.returnDate)}/?adultsv2=${n}&cabinclass=economy&rtn=1&currency=EUR${dir ? '&preferdirects=true' : ''}` });
      out.push({ provider: 'Kayak', url: `https://www.kayak.com/flights/${o}-${d}/${p.departureDate}/${p.returnDate}${n > 1 ? `/${n}adults` : ''}?sort=price_a${dir ? '&fs=stops=0' : ''}` });
    }
    return out;
  }
  function stayLinks() {
    const city = T.destination.name, n = people(), ci = T.startDate, co = tripEnd(), max = stayCap(), sort = prefs().hsort || 'best';
    const bk = new URLSearchParams({ ss: city, checkin: ci, checkout: co, group_adults: String(n), no_rooms: '1', group_children: '0', selected_currency: 'EUR', lang: OT.lang === 'bg' ? 'bg' : 'en-gb' });
    if (max) bk.set('nflt', `price=EUR-min-${max}-1`);
    if (sort === 'price') bk.set('order', 'price'); else if (sort === 'rating') bk.set('order', 'bayesian_review_score');
    const ab = new URLSearchParams({ checkin: ci, checkout: co, adults: String(n), currency: 'EUR' });
    if (max) ab.set('price_max', String(max));
    const gq = `hotels in ${city} ${ci} to ${co}${max ? ` under ${max} EUR` : ''}`;
    return [
      { provider: 'Booking.com', url: 'https://www.booking.com/searchresults.html?' + bk },
      { provider: 'Airbnb', url: `https://www.airbnb.com/s/${encodeURIComponent(city)}/homes?` + ab },
      { provider: 'Google Hotels', url: `https://www.google.com/travel/search?q=${encodeURIComponent(gq)}&curr=EUR` }
    ];
  }
  function foundForm(kind) {
    if (readOnly) return '';
    const fl = kind === 'flights';
    return `<form class="tv-found" data-found="${kind}">
      <b class="small">${esc(fl ? t('Found a flight? Add it to the trip') : t('Found a place to stay? Add it to the trip'))}</b>
      <div class="tv-found-row">
        <label class="field"><span>${esc(fl ? t('Airline and time') : t('Name'))}</span><input class="input" name="title" required maxlength="80" placeholder="${esc(fl ? t('e.g. Wizz Air, 07:10') : t('e.g. Hotel Ramada'))}"></label>
        <label class="field"><span>${esc(fl ? t('Total price for {n}, €', { n: OT.pl(people(), 'traveller') }) : t('Price per night, €'))}</span><input class="input" name="price" type="number" min="1" step="0.01" inputmode="decimal" required data-found-price></label>
        <label class="field"><span>${esc(t('Link (optional)'))}</span><input class="input" name="link" type="url" maxlength="400" placeholder="https://"></label>
        <button class="btn btn-ink" type="submit">${I('plus')}${esc(t('Add'))}</button>
      </div>
      <span class="tiny muted" data-found-fit></span>
    </form>`;
  }
  function compareHTML(kind, links, note) {
    return `<div class="tv-off"><p class="small" style="margin:0">${esc(note)}</p><div class="row tv-links">${links.map(l => linkOut(l.url, l.provider, 'btn btn-line btn-sm')).join('')}</div>
      ${kind === 'flights' ? `<p class="tiny muted" style="margin:0">${esc(t('Tip: in Google Flights, switch on “Track prices” to get an email when the price changes.'))}</p>` : ''}</div>${foundForm(kind)}`;
  }
  const airportName = n => String(n || '').replace(/\s+(International\s+)?(Airport|Aerodrome)$/i, '').replace(/\s+International$/i, '').trim();
  // Who flies directly, read from the airports' Wikipedia articles (no prices — those are on the comparison sites).
  function routesHTML(d, st) {
    const r = d.routes;
    if (!r) return st && st.status === 'loading' ? loadingRows(1) : '';
    const from = r.from.map(f => `${airportName(f.name)} (${f.code})`).join(', ');
    const city = A.destName(T.destination);
    const direct = r.to.filter(x => x.airlines.length);
    const nearest = r.to[0];
    const row = x => `<div class="rt-row"><span class="rt-ic">${I('plane')}</span><div class="rt-main"><b>${esc(airportName(x.name))} (${esc(x.code)})</b><span class="small muted">${esc(x.km <= 15 ? t('{d} km from {c}', { d: x.km, c: city }) : t('{d} km from {c} — plan the way from the airport', { d: x.km, c: city }))}</span>
      ${x.airlines.length ? `<span class="rt-al">${x.airlines.map(a => `<span class="chip-ok">${esc(a.name)}${a.seasonal ? ' · ' + esc(t('seasonal')) : ''}${a.charter ? ' · ' + esc(t('charter')) : ''}</span>`).join('')}</span>` : `<span class="small muted">${esc(t('No direct flights listed — you’ll need a connection.'))}</span>`}</div>
      ${linkOut(x.url, t('Compare'), 'btn btn-line btn-sm')}</div>`;
    const list = direct.slice(0, 4);
    if (nearest && !nearest.airlines.length && !list.includes(nearest)) list.push(nearest);
    return `<div class="tv-routes"><div class="tv-meta"><b class="small">${esc(direct.length ? t('Direct flights from {f}', { f: from }) : t('No direct flights from {f} to airports near {c}', { f: from, c: city }))}</b></div>
      ${list.map(row).join('')}
      <span class="tiny muted">${esc(t('From the airports’ Wikipedia articles. Airlines change routes, so check your dates on the comparison sites.'))}</span></div>`;
  }
  const STAY_TYPE = { hotel: 'Hotel', guest_house: 'Guesthouse', hostel: 'Hostel', apartment: 'Apartment', motel: 'Motel', chalet: 'Chalet' };
  // Real places to stay around the plan, from OpenStreetMap (no prices — "Check price" opens that exact place for your dates).
  function placesHTML(st) {
    if (!st || st.status === 'loading') return loadingRows(2);
    const all = (st.data && st.data.places) || [];
    if (!all.length) return '';
    const types = [...new Set(all.map(x => x.type))].filter(k => STAY_TYPE[k]);
    const ty = travel.htype && types.includes(travel.htype) ? travel.htype : 'all';
    const list = all.filter(x => ty === 'all' || x.type === ty);
    const shown = st.all ? list : list.slice(0, 9);
    const city = T.destination.name, n = people();
    const priceUrl = x => 'https://www.booking.com/searchresults.html?' + new URLSearchParams({ ss: `${x.name}, ${city}`, checkin: T.startDate, checkout: tripEnd(), group_adults: String(n), no_rooms: '1', group_children: '0', selected_currency: 'EUR', lang: OT.lang === 'bg' ? 'bg' : 'en-gb' });
    return `<div class="tv-res">
      <div class="tv-meta"><b class="small">${esc(t('Places to stay near your plan'))}</b><span class="small muted">· ${esc(OT.pl(list.length, 'option'))}</span></div>
      ${types.length > 1 ? `<div class="tv-chips" role="group" aria-label="${esc(t('Type'))}"><button aria-pressed="${ty === 'all'}" data-htype="all">${esc(t('All'))}</button>${types.map(k => `<button aria-pressed="${ty === k}" data-htype="${k}">${esc(t(STAY_TYPE[k]))}</button>`).join('')}</div>` : ''}
      <div class="st-grid">${shown.map(x => `<article class="st-card">${OT.photo(x.image, 'sight', { cls: 'st-ph', icon: 'bed', geo: [x.lat, x.lon], sizes: '260px' })}
        <div class="st-body"><b class="st-name">${esc(x.name)}</b>
          <span class="small muted">${esc(t(STAY_TYPE[x.type] || 'Hotel'))}${x.stars ? ' · ' + '★'.repeat(Math.min(5, x.stars)) : ''}${x.rooms ? ' · ' + esc(t('{n} rooms', { n: x.rooms })) : ''}</span>
          <span class="small muted">${esc(t('{d} km from your plan', { d: Number(x.km).toLocaleString(OT.locale(), { maximumFractionDigits: 1 }) }))}${x.address ? ' · ' + esc(x.address) : ''}</span>
          <div class="row" style="gap:6px;margin-top:auto">${linkOut(priceUrl(x), t('Check price'), 'btn btn-ink btn-sm')}${x.website ? linkOut(x.website, t('Website'), 'btn btn-quiet btn-sm') : ''}${readOnly ? '' : `<button class="btn btn-quiet btn-sm" data-act="stay-here" data-name="${esc(x.name)}">${esc(t('I’ll stay here'))}</button>`}</div></div></article>`).join('')}</div>
      ${list.length > shown.length ? `<button class="btn btn-quiet btn-sm" data-act="all-res" data-kind="hotels">${esc(t('Show all {n}', { n: list.length }))}</button>` : ''}
      <span class="tiny muted">${esc(t('Places from OpenStreetMap. Prices aren’t listed here — “Check price” opens that place on Booking.com for your dates.'))}</span>
    </div>`;
  }
  function keylessFlights(st) {
    if (!T.departure) return `<p class="small muted" style="margin:0">${esc(t('Type where you’re travelling from to compare flights for your dates.'))}</p>`;
    const d = (st && (st.data || (st.prev && st.prev.data))) || {};
    if (d.error === 'SAME') return `<p class="err">${esc(t('You’re already at the destination’s airport — no flight needed.'))}</p>`;
    return routesHTML(d, st) + compareHTML('flights', flightLinks(d.origin, d.destination), t('Compare on these sites: they open with your route, dates and travellers filled in, so you see the real prices there.'));
  }
  function keylessStays() {
    return placesHTML(travel.hotels) + compareHTML('hotels', stayLinks(), stayCap() ? t('Compare on these sites: they open with your dates, guests and up to {x} a night filled in.', { x: OT.money(stayCap()) }) : t('Compare on these sites: they open with your dates and guests filled in.'));
  }

  function flightsOut() {
    const st = travel.flights;
    if (!live('flights')) return keylessFlights(st);
    if (!st) return `<p class="small muted" style="margin:0">${esc(t('Search to compare flights for your exact dates right here. Prices are checked against your flight budget.'))}</p>`;
    if (st.status === 'loading') return loadingRows(3);
    if (st.status === 'error') return `<p class="err">${esc(st.err)}</p>${st.data && st.data.fallbackUrl ? linkOut(st.data.fallbackUrl, t('Try Google Flights')) : ''}`;
    const d = st.data, p = budgetPlan();
    if (d.error === 'AIRPORT') return `<p class="err">${esc(t('We couldn’t match an airport for that city. Try the nearest big city.'))}</p>`;
    if (d.error === 'SAME') return `<p class="err">${esc(t('You’re already at the destination’s airport — no flight needed.'))}</p>`;
    if (!d.configured) return `<div class="tv-off"><p class="small" style="margin:0">${esc(t('Live flight prices aren’t switched on in OTATAM yet, so nothing is shown here instead of made-up numbers. Google Flights opens with your route, dates and travellers filled in.'))}</p>${linkOut(d.fallbackUrl, t('See flights {a} → {b}', { a: d.origin || '', b: d.destination || '' }), 'btn btn-go btn-sm')}</div>`;
    const sort = prefs().fsort || 'price';
    const items = (d.results || []).slice().sort((a, b) => sort === 'fast' ? (a.durationMin || 1e9) - (b.durationMin || 1e9) : sort === 'best' ? (b.best ? 1 : 0) - (a.best ? 1 : 0) || flTotal(a) - flTotal(b) : flTotal(a) - flTotal(b));
    st.items = items;
    const cap = p.total && !p.booked('flights') ? p.target.flights : 0;
    const shown = st.all ? items : items.slice(0, 6);
    const ins = d.insights;
    const insight = ins && (ins.level || ins.typical) ? `<div class="tv-insight lvl-${esc(ins.level || 'typical')}"><div><b>${esc(ins.level === 'low' ? t('Prices are low for these dates') : ins.level === 'high' ? t('Prices are high for these dates') : t('Prices are typical for these dates'))}</b>${ins.typical ? `<span class="small muted">${esc(t('Usually {a}–{b} for this trip', { a: OT.money(ins.typical[0]), b: OT.money(ins.typical[1]) }))}</span>` : ''}</div>${spark(ins.history, { w: 150, h: 36 })}</div>` : '';
    let cal = '';
    if (d.calendar && d.calendar.length > 3) {
      const max = Math.max(...d.calendar.map(c => c.price)), min = Math.min(...d.calendar.map(c => c.price));
      cal = `<div class="tv-cal"><span class="tiny muted">${esc(t('Cheapest one-way fare by day, per person, from searches in the last days'))}</span><div class="tv-cal-bars">${d.calendar.map(c => `<span class="${c.date === T.startDate ? 'on' : ''} ${c.price === min ? 'min' : ''}" title="${esc(OT.date(c.date, { day: 'numeric', month: 'short' }) + ' · ' + OT.money(c.price))}"><i style="height:${Math.max(12, Math.round(c.price / max * 100))}%"></i><small>${esc(c.date.slice(8).replace(/^0/, ''))}</small></span>`).join('')}</div><span class="tiny muted">${esc(t('Lowest: {x} on {d}', { x: OT.money(min), d: OT.date(d.calendar.find(c => c.price === min).date, { day: 'numeric', month: 'short' }) }))}</span></div>`;
    }
    const rows = shown.map(x => {
      const i = items.indexOf(x), total = flTotal(x), fit = cap ? (total <= cap ? `<span class="fit ok">${esc(t('Fits your budget'))}</span>` : `<span class="fit over">${esc(t('{x} over budget', { x: OT.money(total - cap) }))}</span>`) : '';
      const nextDay = x.arrival && dpart(x.arrival) && dpart(x.departure) && dpart(x.arrival) !== dpart(x.departure) ? ' <sup>+1</sup>' : '';
      return `<div class="fl-row"><span class="fl-logo">${x.logo ? `<img src="${esc(x.logo)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.remove()">` : ''}${I('plane')}</span>
        <div class="fl-main"><b>${esc(hm(x.departure) || OT.date(dpart(x.departure), { day: 'numeric', month: 'short' }))}${x.arrival ? ` – ${esc(hm(x.arrival))}${nextDay}` : ''}</b> <span class="small muted">${esc(x.carrier)}</span><br><span class="small muted">${esc(`${x.from} → ${x.to}`)} · ${esc(x.duration)} · ${esc(x.stops ? OT.pl(x.stops, 'stop') + (x.via && x.via.length ? ` (${x.via.join(', ')})` : '') : t('direct'))}</span>${x.returnDeparture ? `<br><span class="tiny muted">${esc(t('Return {d}', { d: OT.date(dpart(x.returnDeparture), { day: 'numeric', month: 'short' }) + (hm(x.returnDeparture) ? ' · ' + hm(x.returnDeparture) : '') }))}</span>` : ''}</div>
        <div class="fl-price"><b>${esc(OT.money(total))}</b><span class="tiny muted">${esc(x.pricePer === 'person' ? t('{x} × {n}', { x: OT.money(x.price), n: people() }) : people() > 1 ? t('total for {n}', { n: people() }) : (T.days.length ? t('return') : ''))}</span>${fit}</div>
        <div class="fl-act">${readOnly ? '' : `<button class="btn btn-ink btn-sm" data-act="pick" data-kind="flights" data-i="${i}">${esc(t('Choose'))}</button>`}${linkOut(x.link, t('Book'), 'btn btn-quiet btn-sm')}</div></div>`;
    }).join('');
    return `<div class="tv-res">
      <div class="tv-meta"><span class="small"><b>${esc(`${d.origin} → ${d.destination}`)}</b> · ${esc(OT.pl(items.length, 'option'))}</span><span class="spacer"></span>
        <div class="seg seg-sm" role="group" aria-label="${esc(t('Sort'))}">${[['price', 'Cheapest'], ['fast', 'Fastest'], ['best', 'Best']].map(([k, l]) => `<button aria-pressed="${sort === k}" data-fsort="${k}">${esc(t(l))}</button>`).join('')}</div></div>
      ${insight}${cal}
      ${items.length ? `<div class="fl-list">${rows}</div>${items.length > 6 && !st.all ? `<button class="btn btn-quiet btn-sm" data-act="all-res" data-kind="flights">${esc(t('Show all {n}', { n: items.length }))}</button>` : ''}` : `<p class="small muted">${esc(d.note === 'cached48h' ? t('No fares for these dates were found in recent searches. Try other dates, or check the airline directly.') : t('No flights found for these dates.'))}</p>`}
      <p class="tiny muted" style="margin:0">${esc(d.note === 'cached48h' ? t('Fares other travellers found on {p} in the last 48 hours. The final price is confirmed when you book.', { p: d.provider }) : t('Live prices from {p}, checked {time}. The final price is confirmed when you book with the airline or agency.', { p: d.provider, time: new Date(d.checkedAt || Date.now()).toLocaleTimeString(OT.locale(), { hour: '2-digit', minute: '2-digit' }) }))}</p>
    </div>`;
  }

  function staysOut() {
    const st = travel.hotels;
    if (!live('stays')) return keylessStays();
    if (!st) return `<p class="small muted" style="margin:0">${esc(t('Search to see places to stay near your plan, filtered by your nightly budget.'))}</p>`;
    if (st.status === 'loading') return loadingRows(4);
    if (st.status === 'error') return `<p class="err">${esc(st.err)}</p>${st.data && st.data.links ? `<div class="row">${st.data.links.map(l => linkOut(l.url, l.provider)).join('')}</div>` : ''}`;
    const d = st.data, cap = stayCap();
    if (!d.configured) return `<div class="tv-off"><p class="small" style="margin:0">${esc(cap ? t('Live stay prices aren’t switched on in OTATAM yet. These open with your dates, guests and up to {x} a night already set:', { x: OT.money(cap) }) : t('Live stay prices aren’t switched on in OTATAM yet. These open with your dates and guests already set:'))}</p><div class="row">${(d.links || []).map(l => linkOut(l.url, l.provider)).join('')}</div></div>`;
    const items = (d.results || []).slice();
    st.items = items;
    const shown = st.all ? items : items.slice(0, 8);
    const cards = shown.map(x => {
      const i = items.indexOf(x), fit = cap && x.night ? (x.night <= cap ? `<span class="fit ok">${esc(t('Fits your budget'))}</span>` : `<span class="fit over">${esc(t('{x} a night over', { x: OT.money(x.night - cap) }))}</span>`) : '';
      return `<article class="st-card"><div class="st-ph">${I('bed')}${x.image ? `<img src="${esc(x.image)}" alt="" loading="lazy" referrerpolicy="no-referrer" onload="this.classList.add('ok')" onerror="this.remove()">` : ''}</div>
        <div class="st-body"><b class="st-name">${esc(x.name)}</b>
          <span class="small muted">${[x.stars ? '★'.repeat(Math.min(5, x.stars)) : '', x.rating ? `${Number(x.rating).toFixed(1)}/5${x.reviews ? ` (${Number(x.reviews).toLocaleString(OT.locale())})` : ''}` : ''].filter(Boolean).map(esc).join(' · ')}</span>
          ${x.km != null ? `<span class="small muted">${esc(t('{d} km from your plan', { d: x.km.toLocaleString(OT.locale(), { maximumFractionDigits: 1 }) }))}</span>` : ''}
          <div class="st-price"><b>${esc(OT.money(x.night || x.total / (d.nights || 1)))}</b><span class="tiny muted">${esc(t('a night · {x} total', { x: OT.money(x.total) }))}</span></div>${fit}
          <div class="row" style="gap:6px;margin-top:auto">${readOnly ? '' : `<button class="btn btn-ink btn-sm" data-act="pick" data-kind="hotels" data-i="${i}">${esc(t('Choose'))}</button>`}${linkOut(x.link, t('Website'), 'btn btn-quiet btn-sm')}</div></div></article>`;
    }).join('');
    return `<div class="tv-res">
      <div class="tv-meta"><span class="small"><b>${esc(A.destName(T.destination))}</b> · ${esc(OT.pl(items.length, 'option'))}${cap ? ' · ' + esc(t('up to {x} a night', { x: OT.money(cap) })) : ''}</span></div>
      ${items.length ? `<div class="st-grid">${cards}</div>${items.length > 8 && !st.all ? `<button class="btn btn-quiet btn-sm" data-act="all-res" data-kind="hotels">${esc(t('Show all {n}', { n: items.length }))}</button>` : ''}` : `<p class="small muted">${esc(cap ? t('Nothing under {x} a night for these dates. Raise the nightly limit or try other dates.', { x: OT.money(cap) }) : t('No stays found for these dates.'))}</p>`}
      <p class="tiny muted" style="margin:0">${esc(t('Live prices from {p}, checked {time}. Taxes and the final price are confirmed when you book.', { p: d.provider, time: new Date(d.checkedAt || Date.now()).toLocaleTimeString(OT.locale(), { hour: '2-digit', minute: '2-digit' }) }))}</p>
    </div>`;
  }

  function bookingsHTML() {
    const p = budgetPlan(), end = tripEnd(), cap = stayCap();
    const dates = T.startDate ? `${OT.date(T.startDate, { day: 'numeric', month: 'short' })} – ${OT.date(end, { day: 'numeric', month: 'short' })}` : '';
    const noDates = !T.startDate ? `<p class="small muted" style="margin:0">${esc(t('Add your travel dates to search flights and stays.'))} <button class="link-btn" data-act="edit-trip">${esc(t('Add dates'))}</button></p>` : '';
    const flBudget = p.total ? (p.booked('flights') ? '' : `<span class="tiny muted">${esc(t('Flight budget: {x} ({y} per person)', { x: OT.money(p.target.flights), y: OT.money(p.target.flights / p.people) }))}</span>`) : `<span class="tiny muted">${esc(t('Set a budget to see which flights fit.'))} <button class="link-btn" data-act="go-budget">${esc(t('Set budget'))}</button></span>`;
    return `<div class="stack" style="max-width:980px;gap:18px">
      <section class="book-card tv">
        <div class="tv-head"><h3>${I('plane')}${esc(t('Flights'))}</h3><span class="spacer"></span>${watchHTML('flights')}</div>
        ${chosenHTML('flights')}
        ${noDates || `<div class="tv-form">
          <label class="field"><span>${esc(t('From'))}</span><input class="input" data-from value="${esc(T.departure || '')}" placeholder="${esc(t('e.g. Sofia'))}" autocomplete="off"></label>
          <div class="field"><span>${esc(t('To'))}</span><div class="tv-fixed">${esc(A.destName(T.destination))}</div></div>
          <div class="field"><span>${esc(t('Dates'))}</span><div class="tv-fixed">${esc(dates)} · ${esc(OT.pl(p.people, 'traveller'))}</div></div>
          <label class="tv-check"><input type="checkbox" data-fdirect ${prefs().direct ? 'checked' : ''}> ${esc(t('Direct only'))}</label>
          ${live('flights') ? `<button class="btn btn-ink" data-act="flights">${I('search')}${esc(t('Search flights'))}</button>` : ''}
        </div>${flBudget}`}
        <div data-flight-out>${T.startDate ? flightsOut() : ''}</div>
      </section>
      <section class="book-card tv tv-stays">
        <div class="tv-head"><h3>${I('bed')}${esc(t('Places to stay'))}</h3><span class="spacer"></span>${watchHTML('hotels')}</div>
        ${chosenHTML('hotels')}
        ${noDates || `<div class="tv-form">
          <div class="field"><span>${esc(t('Where'))}</span><div class="tv-fixed">${esc(A.destName(T.destination))} · ${esc(OT.pl(tripNights(), 'night'))} · ${esc(OT.pl(p.people, 'guest'))}</div></div>
          <label class="field"><span>${esc(t('Up to, per night'))}</span><input class="input" type="number" min="0" step="5" inputmode="numeric" data-hmax value="${cap || ''}" placeholder="${esc(t('No limit'))}"></label>
          ${live('stays') ? `<div class="field"><span>${esc(t('Sort'))}</span><div class="seg seg-sm">${[['best', 'Best'], ['price', 'Cheapest'], ['rating', 'Top rated']].map(([k, l]) => `<button aria-pressed="${(prefs().hsort || 'best') === k}" data-hsort="${k}">${esc(t(l))}</button>`).join('')}</div></div>` : ''}
          ${live('stays') ? `<button class="btn btn-ink" data-act="hotels">${I('search')}${esc(t('Search stays'))}</button>` : ''}
        </div>${p.total && !p.booked('stay') && prefs().hmax == null ? `<span class="tiny muted">${esc(t('The nightly limit comes from your stay budget. Change it here or in Budget.'))}</span>` : ''}`}
        <div data-hotel-out>${T.startDate ? staysOut() : ''}</div>
      </section>
      <p class="tiny muted" style="margin:-6px 4px 0">${esc(t('You pay the airline, hotel or agency directly when you book. OTATAM never takes payment for tickets or rooms.'))}</p>
      <section class="panel"><div class="row" style="margin-bottom:12px"><h3 class="h3">${esc(t('My reservations'))}</h3><span class="spacer"></span><button class="btn btn-line btn-sm" data-act="add-res">${I('plus')}${esc(t('Add reservation'))}</button></div>
        <div class="stack" style="gap:8px">${T.bookings.length ? T.bookings.slice().sort((a, b) => String(a.date + a.time).localeCompare(String(b.date + b.time))).map(resHTML).join('') : `<p class="small muted" style="margin:0">${esc(t('Keep flight numbers, hotel confirmations and tickets in one place. They also show up in Today on the right day.'))}</p>`}</div>
      </section></div>`;
  }
  function paintTravel(kind) {
    if (!root || tab !== 'bookings') return;
    const out = $(kind === 'flights' ? '[data-flight-out]' : '[data-hotel-out]', root);
    if (out) {
      // Keep whatever the traveller is typing into "Add what you found" while the links refresh.
      const keep = {}, act = document.activeElement, focusName = act && out.contains(act) && act.closest('[data-found]') ? act.name : null;
      $$('[data-found] input', out).forEach(i => { if (i.value) keep[i.name] = i.value; });
      out.innerHTML = kind === 'flights' ? flightsOut() : staysOut();
      const f = $('[data-found]', out);
      if (f) { Object.entries(keep).forEach(([n, v]) => { if (f[n]) f[n].value = v; }); if (focusName && f[focusName]) f[focusName].focus({ preventScroll: true }); }
    }
    const card = out && out.closest('.book-card');
    const head = card && $('.tv-head', card);
    if (head) { const w = $('.tv-watch, .tv-watch-btn', head); const html = watchHTML(kind); if (w) w.outerHTML = html || ''; else if (html) head.insertAdjacentHTML('beforeend', html); }
  }
  async function searchTravel(kind, { quiet = false } = {}) {
    if (!T.startDate) return;
    if (kind === 'hotels' && !live('stays') && travel.hotels && travel.hotels.status !== 'error') { paintTravel(kind); return; }
    const p = travelParams(kind), key = watchKey(kind, p);
    if (kind === 'flights' && !p.from) { travel.flights = { status: 'error', key, err: t('Add where you’re travelling from first.') }; paintTravel(kind); const f = root && $('[data-from]', root); if (f) f.focus(); return; }
    // Without live fares the comparison links stay on screen while the airport codes are looked up.
    if (kind === 'flights' && !live('flights')) { travel[kind] = { status: 'loading', key, prev: travel[kind] }; }
    else if (!quiet || !travel[kind]) { travel[kind] = { status: 'loading', key }; paintTravel(kind); }
    try {
      const d = await OT.api('/api/' + kind, { method: 'POST', body: p, timeout: 45000 });
      travel[kind] = { status: 'done', key, data: d };
      recordWatch(kind, key, d);
    } catch (e) { travel[kind] = { status: 'error', key, err: e.message, data: e.data }; }
    paintTravel(kind);
  }
  function autoCheck() {
    if (readOnly || !T.startDate) return;
    // Without live fares, look up the airport codes once so the comparison links open the exact route.
    if (!live('flights') && T.departure && !travel.flights) searchTravel('flights');
    if (!live('stays') && !travel.hotels) searchTravel('hotels');
    if (!T.watch) return;
    ['flights', 'hotels'].forEach(kind => {
      const w = T.watch[kind];
      if (!w || w.key !== watchKey(kind, travelParams(kind))) return;
      if (travel[kind] && travel[kind].status === 'loading') return;
      if (!travel[kind] || Date.now() - (w.checked || 0) > 3 * 3600e3) searchTravel(kind, { quiet: !!travel[kind] });
    });
  }
  function pickResult(kind, i) {
    const st = travel[kind], x = st && st.items && st.items[i];
    if (!x) return;
    if (String(x.currency || 'EUR').toUpperCase() !== 'EUR') { OT.toast(t('This price is not in EUR, so it wasn’t added automatically.')); return; }
    const cat = kind === 'flights' ? 'flights' : 'stay';
    const amount = Math.round((kind === 'flights' ? flTotal(x) : x.total) * 100) / 100;
    const title = kind === 'flights' ? `${x.carrier} ${x.from}→${x.to}${hm(x.departure) ? ' ' + hm(x.departure) : ''}` : x.name;
    let replaced = false;
    mutate(tr => {
      const before = tr.budget.expenses.length;
      tr.budget.expenses = tr.budget.expenses.filter(e => !(e.pick && e.category === cat));
      replaced = tr.budget.expenses.length < before;
      tr.budget.expenses.push({ id: OT.uid('e'), title: title.slice(0, 80), amount, category: cat, date: T.startDate || OT.today(), source: st.data.provider, pick: true, link: x.link || '' });
    }, { map: false });
    OT.toast(replaced ? t('Switched your choice. The rest of the budget is split again.') : t('Added to your budget. The rest is split again.'), { action: t('See budget'), onAction: () => switchTab('budget') });
  }

  /* ---------------- CHECKLIST ---------------- */
  function checklistHTML() {
    const done = T.checklist.filter(c => c.done).length;
    return `<div class="stack" style="max-width:720px;gap:10px">
      <div class="row"><h3 class="h3">${esc(t('Before you go'))}</h3><span class="spacer"></span><span class="small muted">${done} / ${T.checklist.length}</span></div>
      ${T.checklist.map(c => `<div class="check-row ${c.done ? 'done' : ''}"><input type="checkbox" data-check="${esc(c.id)}" ${c.done ? 'checked' : ''} aria-label="${esc(c.text)}"><span style="flex:1">${esc(c.text)}</span><button class="icon-btn" data-act="del-check" data-id="${esc(c.id)}" aria-label="${esc(t('Remove item'))}">${I('x')}</button></div>`).join('')}
      <form class="row" data-check-add style="margin-top:6px"><input class="input" name="text" maxlength="120" placeholder="${esc(t('Add an item'))}" style="flex:1;min-width:200px"><button class="btn btn-ink">${I('plus')}${esc(t('Add'))}</button></form>
    </div>`;
  }

  /* ---------------- MAP ---------------- */
  function drawMap() {
    if (!root) return;
    const el = $('#tmap', root);
    if (!el) return;
    if (GL === null) {
      if (!glWait) { glWait = true; OT.mapLib().then(lib => { GL = !!lib; glWait = false; drawMap(); }); }
      return;
    }
    if (!GL && !window.L) { setTimeout(drawMap, 300); return; }
    const f = $('.map-filter', root);
    f.innerHTML = (GL ? `<button class="tour-btn" data-tour-start aria-pressed="${!!tour}">${tour ? '■ ' + esc(t('Stop')) : '▶ ' + esc(t('Tour'))}</button>` : '') + `<button aria-pressed="${mapFilter === 'all'}" data-filter="all">${esc(t('All days'))}</button>` + T.days.map((d, i) => lockedDay(i) ? '' : `<button aria-pressed="${mapFilter === String(i)}" data-filter="${i}" style="--c:${A.dayColor(i)}"><i></i>${esc(t('Day {n}', { n: i + 1 }))}</button>`).join('');
    $$('[data-filter]', f).forEach(b => b.onclick = () => { if (tour) stopTour(true); mapFilter = b.dataset.filter; mapAuto = false; drawMap(); });
    const tb = $('[data-tour-start]', f); if (tb) tb.onclick = () => { if (tour) stopTour(); else startTour(); };
    if (GL) { drawGL(el); return; }
    if (!map || map.getContainer() !== el) {
      if (map) map.remove();
      map = L.map(el, { zoomControl: false, scrollWheelZoom: true });
      L.control.zoom({ position: 'bottomleft' }).addTo(map);
      L.tileLayer(TILE, { maxZoom: 19, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>' }).addTo(map);
      layer = L.layerGroup().addTo(map);
    }
    layer.clearLayers(); markers.clear();
    const one = mapFilter !== 'all';
    leafRoutes();
    T.days.forEach((d, di) => {
      if ((one && mapFilter !== String(di)) || lockedDay(di)) return;
      const c = A.dayColor(di);
      d.stops.forEach((s, si) => {
        const size = one ? 30 : 24;
        const icon = L.divIcon({ className: '', html: `<div class="map-pin${one ? '' : ' sm'}" style="--c:${c}">${si + 1}</div>`, iconSize: [size, size], iconAnchor: [size / 2, size / 2] });
        const m = L.marker([s.lat, s.lon], { icon, title: s.name, riseOnHover: true }).addTo(layer);
        m.bindTooltip(esc(s.name), { permanent: one, direction: 'right', offset: [size / 2 + 2, 0], className: 'pin-label', opacity: 1 });
        m.bindPopup(popHTML(s, di, si));
        m.on('popupopen', e => { const b = e.popup.getElement().querySelector('[data-pop]'); if (b) b.onclick = () => openPlace(di, si); highlight(s.id, false); });
        markers.set(s.id, m);
      });
    });
    fitMap();
  }
  // Plain map: the same street routes, drawn under the stops (redrawn on their own when a route arrives).
  function leafRoutes() {
    if (!map || GL || !window.L) return;
    if (!rlayer || !map.hasLayer(rlayer)) rlayer = L.layerGroup().addTo(map);
    rlayer.clearLayers();
    const one = mapFilter !== 'all', R = routeData(one), ll = g => g.map(p => [p[1], p[0]]);
    const w = one ? 6 : 4, opt = { lineCap: 'round', lineJoin: 'round', interactive: false };
    const street = R.segs.filter(f => f.properties.m === 'walk' || f.properties.m === 'ride');
    // All white casings first, then the coloured lines, so legs join without seams.
    street.forEach(f => L.polyline(ll(f.geometry.coordinates), Object.assign({ color: '#fff', weight: w + 4, opacity: .95 }, opt)).addTo(rlayer));
    street.forEach(f => { const p = f.properties; L.polyline(ll(f.geometry.coordinates), Object.assign({ color: p.c, weight: w, opacity: p.m === 'ride' ? .6 : 1, dashArray: p.m === 'ride' ? `${w * 1.6} ${w * 1.3}` : null }, opt)).addTo(rlayer); });
    R.segs.filter(f => f.properties.m === 'link' || f.properties.m === 'wait').forEach(f => L.polyline(ll(f.geometry.coordinates), Object.assign({ color: f.properties.c, weight: f.properties.m === 'link' ? 3 : 3.5, opacity: .8, dashArray: '1 7' }, opt)).addTo(rlayer));
    askRoutes(R.ask);
  }
  // Street routes for the days on the map, in the shape both maps draw: legs that follow streets ("walk", or "ride"
  // when the leg is too long to walk), short dotted links from a stop to its street, and straight dotted lines
  // while a route is loading or where there is none. Plus one line per day for the light that travels along it.
  const F = (p, g) => ({ type: 'Feature', properties: p, geometry: { type: 'LineString', coordinates: g } });
  function routeData(one) {
    const segs = [], trails = [], ask = [];
    T.days.forEach((d, di) => {
      if ((one && mapFilter !== String(di)) || lockedDay(di)) return;
      const c = A.dayColor(di), ok = d.stops.filter(okLL);
      if (ok.length < 2) return;
      const pts = ok.map(s => [Number(s.lon), Number(s.lat)]);
      const r = OT.routeKnown ? OT.routeKnown(pts) : null;
      if (r === undefined) ask.push(pts);
      const trail = [];
      for (let i = 1; i < ok.length; i++) {
        const g = r && r.legs[i - 1] && r.legs[i - 1].length > 1 ? r.legs[i - 1] : null;
        const m = !g ? 'wait' : legInfo(ok[i - 1], ok[i]).mode === 'walking' ? 'walk' : 'ride';
        if (g || OT.km(ok[i - 1].lat, ok[i - 1].lon, ok[i].lat, ok[i].lon) > .005) segs.push(F({ c, m, di }, g || [pts[i - 1], pts[i]]));
        (g || [pts[i - 1], pts[i]]).forEach(p => { const q = trail[trail.length - 1]; if (!q || q[0] !== p[0] || q[1] !== p[1]) trail.push(p); });
      }
      if (r) r.snap.forEach((p, i) => { if (pts[i] && OT.km(p[1], p[0], pts[i][1], pts[i][0]) > .012) segs.push(F({ c, m: 'link', di }, [pts[i], p])); });
      if (r && trail.length > 1) trails.push(F({ c, di }, trail)); // the light runs only along real streets
    });
    return { segs, trails, ask };
  }
  // Ask for missing routes (the router takes one a second); redraw just the routes as each one arrives.
  function askRoutes(list) {
    if (!OT.route || !list.length) return;
    const m = map;
    list.forEach(pts => OT.route(pts).then(v => {
      if (!v || map !== m) return;
      clearTimeout(routeRedraw);
      routeRedraw = setTimeout(() => { if (map !== m) return; if (GL) { if (glReady) glRoutes(); } else leafRoutes(); }, 60);
    }));
  }
  const popHTML = (s, di, si) => `<b>${esc(s.name)}</b>${esc(t('Day {n}', { n: di + 1 }))} · ${esc(t(A.KIND[s.kind] || 'Sight'))}<div class="pop-actions"><button data-pop="${di}:${si}">${esc(t('Details'))}</button><a href="${esc(gdir(s))}" target="_blank" rel="noopener">${esc(t('Navigate'))}</a></div>`;

  // Bump-style map: round photo pins that pop in, street routes drawn as paths of dots that draw themselves in,
  // a small light travelling the day's route, and a card that slides up when a stop is tapped.
  function drawGL(el) {
    if (!map || map.getContainer() !== el || glLang !== OT.lang) {
      if (map) map.remove();
      glLang = OT.lang; glReady = false; glPop = null; glCard = null;
      const m = map = OT.vmap(el, { center: [Number(T.destination.lon) || 0, Number(T.destination.lat) || 0], zoom: 12 });
      m.addControl(new maplibregl.NavigationControl({ showCompass: true, visualizePitch: true }), 'bottom-left');
      m.addControl(mapButtons(), 'bottom-left');
      m.on('load', () => { if (map !== m) return; glLayers(m); glReady = true; glUpdate(false); m.once('idle', maybeAutoTour); });
      return;
    }
    if (glReady) glUpdate(true);
  }
  // 3D and day/night buttons, in the same group style as zoom.
  function mapButtons() {
    let box = null;
    return {
      onAdd() {
        const p = OT.mapPrefs(), order = OT.MAP_THEMES || ['real', 'day', 'night'], next = order[(order.indexOf(p.theme) + 1) % order.length];
        const NEXT = { real: ['globe', t('Realistic map')], day: ['sun', t('Day map')], night: ['moon', t('Night map')] }[next];
        box = document.createElement('div');
        box.className = 'maplibregl-ctrl maplibregl-ctrl-group ot-map-btns';
        box.innerHTML = `<button type="button" data-mp="d3" aria-pressed="${!!p.d3}" title="${esc(t('3D view'))}" aria-label="${esc(t('3D view'))}"><b>3D</b></button><button type="button" data-mp="theme" title="${esc(NEXT[1])}" aria-label="${esc(NEXT[1])}">${I(NEXT[0])}</button>`;
        box.querySelector('[data-mp="d3"]').onclick = e => {
          const d3 = !OT.mapPrefs().d3;
          OT.setMapPrefs({ d3 }); e.currentTarget.setAttribute('aria-pressed', String(d3));
          if (map && glReady) { OT.map3d(map, d3); fitMap(true); }
        };
        box.querySelector('[data-mp="theme"]').onclick = () => {
          OT.setMapPrefs({ theme: next });
          if (map) { map.remove(); map = null; glReady = false; glCard = null; }
          drawMap();
        };
        return box;
      },
      onRemove() { if (box) box.remove(); box = null; }
    };
  }
  const none = () => ({ type: 'FeatureCollection', features: [] });
  function glLayers(m) {
    m.addSource('ot-route', { type: 'geojson', data: none(), attribution: OT.ROUTE_CREDIT ? OT.ROUTE_CREDIT() : '' });
    m.addSource('ot-stops', { type: 'geojson', data: none() });
    m.addSource('ot-comet', { type: 'geojson', data: none() });
    const round = { 'line-cap': 'round', 'line-join': 'round' }, M = v => ['==', ['get', 'm'], v];
    // Routes along the streets: one smooth line in the day's colour with a narrow edge and a soft glow, the same
    // at every zoom and in 3D. Legs too long to walk are dashed; links from a stop to its street and routes still
    // loading are small dots.
    const night = m.otTheme === 'night';
    m.addLayer({ id: 'route-glow', type: 'line', source: 'ot-route', filter: ['match', ['get', 'm'], ['walk', 'ride'], true, false], layout: round, paint: { 'line-color': ['get', 'c'], 'line-width': BW.glow[0], 'line-blur': BW.blur, 'line-opacity': night ? .38 : .22 } });
    m.addLayer({ id: 'route-casing', type: 'line', source: 'ot-route', filter: M('walk'), layout: round, paint: { 'line-color': night ? '#0b1a14' : '#ffffff', 'line-width': BW.edge[0] } });
    m.addLayer({ id: 'route-line', type: 'line', source: 'ot-route', filter: M('walk'), layout: round, paint: { 'line-color': ['get', 'c'], 'line-width': BW.line[0] } });
    m.addLayer({ id: 'route-ride', type: 'line', source: 'ot-route', filter: M('ride'), layout: { 'line-cap': 'butt', 'line-join': 'round' }, paint: { 'line-color': ['get', 'c'], 'line-width': BW.line[0], 'line-opacity': .8, 'line-dasharray': [2, 1.4] } });
    m.addLayer({ id: 'route-link', type: 'line', source: 'ot-route', filter: ['match', ['get', 'm'], ['link', 'wait'], true, false], layout: round, paint: { 'line-color': ['get', 'c'], 'line-width': ['match', ['get', 'm'], 'link', 2.2, 2.8], 'line-opacity': ['match', ['get', 'm'], 'link', .95, .7], 'line-dasharray': [0, 2] } });
    m.addLayer({ id: 'comet-glow', type: 'circle', source: 'ot-comet', paint: { 'circle-radius': 15, 'circle-color': ['get', 'c'], 'circle-blur': 1, 'circle-opacity': .55 } });
    m.addLayer({ id: 'comet', type: 'circle', source: 'ot-comet', paint: { 'circle-radius': 5.5, 'circle-color': '#ffffff', 'circle-stroke-color': ['get', 'c'], 'circle-stroke-width': 3 } });
    // OTATAM pins (drawn on a canvas, see drawPin): a glossy teardrop in the day's colour with a white sticker edge,
    // the place's photo or icon in its head and a lime number badge in the display font. All days: smaller teardrops
    // with the number inside. They stand upright in 3D, drop in with a bounce, and the selected one grows and pulses.
    m.addLayer({ id: 'pin-hl', type: 'circle', source: 'ot-stops', filter: ['==', ['get', 'id'], ''], paint: { 'circle-radius': 14, 'circle-color': ['get', 'c'], 'circle-opacity': .18, 'circle-stroke-color': ['get', 'c'], 'circle-stroke-width': 2.5, 'circle-stroke-opacity': .85, 'circle-pitch-alignment': 'map' } });
    m.addLayer({ id: 'pin-hit', type: 'circle', source: 'ot-stops', paint: { 'circle-radius': 24, 'circle-color': '#000000', 'circle-opacity': 0, 'circle-translate': [0, -36], 'circle-translate-anchor': 'viewport' } });
    // Names in pills that move or hide so they never overlap.
    m.addLayer({ id: 'stop-label', type: 'symbol', source: 'ot-stops', layout: { 'text-field': ['get', 'name'], 'text-font': ['Noto Sans Bold'], 'text-size': 12, 'text-max-width': 11, 'text-variable-anchor-offset': PIN.L.lab, 'text-justify': 'auto', 'text-padding': 3, 'icon-image': night ? 'ot-pill-dark' : 'ot-pill', 'icon-text-fit': 'both', 'icon-text-fit-padding': [3, 7, 3, 7], 'icon-padding': 0, 'symbol-sort-key': ['get', 'n'] }, paint: { 'text-color': night ? '#f1f8f3' : '#1d3a31' } });
    // Pins go above the names and are placed first, so a name never covers a pin (it moves to another side or hides).
    m.addLayer({ id: 'pin', type: 'symbol', source: 'ot-stops', layout: { 'icon-image': ['get', 'pin'], 'icon-anchor': 'bottom', 'icon-offset': [0, 6], 'icon-allow-overlap': true, 'icon-ignore-placement': false, 'icon-padding': 0, 'icon-pitch-alignment': 'viewport', 'icon-rotation-alignment': 'viewport', 'symbol-z-order': 'viewport-y' }, paint: { 'icon-translate-anchor': 'viewport' } });
    ['pin', 'pin-hit', 'stop-label'].forEach(id => {
      m.on('click', id, e => {
        if (e.originalEvent && e.originalEvent.otStop) return;
        const p = e.features && e.features[0] && e.features[0].properties;
        if (e.originalEvent) e.originalEvent.otStop = true;
        if (p) openCard(Number(p.di), Number(p.si));
      });
      m.on('mouseenter', id, () => { m.getCanvas().style.cursor = 'pointer'; });
      m.on('mouseleave', id, () => { m.getCanvas().style.cursor = ''; });
    });
    m.on('click', e => { if (!(e.originalEvent && e.originalEvent.otStop)) closeCard(); });
  }

  // Route widths by zoom: one day (index 0), all days (index 1) slimmer. Capped so close up it stays a line, not a band.
  const ZW = (pairs, k = 1, add = 0) => ['interpolate', ['linear'], ['zoom'], ...pairs.flatMap(([z, w]) => [z, Math.round((w * k + add) * 100) / 100])];
  const LW = [[10, 2.4], [13, 3.4], [15, 4.4], [17, 5.4], [19, 6.4]];
  const BW = { line: [ZW(LW), ZW(LW, .72)], edge: [ZW(LW, 1, 3), ZW(LW, .72, 2.4)], glow: [ZW(LW, 3.2), ZW(LW, 2.2)], blur: ZW(LW, 1.4) };
  // Street routes for the days on the map (routeData: legs along streets, links, straight dotted lines while
  // loading). They draw themselves in when the day changes; a route that arrives later just appears.
  let glSegs = [], glTrails = [];
  function setRoutes(frac) {
    const f = Math.max(0, Math.min(1, frac));
    map.getSource('ot-route').setData({ type: 'FeatureCollection', features: f >= 1 ? glSegs : glSegs.map(x => ({ ...x, geometry: { type: 'LineString', coordinates: x.geometry.coordinates.slice(0, Math.max(2, Math.ceil(x.geometry.coordinates.length * f))) } })) });
  }
  function glRoutes(frac = 1) {
    const m = map;
    if (!m || !glReady) return;
    const R = routeData(mapFilter !== 'all');
    glSegs = R.segs; glTrails = R.trails;
    setRoutes(frac);
    askRoutes(R.ask);
    glAnimate();
  }
  /* ----- OTATAM pins, drawn on a canvas so they can be glossy and use the brand font ----- */
  // L: one day (photo or icon in the head, lime number badge). S: all days (number in the head).
  // lab: where a stop's name pill goes, beside the head (text-variable-anchor-offset, in ems).
  const PIN = {
    L: { w: 68, h: 72, r: 21, cy: 30, tip: 66, lab: ['left', [3.45, -3], 'right', [-3.45, -3], 'bottom', [0, -6.4], 'top', [0, 1]] },
    S: { w: 36, h: 44, r: 13, cy: 16, tip: 38, lab: ['left', [2.15, -1.85], 'right', [-2.15, -1.85], 'bottom', [0, -4], 'top', [0, .9]] }
  };
  const FONT = '"Unbounded", "Onest", ui-sans-serif, system-ui, sans-serif';
  const PIN_PX = () => Math.min(3, Math.max(2, Math.ceil(window.devicePixelRatio || 2)));
  const hash = x => { let h = 5381; for (let i = 0; i < x.length; i++) h = ((h << 5) + h + x.charCodeAt(i)) | 0; return (h >>> 0).toString(36); };
  const shade = (hex, k) => { // k > 0: towards white, k < 0: towards black
    const v = parseInt(String(hex).replace('#', ''), 16) || 0x3b9a77;
    return 'rgb(' + [v >> 16, (v >> 8) & 255, v & 255].map(ch => Math.round(k > 0 ? ch + (255 - ch) * k : ch * (1 + k))).join(',') + ')';
  };
  // Pictures the pins need: photos (cover-cropped into the head) and kind icons (white line icons). Loaded once.
  const pinPics = new Map();
  let pinFont = false;
  function pic(key, src, photo) {
    let e = pinPics.get(key);
    if (e) return e.ok ? e.img : null;
    e = { img: new Image(), ok: false };
    pinPics.set(key, e);
    if (photo) { e.img.crossOrigin = 'anonymous'; e.img.referrerPolicy = 'no-referrer'; }
    e.img.decoding = 'async';
    e.img.onload = () => { e.ok = true; refreshPins(); };
    e.img.src = src;
    return null;
  }
  const kindIcon = kind => pic('ic-' + kind, 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(OT.icon(kind).replace(/currentColor/g, '#ffffff').replace('<svg ', '<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96" ')), false);
  function drawPin(size, c, n, photo, icon) {
    const P = PIN[size], S = PIN_PX(), cv = document.createElement('canvas');
    cv.width = P.w * S; cv.height = P.h * S;
    const x = cv.getContext('2d');
    x.scale(S, S);
    const cx = P.w / 2, cy = P.cy, R = P.r, ty = P.tip, b = Math.acos(R / (ty - cy)), big = size === 'L';
    const drop = () => { x.beginPath(); x.moveTo(cx, ty); x.arc(cx, cy, R, Math.PI / 2 - b, Math.PI / 2 + b, true); x.closePath(); };
    // Soft shadow on the ground under the tip.
    x.save(); x.translate(cx, ty + .5); x.scale(1, .34);
    let g = x.createRadialGradient(0, 0, 0, 0, 0, R * .62);
    g.addColorStop(0, 'rgba(8,30,22,.45)'); g.addColorStop(1, 'rgba(8,30,22,0)');
    x.fillStyle = g; x.beginPath(); x.arc(0, 0, R * .62, 0, Math.PI * 2); x.fill(); x.restore();
    // White sticker edge with a soft shadow.
    x.save(); drop();
    x.shadowColor = 'rgba(8,30,22,.38)'; x.shadowBlur = big ? 7 : 4; x.shadowOffsetY = big ? 3 : 2;
    x.lineJoin = 'round'; x.lineWidth = big ? 6 : 5; x.strokeStyle = '#ffffff'; x.stroke(); x.fillStyle = '#ffffff'; x.fill(); x.restore();
    // Body: a vertical gradient in the day's colour, with a glossy highlight on the head.
    drop();
    g = x.createLinearGradient(0, cy - R, 0, ty);
    g.addColorStop(0, shade(c, .3)); g.addColorStop(.45, c); g.addColorStop(1, shade(c, -.22));
    x.fillStyle = g; x.fill();
    x.save(); drop(); x.clip();
    g = x.createRadialGradient(cx - R * .35, cy - R * .6, 1, cx - R * .35, cy - R * .6, R * 1.05);
    g.addColorStop(0, 'rgba(255,255,255,.55)'); g.addColorStop(.55, 'rgba(255,255,255,.08)'); g.addColorStop(1, 'rgba(255,255,255,0)');
    x.fillStyle = g; x.fillRect(0, 0, P.w, P.h); x.restore();
    const num = (t, px, fill, nx, ny) => {
      x.font = `600 ${px}px ${FONT}`; x.textAlign = 'center'; x.textBaseline = 'middle'; x.fillStyle = fill;
      x.fillText(t, nx, ny + px * .06);
    };
    if (!big) {
      x.save(); x.shadowColor = 'rgba(0,0,0,.3)'; x.shadowBlur = 2; x.shadowOffsetY = 1;
      num(String(n), n > 9 ? 10.5 : 12.5, '#ffffff', cx, cy); x.restore();
      return x.getImageData(0, 0, cv.width, cv.height);
    }
    // Head: the place's photo in a white ring, or its icon on a deeper disc.
    const fr = R - 4.5;
    x.save(); x.beginPath(); x.arc(cx, cy, fr, 0, Math.PI * 2); x.closePath();
    if (photo) {
      x.clip();
      const w = photo.naturalWidth || 1, h = photo.naturalHeight || 1, k = Math.max(fr * 2 / w, fr * 2 / h);
      x.drawImage(photo, cx - w * k / 2, cy - h * k / 2, w * k, h * k);
      x.restore(); x.beginPath(); x.arc(cx, cy, fr, 0, Math.PI * 2); x.lineWidth = 2; x.strokeStyle = 'rgba(255,255,255,.95)'; x.stroke();
    } else {
      g = x.createRadialGradient(cx, cy - fr * .3, 1, cx, cy, fr);
      g.addColorStop(0, shade(c, .12)); g.addColorStop(1, shade(c, -.28));
      x.fillStyle = g; x.fill(); x.restore();
      if (icon) x.drawImage(icon, cx - 10, cy - 10, 20, 20);
    }
    // Lime number badge (the OTATAM accent), top right of the head.
    x.font = `600 12px ${FONT}`;
    const bh = 21, bw = Math.max(bh, x.measureText(String(n)).width + 11), bx = cx + R * .74, by = cy - R * .74;
    const pill = pad => { const r = bh / 2 + pad, l = bx - bw / 2 - pad, rt = bx + bw / 2 + pad; x.beginPath(); x.moveTo(l + r, by - r); x.lineTo(rt - r, by - r); x.arc(rt - r, by, r, -Math.PI / 2, Math.PI / 2); x.lineTo(l + r, by + r); x.arc(l + r, by, r, Math.PI / 2, Math.PI * 1.5); x.closePath(); };
    x.save(); pill(2.5); x.shadowColor = 'rgba(8,30,22,.35)'; x.shadowBlur = 4; x.shadowOffsetY = 1.5; x.fillStyle = '#ffffff'; x.fill(); x.restore();
    pill(0); g = x.createLinearGradient(0, by - bh / 2, 0, by + bh / 2);
    g.addColorStop(0, '#f2ffc4'); g.addColorStop(.5, '#dff98f'); g.addColorStop(1, '#c4e85c');
    x.fillStyle = g; x.fill();
    num(String(n), 12, '#173f33', bx, by);
    return x.getImageData(0, 0, cv.width, cv.height);
  }
  // The pin image for a stop (drawn and added on first use). Its id changes when its photo, icon or the font arrives.
  function pinFor(m, s, n, c, one, noPhoto) {
    const size = one ? 'L' : 'S', kind = A.KIND[s.kind] ? s.kind : 'sight';
    let photo = null, icon = null, face = '';
    if (one) {
      // Pins show only a photo of the place itself (a nearby place's photo needs its label, which a pin can't carry),
      // and only when no other stop in the trip shows the same one.
      const pc = noPhoto ? null : A.stopPic(s, T), img = pc && pc.own ? pc.url : null;
      if (img) { photo = pic('ph-' + hash(img), OT.thumb(img, 160), true); if (photo) face = 'p' + hash(img); }
      if (!photo) { icon = kindIcon(kind); if (icon) face = 'k' + kind; }
    }
    const id = `otpin:${size}:${c}:${n}:${face}:${pinFont ? 1 : 0}`;
    if (!m.hasImage(id)) {
      try { m.addImage(id, drawPin(size, c, n, photo, icon), { pixelRatio: PIN_PX() }); }
      catch { if (photo) return pinFor(m, s, n, c, one, true); } // a photo the browser won't let us read: the icon instead
    }
    return id;
  }
  function pinData() {
    const m = map, one = mapFilter !== 'all', pts = [];
    if (!pinFont && !m.otFontAsked && document.fonts && document.fonts.load) {
      m.otFontAsked = true;
      document.fonts.load(`600 12px ${FONT}`).then(f => { if (f && f.length) { pinFont = true; refreshPins(); } }).catch(() => {});
    }
    T.days.forEach((d, di) => {
      if ((one && mapFilter !== String(di)) || lockedDay(di)) return;
      const c = A.dayColor(di);
      d.stops.forEach((s, si) => { if (okLL(s)) pts.push({ type: 'Feature', properties: { c, n: si + 1, name: s.name || '', id: s.id, di, si, pin: pinFor(m, s, si + 1, c, one) }, geometry: { type: 'Point', coordinates: [Number(s.lon), Number(s.lat)] } }); });
    });
    return { type: 'FeatureCollection', features: pts };
  }
  // A photo, an icon or the font arrived: redraw the pins (once for a batch).
  function refreshPins() {
    clearTimeout(pinTimer);
    const m = map;
    pinTimer = setTimeout(() => { if (map === m && glReady) m.getSource('ot-stops').setData(pinData()); }, 80);
  }
  // The selected stop: its pin grows a little and a ring pulses on the ground under it.
  function pinHL() {
    if (!map || !glReady) return;
    map.setFilter('pin-hl', ['==', ['get', 'id'], glHl || '']);
    map.setLayoutProperty('pin', 'icon-size', ['case', ['==', ['get', 'id'], glHl || ''], 1.16, 1]);
  }
  // Pins drop in from above with a little bounce (k from 0 to 1).
  const bounce = k => { const a = 7.5625, d = 2.75; if (k < 1 / d) return a * k * k; if (k < 2 / d) return a * (k -= 1.5 / d) * k + .75; if (k < 2.5 / d) return a * (k -= 2.25 / d) * k + .9375; return a * (k -= 2.625 / d) * k + .984375; };
  function pinStyle(one, k = 1) {
    const m = map, P = one ? PIN.L : PIN.S;
    k = Math.max(0, Math.min(1, k)); // an animation frame can be stamped a moment before the start
    m.setPaintProperty('pin', 'icon-opacity', Math.min(1, k * 3));
    m.setPaintProperty('pin', 'icon-translate', [0, -(one ? 30 : 18) * (1 - bounce(k))]);
    m.setPaintProperty('pin-hit', 'circle-radius', one ? 24 : 15);
    m.setPaintProperty('pin-hit', 'circle-translate', [0, -(P.tip - P.cy)]);
  }
  function glUpdate(animate) {
    const m = map, one = mapFilter !== 'all', w = one ? 0 : 1;
    m.getSource('ot-stops').setData(pinData());
    m.setPaintProperty('route-casing', 'line-width', BW.edge[w]);
    m.setPaintProperty('route-line', 'line-width', BW.line[w]);
    m.setPaintProperty('route-ride', 'line-width', BW.line[w]);
    m.setPaintProperty('route-glow', 'line-width', BW.glow[w]);
    m.setLayoutProperty('stop-label', 'text-variable-anchor-offset', one ? PIN.L.lab : PIN.S.lab);
    m.setLayerZoomRange('stop-label', one ? 0 : 14.5, 24);
    pinHL();
    closeCard(true);
    cancelAnimationFrame(glDraw);
    if (animate && !calm()) {
      glRoutes(0); pinStyle(one, 0);
      const t0 = performance.now();
      const step = now => { if (map !== m) return; const k = Math.min(1, (now - t0) / 800); setRoutes(1 - Math.pow(1 - Math.min(1, k * 1.15), 3)); pinStyle(one, k); if (k < 1) glDraw = requestAnimationFrame(step); };
      glDraw = requestAnimationFrame(step);
    } else { glRoutes(1); pinStyle(one, 1); }
    fitMap(animate);
  }
  // The travelling light: a small dot gliding along the day's street route (not while it loads, not with reduced motion).
  function glAnimate() {
    cancelAnimationFrame(glAnim); glAnim = 0;
    const m = map;
    if (!GL || !m || !glReady) return;
    const src = m.getSource('ot-comet'), one = mapFilter !== 'all', r = one ? 9 : 6;
    const tr = one && !calm() && !tour ? glTrails[0] : null;
    if (!tr) src.setData(none());
    m.setPaintProperty('pin-hl', 'circle-radius', r + 4); m.setPaintProperty('pin-hl', 'circle-stroke-opacity', .85);
    if (calm() || (!tr && !glHl)) return;
    const path = tr ? tr.geometry.coordinates : [], c = tr ? tr.properties.c : '', cum = [0];
    for (let i = 1; i < path.length; i++) cum.push(cum[i - 1] + OT.km(path[i - 1][1], path[i - 1][0], path[i][1], path[i][0]));
    const total = cum[cum.length - 1] || 1, period = Math.max(5000, Math.min(14000, total * 1100));
    let last = 0;
    const tick = now => {
      if (map !== m || !glReady) return;
      glAnim = requestAnimationFrame(tick);
      if (now - last < 33 || document.hidden || !m.getContainer().clientWidth) return;
      last = now;
      if (glHl) { const q = (now % 1600) / 1600; m.setPaintProperty('pin-hl', 'circle-radius', r + 2 + 16 * q); m.setPaintProperty('pin-hl', 'circle-stroke-opacity', .9 * (1 - q)); m.setPaintProperty('pin-hl', 'circle-opacity', .22 * (1 - q)); }
      if (!tr) return;
      const dist = ((now % period) / period) * total;
      let j = 1; while (j < cum.length - 1 && cum[j] < dist) j++;
      const k = (dist - cum[j - 1]) / ((cum[j] - cum[j - 1]) || 1), a = path[j - 1], b = path[j];
      src.setData({ type: 'Feature', properties: { c }, geometry: { type: 'Point', coordinates: [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k] } });
    };
    glAnim = requestAnimationFrame(tick);
  }

  /* ----- Tour: a little car drives the trip, day by day ----- */
  // "▶ Tour" on the map: a big "Day 1" title drops in, the car drives the day's real street route from stop to
  // stop (each leg it has driven stays painted in its own colour), pauses at each place with its photo and name,
  // then "Day 2" and so on. Dragging or zooming the map, or "Stop", ends it.
  const LEG_COLORS = ['#16a34a', '#0891b2', '#2563eb', '#7c3aed', '#db2777', '#ea580c', '#ca8a04', '#0d9488', '#dc2626', '#65a30d', '#4f46e5', '#c026d3'];
  let tour = null, autoTour = null;
  const wait = ms => new Promise(r => setTimeout(r, ms));
  // The tour plays by itself the first time a trip's map is on screen on this device (and always right after
  // a new plan is made). Touching the map stops it; the ▶ Tour button plays it again.
  function maybeAutoTour() {
    if (!autoTour || autoTour.tried || tour || calm() || !GL || !map || !glReady) return;
    const el = root && $('#tmap', root);
    if (!el || el.offsetWidth < 200 || el.offsetHeight < 200) return;
    const seen = OT.LS.get('otatam_tour_seen', []) || [];
    if (!autoTour.fresh && seen.includes(autoTour.key)) return;
    autoTour.tried = true;
    OT.LS.set('otatam_tour_seen', [...seen.filter(k => k !== autoTour.key).slice(-150), autoTour.key]);
    const m = map;
    setTimeout(() => { if (!tour && map === m && glReady && el.isConnected && el.offsetWidth >= 200) startTour(); }, 1600);
  }
  function carImage(m) {
    if (m.hasImage('ot-car')) return;
    const S = 2, W = 30, H = 50, c = document.createElement('canvas'); c.width = W * S; c.height = H * S;
    const x = c.getContext('2d'); x.scale(S, S);
    const rr = (a, b, w, h, r) => { x.beginPath(); x.moveTo(a + r, b); x.arcTo(a + w, b, a + w, b + h, r); x.arcTo(a + w, b + h, a, b + h, r); x.arcTo(a, b + h, a, b, r); x.arcTo(a, b, a + w, b, r); x.closePath(); };
    x.shadowColor = 'rgba(0,0,0,.35)'; x.shadowBlur = 5; x.shadowOffsetY = 2;
    rr(5, 4, 20, 40, 8); x.fillStyle = '#ffffff'; x.fill();
    x.shadowColor = 'transparent';
    x.lineWidth = 1.2; x.strokeStyle = 'rgba(23,63,51,.35)'; x.stroke();
    rr(7.5, 15, 15, 17, 4); x.fillStyle = '#dff98f'; x.fill();                       // lime roof
    x.fillStyle = '#173f33';
    x.beginPath(); x.moveTo(8, 14); x.lineTo(22, 14); x.lineTo(20, 9.5); x.lineTo(10, 9.5); x.closePath(); x.fill(); // windscreen
    x.beginPath(); x.moveTo(9, 33); x.lineTo(21, 33); x.lineTo(19.5, 37); x.lineTo(10.5, 37); x.closePath(); x.fill(); // rear window
    x.fillStyle = '#ffe27a'; rr(7, 4.5, 4, 2.6, 1.2); x.fill(); rr(19, 4.5, 4, 2.6, 1.2); x.fill();               // headlights
    x.fillStyle = '#ef4444'; rr(7, 41.5, 3.5, 2, 1); x.fill(); rr(19.5, 41.5, 3.5, 2, 1); x.fill();               // tail lights
    m.addImage('ot-car', x.getImageData(0, 0, W * S, H * S), { pixelRatio: S });
  }
  function tourLayers(m) {
    carImage(m);
    if (!m.getSource('ot-tour')) m.addSource('ot-tour', { type: 'geojson', data: none() });
    if (!m.getSource('ot-car')) m.addSource('ot-car', { type: 'geojson', data: none() });
    const before = m.getLayer('pin-hl') ? 'pin-hl' : undefined, round = { 'line-cap': 'round', 'line-join': 'round' };
    if (!m.getLayer('tour-glow')) m.addLayer({ id: 'tour-glow', type: 'line', source: 'ot-tour', layout: round, paint: { 'line-color': ['get', 'c'], 'line-width': 16, 'line-blur': 8, 'line-opacity': .45 } }, before);
    if (!m.getLayer('tour-line')) m.addLayer({ id: 'tour-line', type: 'line', source: 'ot-tour', layout: round, paint: { 'line-color': ['get', 'c'], 'line-width': 6.5 } }, before);
    if (!m.getLayer('tour-car')) m.addLayer({ id: 'tour-car', type: 'symbol', source: 'ot-car', layout: { 'icon-image': 'ot-car', 'icon-rotate': ['get', 'b'], 'icon-rotation-alignment': 'map', 'icon-pitch-alignment': 'map', 'icon-size': ['interpolate', ['linear'], ['zoom'], 11, .55, 15, .85, 18, 1.1], 'icon-allow-overlap': true, 'icon-ignore-placement': true } });
  }
  // The day's legs along the streets (asking the router if needed, briefly), each from pin to pin.
  async function dayLegs(d) {
    const ok = d.stops.filter(okLL);
    if (ok.length < 2) return { ok, legs: [] };
    const pts = ok.map(s => [Number(s.lon), Number(s.lat)]);
    let r = OT.routeKnown ? OT.routeKnown(pts) : null;
    if (r === undefined && OT.route) r = await Promise.race([OT.route(pts), wait(5000).then(() => null)]);
    const legs = [];
    for (let i = 1; i < ok.length; i++) {
      const g = r && r.legs && r.legs[i - 1] && r.legs[i - 1].length > 1 ? r.legs[i - 1] : [];
      const line = [pts[i - 1], ...g, pts[i]].filter((p, k, a) => !k || p[0] !== a[k - 1][0] || p[1] !== a[k - 1][1]);
      legs.push(line.length > 1 ? line : [pts[i - 1], pts[i]]);
    }
    return { ok, legs };
  }
  const bearing = (a, b) => (Math.atan2((b[0] - a[0]) * Math.cos(a[1] * Math.PI / 180), b[1] - a[1]) * 180 / Math.PI + 360) % 360;
  function tourHUD(box) {
    const h = document.createElement('div');
    h.className = 'tour-hud';
    h.innerHTML = `<div class="tour-banner" aria-live="polite"></div><div class="tour-now" hidden></div>
      <div class="tour-ctrl"><button type="button" data-tour="next" title="${esc(t('Next day'))}">${esc(t('Next day'))} ›</button><button type="button" data-tour="stop">■ ${esc(t('Stop'))}</button></div>`;
    box.appendChild(h);
    h.querySelector('[data-tour="stop"]').onclick = () => stopTour();
    h.querySelector('[data-tour="next"]').onclick = () => { if (tour) tour.skip = true; };
    return h;
  }
  function banner(text, sub, small) {
    if (!tour) return;
    const b = tour.hud.querySelector('.tour-banner');
    b.className = 'tour-banner' + (small ? ' small' : '');
    b.innerHTML = `<b>${esc(text)}</b>${sub ? `<span>${esc(sub)}</span>` : ''}`;
    void b.offsetWidth; b.classList.add('in');
  }
  function nowAt(di, si) {
    if (!tour) return;
    const s = T.days[di].stops[si], el = tour.hud.querySelector('.tour-now');
    if (!s) { el.hidden = true; return; }
    const pc = A.stopPic(s, T), img = pc && pc.own ? pc.url : null, when = schedule(T.days[di], di).get(s.id), kind = A.KIND[s.kind] ? s.kind : 'sight'; // own photo only: no room for a label here
    el.hidden = false; el.classList.remove('in');
    el.style.setProperty('--c', A.dayColor(di));
    el.innerHTML = `<span class="tour-ph k-${kind}">${img ? `<img src="${esc(OT.thumb(img, 160))}" alt="" referrerpolicy="no-referrer" onerror="this.remove()">` : ''}${I(kind)}</span><span><b>${si + 1}. ${esc(s.name)}</b><small>${when != null ? '≈' + clockOf(when) + ' · ' : ''}${esc(t(A.KIND[kind] || 'Sight'))}</small></span>`;
    void el.offsetWidth; el.classList.add('in');
  }
  // Cinematic camera: everything eases and lags a little behind the car, like a camera on a crane.
  const smoother = k => k * k * k * (k * (k * 6 - 15) + 10);
  const angDiff = (a, b) => ((b - a) % 360 + 540) % 360 - 180;
  const damp = (dt, tau) => 1 - Math.exp(-dt / tau);
  function along(line, cum, dist) {
    let j = 1; while (j < cum.length - 1 && cum[j] < dist) j++;
    const q = Math.max(0, Math.min(1, (dist - cum[j - 1]) / ((cum[j] - cum[j - 1]) || 1))), a = line[j - 1], b = line[j];
    return { pos: [a[0] + (b[0] - a[0]) * q, a[1] + (b[1] - a[1]) * q], j };
  }
  function drive(m, line, color, ms, done) {
    const cum = [0];
    for (let i = 1; i < line.length; i++) cum.push(cum[i - 1] + OT.km(line[i - 1][1], line[i - 1][0], line[i][1], line[i][0]));
    const total = cum[cum.length - 1] || 1e-6, t0 = performance.now(), run = tour && tour.run;
    const look = Math.min(.05, total * .2), lead = Math.min(.04, total * .15); // heading from 50 m ahead; camera aims 40 m ahead
    const z0 = m.getZoom(), zBase = Math.max(15.7, Math.min(16.7, 16.9 - total * .25)), dz = Math.min(1.1, total * .35);
    let carB = bearing(line[0], along(line, cum, look).pos), camB = m.getBearing(), cam = m.getCenter().toArray(), last = t0;
    return new Promise(res => {
      const step = now => {
        if (!tour || tour.run !== run || map !== m) return res(false);
        if (tour.skip) return res(true);
        const dt = Math.min(64, Math.max(1, now - last)); last = now;
        const k = Math.min(1, (now - t0) / ms), dist = smoother(k) * total;
        const { pos, j } = along(line, cum, dist), ahead = along(line, cum, Math.min(total, dist + look)).pos;
        // The car turns smoothly instead of snapping at every corner of the street geometry.
        if (OT.km(pos[1], pos[0], ahead[1], ahead[0]) > .002) carB += angDiff(carB, bearing(pos, ahead)) * damp(dt, 140);
        m.getSource('ot-tour').setData({ type: 'FeatureCollection', features: [...done, { type: 'Feature', properties: { c: color }, geometry: { type: 'LineString', coordinates: [...line.slice(0, j), pos] } }] });
        m.getSource('ot-car').setData({ type: 'Feature', properties: { b: carB }, geometry: { type: 'Point', coordinates: pos } });
        const tgt = along(line, cum, Math.min(total, dist + lead)).pos, a = damp(dt, 280);
        cam = [cam[0] + (tgt[0] - cam[0]) * a, cam[1] + (tgt[1] - cam[1]) * a];
        camB += angDiff(camB, carB) * damp(dt, 750);
        // Rises a little over long legs (more city in view), settles back down for the arrival.
        const zoom = zBase - Math.sin(Math.PI * k) * dz;
        m.jumpTo({ center: cam, bearing: camB, zoom: z0 + (zoom - z0) * Math.min(1, k * 4), pitch: 60 + Math.sin(Math.PI * k) * 5 });
        if (k < 1) tour.raf = requestAnimationFrame(step); else res(true);
      };
      tour.raf = requestAnimationFrame(step);
    });
  }
  // Arriving: a slow quarter-orbit around the stop while its card is up.
  function orbit(m, center, ms) {
    m.easeTo({ center, bearing: m.getBearing() + 30, zoom: Math.min(17.2, m.getZoom() + .35), pitch: 63, duration: ms, easing: x => x });
    return wait(ms);
  }
  // Pulls back over a day (or the whole trip): every stop in view, tilted and turned a little.
  function pullBack(m, stops, ms, turn = 25) {
    const pts = stops.filter(okLL).map(s => [Number(s.lon), Number(s.lat)]);
    if (!pts.length) return wait(0);
    const b = pts.reduce((acc, p) => [[Math.min(acc[0][0], p[0]), Math.min(acc[0][1], p[1])], [Math.max(acc[1][0], p[0]), Math.max(acc[1][1], p[1])]], [[pts[0][0], pts[0][1]], [pts[0][0], pts[0][1]]]);
    const el = m.getContainer(), p = Math.round(Math.min(90, el.clientWidth / 6, el.clientHeight / 5)), br = m.getBearing() + turn;
    const cam = m.cameraForBounds(b, { padding: { top: p + 40, bottom: p + 40, left: p, right: p }, maxZoom: 16, bearing: br });
    if (cam) m.easeTo({ center: cam.center, zoom: Math.min(15.8, cam.zoom - .5), bearing: br, pitch: 52, duration: ms, easing: smoother });
    return wait(ms);
  }
  // Sky and haze on the horizon while the camera is low (3D view).
  function tourSky(m) {
    if (!m.setSky) return;
    const night = m.otTheme === 'night';
    try {
      m.setSky(night
        ? { 'sky-color': '#0f1c2e', 'horizon-color': '#2c4166', 'fog-color': '#1b2a40', 'sky-horizon-blend': .5, 'horizon-fog-blend': .6, 'fog-ground-blend': .6, 'atmosphere-blend': ['interpolate', ['linear'], ['zoom'], 0, 1, 12, 0] }
        : { 'sky-color': '#8fc3e8', 'horizon-color': '#f4e9d6', 'fog-color': '#eef2ef', 'sky-horizon-blend': .55, 'horizon-fog-blend': .7, 'fog-ground-blend': .5, 'atmosphere-blend': ['interpolate', ['linear'], ['zoom'], 0, 1, 12, 0] });
    } catch {}
  }
  async function startTour() {
    if (tour || !GL || !map || !glReady || !T.days.some(d => d.stops.filter(okLL).length)) return;
    // The tour is a film the traveller asked to watch, so it moves even when the system asks for less motion;
    // it only starts by itself when it doesn't (maybeAutoTour).
    const m = map, run = Math.random(), cine = true;
    closeCard(true);
    tourLayers(m);
    tour = { m, run, skip: false, raf: 0, prevFilter: mapFilter, prevAuto: mapAuto, hud: tourHUD(m.getContainer()), dims: {}, was3d: !!OT.mapPrefs().d3 };
    mapAuto = false;
    const tb = root && $('[data-tour-start]', root); if (tb) { tb.textContent = '■ ' + t('Stop'); tb.setAttribute('aria-pressed', 'true'); }
    // Cinematic: 3D buildings and terrain on, a sky on the horizon, letterbox bars.
    if (cine) { if (!tour.was3d) OT.map3d(m, true); tourSky(m); requestAnimationFrame(() => tour && tour.hud.classList.add('cine')); }
    // The usual routes step back so the car's coloured trail stands out.
    ['route-line', 'route-ride', 'route-glow', 'route-casing', 'route-link'].forEach(id => { if (m.getLayer(id)) { tour.dims[id] = m.getPaintProperty(id, 'line-opacity'); m.setPaintProperty(id, 'line-opacity', .28); } });
    const quit = e => { if (e && e.originalEvent) stopTour(true); };
    tour.quit = quit; m.on('dragstart', quit); m.on('wheel', quit); m.on('touchstart', quit);
    const alive = () => tour && tour.run === run;
    for (let di = 0; di < T.days.length; di++) {
      if (!alive()) return;
      if (lockedDay(di)) break; // guests see the first days only
      tour.skip = false;
      const d = T.days[di], { ok, legs } = await dayLegs(d);
      if (!alive()) return;
      if (!ok.length) continue;
      mapFilter = String(di); drawMap(); tourLayers(m);
      m.getSource('ot-tour').setData(none()); m.getSource('ot-car').setData(none());
      const date = dayDate(di);
      banner(t('Day {n}', { n: di + 1 }), [cleanDayTitle(d.title), d.area, date ? OT.date(date, { weekday: 'short', day: 'numeric', month: 'short' }) : ''].filter(Boolean).filter((x, i, a) => a.indexOf(x) === i).slice(0, 2).join(' · '));
      // The day from high up first, then a long swoop down to where it starts.
      if (cine) await pullBack(m, ok, 1600, 0); else await wait(1900);
      if (!alive()) return;
      banner(t('Day {n}', { n: di + 1 }), cleanDayTitle(d.title) || d.area, true);
      const first = [Number(ok[0].lon), Number(ok[0].lat)];
      const head = legs[0] ? bearing(legs[0][0], legs[0][Math.min(legs[0].length - 1, 3)]) : m.getBearing();
      m.getSource('ot-car').setData({ type: 'Feature', properties: { b: head }, geometry: { type: 'Point', coordinates: first } });
      if (cine) m.flyTo({ center: first, zoom: 16.4, pitch: 62, bearing: head, duration: 3000, curve: 1.6, easing: smoother, essential: true });
      else m.jumpTo({ center: first, zoom: 15.6, pitch: 0, bearing: 0 });
      nowAt(di, d.stops.indexOf(ok[0])); highlight(ok[0].id, false);
      await wait(cine ? 3100 : 900);
      const done = [];
      for (let i = 0; i < legs.length; i++) {
        if (!alive()) return;
        if (tour.skip) break;
        const color = LEG_COLORS[(di * 3 + i) % LEG_COLORS.length], km = OT.km(ok[i].lat, ok[i].lon, ok[i + 1].lat, ok[i + 1].lon);
        if (!cine) { done.push({ type: 'Feature', properties: { c: color }, geometry: { type: 'LineString', coordinates: legs[i] } }); m.getSource('ot-tour').setData({ type: 'FeatureCollection', features: done }); m.getSource('ot-car').setData({ type: 'Feature', properties: { b: 0 }, geometry: { type: 'Point', coordinates: legs[i][legs[i].length - 1] } }); m.jumpTo({ center: legs[i][legs[i].length - 1] }); }
        else {
          if (!(await drive(m, legs[i], color, Math.max(2400, Math.min(7500, km * 1700 + 1500)), done))) return;
          done.push({ type: 'Feature', properties: { c: color }, geometry: { type: 'LineString', coordinates: legs[i] } });
        }
        if (!alive() || tour.skip) break;
        nowAt(di, d.stops.indexOf(ok[i + 1])); highlight(ok[i + 1].id, false);
        if (cine) await orbit(m, [Number(ok[i + 1].lon), Number(ok[i + 1].lat)], 2200); else await wait(1100);
      }
      if (!alive()) return;
      // The whole day from above, every leg in its colour.
      m.getSource('ot-tour').setData({ type: 'FeatureCollection', features: legs.map((g, i) => ({ type: 'Feature', properties: { c: LEG_COLORS[(di * 3 + i) % LEG_COLORS.length] }, geometry: { type: 'LineString', coordinates: g } })) });
      m.getSource('ot-car').setData(none());
      tour.hud.querySelector('.tour-now').hidden = true;
      if (cine && !tour.skip) await pullBack(m, ok, 2600); else { fitMap(true); await wait(tour && tour.skip ? 300 : 1200); }
    }
    if (!alive()) return;
    mapFilter = 'all'; drawMap(); tourLayers(m);
    banner(t('That’s the whole trip'), A.destName(T.destination));
    if (cine) await pullBack(m, T.days.flatMap((d, di) => lockedDay(di) ? [] : d.stops), 3200, 40); else await wait(2200);
    stopTour(true);
  }
  function stopTour(keepView) {
    if (!tour) return;
    const tr = tour; tour = null;
    cancelAnimationFrame(tr.raf);
    const m = tr.m;
    try { m.stop(); } catch {}
    if (tr.hud) { tr.hud.classList.remove('cine'); setTimeout(() => tr.hud.remove(), 450); }
    if (!tr.was3d && map === m && glReady) OT.map3d(m, false);
    if (map === m && glReady) {
      m.off('dragstart', tr.quit); m.off('wheel', tr.quit); m.off('touchstart', tr.quit);
      Object.entries(tr.dims).forEach(([id, v]) => { if (m.getLayer(id)) m.setPaintProperty(id, 'line-opacity', v === undefined ? null : v); });
      if (m.getSource('ot-tour')) m.getSource('ot-tour').setData(none());
      if (m.getSource('ot-car')) m.getSource('ot-car').setData(none());
      mapAuto = tr.prevAuto;
      if (!keepView) { mapFilter = tr.prevFilter; drawMap(); }
      else { const tb = root && $('[data-tour-start]', root); if (tb) { tb.textContent = '▶ ' + t('Tour'); tb.setAttribute('aria-pressed', 'false'); } } // the traveller took the map: leave it where it is
    }
  }

  /* ----- the stop card ----- */
  const SWAP_CHIPS = [['quiet', 'More secluded'], ['local', 'More local'], ['cheap', 'Cheaper'], ['near', 'Closer'], ['romantic', 'Romantic'], ['kids', 'For kids'], ['view', 'With a view'], ['indoor', 'Indoors'], ['famous', 'Better known']];
  function closeCard(now) {
    if (!glCard) return;
    const c = glCard; glCard = null; glCardStop = null;
    c.classList.remove('open');
    setTimeout(() => c.remove(), now === true ? 0 : 260);
  }
  function openCard(di, si) {
    const s = T.days[di] && T.days[di].stops[si];
    if (!s || !map || !GL) return;
    const box = map.getContainer(), c = A.dayColor(di), kind = A.KIND[s.kind] ? s.kind : 'sight', pic = A.stopPic(s, T), img = pic && pic.url;
    const when = schedule(T.days[di], di).get(s.id), date = dayDate(di), hrs = stopHours(s, date);
    const prev = T.days[di].stops[si - 1], leg = prev && okLL(prev) && okLL(s) ? legInfo(prev, s) : null;
    const meta = [t(A.KIND[kind] || 'Sight'), s.cuisine ? cuisineLabel(s.cuisine) : '', hrs && hrs.closed ? t('Closed on this day') : hrs && hrs.open ? hrs.open : '', leg ? (leg.mode === 'walking' ? t('~{m} min walk', { m: leg.min }) : t('~{m} min by transit', { m: leg.min })) : ''].filter(Boolean);
    const n = T.days[di].stops.length;
    let card = glCard;
    if (!card) { card = document.createElement('div'); card.className = 'mcard'; card.setAttribute('role', 'dialog'); box.appendChild(card); }
    glCard = card; glCardStop = s.id;
    card.style.setProperty('--c', c);
    card.setAttribute('aria-label', s.name);
    card.innerHTML = `<div class="mcard-ph k-${kind}">${img ? `<img src="${esc(OT.thumb(img, 500))}" alt="" decoding="async" referrerpolicy="no-referrer" onerror="this.nextElementSibling&&this.nextElementSibling.classList.contains('ph-note')&&this.nextElementSibling.remove();this.remove()">${pic.note ? `<span class="ph-note">${I('pin')}${esc(pic.note)}</span>` : ''}` : ''}${I(kind)}</div>
      <div class="mcard-b">
        <div class="mcard-top"><span class="mcard-n">${si + 1}</span><span class="mcard-day">${esc(t('Day {n}', { n: di + 1 }))}${when != null ? ' · ≈' + clockOf(when) : ''}</span><span class="spacer"></span>
          <button type="button" class="mcard-x" data-mc="prev" ${si ? '' : 'disabled'} aria-label="${esc(t('Previous stop'))}">‹</button><button type="button" class="mcard-x" data-mc="next" ${si < n - 1 ? '' : 'disabled'} aria-label="${esc(t('Next stop'))}">›</button><button type="button" class="mcard-x" data-mc="close" aria-label="${esc(t('Close'))}">${I('x')}</button></div>
        <h3>${esc(s.name)}</h3>
        ${s.why || s.summary ? `<p class="mcard-why">${esc(s.why || s.summary)}</p>` : ''}
        <p class="mcard-meta">${meta.map(esc).join(' · ')}${hrs && hrs.closed ? '' : ''}</p>
        <div class="mcard-acts"><button type="button" class="btn btn-line btn-sm" data-mc="details">${I('info')}${esc(t('Details'))}</button><a class="btn btn-line btn-sm" href="${esc(gdir(s))}" target="_blank" rel="noopener">${I('nav')}${esc(t('Navigate'))}</a>${readOnly ? '' : `<button type="button" class="btn btn-go btn-sm" data-mc="swap">${I('spark')}${esc(t('Swap'))}</button>`}</div>
        ${readOnly ? '' : `<form class="mcard-swap" hidden>
          <label class="small"><b>${esc(t('What would you prefer instead?'))}</b><input class="input" name="prefs" maxlength="200" placeholder="${esc(t('e.g. a quiet place with a garden'))}"></label>
          <div class="mcard-chips">${SWAP_CHIPS.map(([k, l]) => `<button type="button" aria-pressed="false" data-chip="${k}">${esc(t(l))}</button>`).join('')}</div>
          <button class="btn btn-go btn-sm" type="submit">${I('spark')}${esc(t('Pick a new one'))}</button>
          <p class="small muted mcard-note">${esc(t('OTATAM picks from real places nearby. Counts as one AI edit.'))}</p>
        </form>`}
      </div>`;
    // No photo of its own: the 3D view of its exact spot.
    if (!img && OT.putShot) OT.putShot(card.querySelector('.mcard-ph'), `${s.lat},${s.lon}`);
    requestAnimationFrame(() => card.classList.add('open'));
    card.onclick = e => {
      const b = e.target.closest('[data-mc],[data-chip]');
      if (!b) return;
      if (b.dataset.chip) { b.setAttribute('aria-pressed', String(b.getAttribute('aria-pressed') !== 'true')); return; }
      const a = b.dataset.mc;
      if (a === 'close') closeCard();
      else if (a === 'prev' && si > 0) openCard(di, si - 1);
      else if (a === 'next' && si < n - 1) openCard(di, si + 1);
      else if (a === 'details') openPlace(di, si);
      else if (a === 'swap') { const f = card.querySelector('.mcard-swap'); f.hidden = !f.hidden; if (!f.hidden) f.querySelector('input').focus(); }
    };
    const form = card.querySelector('.mcard-swap');
    if (form) form.onsubmit = e => {
      e.preventDefault();
      const chips = [...form.querySelectorAll('[data-chip][aria-pressed="true"]')].map(x => x.dataset.chip);
      swapStop(di, si, { prefs: form.prefs.value, chips, button: form.querySelector('[type="submit"]') });
    };
    highlight(s.id, false);
    // Bring the stop into view above the card.
    const h = card.offsetHeight || 220;
    map.easeTo({ center: [Number(s.lon), Number(s.lat)], offset: [0, -Math.round(Math.min(h, box.clientHeight * .6) / 2)], zoom: Math.max(map.getZoom(), 14.5), duration: calm() ? 0 : 650 });
  }

  /* ----- fill a thin day with verified places (no AI) ----- */
  async function fillDay(di, button) {
    const d = T.days[di];
    if (!d || readOnly) return;
    const label = button && button.innerHTML;
    if (button) { button.disabled = true; button.innerHTML = `<span class="typing"><i></i><i></i><i></i></span> ${esc(t('Finding verified places…'))}`; }
    const mini = x => ({ id: x.id, name: x.name, lat: x.lat, lon: x.lon, role: x.role, slot: x.slot, osm: x.osm || null, wikidata: x.wikidata || null });
    const D = T.destination || {};
    try {
      const r = await OT.api('/api/ai?action=fill', { method: 'POST', timeout: 95000, body: {
        dest: { name: D.name, localName: D.localName || null, countryCode: D.countryCode, lat: D.lat, lon: D.lon, population: D.population || null, wide: !!D.wide },
        stops: d.stops.map(mini), others: T.days.filter((_, k) => k !== di).flatMap(x => x.stops.map(mini)),
        days: T.days.length, date: dayDate(di), party: T.party, pace: T.pace, interests: T.interests || [], lang: OT.lang } });
      if (OT.usage && r.usage) OT.usage.edit = r.usage.used;
      if (!r.added || !r.added.length) { OT.toast(t('There are no more verified places near this day’s stops. Add one yourself, or move a stop here from another day.'), { bad: true }); return; }
      const before = JSON.parse(JSON.stringify(d.stops));
      mutate(tr => {
        const day = tr.days[di];
        const byId = new Map(day.stops.map(x => [x.id, x]));
        r.added.forEach(x => byId.set(x.id, x));
        const out = (r.order || []).map(id => byId.get(id)).filter(Boolean);
        byId.forEach(x => { if (!out.includes(x)) out.push(x); });
        day.stops = out;
      });
      OT.toast(t('Added {n} to day {d}', { n: OT.pl(r.added.length, 'place'), d: di + 1 }), { action: t('Undo'), onAction: () => mutate(tr => { if (tr.days[di]) tr.days[di].stops = before; }) });
    } catch (e) {
      if (e.code === 'TRIP_QUOTA') {
        const lim = e.data?.limit || tripEditLimit() || 3;
        T.aiUsed = lim;
        const msg = t('This trip has used its {n} free AI changes. You can still move, add and remove stops yourself.', { n: lim });
        log.appendChild(msgEl({ role: 'ai', text: msg }));
        if (OT.user) proWall(t('This trip has used its {n} free AI changes.', { n: lim }), 'ai');
        else if (walls()) { const u = await OT.authModal({ mode: 'signup', reason: t('Create a free account to keep changing this trip. Your first trip includes Pro.') }); if (u) A.afterAuth(); }
      } else if (e.code === 'QUOTA') {
        const noAccounts = !OT.user && A.cfg && !A.cfg.accounts;
        const msg = OT.user ? t('You’ve used all plan edits included this period.') : noAccounts ? t('You’ve made today’s free edits on this device. You can ask again tomorrow.') : t('You’ve used today’s free edits. Create a free account for 25 edits every month.');
        if (OT.user) proWall(msg, 'quota'); else if (!noAccounts) { const u = await OT.authModal({ mode: 'signup', reason: msg }); if (u) A.afterAuth(); } else OT.toast(msg, { bad: true });
      } else OT.toast(e.message || t('Something went wrong. Please try again.'), { bad: true });
    } finally {
      if (button && button.isConnected) { button.disabled = false; button.innerHTML = label; }
    }
  }

  /* ----- swap a stop for another real place the AI picks ----- */
  const swapTried = new Map();
  async function swapStop(di, si, { prefs = '', chips = [], button } = {}) {
    const old = T.days[di] && T.days[di].stops[si];
    if (!old || readOnly) return;
    const key = old.id, tried = swapTried.get(key) || [old.name];
    const label = button && button.innerHTML;
    if (button) { button.disabled = true; button.innerHTML = `<span class="typing"><i></i><i></i><i></i></span> ${esc(t('OTATAM is choosing…'))}`; }
    const compact = { destination: { name: T.destination.name, lat: T.destination.lat, lon: T.destination.lon, countryCode: T.destination.countryCode }, startDate: T.startDate, days: T.days.map(d => ({ stops: d.stops.map(x => ({ name: x.name, lat: x.lat, lon: x.lon, role: x.role, kind: x.kind, slot: x.slot, minutes: x.minutes, romantic: !!x.romantic })) })) };
    try {
      const r = await OT.api('/api/ai?action=swap', { method: 'POST', body: { trip: compact, day: di, stop: si, prefs, chips, exclude: tried, lang: OT.lang }, timeout: 70000 });
      if (OT.usage && r.usage) OT.usage.edit = r.usage.used;
      if (!r.stop) { OT.toast(r.reply || t('I couldn’t find another real place of this kind nearby.'), { bad: true }); return; }
      const fresh = { ...r.stop, id: OT.uid('s'), added: 'swap', note: old.note || '' };
      swapTried.set(fresh.id, [...tried, fresh.name]);
      mutate(tr => { const d = tr.days[di]; const i = d.stops.findIndex(x => x.id === key); if (i >= 0) d.stops.splice(i, 1, fresh); });
      OT.toast(r.reply || t('Swapped for {x}', { x: fresh.name }), { action: t('Undo'), onAction: () => mutate(tr => { const d = tr.days[di]; const i = d.stops.findIndex(x => x.id === fresh.id); if (i >= 0) d.stops.splice(i, 1, old); }) });
      // Show the new stop's card on the map (once the map has redrawn).
      if (GL && map) setTimeout(() => { const f = findStop(fresh.id); if (f) openCard(f.di, f.si); }, 120);
    } catch (e) {
      if (e.code === 'QUOTA') {
        const noAccounts = !OT.user && A.cfg && !A.cfg.accounts;
        const msg = OT.user ? t('You’ve used all plan edits included this period.') : noAccounts ? t('You’ve made today’s free edits on this device. You can ask again tomorrow.') : t('You’ve used today’s free edits. Create a free account for 25 edits every month.');
        if (OT.user) proWall(msg, 'quota'); else if (!noAccounts) { const u = await OT.authModal({ mode: 'signup', reason: msg }); if (u) A.afterAuth(); } else OT.toast(msg, { bad: true });
      } else OT.toast(e.message || t('Something went wrong. Please try again.'), { bad: true });
    } finally {
      if (button && button.isConnected) { button.disabled = false; button.innerHTML = label; }
    }
  }
  // From the plan list (or a phone without the map open): the same swap in a small sheet.
  function swapSheet(di, si) {
    const s = T.days[di] && T.days[di].stops[si];
    if (!s) return;
    const m = OT.modal(`<h2>${esc(t('Swap {x}', { x: s.name }))}</h2>
      <form class="mcard-swap stack" style="gap:12px">
        <label class="small"><b>${esc(t('What would you prefer instead?'))}</b><input class="input" name="prefs" maxlength="200" placeholder="${esc(t('e.g. a quiet place with a garden'))}"></label>
        <div class="mcard-chips">${SWAP_CHIPS.map(([k, l]) => `<button type="button" aria-pressed="false" data-chip="${k}">${esc(t(l))}</button>`).join('')}</div>
        <button class="btn btn-go" type="submit">${I('spark')}${esc(t('Pick a new one'))}</button>
        <p class="small muted" style="margin:0">${esc(t('OTATAM picks from real places nearby. Counts as one AI edit.'))}</p>
      </form>`, { label: t('Swap') });
    const f = m.el.querySelector('form');
    f.onclick = e => { const b = e.target.closest('[data-chip]'); if (b) b.setAttribute('aria-pressed', String(b.getAttribute('aria-pressed') !== 'true')); };
    f.onsubmit = async e => {
      e.preventDefault();
      const chips = [...f.querySelectorAll('[data-chip][aria-pressed="true"]')].map(x => x.dataset.chip);
      await swapStop(di, si, { prefs: f.prefs.value, chips, button: f.querySelector('[type="submit"]') });
      if (!T.days[di] || !T.days[di].stops.some(x => x.id === s.id)) m.close();
    };
    setTimeout(() => f.prefs.focus(), 50);
  }
  function stopBounds() {
    let w = 180, so = 90, e = -180, n = -90, any = false;
    T.days.forEach((d, di) => {
      if ((mapFilter !== 'all' && mapFilter !== String(di)) || lockedDay(di)) return;
      d.stops.forEach(x => { if (!okLL(x)) return; const lo = Number(x.lon), la = Number(x.lat); any = true; w = Math.min(w, lo); e = Math.max(e, lo); so = Math.min(so, la); n = Math.max(n, la); });
    });
    return any ? [[w, so], [e, n]] : null;
  }
  function fitMap(animate) {
    if (!map) return;
    if (GL) {
      if (!glReady) return;
      const el = map.getContainer(), w = el.clientWidth, h = el.clientHeight;
      if (w < 60 || h < 60) return;
      const b = stopBounds();
      if (!b) { map.jumpTo({ center: [Number(T.destination.lon) || 0, Number(T.destination.lat) || 0], zoom: 12 }); return; }
      const p = Math.round(Math.min(56, w / 6, h / 6)), d3 = !!OT.mapPrefs().d3, br = d3 ? -20 : 0;
      // Fit flat, then tilt for 3D like a game camera: low and turned a little, a bit further out so the far
      // end of the day stays in view.
      const cam = map.cameraForBounds(b, { padding: { top: Math.round(Math.min(p + 44, h / 3)), bottom: p, left: p, right: p }, maxZoom: 16, bearing: br });
      if (!cam) { map.jumpTo({ center: [(b[0][0] + b[1][0]) / 2, (b[0][1] + b[1][1]) / 2], pitch: d3 ? 62 : 0, bearing: br }); return; }
      const to = { center: cam.center, zoom: Math.min(16, cam.zoom - (d3 ? .6 : 0)), pitch: d3 ? 62 : 0, bearing: br };
      if (animate) map.easeTo(Object.assign(to, { duration: 900 })); else map.jumpTo(to);
      return;
    }
    const pts = [];
    T.days.forEach((d, di) => { if ((mapFilter === 'all' || mapFilter === String(di)) && !lockedDay(di)) d.stops.forEach(s => pts.push([s.lat, s.lon])); });
    if (pts.length) map.fitBounds(pts, { padding: [50, 50], maxZoom: 16 });
    else map.setView([T.destination.lat, T.destination.lon], 12);
  }
  // While the plan scrolls, the map follows the day you're reading (until you pick a day yourself).
  function watchDays() {
    if (dayObserver) dayObserver.disconnect();
    if (!root || !('IntersectionObserver' in window)) return;
    dayObserver = new IntersectionObserver(entries => {
      if (!mapAuto || tab !== 'plan' || innerWidth <= 980) return;
      const vis = entries.filter(e => e.isIntersecting).map(e => Number(e.target.id.replace('day-', '')));
      if (!vis.length) return;
      const di = String(Math.min(...vis));
      if (di !== mapFilter) { mapFilter = di; drawMap(); }
    }, { rootMargin: '-30% 0px -60% 0px' });
    $$('.day[id^="day-"]', root).forEach(s => dayObserver.observe(s));
  }
  function highlight(id, pan = true) {
    const f0 = findStop(id);
    const switched = !!(f0 && mapFilter !== 'all' && mapFilter !== String(f0.di));
    if (switched) { mapFilter = String(f0.di); drawMap(); }
    $$('.stop-card.hl', root).forEach(x => x.classList.remove('hl'));
    const card = root && $(`#stop-${CSS.escape(id)} .stop-card`, root);
    if (card) card.classList.add('hl');
    if (GL) {
      glHl = id;
      if (map && glReady) {
        pinHL();
        glAnimate();
        if (pan && !switched && f0 && okLL(f0.s)) map.easeTo({ center: [Number(f0.s.lon), Number(f0.s.lat)], duration: 500 });
      }
      return;
    }
    $$('.map-pin.hl').forEach(x => x.classList.remove('hl'));
    const m = markers.get(id);
    if (m) { const el = m.getElement(); if (el) el.firstChild.classList.add('hl'); if (pan) map.panTo(m.getLatLng(), { animate: true }); }
  }

  /* ---------------- interactions ---------------- */
  function findStop(id) { for (let di = 0; di < T.days.length; di++) { const si = T.days[di].stops.findIndex(s => s.id === id); if (si >= 0) return { di, si, s: T.days[di].stops[si] }; } return null; }

  async function onClick(e) {
    const hl = e.target.closest('[data-hl]');
    if (hl && !e.target.closest('button,a,input')) highlight(hl.dataset.hl);
    const ht = e.target.closest('[data-htype]');
    if (ht) { travel.htype = ht.dataset.htype; if (travel.hotels) travel.hotels.all = false; paintTravel('hotels'); return; }
    const seg = e.target.closest('[data-bstyle],[data-fsort],[data-hsort]');
    if (seg) {
      if (seg.dataset.bstyle) mutate(tr => { tr.style = seg.dataset.bstyle; }, { map: false });
      else if (seg.dataset.fsort) { prefs().fsort = seg.dataset.fsort; scheduleSave(); paintTravel('flights'); }
      else { prefs().hsort = seg.dataset.hsort; scheduleSave(); $$('[data-hsort]', root).forEach(b => b.setAttribute('aria-pressed', String(b === seg))); if (travel.hotels || !live('stays')) searchTravel('hotels'); }
      return;
    }
    const el = e.target.closest('[data-act]');
    if (!el) return;
    const act = el.dataset.act, di = Number(el.dataset.d), si = Number(el.dataset.s);
    switch (act) {
      case 'details': openPlace(di, si); break;
      case 'note': editNote(di, si); break;
      case 'stop-menu': stopMenu(di, si); break;
      case 'up': case 'down': moveStep(di, si, act === 'up' ? -1 : 1); break;
      case 'remove': {
        const removed = T.days[di].stops[si];
        mutate(tr => tr.days[di].stops.splice(si, 1));
        OT.toast(t('Removed {x}', { x: removed.name }), { action: t('Undo'), onAction: () => mutate(tr => tr.days[di].stops.splice(si, 0, removed)) });
        break;
      }
      case 'add': addPlace(di); break;
      case 'optimize': optimize(di); break;
      case 'day-title': editDayTitle(di); break;
      case 'day-menu': dayMenu(di); break;
      case 'ai-fill': case 'fill-day': fillDay(di, el); break;
      case 'keep-dest': mutate(tr => { tr.destHintOff = true; }, { map: false }); break;
      case 'replan-country': {
        const days = Math.max(T.days.length, ((T.weather && T.weather.daily) || []).length || 0, 1);
        const q = new URLSearchParams({ dest: el.dataset.name, days: String(Math.min(21, days)), ...(T.startDate ? { start: T.startDate } : {}), ...(T.interests && T.interests.length ? { interests: T.interests.join(',') } : {}) });
        location.hash = '#/new?' + q.toString();
        break;
      }
      case 'add-day': mutate(tr => tr.days.push({ id: OT.uid('d'), title: t('Day {n}', { n: tr.days.length + 1 }), area: '', notes: '', stops: [] }), { full: true }); break;
      case 'edit-trip': editTrip(); break;
      case 'share': share(); break;
      case 'export': exportMenu(); break;
      case 'more-tabs': sheet(t('More'), [
        { icon: 'ticket', label: t('Bookings'), run: () => switchTab('bookings') },
        { icon: 'list', label: t('Checklist'), run: () => switchTab('checklist') },
        A.cfg && A.cfg.accounts === false ? null : { icon: 'share', label: t('Share'), run: () => share() },
        { icon: 'download', label: t('Export'), run: () => exportMenu() }
      ]); break;
      case 'ai': aiOpen ? closeAI() : openAI(); break;
      case 'save-account': saveToAccount(); break;
      case 'unlock-days': unlockDays(); break;
      case 'photo-swap': photoSwapRun(el); break;
      case 'photo-keep': mutate(tr => { tr.photoSwapOff = true; }); break;
      case 'claim-trial': try { el.disabled = true; await claimTrial(); } catch (err) { el.disabled = false; OT.toast(err.message, { bad: true }); } break;
      case 'pro': proWall('', el.dataset.f || null); break;
      case 'copy-shared': copyShared(); break;
      case 'gps': { const f = findStop(el.dataset.id); if (f) startGps(f.s, $('[data-gps]', root)); break; }
      case 'done': { const f = findStop(el.dataset.id); if (f) mutate(() => { f.s.done = true; }, { map: false }); break; }
      case 'del-exp': mutate(tr => { tr.budget.expenses = tr.budget.expenses.filter(x => x.id !== el.dataset.id); }, { map: false }); break;
      case 'del-res': mutate(tr => { tr.bookings = tr.bookings.filter(x => x.id !== el.dataset.id); }, { map: false }); break;
      case 'add-res': addReservation(); break;
      case 'del-check': mutate(tr => { tr.checklist = tr.checklist.filter(x => x.id !== el.dataset.id); }, { map: false }); break;
      case 'flights': searchTravel('flights'); break;
      case 'hotels': searchTravel('hotels'); break;
      case 'go-budget': switchTab('budget'); break;
      case 'go-flights': case 'go-stays': {
        const kind = act === 'go-flights' ? 'flights' : 'hotels';
        switchTab('bookings');
        const card = $(kind === 'flights' ? '[data-flight-out]' : '[data-hotel-out]', root);
        if (card) card.closest('.book-card').scrollIntoView({ behavior: 'smooth', block: 'start' });
        if (kind === 'flights' && !T.departure) { const f = $('[data-from]', root); if (f) f.focus({ preventScroll: true }); }
        else if (!travel[kind] || travel[kind].status === 'error') searchTravel(kind);
        break;
      }
      case 'reset-target': mutate(tr => { delete tr.budget.manual[el.dataset.k]; }, { map: false }); break;
      case 'pick': pickResult(el.dataset.kind, Number(el.dataset.i)); break;
      case 'all-res': { const st = travel[el.dataset.kind]; if (st) { st.all = true; paintTravel(el.dataset.kind); } break; }
      case 'watch': {
        const kind = el.dataset.kind, key = watchKey(kind, travelParams(kind)), st = travel[kind];
        const price = st && st.status === 'done' && st.key === key ? cheapest(kind, st.data) : null;
        T.watch = T.watch || {};
        T.watch[kind] = { key, since: Date.now(), checked: price != null ? Date.now() : 0, history: price != null ? [{ at: Date.now(), price: Math.round(price * 100) / 100 }] : [] };
        scheduleSave(); paintTravel(kind);
        if (price == null) searchTravel(kind);
        OT.toast(t('OTATAM checks this price again each time you open Bookings.'));
        break;
      }
      case 'stay-here': {
        const f = $('[data-found="hotels"]', root);
        if (f) { f.title.value = el.dataset.name; f.scrollIntoView({ behavior: 'smooth', block: 'center' }); f.price.focus({ preventScroll: true }); }
        break;
      }
      case 'unwatch': if (T.watch) { delete T.watch[el.dataset.kind]; scheduleSave(); paintTravel(el.dataset.kind); } break;
    }
  }

  function onInput(e) {
    const x = e.target;
    if (!x.matches || !x.matches('[data-found-price]')) return;
    const f = x.closest('[data-found]'), out = f && $('[data-found-fit]', f), v = Number(x.value);
    if (!out) return;
    const p = budgetPlan(), kind = f.dataset.found;
    if (!(v > 0) || !p.total) { out.textContent = ''; return; }
    if (kind === 'flights') { const cap = p.booked('flights') ? 0 : p.target.flights; out.textContent = cap ? (v <= cap ? t('Fits your flight budget ({x}).', { x: OT.money(cap) }) : t('{x} over your flight budget.', { x: OT.money(v - cap) })) : ''; }
    else { const cap = stayCap(), total = v * tripNights(); out.textContent = t('{x} in total for {n}.', { x: OT.money(total), n: OT.pl(tripNights(), 'night') }) + (cap ? ' ' + (v <= cap ? t('Fits your budget') + '.' : t('{x} a night over', { x: OT.money(v - cap) }) + '.') : ''); }
  }
  function onChange(e) {
    const x = e.target;
    if (x.matches('[data-done]')) { const f = findStop(x.dataset.done); if (f) mutate(() => { f.s.done = x.checked; }, { map: false }); }
    else if (x.matches('[data-check]')) { const c = T.checklist.find(c => c.id === x.dataset.check); if (c) mutate(() => { c.done = x.checked; }, { map: false }); }
    else if (x.matches('[data-budget-total]')) mutate(tr => { tr.budget.total = Math.max(0, Math.round(Number(x.value) || 0)); }, { map: false });
    else if (x.matches('[data-target]')) mutate(tr => { const k = x.dataset.target; if (x.value === '') delete tr.budget.manual[k]; else tr.budget.manual[k] = Math.max(0, Math.round(Number(x.value) || 0)); }, { map: false });
    else if (x.matches('[data-from]')) {
      const v = x.value.trim();
      if (v === (T.departure || '')) return;
      T.departure = v; scheduleSave();
      if (!live('flights')) { travel.flights = null; if (v) searchTravel('flights'); else paintTravel('flights'); }
    }
    else if (x.matches('[data-hmax]')) { prefs().hmax = x.value === '' ? 0 : Math.max(0, Math.round(Number(x.value) || 0)); scheduleSave(); if (travel.hotels || !live('stays')) searchTravel('hotels'); }
    else if (x.matches('[data-fdirect]')) { prefs().direct = x.checked; scheduleSave(); if (!live('flights')) paintTravel('flights'); else if (travel.flights) searchTravel('flights'); }
  }
  document.addEventListener('submit', e => {
    if (!root || !root.contains(e.target)) return;
    if (e.target.matches('[data-exp]')) {
      e.preventDefault();
      const f = e.target, amount = Number(f.amount.value);
      if (!f.title.value.trim() || !(amount >= 0)) return;
      mutate(tr => tr.budget.expenses.push({ id: OT.uid('e'), title: f.title.value.trim(), amount: Math.round(amount * 100) / 100, category: f.category.value, date: f.date.value || OT.today() }), { map: false });
    }
    if (e.target.matches('[data-found]')) {
      e.preventDefault();
      const f = e.target, kind = f.dataset.found, price = Number(f.price.value), title = f.title.value.trim();
      if (!title || !(price > 0)) return;
      const link = /^https?:\/\//i.test(f.link.value.trim()) ? f.link.value.trim().slice(0, 400) : '';
      const cat = kind === 'flights' ? 'flights' : 'stay';
      const amount = Math.round((kind === 'flights' ? price : price * tripNights()) * 100) / 100;
      let replaced = false;
      mutate(tr => {
        const before = tr.budget.expenses.length;
        tr.budget.expenses = tr.budget.expenses.filter(x => !(x.pick && x.category === cat));
        replaced = tr.budget.expenses.length < before;
        tr.budget.expenses.push({ id: OT.uid('e'), title: (kind === 'flights' ? title : `${title} · ${OT.pl(tripNights(), 'night')}`).slice(0, 80), amount, category: cat, date: T.startDate || OT.today(), pick: true, link });
      }, { map: false });
      OT.toast(replaced ? t('Switched your choice. The rest of the budget is split again.') : t('Added to your budget. The rest is split again.'), { action: t('See budget'), onAction: () => switchTab('budget') });
    }
    if (e.target.matches('[data-check-add]')) {
      e.preventDefault();
      const v = e.target.text.value.trim();
      if (v) mutate(tr => tr.checklist.push({ id: OT.uid('c'), text: v, done: false }), { map: false });
    }
  });

  function moveStep(di, si, dir) {
    mutate(tr => {
      const day = tr.days[di], s = day.stops[si];
      const to = si + dir;
      if (to >= 0 && to < day.stops.length) { day.stops.splice(si, 1); day.stops.splice(to, 0, s); }
      else if (dir < 0 && di > 0) { day.stops.splice(si, 1); tr.days[di - 1].stops.push(s); }
      else if (dir > 0 && di < tr.days.length - 1) { day.stops.splice(si, 1); tr.days[di + 1].stops.unshift(s); }
    });
  }

  /* drag & drop (desktop) */
  function bindDnD() {
    if (readOnly) return;
    let drag = null;
    root.addEventListener('dragstart', e => {
      const li = e.target.closest('.stop'); if (!li) return;
      drag = { di: +li.dataset.d, si: +li.dataset.s }; li.classList.add('dragging');
      e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', 'stop');
    });
    root.addEventListener('dragend', () => { drag = null; $$('.dragging,.drop-before', root).forEach(x => x.classList.remove('dragging', 'drop-before')); });
    root.addEventListener('dragover', e => {
      if (!drag) return;
      const li = e.target.closest('.stop'), empty = e.target.closest('[data-drop]'), list = e.target.closest('.stops');
      if (!li && !empty && !list) return;
      e.preventDefault();
      $$('.drop-before', root).forEach(x => x.classList.remove('drop-before'));
      if (li) li.classList.add('drop-before');
    });
    root.addEventListener('drop', e => {
      if (!drag) return;
      const li = e.target.closest('.stop'), empty = e.target.closest('[data-drop]'), list = e.target.closest('.stops');
      if (!li && !empty && !list) return;
      e.preventDefault();
      const from = drag;
      let toD, toS;
      if (li) { toD = +li.dataset.d; toS = +li.dataset.s; } else if (empty) { toD = +empty.dataset.drop; toS = 0; } else { toD = +list.dataset.d; toS = T.days[toD].stops.length; }
      mutate(tr => {
        const [s] = tr.days[from.di].stops.splice(from.si, 1);
        if (from.di === toD && from.si < toS) toS--;
        tr.days[toD].stops.splice(toS, 0, s);
      });
    });
  }

  /* ---------------- modals ---------------- */
  // The small map in a place sheet: same branded style, one pin with the place's icon.
  async function placeMap(box, s, kind) {
    if (!box || !okLL(s)) return null;
    const lib = await OT.mapLib();
    if (!box.isConnected) return null;
    const ll = [Number(s.lon), Number(s.lat)];
    if (lib) {
      // A tilted "arrival" view with 3D buildings around the place.
      const pm = OT.vmap(box, { center: ll, zoom: 16.2, pitch: 58, bearing: -20, scrollZoom: false, d3: true });
      pm.addControl(new lib.NavigationControl({ showCompass: false }), 'top-right');
      pm.on('load', () => pm.setLayoutProperty('building-3d', 'visibility', 'visible'));
      const el = document.createElement('div');
      el.innerHTML = `<div class="map-pin big" style="--c:var(--brand)">${I(kind)}</div>`;
      new lib.Marker({ element: el }).setLngLat(ll).addTo(pm);
      return pm;
    }
    if (!window.L) return null;
    const pm = L.map(box, { zoomControl: true, scrollWheelZoom: false }).setView([ll[1], ll[0]], 16);
    L.tileLayer(TILE, { maxZoom: 19, attribution: '&copy; OpenStreetMap' }).addTo(pm);
    L.marker([ll[1], ll[0]]).addTo(pm);
    return pm;
  }
  async function openPlace(di, si) {
    const s = T.days[di] && T.days[di].stops[si];
    if (!s) return;
    const kind = A.KIND[s.kind] ? s.kind : 'sight';
    let pm = null, gone = false;
    // The stop's photo within the trip: a photo of the place itself (unless another stop shows the same one).
    // Without one, the sheet opens on the live 3D view of the spot. Photos from an older method stay hidden until re-checked.
    const pic = A.stopPic(s, T), img = pic && pic.own ? pic.url : null, head = img;
    const credit = s.imageSource === 'nearby' ? t('Photo taken near this place · Wikimedia Commons') : s.imageSource === 'site' ? t('Photo from the place’s own website') : t('Photo: Wikimedia Commons');
    const m = OT.modal(`
      <div class="k-${kind}" data-hero>${head ? OT.photo(head, kind, { cls: 'place-hero', sizes: '860px', big: true }) : '<div class="place-map place-hero" data-map></div>'}</div>
      ${img ? `<p class="place-credit">${esc(credit)}${s.imageBy ? ' · ' + esc(s.imageBy) : ''}${s.imagePage ? ` · <a href="${esc(s.imagePage)}" target="_blank" rel="noopener">${esc(t('source'))}</a>` : ''}</p>` : ''}
      <h2>${esc(s.name)}</h2>
      <div class="stop-tags" style="margin-bottom:10px"><span class="tag">${I(kind)}${esc(t(A.KIND[kind]))}</span><span class="tag">${esc(t('Day {n}', { n: di + 1 }))} · ${esc(t(A.SLOT[s.slot] || 'Anytime'))}</span>${ROLE[s.role] ? `<span class="tag">${I(ROLE[s.role][1])}${esc(t(ROLE[s.role][0]))}</span>` : ''}${s.romantic ? `<span class="tag">${I('heart')}${esc(t('Romantic'))}</span>` : ''}${s.book ? `<span class="tag tag-warn">${esc(t('Book ahead'))}</span>` : ''}</div>
      ${s.why ? `<p style="margin:0 0 8px">${esc(s.why)}</p>` : ''}
      ${s.tip ? `<p class="stop-tip">${I('star')}<span>${esc(s.tip)}</span></p>` : ''}
      <p class="muted small" data-desc style="margin:10px 0 0">${esc(s.summary || '')}</p>
      <dl class="kv">${s.cuisine ? `<dt>${esc(t('Cuisine'))}</dt><dd>${esc(cuisineLabel(s.cuisine))}</dd>` : ''}${s.hours ? `<dt>${esc(t('Opening hours'))}</dt><dd>${esc(s.hours)}${(() => { const h = hoursOn(s.hours, dayDate(di)); return h && h.closed ? ` <b style="color:var(--warn)">· ${esc(t('Closed on this day'))}</b>` : ''; })()}<br><span class="muted small">${esc(t('From OpenStreetMap; check before you go.'))}</span></dd>` : ''}${s.website ? `<dt>${esc(t('Website'))}</dt><dd><a href="${esc(s.website)}" target="_blank" rel="noopener nofollow">${esc(s.website.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '').slice(0, 48))} ${I('ext')}</a></dd>` : ''}${s.phone ? `<dt>${esc(t('Phone'))}</dt><dd><a href="tel:${esc(s.phone.replace(/[^\d+]/g, ''))}">${esc(s.phone)}</a></dd>` : ''}<dt>${esc(t('Address'))}</dt><dd data-addr>${esc(s.address || '…')}</dd><dt>${esc(t('Coordinates'))}</dt><dd>${Number(s.lat).toFixed(5)}, ${Number(s.lon).toFixed(5)}</dd><dt>${esc(t('Checked against'))}</dt><dd data-src>${s.wiki ? `<a href="https://en.wikipedia.org/wiki/${encodeURIComponent(s.wiki)}" target="_blank" rel="noopener">Wikipedia ${I('ext')}</a> ` : ''}${s.osm ? `<a href="https://www.openstreetmap.org/${esc(s.osm)}" target="_blank" rel="noopener">OpenStreetMap ${I('ext')}</a>` : `<a href="https://www.openstreetmap.org/?mlat=${s.lat}&mlon=${s.lon}#map=18/${s.lat}/${s.lon}" target="_blank" rel="noopener">OpenStreetMap ${I('ext')}</a>`}</dd></dl>
      <p class="gps-line" data-gps2 hidden style="color:var(--ok)"></p>
      <div class="row"><a class="btn btn-ink" href="${esc(gdir(s))}" target="_blank" rel="noopener">${I('nav')}${esc(t('Navigate'))}</a>${ios ? `<a class="btn btn-line" href="https://maps.apple.com/?daddr=${s.lat},${s.lon}&dirflg=w" target="_blank" rel="noopener">${esc(t('Apple Maps'))}</a>` : ''}<button class="btn btn-line" data-gpsbtn>${I('target')}${esc(t('Distance from me'))}</button>
      ${readOnly ? '' : `<select class="select" data-move style="width:auto;min-height:44px" aria-label="${esc(t('Move to day'))}"><option value="">${esc(t('Move to…'))}</option>${T.days.map((d, i) => i === di ? '' : `<option value="${i}">${esc(t('Day {n}', { n: i + 1 }))}</option>`).join('')}</select>`}</div>
      <div data-map-slot>${head ? '<div class="place-map" data-map></div>' : ''}</div>`, { wide: true, label: s.name, onClose: () => { gone = true; stopGps(); if (pm) { pm.remove(); pm = null; } } });
    m.el.querySelector('[data-gpsbtn]').onclick = () => startGps(s, m.el.querySelector('[data-gps2]'));
    const mv = m.el.querySelector('[data-move]');
    if (mv) mv.onchange = () => { const to = Number(mv.value); if (mv.value === '') return; m.close(); mutate(tr => { const [x] = tr.days[di].stops.splice(si, 1); tr.days[to].stops.push(x); }); OT.toast(t('Moved to day {n}', { n: to + 1 })); };
    setTimeout(() => placeMap(m.el.querySelector('[data-map]'), s, kind).then(x => { if (gone) { if (x) x.remove(); } else pm = x; }), 60);
    try {
      const d = await OT.api('/api/place', { method: 'POST', body: { name: s.name, lat: s.lat, lon: s.lon, wikidata: s.wikidata, wikipedia: s.wiki ? 'en:' + s.wiki : null, image: img, address: s.address, kind: s.kind, role: s.role } });
      const desc = m.el.querySelector('[data-desc]');
      if (desc && d.extract && d.extract.length > (s.summary || '').length) desc.textContent = d.extract;
      const addr = m.el.querySelector('[data-addr]');
      if (addr) addr.textContent = d.address || s.address || t('Not available');
      // A photo tied to the place itself arrived, and no other stop in the trip shows it: it takes the header.
      const taken = new Set([...A.tripPics(T)].filter(([id]) => id !== s.id).map(([, x]) => A.picKey(x.url)));
      const own = (d.photos || []).find(u => u && !taken.has(A.picKey(u)));
      if (!img && own) {
        const hero = m.el.querySelector('[data-hero]'), mapEl = hero && hero.querySelector('[data-map]'), slot = m.el.querySelector('[data-map-slot]');
        if (hero && mapEl && slot) { mapEl.classList.remove('place-hero'); slot.appendChild(mapEl); hero.insertAdjacentHTML('afterbegin', OT.photo(own, kind, { cls: 'place-hero', sizes: '860px', big: true })); if (pm && pm.resize) setTimeout(() => pm.resize(), 0); }
      }
    } catch { const addr = m.el.querySelector('[data-addr]'); if (addr) addr.textContent = s.address || t('Not available'); }
  }

  function editNote(di, si) {
    const s = T.days[di].stops[si];
    const m = OT.modal(`<h2>${esc(t('Note for {x}', { x: s.name }))}</h2><textarea class="textarea" maxlength="600" placeholder="${esc(t('e.g. Meet Maria at the entrance at 10:00'))}">${esc(s.note || '')}</textarea><div class="actions"><button class="btn btn-ink" data-ok>${esc(t('Save note'))}</button>${s.note ? `<button class="btn btn-line" data-clear>${esc(t('Delete note'))}</button>` : ''}</div>`);
    m.el.querySelector('[data-ok]').onclick = () => { const v = m.el.querySelector('textarea').value.trim(); m.close(); mutate(() => { s.note = v; }, { map: false }); };
    const c = m.el.querySelector('[data-clear]'); if (c) c.onclick = () => { m.close(); mutate(() => { s.note = ''; }, { map: false }); };
  }

  function editDayTitle(di) {
    const d = T.days[di];
    const m = OT.modal(`<h2>${esc(t('Day {n}', { n: di + 1 }))}</h2><form class="stack"><label class="field"><span>${esc(t('Title'))}</span><input class="input" name="title" maxlength="90" value="${esc(d.title)}"></label><label class="field"><span>${esc(t('Area'))}</span><input class="input" name="area" maxlength="90" value="${esc(d.area || '')}"></label><button class="btn btn-ink" type="submit" style="justify-self:start">${esc(t('Save'))}</button></form>`);
    m.el.querySelector('form').onsubmit = e => { e.preventDefault(); const f = e.target; m.close(); mutate(() => { d.title = f.title.value.trim() || d.title; d.area = f.area.value.trim(); }, { map: false }); };
  }

  function sheet(title, items) {
    const m = OT.modal(`<h2>${esc(title)}</h2><div class="sheet-list">${items.filter(Boolean).map((x, i) => x.href ? `<a class="sheet-item" href="${esc(x.href)}" target="_blank" rel="noopener">${I(x.icon)}<span>${esc(x.label)}</span></a>` : `<button class="sheet-item ${x.danger ? 'danger' : ''}" data-i="${i}">${I(x.icon)}<span>${esc(x.label)}</span></button>`).join('')}</div>`, { label: title });
    const list = items.filter(Boolean);
    m.el.querySelectorAll('[data-i]').forEach(b => b.onclick = () => { m.close(); list[+b.dataset.i].run(); });
    m.el.querySelectorAll('a.sheet-item').forEach(a => a.addEventListener('click', () => m.close()));
  }

  function stopMenu(di, si) {
    const s = T.days[di] && T.days[di].stops[si];
    if (!s) return;
    sheet(s.name, [
      { icon: 'info', label: t('Details'), run: () => openPlace(di, si) },
      { icon: 'note', label: s.note ? t('Edit note') : t('Add a note'), run: () => editNote(di, si) },
      !readOnly && { icon: 'spark', label: t('Swap for another place'), run: () => swapSheet(di, si) },
      (si > 0 || di > 0) && { icon: 'up', label: t('Move up'), run: () => moveStep(di, si, -1) },
      (si < T.days[di].stops.length - 1 || di < T.days.length - 1) && { icon: 'down', label: t('Move down'), run: () => moveStep(di, si, 1) },
      T.days.length > 1 && { icon: 'calendar', label: t('Move to another day'), run: () => moveToDay(di, si) },
      { icon: 'trash', label: t('Remove stop'), danger: true, run: () => { const removed = T.days[di].stops[si]; mutate(tr => tr.days[di].stops.splice(si, 1)); OT.toast(t('Removed {x}', { x: removed.name }), { action: t('Undo'), onAction: () => mutate(tr => tr.days[di].stops.splice(si, 0, removed)) }); } }
    ]);
  }

  function moveToDay(di, si) {
    sheet(t('Move to…'), T.days.map((d, i) => i === di ? null : { icon: 'calendar', label: `${t('Day {n}', { n: i + 1 })} · ${cleanDayTitle(d.title)}`, run: () => { mutate(tr => { const [x] = tr.days[di].stops.splice(si, 1); tr.days[i].stops.push(x); }); OT.toast(t('Moved to day {n}', { n: i + 1 })); } }));
  }

  function dayMenu(di) {
    const d = T.days[di];
    sheet(`${t('Day {n}', { n: di + 1 })} · ${cleanDayTitle(d.title)}`, [
      { icon: 'plus', label: t('Add a place'), run: () => addPlace(di) },
      d.stops.length > 2 && { icon: 'route', label: t('Optimise route'), run: () => optimize(di) },
      d.stops.length && { icon: 'map', label: t('Open this day in Google Maps'), href: dayRouteUrl(d) },
      { icon: 'rain', label: t('Make this day rain-proof'), run: () => openAI(t('It will rain on day {n}. Swap outdoor stops for good indoor alternatives nearby.', { n: di + 1 })) },
      { icon: 'clock', label: t('Make this day more relaxed'), run: () => openAI(t('Make day {n} more relaxed: fewer stops, more time at the best ones, and a long lunch.', { n: di + 1 })) },
      { icon: 'spark', label: t('Ask OTATAM to rework this day'), run: () => openAI(t('For day {n}: ', { n: di + 1 }), true) },
      { icon: 'edit', label: t('Rename day'), run: () => editDayTitle(di) },
      { icon: 'trash', label: t('Delete this day'), danger: true, run: async () => { if (await A.confirm(t('Delete day {n}?', { n: di + 1 }), t('Its {s} will be removed too.', { s: OT.pl(d.stops.length, 'stop') }))) mutate(tr => tr.days.splice(di, 1), { full: true }); } }
    ]);
  }

  function editTrip() {
    const m = OT.modal(`<h2>${esc(t('Trip details'))}</h2><form class="stack">
      <label class="field"><span>${esc(t('Trip name'))}</span><input class="input" name="title" maxlength="80" value="${esc(T.title)}"></label>
      <div class="row" style="align-items:flex-end"><label class="field" style="flex:1"><span>${esc(t('First day'))}</span><input class="input" type="date" name="start" value="${esc(T.startDate || '')}"></label>
      <label class="field" style="width:140px"><span>${esc(t('Travellers'))}</span><input class="input" type="number" name="travellers" min="1" max="20" value="${esc(T.travellers || 1)}"></label></div>
      <label class="field"><span>${esc(t('Travelling from'))}</span><input class="input" name="departure" maxlength="60" value="${esc(T.departure || '')}" placeholder="${esc(t('e.g. Sofia'))}"></label>
      <button class="btn btn-ink" type="submit" style="justify-self:start">${esc(t('Save'))}</button></form>`);
    m.el.querySelector('form').onsubmit = async e => {
      e.preventDefault(); const f = e.target; m.close();
      const newStart = f.start.value || T.startDate, changed = newStart !== T.startDate;
      mutate(tr => { tr.title = f.title.value.trim() || tr.title; tr.startDate = newStart; tr.travellers = Math.max(1, Math.min(20, Number(f.travellers.value) || 1)); tr.departure = f.departure.value.trim(); }, { full: true });
      document.title = `${T.title} — OTATAM`;
      if (changed) refreshWeather();
    };
  }
  async function refreshWeather() {
    try { T.weather = await OT.api(`/api/search?type=weather&lat=${T.destination.lat}&lon=${T.destination.lon}&start=${T.startDate}&days=${T.days.length}`); scheduleSave(); renderMain(); } catch {}
  }

  function addPlace(di) {
    const m = OT.modal(`<h2>${esc(t('Add a place to day {n}', { n: di + 1 }))}</h2><p class="small muted" style="margin:0 0 10px">${esc(t('Search places, restaurants or addresses near {city}.', { city: A.destName(T.destination) }))}</p>
      <div class="big-input">${I('search')}<input class="input" placeholder="${esc(t('e.g. Time Out Market'))}" aria-label="${esc(t('Search places'))}" style="min-height:54px;font-size:18px"></div><div class="search-results" role="list"></div>`, { wide: true });
    const inp = m.el.querySelector('input'), out = m.el.querySelector('.search-results');
    let results = [];
    const search = OT.debounce(async q => {
      if (q.length < 2) { out.innerHTML = ''; return; }
      out.innerHTML = `<p class="muted small">${esc(t('Searching…'))}</p>`;
      try {
        const r = await OT.api(`/api/search?type=place&q=${encodeURIComponent(q)}&lat=${T.destination.lat}&lon=${T.destination.lon}`);
        results = r.results;
        out.innerHTML = results.length ? results.map((x, i) => `<button data-i="${i}" class="k-${x.kind}">${OT.photo(x.image, x.kind, { cls: 'th', sizes: '52px' })}<span><b>${esc(x.name)}</b><br><small class="muted">${esc([x.street, x.city].filter(Boolean).join(', '))}</small></span><small class="muted">${x.distanceKm} km</small></button>`).join('') : `<p class="muted small">${esc(t('No places found. Try another name.'))}</p>`;
        out.querySelectorAll('[data-i]').forEach(b => b.onclick = () => {
          const x = results[+b.dataset.i]; m.close();
          const stop = { id: OT.uid('s'), name: x.name, lat: x.lat, lon: x.lon, kind: x.kind, slot: ['morning', 'lunch', 'afternoon', 'evening'][Math.min(3, T.days[di].stops.length)], minutes: 60, why: '', tip: '', book: false, image: x.image || null, imageSource: x.imageSource || null, wiki: x.wiki || null, wikidata: x.wikidata || null, summary: x.summary || '', address: [x.street, x.city].filter(Boolean).join(', ') || null, osm: x.osmType ? `${{ N: 'node', W: 'way', R: 'relation' }[x.osmType] || 'node'}/${x.osmId}` : null, verified: 'user' };
          mutate(tr => tr.days[di].stops.push(stop));
          OT.track('place_added');
          OT.toast(t('Added {x} to day {n}', { x: x.name, n: di + 1 }));
        });
      } catch (e) { out.innerHTML = `<p class="err">${esc(e.message)}</p>`; }
    }, 300);
    inp.oninput = () => search(inp.value.trim());
  }

  function addReservation() {
    const m = OT.modal(`<h2>${esc(t('Add reservation'))}</h2><form class="stack">
      <label class="field"><span>${esc(t('Type'))}</span><select class="select" name="type"><option value="flight">${esc(t('Flight'))}</option><option value="stay">${esc(t('Stay'))}</option><option value="train">${esc(t('Train or bus'))}</option><option value="activity">${esc(t('Tickets or tour'))}</option><option value="other">${esc(t('Other'))}</option></select></label>
      <label class="field"><span>${esc(t('Title'))}</span><input class="input" name="title" required maxlength="100" placeholder="${esc(t('e.g. W6 4321 Sofia → Lisbon'))}"></label>
      <div class="row"><label class="field" style="flex:1"><span>${esc(t('Date'))}</span><input class="input" type="date" name="date" value="${esc(T.startDate || '')}"></label><label class="field" style="width:140px"><span>${esc(t('Time'))}</span><input class="input" type="time" name="time"></label></div>
      <label class="field"><span>${esc(t('Confirmation code'))}</span><input class="input" name="ref" maxlength="40"></label>
      <label class="field"><span>${esc(t('Notes'))}</span><input class="input" name="notes" maxlength="200"></label>
      <label class="field"><span>${esc(t('Price paid, € (optional — adds it to your budget)'))}</span><input class="input" type="number" min="0" step="0.01" name="price"></label>
      <button class="btn btn-ink" type="submit" style="justify-self:start">${esc(t('Save reservation'))}</button></form>`);
    m.el.querySelector('form').onsubmit = e => {
      e.preventDefault(); const f = e.target; if (!f.title.value.trim()) return; m.close();
      mutate(tr => {
        tr.bookings.push({ id: OT.uid('b'), type: f.type.value, title: f.title.value.trim(), date: f.date.value, time: f.time.value, ref: f.ref.value.trim(), notes: f.notes.value.trim() });
        const price = Number(f.price.value);
        if (price > 0) tr.budget.expenses.push({ id: OT.uid('e'), title: f.title.value.trim(), amount: price, category: { flight: 'flights', stay: 'stay', train: 'transport', activity: 'activities' }[f.type.value] || 'other', date: f.date.value || OT.today(), source: t('reservation') });
      }, { map: false });
    };
  }

  /* ---------------- Pro features ---------------- */
  async function optimize(di) {
    if (!tripPro()) return proWall(t('Route optimisation is part of OTATAM Pro.'), 'optimise');
    const d = T.days[di];
    if (d.stops.length < 3) { OT.toast(t('This day needs at least 3 stops to optimise.')); return; }
    const dist = arr => arr.slice(1).reduce((a, s, i) => a + OT.km(arr[i].lat, arr[i].lon, s.lat, s.lon), 0);
    const before = dist(d.stops);
    let route = [d.stops[0]], rest = d.stops.slice(1);
    while (rest.length) { const last = route[route.length - 1]; let bi = 0, bd = Infinity; rest.forEach((p, i) => { const x = OT.km(last.lat, last.lon, p.lat, p.lon); if (x < bd) { bd = x; bi = i; } }); route.push(rest.splice(bi, 1)[0]); }
    for (let improved = true, guard = 0; improved && guard < 50; guard++) {
      improved = false;
      for (let i = 1; i < route.length - 1; i++) for (let k = i + 1; k < route.length; k++) {
        const cand = route.slice(0, i).concat(route.slice(i, k + 1).reverse(), route.slice(k + 1));
        if (dist(cand) + 1e-9 < dist(route)) { route = cand; improved = true; }
      }
    }
    const after = dist(route);
    if (before - after < 0.05) { OT.toast(t('Day {n} is already in the shortest order.', { n: di + 1 })); return; }
    const slots = d.stops.map(s => s.slot);
    const prev = d.stops.slice();
    mutate(() => { d.stops = route.map((s, i) => ({ ...s, slot: slots[i] })); });
    OT.track('optimize_route');
    OT.toast(t('Day {n} is now {x} km shorter.', { n: di + 1, x: (before - after).toFixed(1) }), { action: t('Undo'), onAction: () => mutate(() => { d.stops = prev; }) });
  }

  function download(name, mime, text) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type: mime }));
    a.download = name; document.body.appendChild(a); a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
  }
  const fileName = ext => (T.title || 'trip').replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '').slice(0, 60) + '.' + ext;

  function ics() {
    const esc2 = s => String(s || '').replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
    const fold = l => { const out = []; let s = l; while (s.length > 73) { out.push(s.slice(0, 73)); s = ' ' + s.slice(73); } out.push(s); return out.join('\r\n'); };
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');
    const L = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//OTATAM//Trip planner//EN', 'CALSCALE:GREGORIAN', 'X-WR-CALNAME:' + esc2(T.title)];
    T.days.forEach((d, di) => {
      const date = dayDate(di) || OT.addDays(OT.today(), di);
      const when = schedule(d, di);
      d.stops.forEach(s => {
        const startMin = when.get(s.id) ?? 600;
        const endMin = startMin + (s.minutes || 60);
        const fmt = m => date.replace(/-/g, '') + 'T' + String(Math.floor(m / 60) % 24).padStart(2, '0') + String(m % 60).padStart(2, '0') + '00';
        L.push('BEGIN:VEVENT', 'UID:' + s.id + '@otatam', 'DTSTAMP:' + stamp, 'DTSTART:' + fmt(startMin), 'DTEND:' + fmt(endMin), 'SUMMARY:' + esc2(s.name), 'LOCATION:' + esc2(s.address || s.name), `GEO:${s.lat};${s.lon}`, 'DESCRIPTION:' + esc2([s.why, s.tip, gdir(s)].filter(Boolean).join('\n')), 'END:VEVENT');
      });
    });
    L.push('END:VCALENDAR');
    return L.map(fold).join('\r\n');
  }
  function gpx() {
    const x = s => String(s || '').replace(/[<>&"']/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' }[c]));
    let out = `<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="OTATAM" xmlns="http://www.topografix.com/GPX/1/1"><metadata><name>${x(T.title)}</name></metadata>\n`;
    T.days.forEach((d, di) => d.stops.forEach((s, si) => { out += `<wpt lat="${s.lat}" lon="${s.lon}"><name>${x(`D${di + 1}.${si + 1} ${s.name}`)}</name><desc>${x(s.why)}</desc></wpt>\n`; }));
    T.days.forEach((d, di) => { if (d.stops.length) out += `<rte><name>${x(t('Day {n}', { n: di + 1 }) + ': ' + d.title)}</name>${d.stops.map(s => `<rtept lat="${s.lat}" lon="${s.lon}"><name>${x(s.name)}</name></rtept>`).join('')}</rte>\n`; });
    return out + '</gpx>';
  }
  async function exportMenu() {
    const pro = tripPro();
    const lock = pro ? '' : ` <span class="lock">${I('lock')} Pro</span>`;
    const m = OT.modal(`<h2>${esc(t('Export your trip'))}</h2><div class="stack" style="gap:8px">
      <button class="btn btn-line" data-x="ics" style="justify-content:flex-start">${I('calendar')}${esc(t('Add to calendar (.ics)'))}${lock}</button>
      <button class="btn btn-line" data-x="gpx" style="justify-content:flex-start">${I('map')}${esc(t('Maps apps & GPS (.gpx)'))}${lock}</button>
      <button class="btn btn-line" data-x="print" style="justify-content:flex-start">${I('print')}${esc(t('Print or save as PDF'))}${lock}</button>
      <p class="small muted" style="margin:6px 0 0">${esc(t('Free on every plan: open any day in Google Maps with the map button next to the day title.'))}</p></div>`);
    m.el.querySelectorAll('[data-x]').forEach(b => b.onclick = () => {
      m.close();
      if (!pro) return proWall(t('Exports are part of OTATAM Pro.'), 'export');
      const x = b.dataset.x;
      OT.track('export', { type: x });
      if (x === 'ics') download(fileName('ics'), 'text/calendar;charset=utf-8', ics());
      if (x === 'gpx') download(fileName('gpx'), 'application/gpx+xml', gpx());
      if (x === 'print') { if (tab !== 'plan') switchTab('plan'); setTimeout(() => print(), 200); }
    });
  }

  /* ---------------- account-backed actions ---------------- */
  async function ensureRemote(reason) {
    if (A.isUuid(TID)) return true;
    const cfg = await OT.config();
    if (!cfg.accounts) { OT.toast(t('Accounts are being switched on. Your trip stays saved on this device meanwhile.')); return false; }
    if (!OT.user) { const u = await OT.authModal({ mode: 'signup', reason }); if (!u) return false; A.renderHeader(); }
    await flushSave();
    const map = await A.Store.importLocal();
    if (map[TID]) { TID = map[TID]; history.replaceState(null, '', '#/trip/' + TID); setSave('saved'); renderMain(); return true; }
    return false;
  }
  async function saveToAccount() {
    if (await ensureRemote(t('Create a free account to keep this trip safe and open it on any device.'))) OT.toast(t('Trip saved to your account.'));
  }
  async function share() {
    if (!(await ensureRemote(t('Create a free account to share your trip with anyone.')))) return;
    try {
      if (!SHARE) SHARE = (await OT.api('/api/trips?action=share&id=' + TID, { method: 'POST', body: {} })).shareId;
    } catch (e) { OT.toast(e.message, { bad: true }); return; }
    const url = `${location.origin}/t/${SHARE}`;
    const m = OT.modal(`<h2>${esc(t('Share this trip'))}</h2><p class="muted" style="margin:0 0 14px">${esc(t('Anyone with the link can view the itinerary and map. Your budget, notes and reservations stay private.'))}</p>
      <div class="copy-row"><input class="input" readonly value="${esc(url)}" aria-label="${esc(t('Share link'))}"><button class="btn btn-ink" data-copy>${I('copy')}${esc(t('Copy'))}</button></div>
      <div class="actions">${navigator.share ? `<button class="btn btn-go" data-native>${I('share')}${esc(t('Send…'))}</button>` : ''}<a class="btn btn-line" href="https://wa.me/?text=${encodeURIComponent(T.title + ' — ' + url)}" target="_blank" rel="noopener">WhatsApp</a><a class="btn btn-line" href="viber://forward?text=${encodeURIComponent(T.title + ' — ' + url)}">Viber</a><button class="btn btn-quiet" data-stop>${esc(t('Stop sharing'))}</button></div>`);
    m.el.querySelector('[data-copy]').onclick = async () => { try { await navigator.clipboard.writeText(url); OT.toast(t('Link copied')); } catch { m.el.querySelector('input').select(); } };
    const n = m.el.querySelector('[data-native]'); if (n) n.onclick = () => navigator.share({ title: T.title, text: t('Here’s our trip plan on OTATAM'), url }).catch(() => {});
    m.el.querySelector('[data-stop]').onclick = async () => { try { await OT.api('/api/trips?action=unshare&id=' + TID, { method: 'POST', body: {} }); SHARE = null; m.close(); OT.toast(t('The link no longer works.')); } catch (e) { OT.toast(e.message, { bad: true }); } };
  }
  async function copyShared() {
    const sid = location.pathname.split('/')[2];
    if (!OT.user) { const u = await OT.authModal({ mode: 'signup', reason: t('Create a free account to copy this trip and make it yours.') }); if (!u) return; }
    try { const r = await OT.api('/api/trips?action=copy', { method: 'POST', body: { shareId: sid } }); location.href = '/app#/trip/' + r.id; } catch (e) { OT.toast(e.message, { bad: true }); }
  }

  /* ---------------- AI assistant ---------------- */
  function quickPrompts() {
    const wet = T.days.map((d, i) => dayWx(i)).findIndex(w => w && OT.isWet(w.code));
    const Q = [];
    if (wet >= 0) Q.push(t('It will rain on day {n}. Swap outdoor stops for good indoor alternatives nearby.', { n: wet + 1 }));
    Q.push(t('Add a great local lunch spot to each day.'));
    Q.push(t('Make the whole trip more relaxed.'));
    Q.push(t('Add a sunset viewpoint on day {n}.', { n: Math.min(T.days.length, 2) }));
    Q.push(t('Replace the busiest sights with hidden gems.'));
    return Q.slice(0, 5);
  }
  function openAI(prefill = '', focusOnly = false) {
    aiOpen = true;
    let p = $('.ai-panel');
    if (!p) {
      p = document.createElement('aside');
      p.className = 'ai-panel';
      p.setAttribute('aria-label', t('Ask OTATAM'));
      document.body.appendChild(p);
    }
    p.innerHTML = `<header>${I('spark')}<h2>${esc(t('Ask OTATAM'))}</h2><span class="tiny muted ai-left">${aiLeftText()}</span><button class="icon-btn" data-close-ai aria-label="${esc(t('Close'))}">${I('x')}</button></header>
      <div class="ai-log" aria-live="polite">${chat.length ? '' : `<div class="msg ai">${esc(t('Tell me what to change — I’ll rework the plan and only add places I can verify on the map.'))}</div><div class="ai-quick">${quickPrompts().map(q => `<button data-q>${esc(q)}</button>`).join('')}</div>`}</div>
      <form class="ai-form"><textarea rows="1" maxlength="800" placeholder="${esc(t('What should change?'))}" aria-label="${esc(t('Your request'))}"></textarea><button class="btn btn-go" aria-label="${esc(t('Send'))}">${I('send')}</button></form>`;
    const log = $('.ai-log', p);
    chat.forEach(c => log.appendChild(msgEl(c)));
    log.scrollTop = log.scrollHeight;
    $('[data-close-ai]', p).onclick = closeAI;
    $$('[data-q]', p).forEach(b => b.onclick = () => sendAI(b.textContent));
    const ta = $('textarea', p), form = $('form', p);
    ta.oninput = () => { ta.style.height = 'auto'; ta.style.height = Math.min(140, ta.scrollHeight) + 'px'; };
    ta.onkeydown = e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); form.requestSubmit(); } };
    form.onsubmit = e => { e.preventDefault(); const v = ta.value.trim(); if (v) { ta.value = ''; sendAI(v); } };
    if (prefill && !focusOnly) sendAI(prefill);
    else { if (prefill) ta.value = prefill; setTimeout(() => ta.focus(), 50); }
  }
  // Free plans: a few AI changes per trip (the server counts them; this shows what it last said).
  function aiLeftText() {
    const lim = tripEditLimit();
    if (lim != null) {
      const left = Math.max(0, lim - (Number(T.aiUsed) || 0));
      return esc(t('{a} of {b} free AI changes left on this trip', { a: left, b: lim }));
    }
    const u = OT.usage;
    return u && u.limits ? esc(t('{a} of {b} edits left', { a: Math.max(0, u.limits.edit - u.edit), b: u.limits.edit })) : '';
  }
  function closeAI() { aiOpen = false; const p = $('.ai-panel'); if (p) p.remove(); }
  function msgEl(c) {
    const d = document.createElement('div');
    d.className = 'msg ' + (c.role === 'me' ? 'me' : 'ai');
    d.textContent = c.text;
    if (c.undo) {
      const r = document.createElement('div'); r.className = 'row';
      const b = document.createElement('button'); b.className = 'btn btn-line btn-sm'; b.innerHTML = I('undo') + esc(t('Undo'));
      b.onclick = () => { if (undo) { const prev = undo; undo = null; mutate(tr => { tr.days = prev; }, { full: false }); b.disabled = true; OT.toast(t('Change undone')); } };
      r.appendChild(b); d.appendChild(r);
    }
    return d;
  }
  async function sendAI(text) {
    const p = $('.ai-panel'); if (!p) return;
    const log = $('.ai-log', p);
    $$('.ai-quick', log).forEach(x => x.remove());
    chat.push({ role: 'me', text }); log.appendChild(msgEl({ role: 'me', text }));
    const wait = document.createElement('div'); wait.className = 'msg ai'; wait.innerHTML = '<span class="typing"><i></i><i></i><i></i></span>';
    log.appendChild(wait); log.scrollTop = log.scrollHeight;
    const btn = $('.ai-form .btn', p); btn.disabled = true;
    const compact = { id: T.id, destination: T.destination, travellers: T.travellers, pace: T.pace, interests: T.interests, days: T.days.map(d => ({ title: d.title, area: d.area, stops: d.stops.map(s => ({ id: s.id, name: s.name, kind: s.kind, slot: s.slot, minutes: s.minutes })) })) };
    try {
      const r = await OT.api('/api/ai?action=edit', { method: 'POST', body: { trip: compact, instruction: text, lang: OT.lang }, timeout: 95000 });
      wait.remove();
      if (OT.usage && r.usage) OT.usage.edit = r.usage.used;
      if (r.usage && r.usage.tripLimit != null) T.aiUsed = r.usage.tripUsed;
      let reply = r.reply || (r.changed ? t('Done.') : t('I couldn’t change anything for that request.'));
      if (r.changed && r.days) {
        const full = new Map(T.days.flatMap(d => d.stops).map(s => [s.id, s]));
        undo = JSON.parse(JSON.stringify(T.days));
        const newDays = r.days.map((d, i) => ({ ...(T.days[i] || {}), id: d.id || (T.days[i] && T.days[i].id) || OT.uid('d'), title: d.title, area: d.area, stops: d.stops.map(s => full.has(s.id) ? { ...full.get(s.id), slot: s.slot || full.get(s.id).slot } : s) }));
        mutate(tr => { tr.days = newDays; });
        if (r.dropped && r.dropped.length) reply += '\n\n' + t('I left out {x} because I couldn’t verify the exact location.', { x: r.dropped.join(', ') });
        chat.push({ role: 'ai', text: reply, undo: true });
        log.appendChild(msgEl({ role: 'ai', text: reply, undo: true }));
        const lim = tripEditLimit();
        if (lim != null && (Number(T.aiUsed) || 0) >= lim) {
          const last = { role: 'ai', text: t('That was the last free AI change on this trip. You can still move, add and remove stops yourself.') };
          chat.push(last); log.appendChild(msgEl(last));
        }
      } else { chat.push({ role: 'ai', text: reply }); log.appendChild(msgEl({ role: 'ai', text: reply })); }
    } catch (e) {
      wait.remove();
      if (e.code === 'QUOTA') {
        const noAccounts = !OT.user && A.cfg && !A.cfg.accounts;
        const msg = OT.user ? t('You’ve used all plan edits included this period.') : noAccounts ? t('You’ve made today’s free edits on this device. You can ask again tomorrow.') : t('You’ve used today’s free edits. Create a free account for 25 edits every month.');
        log.appendChild(msgEl({ role: 'ai', text: msg }));
        if (OT.user) proWall(msg, 'quota'); else if (!noAccounts) { const u = await OT.authModal({ mode: 'signup', reason: msg }); if (u) A.afterAuth(); }
      } else log.appendChild(msgEl({ role: 'ai', text: e.message }));
    }
    btn.disabled = false; log.scrollTop = log.scrollHeight;
    const left = $('.ai-left', p); if (left) left.innerHTML = aiLeftText();
  }
})();
