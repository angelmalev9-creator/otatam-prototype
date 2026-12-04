/* OTATAM app shell: store, router, dashboard, planner wizard, account, shared trips, admin. */
(function () {
  const OT = window.OT, t = OT.t, esc = OT.esc, I = OT.icon;
  const $ = (s, r = document) => r.querySelector(s), $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const A = (OT.App = OT.App || {});
  const view = () => $('#view');
  const isUuid = s => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(s || ''));
  A.isUuid = isUuid;

  A.DAYC = ['#3b9a77', '#dfa23a', '#5b84d3', '#cf6995', '#8e77d2', '#e3875a', '#3eaebd', '#93a33f', '#b06ab6', '#5d984b', '#de6f6f', '#6e8aaa', '#c89242', '#49a59e'];
  A.dayColor = i => A.DAYC[i % A.DAYC.length];
  A.KIND = { sight: 'Sight', museum: 'Museum', food: 'Food', cafe: 'Café', park: 'Park', viewpoint: 'Viewpoint', nightlife: 'Nightlife', shopping: 'Shopping', experience: 'Experience', beach: 'Beach', nature: 'Nature', neighbourhood: 'Neighbourhood' };
  A.SLOT = { morning: 'Morning', lunch: 'Lunch', afternoon: 'Afternoon', evening: 'Evening' };
  // Photo safety. PHOTO_V is the server's photo-matching method; a stop photo picked by an older guessing method
  // (text search, nearby photo, category) stays hidden until the server has re-checked it.
  A.PHOTO_V = 8;
  // A stop's photo, when it may be shown: chain photos never (they show another branch); photos from a guessing
  // method or a website stay hidden until re-checked under the current rules.
  A.shownImage = s => (s && s.image && s.imageSource !== 'brand' && (s.imgV === A.PHOTO_V || !['search', 'nearby', 'cat', 'site'].includes(s.imageSource)) ? s.image : null);
  // Asks the server once per photo whether it is safe to show (covers chosen before the current rules);
  // answers are kept on this device. Returns { url: true|false } for the URLs it knows about.
  const SAFE_KEY = 'otatam_photo_ok_v' + A.PHOTO_V;
  A.checkPhotos = async urls => {
    const memo = OT.LS.get(SAFE_KEY, {}) || {};
    const ask = [...new Set(urls.filter(u => u && !(u in memo)))].slice(0, 24);
    if (ask.length) {
      try {
        const r = await OT.api('/api/search?type=photos', { method: 'POST', body: { items: [], covers: ask }, timeout: 20000 });
        Object.entries(r.coverOk || {}).forEach(([u, ok]) => { if (ok === true || ok === false) memo[u] = ok ? 1 : 0; });
        const keys = Object.keys(memo);
        if (keys.length > 400) keys.slice(0, keys.length - 400).forEach(k => delete memo[k]);
        OT.LS.set(SAFE_KEY, memo);
      } catch {}
    }
    const out = {};
    urls.forEach(u => { if (u && u in memo) out[u] = !!memo[u]; });
    return out;
  };
  A.photoBad = u => { const m = OT.LS.get(SAFE_KEY, {}) || {}; return !!u && m[u] === 0; };
  // The picture a stop shows: its own photo, or, when it has none, the photo of the nearest Wikipedia place.
  // That one always carries the place's name and distance ("Nearby: Al Fahidi Fort · 160 m"), so it never
  // passes for the stop itself.
  A.dist = m => (m < 1000 ? t('{n} m', { n: Math.max(10, Math.round(m / 10) * 10) }) : t('{n} km', { n: (m / 1000).toFixed(1) }));
  // Same photo, whatever its size or address form: Wikimedia files by their file path, other pictures by URL.
  A.picKey = u => {
    const s = String(u || ''), m = s.match(/\/wikipedia\/[a-z-]+\/(?:thumb\/)?([0-9a-f]\/[0-9a-f]{2}\/[^/?#]+)/i);
    try { return decodeURIComponent(m ? m[1] : s).toLowerCase(); } catch { return (m ? m[1] : s).toLowerCase(); }
  };
  // How strongly a photo belongs to its stop: a shared photo stays with the stop it belongs to most.
  const RANK = { p18: 6, lead: 6, cat: 5, osm: 5, site: 4, search: 3, nearby: 2, street: 1 };
  // Photos across a whole trip: only photos of the place itself, and none on more than one stop (a shared one
  // stays with the stronger source, then the earlier stop). A stop left without one shows a 3D view of its
  // exact spot instead (OT.hydrateShots). Map(stop id → { url, own: true }).
  let picMemo = null;
  A.tripPics = trip => {
    const stops = ((trip && trip.days) || []).flatMap(d => d.stops || []);
    const sig = stops.map(s => `${s.id}|${s.image || ''}|${s.imgV || ''}|${s.imageSource || ''}`).join(';');
    if (picMemo && picMemo.trip === trip && picMemo.sig === sig) return picMemo.map;
    const map = new Map(), used = new Set();
    stops.map((s, i) => ({ s, i, url: A.shownImage(s) })).filter(x => x.url && !A.photoBad(x.url))
      .sort((a, b) => ((RANK[b.s.imageSource] ?? (b.s.imageSource ? 3 : 6)) - (RANK[a.s.imageSource] ?? (a.s.imageSource ? 3 : 6))) || a.i - b.i)
      .forEach(({ s, url }) => {
        const k = A.picKey(url);
        if (used.has(k)) return;
        used.add(k);
        map.set(s.id, { url, own: true, note: '' });
      });
    picMemo = { trip, sig, map };
    return map;
  };
  // The photo a stop shows within its trip (or, without a trip, on its own): always a photo of the place itself.
  A.stopPic = (s, trip) => {
    if (!s) return null;
    if (trip) return A.tripPics(trip).get(s.id) || null;
    const own = A.shownImage(s);
    return own ? { url: own, own: true, note: '' } : null;
  };


  // Trip cover: the city photo chosen when the plan was made, else the best-rated stop photo.
  A.coverOf = trip => {
    if (trip.destination && trip.destination.image && !A.photoBad(trip.destination.image)) return trip.destination.image;
    const st = (trip.days || []).flatMap(d => d.stops || []).filter(s => A.shownImage(s) && !A.photoBad(s.image));
    return (st.slice().sort((a, b) => (Number(b.imageScore) || 0) - (Number(a.imageScore) || 0))[0] || {}).image || null;
  };
  A.destName = d => (OT.lang === 'bg' && d && d.localName) || (d && d.name) || '';

  /* ---------------- Store ---------------- */
  const Store = (A.Store = {
    local() { return OT.LS.get('otatam_trips', {}) || {}; },
    writeLocal(m) { if (!OT.LS.set('otatam_trips', m)) throw new Error(t('This device is out of storage space. Create a free account to keep more trips.')); },
    async list() {
      if (OT.user) {
        const d = await OT.api('/api/trips');
        return d.trips.map(x => ({ ...x, remote: true }));
      }
      return Object.values(this.local()).map(tr => ({ id: tr.id, title: tr.title, destination: A.destName(tr.destination), startDate: tr.startDate, days: (tr.days || []).length, cover: A.coverOf(tr), updatedAt: tr.updatedAt, remote: false }))
        .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
    },
    async get(id) {
      if (isUuid(id)) {
        try {
          const d = await OT.api('/api/trips?id=' + id);
          OT.LS.set('otatam_cache_' + id, { trip: d.trip, shareId: d.shareId });
          return { trip: d.trip, shareId: d.shareId, remote: true };
        } catch (e) {
          const c = OT.LS.get('otatam_cache_' + id, null);
          if (c && (e.code === 'NETWORK' || e.status >= 500)) return { ...c, remote: true, offline: true };
          throw e;
        }
      }
      const tr = this.local()[id];
      if (!tr) throw Object.assign(new Error(t('Trip not found')), { status: 404 });
      return { trip: tr, remote: false };
    },
    async create(trip) {
      if (OT.user) { const r = await OT.api('/api/trips', { method: 'POST', body: { trip } }); OT.LS.set('otatam_cache_' + r.id, { trip }); return r.id; }
      const m = this.local(); m[trip.id] = trip; this.writeLocal(m); return trip.id;
    },
    async save(id, trip) {
      if (isUuid(id)) { await OT.api('/api/trips?id=' + id, { method: 'PUT', body: { trip } }); OT.LS.set('otatam_cache_' + id, { trip }); return; }
      const m = this.local(); m[id] = trip; this.writeLocal(m);
    },
    async remove(id) {
      if (isUuid(id)) { await OT.api('/api/trips?id=' + id, { method: 'DELETE' }); OT.LS.del('otatam_cache_' + id); return; }
      const m = this.local(); delete m[id]; this.writeLocal(m);
    },
    async importLocal() {
      const m = this.local(), list = Object.values(m);
      if (!list.length || !OT.user) return {};
      const d = await OT.api('/api/trips?action=import', { method: 'POST', body: { trips: list } });
      const map = {};
      (d.imported || []).forEach(x => { map[x.localId] = x.id; delete m[x.localId]; });
      this.writeLocal(m);
      if (d.imported && d.imported.length) OT.toast(t('{n} saved on this device moved to your account.', { n: OT.pl(d.imported.length, 'trip') }));
      return map;
    }
  });

  /* ---------------- Shared UI helpers ---------------- */
  A.loading = (msg = '') => `<div class="loading-block"><div class="stack" style="justify-items:center"><div class="spin"></div><span>${esc(msg)}</span></div></div>`;

  // Pro features on a trip: with Pro, or on the trip that used a free account's first-trip Pro.
  A.tripPro = T => !!OT.user && (OT.isPro() || (!!OT.user.trialTrip && !!T && T.id === OT.user.trialTrip));
  A.proFeature = async () => OT.isPro();

  // While payments are not switched on, every Pro wall opens this: what Pro adds, what it will cost, and a
  // "tell me when it opens" list (an event per account) instead of a checkout that does not exist yet.
  async function proSoon(reason, feature, opts = {}) {
    const cfg = await OT.config();
    const p = cfg.pricing || {};
    OT.track('paywall_view', { feature: feature || null, reason: String(reason || '').slice(0, 80) });
    const listed = !!OT.LS.get('otatam_pro_list', false);
    const guest = !OT.user && !!cfg.accounts;
    const trial = !!(OT.user && OT.user.trialAvailable);
    const onTrial = trial && typeof opts.onTrial === 'function' ? opts.onTrial : null;
    const main = guest ? `<button class="btn btn-go btn-lg" data-signup style="flex:1">${esc(t('Create a free account'))}</button>`
      : onTrial ? `<button class="btn btn-go btn-lg" data-trial style="flex:1">${I('star')}${esc(t('Use my free Pro on this trip'))}</button>`
      : `<button class="btn btn-go btn-lg" data-list style="flex:1"${listed ? ' disabled' : ''}>${esc(listed ? t('You’re on the list') : t('Tell me when Pro opens'))}</button>`;
    const m = OT.modal(`
      <h2>${esc(guest || onTrial ? t('Try OTATAM Pro free on one trip') : t('OTATAM Pro is coming soon'))}</h2>
      ${reason ? `<p class="muted" style="margin:0 0 14px">${esc(reason)}</p>` : ''}
      <ul class="ticks" style="margin:6px 0 14px">${PRO_POINTS.map(x => `<li>${I('check')}<span>${esc(t(x))}</span></li>`).join('')}</ul>
      ${guest ? `<div class="notice ok" style="margin:0 0 14px">${I('star')}<span>${esc(t('Free accounts get Pro on their first trip. No card needed.'))}</span></div>`
        : onTrial ? `<div class="notice ok" style="margin:0 0 14px">${I('star')}<span>${esc(t('Your account includes Pro on one trip, free. Use it here and everything above opens for this trip.'))}</span></div>`
        : trial ? `<div class="notice ok" style="margin:0 0 14px">${I('star')}<span>${esc(t('Your first trip plan includes Pro. Plan it now and try everything.'))}</span></div>` : ''}
      <p class="small muted" style="margin:0 0 14px">${esc(t('When Pro opens: {year} a year, {month} a month, or {pass} for a single trip.', { year: OT.money(p.year, 'EUR', 0), month: OT.money(p.month, 'EUR', 2), pass: OT.money(p.tripPass || 4.99, 'EUR', 2) }))}</p>
      <div class="actions">${main}</div>
      ${onTrial ? `<p style="margin:10px 0 0;text-align:center"><button class="link-btn small" data-list${listed ? ' disabled' : ''}>${esc(listed ? t('You’re on the list') : t('Tell me when Pro opens'))}</button></p>` : `<p class="tiny muted" style="margin:10px 0 0">${esc(t('Early users get a discount when Pro opens. No payment now.'))}</p>`}
    `, { label: 'OTATAM Pro' });
    const $m = x => m.el.querySelector(x);
    if ($m('[data-signup]')) $m('[data-signup]').onclick = async () => {
      m.close();
      const u = await OT.authModal({ mode: 'signup', reason: t('Free accounts get Pro on their first trip. No card needed.') });
      if (u) await A.afterAuth();
    };
    if ($m('[data-trial]')) $m('[data-trial]').onclick = async e => {
      e.currentTarget.disabled = true;
      try { await onTrial(); m.close(); } catch (err) { e.currentTarget.disabled = false; OT.toast(err.message, { bad: true }); }
    };
    if ($m('[data-list]')) $m('[data-list]').onclick = async () => {
      if (!OT.user) {
        m.close();
        const u = await OT.authModal({ mode: 'signup', reason: t('Create a free account and we’ll tell you when Pro opens.') });
        if (!u) return;
        await A.afterAuth();
      }
      OT.track('pro_interest', { feature: feature || null });
      OT.LS.set('otatam_pro_list', true);
      if (m.el.isConnected) m.close();
      OT.toast(t('You’re on the list. We’ll let you know when Pro opens, with an early-user discount.'));
    };
  }
  const PRO_POINTS = ['Trips up to 14 days', 'No limit on AI changes per trip', 'Today mode for the days you travel', 'Route optimisation and calendar, GPX and PDF export'];

  A.upgrade = async function (reason, feature, opts) {
    const cfg = await OT.config();
    if (!cfg.billing) return proSoon(reason, feature, opts);
    OT.track('upgrade_prompt', { reason: String(reason || '').slice(0, 80) });
    const p = cfg.pricing;
    let interval = 'year';
    const m = OT.modal(`
      <h2>${esc(t('Travel more with OTATAM Pro'))}</h2>
      ${reason ? `<p class="muted" style="margin:0 0 14px">${esc(reason)}</p>` : ''}
      <ul class="ticks" style="margin:6px 0 18px">
        ${PRO_POINTS.map(x => `<li>${I('check')}<span>${esc(t(x))}</span></li>`).join('')}
      </ul>
      <div class="seg" role="group" aria-label="${esc(t('Billing period'))}" style="margin-bottom:12px">
        <button aria-pressed="true" data-int="year">${esc(t('Yearly'))} · ${esc(OT.money(p.year, 'EUR', 0))}</button>
        <button aria-pressed="false" data-int="month">${esc(t('Monthly'))} · ${esc(OT.money(p.month, 'EUR', 2))}</button>
      </div>
      <p class="small muted" data-note style="margin:0">${esc(t('{price} per month, billed yearly. Cancel anytime.', { price: OT.money(p.year / 12, 'EUR', 2) }))}</p>
      <div class="actions"><button class="btn btn-go btn-lg" data-go style="flex:1">${esc(p.trialDays ? t('Start {n}-day free trial', { n: p.trialDays }) : t('Upgrade to Pro'))}</button></div>
      ${p.trialDays ? `<p class="tiny muted" style="margin:10px 0 0">${esc(t('You won’t be charged during the trial. Cancel before it ends and you pay nothing.'))}</p>` : ''}
    `, { label: 'OTATAM Pro' });
    m.el.querySelectorAll('[data-int]').forEach(b => b.onclick = () => {
      interval = b.dataset.int;
      m.el.querySelectorAll('[data-int]').forEach(x => x.setAttribute('aria-pressed', String(x === b)));
      m.el.querySelector('[data-note]').textContent = interval === 'year' ? t('{price} per month, billed yearly. Cancel anytime.', { price: OT.money(p.year / 12, 'EUR', 2) }) : t('Billed monthly. Cancel anytime.');
    });
    m.el.querySelector('[data-go]').onclick = () => { m.close(); OT.startCheckout(interval); };
  };

  A.confirm = (title, body, okLabel = t('Delete'), danger = true) => new Promise(resolve => {
    let ok = false;
    const m = OT.modal(`<h2>${esc(title)}</h2><p class="muted" style="margin:0">${esc(body)}</p><div class="actions"><button class="btn ${danger ? 'btn-danger' : 'btn-ink'}" data-ok>${esc(okLabel)}</button><button class="btn btn-line" data-close>${esc(t('Cancel'))}</button></div>`, { onClose: () => resolve(ok) });
    m.el.querySelector('[data-ok]').onclick = () => { ok = true; m.close(); };
  });

  /* ---------------- Header ---------------- */
  function renderHeader() {
    const slot = $('#userSlot');
    if (!slot) return;
    if (OT.user) {
      const initial = (OT.user.name || OT.user.email || '?').trim()[0].toUpperCase();
      slot.innerHTML = `<a class="user-btn" href="#/account"><span class="av">${esc(initial)}</span><span class="hide-sm">${esc(OT.user.plan === 'pro' ? 'Pro' : t('Account'))}</span></a>`;
    } else if (A.cfg && A.cfg.accounts === false) {
      slot.innerHTML = '';
    } else {
      slot.innerHTML = `<button class="btn btn-line btn-sm" data-signin>${esc(t('Sign in'))}</button>`;
      slot.querySelector('[data-signin]').onclick = async () => { const u = await OT.authModal({ mode: 'login' }); if (u) afterAuth(); };
    }
  }
  A.renderHeader = renderHeader;

  async function afterAuth(opts = {}) {
    renderHeader();
    const map = await Store.importLocal().catch(() => ({}));
    if (opts.stay) return map;
    const h = location.hash;
    const m = h.match(/^#\/trip\/([^/?]+)/);
    if (m && map[m[1]]) { location.hash = '#/trip/' + map[m[1]]; return; }
    route();
  }
  A.afterAuth = afterAuth;

  /* ---------------- Dashboard ---------------- */
  async function dashboard() {
    const v = view();
    v.innerHTML = `<div class="page">${A.loading()}</div>`;
    const cfg = await OT.config();
    let trips = [];
    try { trips = await Store.list(); } catch (e) { OT.toast(e.message, { bad: true }); }
    trips.forEach(x => { if (A.photoBad(x.cover)) x.cover = null; });
    const today = OT.today();
    const upcoming = trips.filter(x => x.startDate && x.startDate >= today).sort((a, b) => a.startDate.localeCompare(b.startDate))[0];
    const daysTo = upcoming ? Math.round((new Date(upcoming.startDate + 'T12:00:00') - new Date(today + 'T12:00:00')) / 86400000) : null;
    const u = OT.usage;
    const rest = trips.filter(x => !upcoming || x.id !== upcoming.id);
    const meter = OT.user && u && u.limits ? `<div class="meter"><span class="small muted">${esc(t('Trip plans this month'))}: <b>${u.plan} / ${u.limits.plan}</b></span><div class="meter-bar ${u.plan >= u.limits.plan ? 'full' : ''}"><i style="width:${Math.min(100, (u.plan / u.limits.plan) * 100)}%"></i></div></div>` : '';
    v.innerHTML = `<div class="page">
      <div class="dash-head"><h1>${esc(OT.user ? (OT.user.name ? t('Hi {name}, where next?', { name: OT.user.name.split(' ')[0] }) : t('Your trips')) : t('Your trips'))}</h1><span class="spacer"></span>${meter}<a class="btn btn-go" href="#/new">${I('plus')}${esc(t('Plan a new trip'))}</a></div>
      ${OT.user && OT.user.trialAvailable && !OT.isPro() ? `<div class="banner banner-pro"><p>${I('star')} ${esc(t('Your account includes Pro on one trip, free: up to 14 days, no limit on AI changes, Today mode and exports. Your next plan uses it, or open a saved trip and turn it on there.'))}</p><a class="btn btn-ink btn-sm" href="#/new">${esc(t('Plan a trip'))}</a></div>` : ''}
      ${!OT.user && trips.length && cfg.accounts ? `<div class="banner"><p>${esc(t('These trips are saved in this browser only. Create a free account to keep them safe and open them on your phone.'))}</p><button class="btn btn-ink btn-sm" data-signup>${esc(t('Create free account'))}</button></div>` : ''}
      ${upcoming ? `<a class="upcoming" href="#/trip/${esc(upcoming.id)}">${OT.photo(upcoming.cover, 'neighbourhood', { cls: 'cover', sizes: '640px', icon: 'route', attrs: upcoming.cover ? '' : `data-dest-photo="${esc(upcoming.destination || '')}"` })}<div class="body"><span class="count">${daysTo === 0 ? esc(t('Today')) : esc(t('In {n}', { n: OT.pl(daysTo, 'day') }))}</span><h2>${esc(upcoming.title)}</h2><p>${esc(OT.date(upcoming.startDate, { weekday: 'long', day: 'numeric', month: 'long' }))} · ${esc(OT.pl(upcoming.days, 'day'))}</p></div></a>` : ''}
      ${trips.length ? `<div class="trip-grid${rest.length ? '' : ' only-new'}">
        <a class="new-card" href="#/new"><span class="plus">${I('plus')}</span>${esc(t('Plan a new trip'))}</a>
        ${rest.map(x => `<a class="trip-card" href="#/trip/${esc(x.id)}">
          ${OT.photo(x.cover, 'sight', { cls: 'cover', sizes: '400px', icon: 'route', attrs: x.cover ? '' : `data-dest-photo="${esc(x.destination || '')}"` })}
          <div class="body"><h3>${esc(x.title)}</h3><div class="meta">${esc([x.destination, x.startDate ? OT.date(x.startDate, { day: 'numeric', month: 'short', year: 'numeric' }) : '', OT.pl(x.days || 0, 'day')].filter(Boolean).join(' · '))}</div></div>
          <button class="icon-btn del" data-del="${esc(x.id)}" aria-label="${esc(t('Delete trip'))}">${I('trash')}</button></a>`).join('')}
      </div>` : emptyState()}
    </div>`;
    $$('[data-dest-photo]', v).forEach(async box => {
      const ph = await A.placePhoto({ name: box.dataset.destPhoto });
      if (!ph) return;
      const im = new Image(); im.alt = ''; im.referrerPolicy = 'no-referrer'; im.decoding = 'async';
      im.onload = () => im.classList.add('ok'); im.src = ph.src; box.appendChild(im);
    });
    const su = $('[data-signup]', v); if (su) su.onclick = async () => { if (await OT.authModal({ mode: 'signup' })) afterAuth(); };
    // Covers chosen before the current photo rules are checked once; an unsafe one is removed and the list redrawn.
    const shown = trips.map(x => x.cover).filter(Boolean);
    if (shown.length) A.checkPhotos(shown).then(ok => {
      const bad = shown.filter(u => ok[u] === false);
      if (!bad.length) return;
      const m = Store.local(); let ch = false;
      Object.values(m).forEach(tr => {
        if (tr.destination && bad.includes(tr.destination.image)) { delete tr.destination.image; ch = true; }
        (tr.days || []).forEach(d => (d.stops || []).forEach(s => { if (bad.includes(s.image)) { Object.assign(s, { image: null, imageSource: null, imagePage: null, imageBy: null }); ch = true; } }));
      });
      if (ch) { try { Store.writeLocal(m); } catch {} }
      if (v.isConnected && (location.hash.slice(1) || '/').split('?')[0] === '/') dashboard();
    });
    $$('[data-del]', v).forEach(b => b.onclick = async e => {
      e.preventDefault(); e.stopPropagation();
      if (!(await A.confirm(t('Delete this trip?'), t('This removes the trip and its notes, budget and checklist. It can’t be undone.')))) return;
      try { await Store.remove(b.dataset.del); dashboard(); } catch (ex) { OT.toast(ex.message, { bad: true }); }
    });
    bindQuickStart(v);
  }

  const POPULAR = ['Lisbon', 'Rome', 'Barcelona', 'Paris', 'Istanbul', 'Vienna', 'Athens', 'Prague'];
  const DESTS = () => POPULAR.map(n => OT.findDest && OT.findDest(n)).filter(Boolean);
  // Destination photo tiles (falls back to plain chips if the photo list is missing).
  A.destTiles = attr => {
    const ds = DESTS();
    if (!ds.length) return `<div class="chips">${POPULAR.map(c => `<button class="chip" ${attr}="${esc(c)}">${esc(t(c))}</button>`).join('')}</div>`;
    return `<div class="dest-tiles">${ds.map(d => `<button type="button" class="dest-tile" ${attr}="${esc(d.name)}"><img src="${esc(d.src(500))}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer"><span><b>${esc(t(d.name))}</b><small>${esc(t(d.country))}</small></span></button>`).join('')}</div>`;
  };
  A.placeOf = d => ({ name: t(d.name), country: t(d.country), countryCode: d.cc, lat: d.lat, lon: d.lon, timezone: 'auto' });
  // A photo of the destination: our curated set first, otherwise the Wikipedia article's lead image (Commons only).
  const photoCache = {};
  A.placePhoto = async place => {
    if (!place || !place.name) return null;
    const d = OT.findDest && OT.findDest(place.name);
    if (d) return { src: d.src(960), page: d.credit.page, by: d.credit.author + ', ' + d.credit.license };
    const key = OT.lang + ':' + place.name + ':' + (place.countryCode || '');
    if (key in photoCache) return photoCache[key];
    photoCache[key] = null;
    // The most beautiful rated photo of the city on Wikimedia Commons (views, skylines, featured pictures).
    try {
      const q = new URLSearchParams({ type: 'destphoto', name: place.searchName || place.name, country: place.countryEn || place.country || '' });
      if (place.lat != null) { q.set('lat', place.lat); q.set('lon', place.lon); }
      const r = await OT.api('/api/search?' + q, { timeout: 15000 });
      if (r.photo && r.photo.image) return (photoCache[key] = { src: r.photo.image, page: r.photo.imagePage, by: r.photo.imageBy || 'Wikimedia Commons' });
    } catch {}
    for (const lang of [...new Set([OT.lang, 'en'])]) {
      try {
        const r = await fetch(`https://${lang}.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(place.name.replace(/ /g, '_'))}`);
        if (!r.ok) continue;
        const j = await r.json();
        const img = j.originalimage || j.thumbnail;
        const c = j.coordinates;
        if (!img || !/\/wikipedia\/commons\//.test(img.source)) continue;
        if (/colaj|collage|montage|montaje|kolaz|coat_of_arms|flag_of|map/i.test(img.source)) continue; // a collage or a symbol is not a cover photo
        if (c && place.lat != null && Math.hypot(c.lat - place.lat, c.lon - place.lon) > 1.5) continue; // a different place with the same name
        const m = img.source.match(/\/commons\/(?:thumb\/)?[0-9a-f]\/[0-9a-f]{2}\/([^/]+)/);
        const th = j.thumbnail;
        const src = j.originalimage && j.originalimage.width > 960 && th && /\/\d+px-/.test(th.source) ? th.source.replace(/\/\d+px-/, '/960px-') : img.source;
        if ((await A.checkPhotos([src]))[src] !== true) continue; // same safety check as every other photo
        photoCache[key] = { src, page: m ? 'https://commons.wikimedia.org/wiki/File:' + m[1] : (j.content_urls && j.content_urls.desktop.page), by: 'Wikimedia Commons' };
        return photoCache[key];
      } catch {}
    }
    return null;
  };
  function emptyState() {
    return `<div class="empty-state"><h2 class="h2">${esc(t('Plan your first trip'))}</h2><p class="lead">${esc(t('Tell OTATAM where you’re going. You’ll get a day-by-day route of real, verified places on a map — editable, shareable and ready to navigate.'))}</p>
      ${A.destTiles('data-quick')}
      <a class="btn btn-go btn-lg" href="#/new">${esc(t('Start planning'))}</a></div>`;
  }
  function bindQuickStart(v) {
    $$('[data-quick]', v).forEach(b => b.onclick = () => {
      const d = OT.findDest && OT.findDest(b.dataset.quick);
      location.hash = d ? OT.planHref(d).slice(OT.planHref(d).indexOf('#')) : '#/new?dest=' + encodeURIComponent(b.dataset.quick);
    });
  }

  /* ---------------- Wizard ---------------- */
  const INTERESTS = [['culture', 'Culture', 'museum'], ['history', 'History', 'sight'], ['food', 'Food', 'food'], ['nature', 'Nature', 'nature'], ['architecture', 'Architecture', 'neighbourhood'], ['art', 'Art', 'experience'], ['photo', 'Photo spots', 'viewpoint'], ['nightlife', 'Nightlife', 'nightlife'], ['shopping', 'Shopping', 'shopping'], ['beaches', 'Beaches', 'beach'], ['hidden', 'Hidden gems', 'star'], ['family', 'Kid-friendly', 'users'], ['romance', 'Romantic', 'cafe'], ['wellness', 'Wellness', 'park'], ['adventure', 'Adventure', 'route']];
  // Small drawings for "Who's coming?": people as head-and-shoulders, animated by CSS on hover and when picked.
  const bust = (x, sc = 1, cls = '', delay = 0) => {
    const base = 40, r = 5.2 * sc, w = 9 * sc, hy = base - 19 * sc;
    return `<g class="fig ${cls}"${delay ? ` style="animation-delay:${delay}s"` : ''}><circle cx="${x}" cy="${hy.toFixed(1)}" r="${r.toFixed(1)}"/><path d="M${(x - w).toFixed(1)} ${base}v-${(2 * sc).toFixed(1)}a${w.toFixed(1)} ${(8 * sc).toFixed(1)} 0 0 1 ${(2 * w).toFixed(1)} 0v${(2 * sc).toFixed(1)}"/></g>`;
  };
  const ART = inner => `<svg viewBox="0 0 72 44" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">${inner}</svg>`;
  const PARTY_ART = {
    solo: ART(`<path class="trail" d="M8 43H64"/>${bust(30)}<g class="pin"><path d="M52 21c-4-4.4-6-7.5-6-10.1a6 6 0 0 1 12 0c0 2.6-2 5.7-6 10.1z" fill="#dff98f"/><circle cx="52" cy="10.9" r="2"/></g>`),
    couple: ART(`${bust(26, 1, 'l')}${bust(46, 1, 'r')}<path class="heart" d="M36 14l-4.6-4.4a2.9 2.9 0 1 1 4.6-3.5a2.9 2.9 0 1 1 4.6 3.5z" fill="#dff98f"/>`),
    friends: ART(`<circle class="spark" cx="23" cy="9" r="1.8" fill="#dff98f" stroke="none"/><circle class="spark" cx="36" cy="4" r="1.8" fill="#dff98f" stroke="none" style="animation-delay:.2s"/><circle class="spark" cx="49" cy="9" r="1.8" fill="#dff98f" stroke="none" style="animation-delay:.4s"/>${bust(15, .82, '', 0)}${bust(36, 1, '', .15)}${bust(57, .82, '', .3)}`),
    family: ART(`<g class="balloon"><path d="M63 31L65 15"/><ellipse cx="65" cy="9.5" rx="4.6" ry="5.6" fill="#dff98f"/></g>${bust(17)}${bust(37, .95)}${bust(57, .66, 'kid')}`)
  };
  const AVATAR = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><circle cx="12" cy="8.6" r="3.8"/><path d="M5 20v-1a7 6 0 0 1 14 0v1"/></svg>`;
  const flightArt = still => `<svg viewBox="0 0 300 62"><path id="fa-arc" class="fa-line" d="M14 54Q150-6 286 54"/><circle class="fa-ring" cx="286" cy="54" r="6"/><circle class="fa-dot" cx="14" cy="54" r="5"/><circle class="fa-dot to" cx="286" cy="54" r="5"/>
    <g${still ? ' transform="translate(150 24)"' : ''}><path class="fa-plane" d="M10 0L-2 -2.4L-5 -9L-8 -9L-6.2 -2.2L-10 -2.2L-11.8 -5L-13.6 -5L-12.4 0L-13.6 5L-11.8 5L-10 2.2L-6.2 2.2L-8 9L-5 9L-2 2.4Z"/>${still ? '' : '<animateMotion dur="3.2s" repeatCount="indefinite" rotate="auto" calcMode="spline" keyPoints="0;1" keyTimes="0;1" keySplines=".45 0 .4 1"><mpath href="#fa-arc"/></animateMotion>'}</g></svg>
    <div class="fa-labels"><span data-from></span><span data-to></span></div>`;
  // "What's your kind of trip?": a postcard of the destination that fills in as interests are picked.
  // Every interest owns one group (.el-<key>); CSS fades it in when the wrapper has .on-<key>.
  // Nightlife turns the sky to night, Romantic to sunset, Beaches to bright sun; the walker's speed follows the pace.
  function tripScene() {
    const wins = (xs, y0, y1, step = 10) => xs.map(x => { let r = ''; for (let y = y0; y <= y1; y += step) r += `<rect x="${x}" y="${y}" width="4" height="5" rx=".8"/>`; return r; }).join('');
    const col = [0, 1, 2, 3, 4, 5].map(i => `<rect x="${184 + i * 14}" y="138" width="8" height="26"/>`).join('');
    const awn = [0, 1, 2, 3, 4, 5].map(i => `<path d="M${407 + i * 10} 124h10v12a5 5 0 0 1-10 0z" fill="${i % 2 ? '#fff' : '#cf6995'}"/>`).join('');
    const bulbs = [0, 1, 2, 3, 4, 5, 6, 7].map(i => { const x = 62 + i * 18, y = 112 + Math.sin(Math.PI * (i + .5) / 8) * 12; return `<circle class="bulb" cx="${x}" cy="${y.toFixed(1)}" r="2.6" style="animation-delay:${(i % 3) * .4}s"/>`; }).join('');
    const stars = [[40, 30], [96, 18], [150, 44], [205, 22], [262, 40], [318, 16], [380, 34], [430, 20], [478, 52], [590, 24], [20, 70], [120, 74], [500, 82]].map(([x, y], i) => `<circle cx="${x}" cy="${y}" r="${i % 3 ? 1.3 : 1.9}" style="animation-delay:${(i * .37) % 2}s"/>`).join('');
    return `<svg class="scene-svg" viewBox="0 0 600 210" preserveAspectRatio="xMidYMax slice" aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id="skDay" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#cdeadf"/><stop offset="1" stop-color="#f4f8f1"/></linearGradient>
        <linearGradient id="skSun" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#b6e0f2"/><stop offset="1" stop-color="#f2fafb"/></linearGradient>
        <linearGradient id="skSet" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#e8a0a6"/><stop offset=".55" stop-color="#f6c79d"/><stop offset="1" stop-color="#fcefdc"/></linearGradient>
        <linearGradient id="skNight" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#172a45"/><stop offset=".6" stop-color="#34507a"/><stop offset="1" stop-color="#7286a6"/></linearGradient>
        <radialGradient id="sunGlow"><stop offset="0" stop-color="#ffe49a" stop-opacity=".9"/><stop offset="1" stop-color="#ffe49a" stop-opacity="0"/></radialGradient>
        <clipPath id="seaClip"><path d="M380 192Q470 182 600 184V210H380Z"/></clipPath>
      </defs>
      <rect class="sky sky-day" width="600" height="210" fill="url(#skDay)"/>
      <rect class="sky sky-sun" width="600" height="210" fill="url(#skSun)"/>
      <rect class="sky sky-set" width="600" height="210" fill="url(#skSet)"/>
      <rect class="sky sky-night" width="600" height="210" fill="url(#skNight)"/>
      <g class="stars" fill="#fff">${stars}</g>
      <g class="sun"><circle cx="510" cy="48" r="40" fill="url(#sunGlow)"/><circle cx="510" cy="48" r="17" fill="#ffd56b"/></g>
      <path class="moon" d="M516 30a18 18 0 1 0 11 31a15 15 0 1 1-11-31z" fill="#f7efcc"/>
      <g class="clouds" fill="#fff"><g class="cloud c1"><path d="M70 56h46a11 11 0 0 0 0-22a16 16 0 0 0-30-4a12 12 0 0 0-16 26z"/></g><g class="cloud c2"><path d="M360 40h36a9 9 0 0 0 0-18a13 13 0 0 0-24-3a10 10 0 0 0-12 21z"/></g></g>

      <g class="el el-adventure"><g class="bob"><path d="M232 22c-15 0-24 11-24 23c0 13 14 22 20 30h8c6-8 20-17 20-30c0-12-9-23-24-23z" fill="#e3875a"/><path d="M232 22c-6 0-9 11-9 23c0 13 5 22 5 30h8c0-8 5-17 5-30c0-12-3-23-9-23z" fill="#ffd56b"/><path d="M228 75l1 7M236 75l-1 7" stroke="#7a5a3a" stroke-width="1.2"/><rect x="227" y="82" width="10" height="7" rx="1.5" fill="#8a6a4a"/></g></g>
      <g class="el el-hidden"><g class="gem"><path d="M322 30h16l6 7-14 16-14-16z" fill="#3eaebd"/><path d="M322 30l8 23 8-23M316 37h28" stroke="#fff" stroke-width="1" fill="none" opacity=".8"/></g><path class="tw" d="M352 24l1.5 4 4 1.5-4 1.5-1.5 4-1.5-4-4-1.5 4-1.5z" fill="#ffd56b"/><path class="tw" style="animation-delay:.7s" d="M310 50l1 3 3 1-3 1-1 3-1-3-3-1 3-1z" fill="#ffd56b"/></g>
      <g class="el el-romance"><path class="hrt" d="M156 96l-6-6a4 4 0 1 1 6-5a4 4 0 1 1 6 5z" fill="#cf6995"/><path class="hrt" style="animation-delay:1s" d="M174 104l-4.5-4.5a3 3 0 1 1 4.5-3.8a3 3 0 1 1 4.5 3.8z" fill="#e88aa8"/><path class="hrt" style="animation-delay:2s" d="M140 108l-4-4a2.8 2.8 0 1 1 4-3.4a2.8 2.8 0 1 1 4 3.4z" fill="#f2b6cf"/></g>
      <g class="el el-family"><path d="M470 62Q446 122 448 190" stroke="#8aa298" stroke-width="1" fill="none"/><g class="kite"><path d="M470 30L482 46L470 64L458 46Z" fill="#cf6995"/><path d="M470 30V64M458 46H482" stroke="#fff" stroke-width="1"/><path class="tail" d="M470 64q-6 6 0 12t0 12" stroke="#cf6995" fill="none" stroke-width="1.6"/></g></g>

      <g class="el el-nature"><path class="mtn-a" d="M0 172L58 118L104 150L168 92L232 150L296 108L352 148L428 86L498 140L556 104L600 128V172Z"/><path d="M154 105L168 92L182 105L175 102L168 107L161 102ZM413 100L428 86L443 100L436 97L428 102L420 97Z" fill="#fff" opacity=".9"/><path class="mtn-b" d="M0 172L74 142L146 160L226 132L318 164L398 136L476 160L556 140L600 154V172Z"/><path class="pine" d="M478 172L488 136L498 172ZM494 172L506 126L518 172ZM512 172L520 146L528 172ZM28 172L38 140L48 172ZM44 172L54 130L64 172Z"/></g>
      <g class="el el-culture"><g class="bld"><path d="M176 132L220 110L264 132Z"/><rect x="178" y="132" width="84" height="6"/>${col}<rect x="176" y="164" width="88" height="8"/></g><circle cx="220" cy="124" r="3.2" fill="#dfa23a"/></g>
      <g class="el el-history"><g class="bld"><rect x="274" y="104" width="34" height="68"/><rect x="274" y="97" width="8" height="7"/><rect x="287" y="97" width="8" height="7"/><rect x="300" y="97" width="8" height="7"/></g><path d="M286 172v-13a5 5 0 0 1 10 0v13" fill="#8a6a4a"/><g class="win">${wins([288], 116, 116)}</g><path d="M291 97V70" stroke="#235f4b" stroke-width="1.6"/><path class="flag" d="M291 70h20l-5 6 5 6h-20z" fill="#de6f6f"/></g>
      <g class="el el-architecture"><g class="bld"><rect x="318" y="112" width="22" height="60"/><rect x="342" y="80" width="26" height="92"/><rect x="370" y="122" width="28" height="50"/></g><path d="M355 80V60" stroke="#235f4b" stroke-width="1.6"/><g class="win">${wins([323, 331], 118, 158)}${wins([347, 353, 359], 86, 160)}${wins([375, 383, 391], 128, 158)}</g></g>
      <g class="el el-shopping"><rect class="shop" x="410" y="134" width="54" height="38"/><g class="awn">${awn}</g><rect x="416" y="146" width="18" height="14" rx="1.5" fill="#dceff3" class="win2"/><rect x="440" y="148" width="16" height="24" rx="1.5" fill="#8a6a4a"/></g>
      <g class="el el-nightlife"><path d="M58 108Q124 132 196 108" stroke="#7a8aa0" stroke-width="1" fill="none"/>${bulbs}</g>

      <path class="gnd-a" d="M0 170Q150 160 300 168T600 166V210H0Z"/>
      <path class="gnd-b" d="M0 184Q160 176 320 184T600 182V210H0Z"/>

      <g class="el el-food"><path d="M97 186V146" stroke="#7a5a3a" stroke-width="1.8"/><path d="M70 148Q97 120 124 148Z" fill="#e3875a"/><path d="M88 148Q92 129 97 125Q102 129 106 148Z" fill="#fff" opacity=".9"/><rect x="80" y="170" width="34" height="3" rx="1.5" fill="#235f4b"/><path d="M84 173v13M110 173v13" stroke="#235f4b" stroke-width="1.6"/><path d="M87 170v-7h8v7z" fill="#fff" stroke="#235f4b" stroke-width="1.2"/><ellipse cx="105" cy="169" rx="6" ry="1.8" fill="#fff" stroke="#235f4b" stroke-width="1"/><g class="steam" stroke="#9fb3aa" stroke-width="1.3" fill="none" stroke-linecap="round"><path d="M89 160q-3-4 0-8"/><path d="M93 160q3-4 0-8" style="animation-delay:.6s"/></g></g>
      <g class="el el-art"><path d="M146 190L155 142M164 190L155 142M155 190V166" stroke="#8a6a4a" stroke-width="1.8"/><rect x="140" y="142" width="30" height="24" rx="2" fill="#fff" stroke="#235f4b" stroke-width="1.4"/><circle cx="149" cy="151" r="4" fill="#5b84d3"/><circle cx="160" cy="155" r="5" fill="#dfa23a"/><circle cx="151" cy="160" r="3" fill="#cf6995"/><path class="brush" d="M144 162q9-7 22-3" stroke="#3b9a77" stroke-width="2.4" fill="none" stroke-linecap="round"/></g>
      <g class="el el-wellness"><ellipse cx="250" cy="192" rx="26" ry="5.5" fill="#bfe3ea"/><ellipse class="ripple" cx="250" cy="192" rx="12" ry="2.6" stroke="#7fc4d3" fill="none"/><ellipse class="ripple" style="animation-delay:1.2s" cx="250" cy="192" rx="12" ry="2.6" stroke="#7fc4d3" fill="none"/><path d="M250 190c-7-1-12-6-12-12c7 0 11 5 12 12zM250 190c7-1 12-6 12-12c-7 0-11 5-12 12z" fill="#f6c9db"/><path d="M250 190c-4-4-4-11 0-16c4 5 4 12 0 16z" fill="#ec9fbe"/></g>
      <g class="el el-photo"><path d="M392 172L382 192M392 172V192M392 172L402 192" stroke="#235f4b" stroke-width="1.5"/><rect x="380" y="158" width="24" height="15" rx="3" fill="#235f4b"/><rect x="386" y="155" width="8" height="4" rx="1" fill="#235f4b"/><circle cx="392" cy="165.5" r="4.2" fill="#dff98f"/><circle cx="392" cy="165.5" r="2" fill="#235f4b"/><path class="spark" d="M410 150l2 5 5 2-5 2-2 5-2-5-5-2 5-2z" fill="#ffd56b"/></g>
      <g class="el el-beaches"><path d="M380 192Q470 182 600 184V210H380Z" fill="#9fd3e6"/><g clip-path="url(#seaClip)"><path class="wave" d="M360 197q10-4 20 0t20 0t20 0t20 0t20 0t20 0t20 0t20 0t20 0t20 0t20 0t20 0t20 0" stroke="#fff" fill="none" stroke-width="1.8" opacity=".8"/></g><path d="M520 192V162" stroke="#7a5a3a" stroke-width="1.8"/><path d="M497 164Q520 140 543 164Z" fill="#5b84d3"/><path d="M512 164Q516 147 520 144Q524 147 528 164Z" fill="#fff"/></g>

      <g class="walker"><g class="walk-x"><g transform="translate(0 201)"><g class="walk-bob"><circle cx="0" cy="-23" r="3.6" fill="#235f4b"/><path d="M0-19v10" stroke="#235f4b" stroke-width="2.4" stroke-linecap="round"/><rect x="-5.5" y="-18" width="4" height="7" rx="1.5" fill="#dff98f" stroke="#235f4b" stroke-width="1"/><path class="leg" d="M0-9l-3 9" stroke="#235f4b" stroke-width="2.2" stroke-linecap="round"/><path class="leg l2" d="M0-9l3 9" stroke="#235f4b" stroke-width="2.2" stroke-linecap="round"/></g></g></g></g>
      <rect class="flash-all" width="600" height="210" fill="#fff"/>
    </svg>`;
  }
  // While a plan is being made: "Did you know?" stories about what Pro adds, each with a small animated drawing
  // and one clear action that fits who is watching (guest, first-trip Pro, free, Pro, no accounts).
  const svgText = (x, y, s, o = {}) => `<text x="${x}" y="${y}" font-size="${o.size || 7.5}" font-weight="${o.weight || 600}" fill="${o.fill || '#173f33'}"${o.anchor ? ` text-anchor="${o.anchor}"` : ''}>${esc(s)}</text>`;
  const bubble = (x, y, s, me, delay) => { const w = Math.min(118, 16 + s.length * 4.1); const bx = me ? 152 - w : x; return `<g class="dyk-bub" style="animation-delay:${delay}s"><rect x="${bx}" y="${y}" width="${w}" height="20" rx="10" fill="${me ? '#dff98f' : '#fff'}"/>${svgText(bx + 9, y + 13, s)}</g>`; };
  const TIPS = [
    { k: 'today', title: 'Your trip, one tap at a time', text: 'On the day, Today mode shows your next stop, how to walk there, the weather and what’s left — no scrolling through the plan.',
      art: () => `<rect x="46" y="4" width="68" height="112" rx="13" fill="#1f4d3f" stroke="#dff98f" stroke-width="2"/><rect x="52" y="14" width="56" height="60" rx="7" fill="#2c6b56"/><path d="M58 66C68 50 78 62 86 44S100 30 101 24" stroke="#fff" stroke-width="2" stroke-dasharray="3 4" fill="none" opacity=".75"/><path d="M101 27c-4-4-5-6-5-8a5 5 0 0 1 10 0c0 2-1 4-5 8z" fill="#ffd56b"/><circle r="4.2" fill="#dff98f" class="dyk-move"><animateMotion dur="3.2s" repeatCount="indefinite" path="M58 66C68 50 78 62 86 44S100 30 101 24"/></circle><g class="dyk-up"><rect x="52" y="80" width="56" height="28" rx="6" fill="#fff"/>${svgText(57, 90, t('Next stop'), { size: 6.5, fill: '#74867f' })}<rect x="57" y="95" width="28" height="4" rx="2" fill="#235f4b"/><rect x="88" y="91" width="15" height="11" rx="5.5" fill="#dff98f"/>${svgText(95.5, 98.8, '8′', { size: 6.5, anchor: 'middle', weight: 700 })}</g>` },
    { k: 'optimise', title: 'Walk less, see more', text: 'Route optimisation puts a day’s stops in walking order, so you stop zig-zagging across town.',
      art: () => `<path class="dyk-zig" d="M28 96L132 28L36 30L128 98" stroke="#e88a8a" stroke-width="2.4" stroke-dasharray="4 4" fill="none" stroke-linejoin="round"/><path class="dyk-draw" d="M28 96L36 30L132 28L128 98" stroke="#dff98f" stroke-width="3" fill="none" stroke-linejoin="round" stroke-linecap="round" pathLength="100"/>${[[28, 96], [36, 30], [132, 28], [128, 98]].map(([x, y], i) => `<circle cx="${x}" cy="${y}" r="8" fill="#fff"/>${svgText(x, y + 3, String(i + 1), { size: 8.5, anchor: 'middle', weight: 800 })}`).join('')}<g class="dyk-pill"><rect x="52" y="54" width="56" height="18" rx="9" fill="#dff98f"/>${svgText(80, 66, '✓ ' + t('less walking'), { size: 7.5, anchor: 'middle', weight: 700 })}</g>` },
    { k: 'ai', title: 'Change anything, as often as you like', text: 'Free plans include 3 AI changes per trip. With Pro there’s no per-trip limit — just ask in your own words.',
      art: () => `${bubble(8, 8, t('Make day 2 rain-proof'), true, 0)}<g class="dyk-bub" style="animation-delay:.9s"><rect x="8" y="34" width="40" height="20" rx="10" fill="#fff"/><circle class="dyk-dot" cx="20" cy="44" r="2.2" fill="#9fb3aa"/><circle class="dyk-dot" cx="28" cy="44" r="2.2" fill="#9fb3aa" style="animation-delay:.15s"/><circle class="dyk-dot" cx="36" cy="44" r="2.2" fill="#9fb3aa" style="animation-delay:.3s"/></g>${bubble(8, 60, t('Done: museums and cafés ✓'), false, 1.8)}${bubble(8, 88, t('Swap a museum for a market'), true, 2.7)}` },
    { k: 'days', title: 'Two weeks, planned day by day', text: 'Free trips go up to 4 days. Pro plans up to 14 — a whole holiday, with a route for every day.',
      art: () => `<rect x="14" y="10" width="132" height="100" rx="12" fill="#fff"/><rect x="14" y="10" width="132" height="22" rx="12" fill="#dff98f"/><rect x="14" y="22" width="132" height="10" fill="#dff98f"/>${svgText(80, 25, t('14 days'), { size: 9, anchor: 'middle', weight: 800 })}${Array.from({ length: 14 }, (_, i) => { const x = 22 + (i % 7) * 17.4, y = 42 + Math.floor(i / 7) * 32; return `<rect class="dyk-cell${i < 4 ? ' free' : ''}" style="animation-delay:${(i * .14).toFixed(2)}s" x="${x.toFixed(1)}" y="${y}" width="13" height="26" rx="4"/>`; }).join('')}` },
    { k: 'export', title: 'Take your plan everywhere', text: 'Send it to your calendar, to your maps or GPS app as a .gpx file, or print it as a clean PDF.',
      art: () => `<g class="dyk-card"><rect x="56" y="34" width="48" height="58" rx="7" fill="#fff"/><rect x="63" y="44" width="28" height="4" rx="2" fill="#235f4b"/><rect x="63" y="54" width="34" height="3" rx="1.5" fill="#cfe3d8"/><rect x="63" y="62" width="30" height="3" rx="1.5" fill="#cfe3d8"/><rect x="63" y="70" width="34" height="3" rx="1.5" fill="#cfe3d8"/><rect x="63" y="78" width="22" height="3" rx="1.5" fill="#cfe3d8"/></g>${[[22, 22, 'cal'], [138, 22, 'pin'], [138, 98, 'pdf']].map(([x, y, kind], i) => `<path class="dyk-fly" style="animation-delay:${i * .5}s" d="M80 63L${x} ${y}" stroke="#dff98f" stroke-width="1.6" stroke-dasharray="2 4" fill="none"/><g class="dyk-icon" style="animation-delay:${i * .5 + .4}s"><circle cx="${x}" cy="${y}" r="15" fill="#dff98f"/>${kind === 'cal' ? `<rect x="${x - 7}" y="${y - 6}" width="14" height="13" rx="2" fill="none" stroke="#173f33" stroke-width="1.8"/><path d="M${x - 7} ${y - 2}h14M${x - 3} ${y - 9}v4M${x + 3} ${y - 9}v4" stroke="#173f33" stroke-width="1.8"/>` : kind === 'pin' ? `<path d="M${x} ${y + 8}c-5-5-7-8-7-11a7 7 0 0 1 14 0c0 3-2 6-7 11z" fill="none" stroke="#173f33" stroke-width="1.8"/><circle cx="${x}" cy="${y - 3}" r="2.2" fill="#173f33"/>` : svgText(x, y + 3, 'PDF', { size: 8, anchor: 'middle', weight: 800 })}</g>`).join('')}` },
    { k: 'pass', title: 'Travel once a year? There’s a pass for that', text: 'Coming with Pro: a Trip Pass gives one trip everything in Pro for {pass}, with no subscription.',
      art: () => `<g class="dyk-ticket"><path d="M18 30h124a6 6 0 0 1 6 6v12a8 8 0 0 0 0 16v12a6 6 0 0 1-6 6H18a6 6 0 0 1-6-6V64a8 8 0 0 0 0-16V36a6 6 0 0 1 6-6z" fill="#dff98f"/><path d="M104 34v52" stroke="#173f33" stroke-width="1.4" stroke-dasharray="3 3" opacity=".5"/>${svgText(24, 52, 'TRIP PASS', { size: 11, weight: 800 })}${svgText(24, 68, t('Everything in Pro'), { size: 7.5, fill: '#2c6b56' })}${svgText(124, 64, '€4.99', { size: 10, anchor: 'middle', weight: 800 })}<clipPath id="tkClip"><path d="M18 30h124a6 6 0 0 1 6 6v12a8 8 0 0 0 0 16v12a6 6 0 0 1-6 6H18a6 6 0 0 1-6-6V64a8 8 0 0 0 0-16V36a6 6 0 0 1 6-6z"/></clipPath><g clip-path="url(#tkClip)"><rect class="dyk-shine" x="-40" y="20" width="22" height="80" fill="#fff" opacity=".55" transform="skewX(-20)"/></g></g>` }
  ];
  function mountTips(box, opts) {
    if (!box) return;
    const cfg = A.cfg || {};
    const pass = OT.money((cfg.pricing || {}).tripPass || 4.99, 'EUR', 2);
    const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
    const DUR = 7000;
    let i = 0, timer = 0, paused = false, startedAt = 0, left = DUR, signedUp = false;
    const state = () => {
      if (cfg.accounts === false) return 'plain';
      if (OT.isPro()) return 'pro';
      if (opts.trial || signedUp) return 'trial';
      if (!OT.user) return 'guest';
      return OT.LS.get('otatam_pro_list', false) ? 'listed' : 'free';
    };
    box.innerHTML = `<div class="dyk-head"><span class="dyk-kicker">✦ ${esc(t('Did you know?'))}</span><span class="pro-chip">PRO</span><span class="dyk-count"></span></div>
      <div class="dyk-slide"></div>
      <div class="dyk-foot"><div class="dyk-act"></div><div class="dyk-nav"><button type="button" data-dir="-1" aria-label="${esc(t('Previous'))}">‹</button><button type="button" data-dir="1" aria-label="${esc(t('Next'))}">›</button></div></div>
      <div class="dyk-bars">${TIPS.map(() => '<i></i>').join('')}</div>`;
    const slide = $('.dyk-slide', box), act = $('.dyk-act', box), bars = $$('.dyk-bars i', box), count = $('.dyk-count', box);
    const action = tip => {
      const st = state();
      if (st === 'plain') return '';
      if (st === 'pro') return `<span class="dyk-done">✓ ${esc(t('Included in your Pro'))}</span>`;
      if (st === 'trial') return `<span class="dyk-done">✓ ${esc(t('Free on this trip — your first trip includes Pro'))}</span>`;
      if (st === 'guest') return `<button type="button" class="dyk-cta" data-go="signup">${esc(t('Get Pro free on this trip'))}</button><span class="dyk-note">${esc(t('Free account, no card'))}</span>`;
      if (st === 'listed') return `<span class="dyk-done">✓ ${esc(t('You’re on the list'))}</span>`;
      return cfg.billing ? `<button type="button" class="dyk-cta" data-go="pro">${esc(t('See OTATAM Pro'))}</button>` : `<button type="button" class="dyk-cta" data-go="list">${esc(t('Tell me when Pro opens'))}</button><span class="dyk-note">${esc(t('Early users get a discount'))}</span>`;
    };
    const show = (n, dir = 1) => {
      i = (n + TIPS.length) % TIPS.length;
      const tip = TIPS[i];
      slide.innerHTML = `<div class="dyk-stage${dir < 0 ? ' back' : ''}"><div class="dyk-art art-${tip.k}" aria-hidden="true"><svg viewBox="0 0 160 120">${tip.art()}</svg></div><div class="dyk-text"><h3>${esc(t(tip.title))}</h3><p>${esc(t(tip.text, { pass }))}</p></div></div>`;
      if (reduce) slide.querySelectorAll('animateMotion').forEach(a => a.remove());
      act.innerHTML = action(tip);
      count.textContent = `${i + 1} / ${TIPS.length}`;
      bars.forEach((b, j) => { b.className = j < i ? 'done' : ''; });
      void bars[i].offsetWidth; bars[i].className = 'on';
      box.style.setProperty('--dur', DUR + 'ms');
      left = DUR; startedAt = Date.now();
      clearTimeout(timer); if (!paused) timer = setTimeout(next, left);
    };
    const next = () => { if (!box.isConnected) return; show(i + 1); };
    box.addEventListener('click', async e => {
      const nav = e.target.closest('[data-dir]');
      if (nav) { show(i + Number(nav.dataset.dir), Number(nav.dataset.dir)); return; }
      const go = e.target.closest('[data-go]');
      if (!go) return;
      const tip = TIPS[i];
      if (go.dataset.go === 'signup') {
        pause(true);
        const u = await OT.authModal({ mode: 'signup', reason: t('Create a free account and this trip gets Pro — free.') });
        if (u && !box.isConnected) { A.afterAuth(); return; } // the plan finished while signing up: move it into the account
        if (u) { signedUp = true; await afterAuth({ stay: true }); opts.onSignedUp && opts.onSignedUp(); }
        pause(false); act.innerHTML = action(tip);
      } else if (go.dataset.go === 'list') {
        OT.track('pro_interest', { feature: tip.k, from: 'loader' });
        OT.LS.set('otatam_pro_list', true);
        act.innerHTML = action(tip);
        OT.toast(t('You’re on the list. We’ll let you know when Pro opens, with an early-user discount.'));
      } else if (go.dataset.go === 'pro') A.upgrade('', tip.k);
    });
    const pause = on => {
      if (on === paused) return;
      paused = on; box.classList.toggle('paused', on);
      if (on) { clearTimeout(timer); left = Math.max(400, left - (Date.now() - startedAt)); }
      else { startedAt = Date.now(); timer = setTimeout(next, left); }
    };
    let x0 = null;
    box.addEventListener('touchstart', e => { x0 = e.touches[0].clientX; }, { passive: true });
    box.addEventListener('touchend', e => { if (x0 == null) return; const dx = e.changedTouches[0].clientX - x0; x0 = null; if (Math.abs(dx) > 40) show(i + (dx < 0 ? 1 : -1), dx < 0 ? 1 : -1); }, { passive: true });
    show(0);
    return { stop: () => clearTimeout(timer) };
  }

  const BUDGET_STEPS = [0, 100, 150, 200, 250, 300, 400, 500, 600, 700, 800, 1000, 1200, 1500, 1800, 2000, 2500, 3000, 4000, 5000, 6500, 8000, 10000];
  // Where coins land in the jar, bottom up: three loose columns.
  const COIN_AT = Array.from({ length: 16 }, (_, i) => [[42, 66, 88][i % 3] + ((i * 7) % 5) - 2, 116 - Math.floor(i / 3) * 8 - (i % 3 === 1 ? 3 : 0)]);
  const JAR = `<svg viewBox="0 0 130 134" fill="none">
    <defs><clipPath id="jarIn"><path d="M33 50q-11 9-11 23v38q0 13 13 13h60q13 0 13-13v-38q0-14-11-23z"/></clipPath></defs>
    <ellipse class="jar-glow" cx="65" cy="88" rx="52" ry="40" fill="#dff98f"/>
    <path class="jar-glass" d="M34 34h62q5 0 5 5v9q12 9 12 25v38q0 17-17 17H34q-17 0-17-17V73q0-16 12-25v-9q0-5 5-5z" fill="rgba(255,255,255,.65)"/>
    <g clip-path="url(#jarIn)"><g class="coins"></g></g>
    <text class="jar-inf" x="65" y="96" text-anchor="middle">∞</text>
    <path class="jar-glass-line" d="M34 34h62q5 0 5 5v9q12 9 12 25v38q0 17-17 17H34q-17 0-17-17V73q0-16 12-25v-9q0-5 5-5z" stroke="#235f4b" stroke-width="2.5" stroke-linejoin="round"/>
    <path d="M29 62q-5 6-5 14v26" stroke="#fff" stroke-width="3.2" stroke-linecap="round" opacity=".9"/>
    <rect class="jar-lid" x="27" y="20" width="76" height="14" rx="5" fill="#dff98f" stroke="#235f4b" stroke-width="2.5"/>
    <g class="jar-sparks" fill="#ffd56b"><path d="M108 12l2 5 5 2-5 2-2 5-2-5-5-2 5-2z"/><path d="M20 10l1.4 3.6 3.6 1.4-3.6 1.4L20 20l-1.4-3.6L15 15l3.6-1.4z"/><path d="M118 40l1.2 3 3 1.2-3 1.2-1.2 3-1.2-3-3-1.2 3-1.2z"/></g>
  </svg>`;
  const PARTY = [['solo', 'Solo', 'Just me', 1, 'user'], ['couple', 'Couple', 'Two of us', 2, 'users'], ['friends', 'Friends', 'A small group', 4, 'users'], ['family', 'Family', 'With kids', 4, 'home']];

  async function wizard(params) {
    const cfg = await OT.config();
    const proMax = ((cfg.limits || {}).pro || {}).maxDays || 14;
    let lim, trialOk, userMax, canUnlock, maxDays;
    const setLimits = () => {
      lim = (cfg.limits || {})[OT.user ? (OT.isPro() ? 'pro' : 'free') : 'guest'] || { maxDays: 4 };
      // A free account's first trip includes Pro, so it can be as long as a Pro trip.
      trialOk = !!(OT.user && OT.user.trialAvailable);
      userMax = trialOk ? proMax : (lim.maxDays || 4);
      // Longer trips lead somewhere: guests to a free account (whose first trip includes Pro), signed-in
      // travellers to Pro (its "coming soon" list while payments are off). Without accounts the limit is the limit.
      canUnlock = OT.user ? !OT.isPro() : !!cfg.accounts;
      maxDays = canUnlock ? proMax : Math.min(proMax, userMax);
    };
    setLimits();
    const W = {
      step: 0,
      place: null,
      query: params.get('dest') || '',
      startDate: params.get('start') || OT.addDays(OT.today(), 21),
      days: Math.max(1, Math.min(maxDays, Number(params.get('days')) || 3)),
      party: 'couple', travellers: 2,
      interests: (params.get('interests') || 'culture,food').split(',').filter(Boolean),
      pace: 'balanced', style: 'value', budget: '', notes: '', departure: ''
    };
    if (params.get('lat') && params.get('lon') && W.query) W.place = { name: W.query, country: params.get('country') || '', countryCode: params.get('cc') || '', lat: Number(params.get('lat')), lon: Number(params.get('lon')), timezone: params.get('tz') || 'auto', ...(params.get('admin') ? { admin: params.get('admin') } : {}) };
    // From the home page search the place and length are already chosen: start at the dates (Back still works).
    if (W.place && params.get('days')) W.step = 1;
    OT.track('planner_start', { dest: W.query || null });

    const steps = ['where', 'when', 'who', 'vibe'];
    const render = () => {
      const s = steps[W.step];
      const v = view();
      v.innerHTML = `<div class="wiz"><div class="wiz-progress" aria-hidden="true">${steps.map((_, i) => `<i class="${i <= W.step ? 'on' : ''}"></i>`).join('')}</div><div class="stack" style="gap:22px" data-body></div>
        <div class="wiz-nav">${W.step > 0 ? `<button class="btn btn-line btn-lg" data-back aria-label="${esc(t('Back'))}">${I('left')}<span class="lbl">${esc(t('Back'))}</span></button>` : ''}<span class="spacer"></span>
        ${W.step < steps.length - 1 ? `${W.step >= 1 ? `<button class="btn btn-quiet" data-gonow>${esc(t('Skip and plan now'))}</button>` : ''}<button class="btn btn-ink btn-lg" data-next>${esc(t('Continue'))}</button>` : `<button class="btn btn-go btn-lg" data-gen>${I('spark')}${esc(t('Plan my trip'))}</button>`}</div></div>`;
      const body = $('[data-body]', v);
      if (s === 'where') stepWhere(body);
      if (s === 'when') stepWhen(body);
      if (s === 'who') stepWho(body);
      if (s === 'vibe') stepVibe(body);
      const back = $('[data-back]', v); if (back) back.onclick = () => { W.step--; render(); };
      const next = $('[data-next]', v); if (next) next.onclick = () => go(1);
      const gonow = $('[data-gonow]', v); if (gonow) gonow.onclick = () => generate();
      const gen = $('[data-gen]', v); if (gen) gen.onclick = () => generate();
    };
    const go = async d => {
      if (steps[W.step] === 'where' && !W.place) {
        const q = W.query.trim();
        if (q.length < 2) { const e = $('.err', view()); if (e) { e.hidden = false; e.textContent = t('Type a city or place to continue.'); } return; }
        try { const r = await OT.api('/api/search?type=city&lang=' + OT.lang + '&q=' + encodeURIComponent(q)); if (r.results[0]) W.place = r.results[0]; } catch {}
        if (!W.place) { const e = $('.err', view()); if (e) { e.hidden = false; e.textContent = t('We couldn’t find that place. Try a city name.'); } return; }
      }
      W.step += d; render(); scrollTo(0, 0);
    };

    function stepWhere(body) {
      body.innerHTML = `<h1>${esc(t('Where are you going?'))}</h1><p class="sub">${esc(t('A city, an island, a region — wherever you’re dreaming of.'))}</p>
        <div class="big-input">${I('search')}<input class="input" id="wDest" autocomplete="off" placeholder="${esc(t('e.g. Lisbon'))}" value="${esc(W.place ? W.place.name : W.query)}" aria-label="${esc(t('Destination'))}"><div class="suggest" hidden role="listbox"></div></div>
        <p class="err" hidden></p>
        ${W.place ? `<div class="picked">${I('check')}${esc(W.place.name)}${/^PCL/.test(W.place.featureCode || '') ? (W.place.startCity ? ' · ' + esc(t('the trip starts in {c}', { c: W.place.startCity })) : '') : [W.place.admin, W.place.country].filter(Boolean).map(x => ', ' + esc(x)).join('')}</div><figure class="picked-photo" hidden></figure>` : ''}
        <div><p class="small muted" style="margin:0 0 10px">${esc(t('Or start with one of these:'))}</p>${A.destTiles('data-pop')}</div>`;
      if (W.place) A.placePhoto(W.place).then(ph => {
        const f = $('.picked-photo', body);
        if (!ph || !f || !W.place) return;
        f.innerHTML = `<img src="${esc(ph.src)}" alt="" referrerpolicy="no-referrer"><figcaption><a href="${esc(ph.page)}" target="_blank" rel="noopener">${esc(t('Photo'))}: ${esc(ph.by)}</a></figcaption>`;
        const im = $('img', f); im.onload = () => { f.hidden = false; }; im.onerror = () => f.remove();
      });
      const inp = $('#wDest', body), box = $('.suggest', body);
      let act = -1, results = [];
      const pick = r => { W.place = r; W.query = r.name; box.hidden = true; render(); };
      const search = OT.debounce(async q => {
        if (q.length < 2) { box.hidden = true; return; }
        try {
          const r = await OT.api('/api/search?type=city&lang=' + OT.lang + '&q=' + encodeURIComponent(q));
          results = r.results; act = -1;
          // A country says so, and where the trip starts; a town says its region and country.
          const sub = x => /^PCL/.test(x.featureCode || '') ? (x.startCity ? t('Country · the trip starts in {c}', { c: x.startCity }) : t('Country')) : [x.admin, x.country].filter(Boolean).join(', ');
          box.innerHTML = results.map((x, i) => `<button type="button" role="option" data-i="${i}">${I(/^PCL/.test(x.featureCode || '') ? 'globe' : 'pin')}<span><b>${esc(x.name)}</b><br><small>${esc(sub(x))}</small></span></button>`).join('');
          box.hidden = !results.length;
          $$('button', box).forEach(b => b.onclick = () => pick(results[+b.dataset.i]));
        } catch { box.hidden = true; }
      }, 220);
      inp.oninput = () => { W.query = inp.value; W.place = null; const pk = $('.picked', body); if (pk) pk.remove(); search(inp.value.trim()); };
      inp.onkeydown = e => {
        const items = $$('button', box);
        if (e.key === 'ArrowDown' && items.length) { e.preventDefault(); act = Math.min(items.length - 1, act + 1); items.forEach((b, i) => b.classList.toggle('act', i === act)); }
        else if (e.key === 'ArrowUp' && items.length) { e.preventDefault(); act = Math.max(0, act - 1); items.forEach((b, i) => b.classList.toggle('act', i === act)); }
        else if (e.key === 'Enter') { e.preventDefault(); if (!box.hidden && results[act >= 0 ? act : 0]) pick(results[act >= 0 ? act : 0]); else go(1); }
        else if (e.key === 'Escape') box.hidden = true;
      };
      $$('[data-pop]', body).forEach(b => b.onclick = async () => {
        const d = OT.findDest && OT.findDest(b.dataset.pop);
        if (d) { W.place = A.placeOf(d); W.query = W.place.name; W.step = 1; render(); scrollTo(0, 0); return; }
        W.query = b.dataset.pop; W.place = null;
        try { const r = await OT.api('/api/search?type=city&lang=' + OT.lang + '&q=' + encodeURIComponent(b.dataset.pop)); if (r.results[0]) { W.place = r.results[0]; W.step = 1; render(); return; } } catch {}
        render();
      });
      setTimeout(() => inp.focus(), 30);
      if (W.query && !W.place) search(W.query);
    }

    function stepWhen(body) {
      body.innerHTML = `<h1>${esc(t('When, and for how long?'))}</h1><p class="sub">${esc(t('Dates let OTATAM check the weather for each day of your trip.'))}</p>
        <div class="when">
          <div class="when-cal" data-cal></div>
          <div class="when-side">
            <div class="field"><span>${esc(t('Length'))}</span><div class="stepper"><button type="button" data-d="-1" aria-label="${esc(t('Fewer days'))}">−</button><output>${esc(OT.pl(W.days, 'day'))}</output><button type="button" data-d="1" aria-label="${esc(t('More days'))}">+</button></div></div>
            <div class="when-sum" aria-live="polite"></div>
          </div>
        </div>
        <p class="hint" data-limit></p>`;
      const wide = () => matchMedia('(min-width: 760px)').matches;
      const cal = OT.calendar($('[data-cal]', body), { value: W.startDate, min: OT.today(), span: W.days, months: wide() ? 2 : 1, onPick: v => { W.startDate = v; upd(); } });
      const onResize = () => { if (!body.isConnected) return removeEventListener('resize', onResize); cal.months(wide() ? 2 : 1); };
      addEventListener('resize', onResize);
      const upd = () => {
        $('output', body).textContent = OT.pl(W.days, 'day');
        cal.span(W.days);
        const end = new Date(W.startDate + 'T12:00:00'); end.setDate(end.getDate() + W.days - 1);
        const endIso = new Date(end.getTime() - end.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
        const f = iso => OT.date(iso, { weekday: 'short', day: 'numeric', month: 'long' });
        $('.when-sum', body).innerHTML = `<small>${esc(t('Your trip'))}</small><b>${esc(f(W.startDate))}${W.days > 1 ? ` <i>→</i> ${esc(f(endIso))}` : ''}</b><span>${esc(OT.pl(W.days, 'day'))}</span>`;
        const h = $('[data-limit]', body);
        const more = $('[data-d="1"]', body);
        if (more) more.disabled = W.days >= maxDays;
        if (!canUnlock && W.days >= maxDays) h.innerHTML = `${I('info')} ${esc(OT.user ? t('Up to {n} days per trip on your plan.', { n: maxDays }) : t('Up to {n} days per trip for now. Longer trips come with free accounts, which are being switched on.', { n: maxDays }))}`;
        else if (trialOk && W.days > lim.maxDays) h.innerHTML = `<span class="lock">${I('star')} Pro</span> ${esc(t('Your first trip includes Pro: up to {n} days.', { n: proMax }))}`;
        else if (W.days > userMax) h.innerHTML = `<span class="lock">${I('lock')} ${OT.user ? 'Pro' : esc(t('Free account'))}</span> ${esc(OT.user ? t('Trips longer than {n} days are part of OTATAM Pro.', { n: userMax }) : t('Create a free account to plan trips longer than {n} days. Your first trip includes Pro.', { n: userMax }))}`;
        else h.textContent = '';
      };
      $$('[data-d]', body).forEach(b => b.onclick = () => { W.days = Math.max(1, Math.min(maxDays, W.days + Number(b.dataset.d))); upd(); });
      upd();
    }

    function stepWho(body) {
      body.innerHTML = `<h1>${esc(t('Who’s coming?'))}</h1><p class="sub">${esc(t('We pace the days and pick places to suit the group.'))}</p>
        <div class="choice-grid">${PARTY.map(([k, label, sub], i) => `<button class="choice party" style="--i:${i}" aria-pressed="${W.party === k}" data-party="${k}"><span class="party-art art-${k}" aria-hidden="true">${PARTY_ART[k]}</span><b>${esc(t(label))}</b><small>${esc(t(sub))}</small></button>`).join('')}</div>
        <div class="field"><span>${esc(t('Number of travellers'))}</span><div class="who-count"><div class="stepper"><button type="button" data-n="-1" aria-label="−">−</button><output>${esc(OT.pl(W.travellers, 'traveller'))}</output><button type="button" data-n="1" aria-label="+">+</button></div><div class="crowd" aria-hidden="true"><span class="more" hidden></span></div></div></div>
        <label class="field"><span>${esc(t('Travelling from (optional)'))}</span><input class="input" id="wFrom" value="${esc(W.departure)}" placeholder="${esc(t('e.g. Sofia'))}" style="max-width:360px"><small class="hint">${esc(t('Used to open flight searches for your exact route and dates.'))}</small></label>
        <div class="flight-arc" aria-hidden="true" hidden></div>`;
      const out = $('output', body), crowdEl = $('.crowd', body), more = $('.more', crowdEl), arc = $('.flight-arc', body);
      const [minus, plus] = $$('[data-n]', body);
      // The group as little people: one per traveller (up to 10, then "+N"), popping in and out as the count changes.
      const crowd = first => {
        const show = Math.min(W.travellers, 10);
        const live = [...crowdEl.querySelectorAll('.av:not(.out)')];
        for (let i = live.length; i < show; i++) {
          const a = document.createElement('span');
          a.className = 'av';
          a.style.setProperty('--c', `var(--d${(i % 14) + 1})`);
          a.style.setProperty('--d', first ? 120 + i * 55 + 'ms' : '0ms');
          a.innerHTML = AVATAR;
          crowdEl.insertBefore(a, more);
        }
        live.slice(show).forEach(a => { a.classList.add('out'); setTimeout(() => a.remove(), 320); });
        more.hidden = W.travellers <= 10;
        more.textContent = '+' + (W.travellers - 10);
      };
      const count = dir => {
        out.textContent = OT.pl(W.travellers, 'traveller');
        if (dir) { out.classList.remove('tick-up', 'tick-down'); void out.offsetWidth; out.classList.add(dir > 0 ? 'tick-up' : 'tick-down'); }
        minus.disabled = W.travellers <= 1; plus.disabled = W.travellers >= 20;
        crowd(false);
      };
      // From → to: a little flight along an arc once a departure city is typed.
      const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
      const flight = () => {
        const from = W.departure.trim(), to = W.place ? A.destName(W.place) : '';
        if (from.length < 2 || !to) { arc.hidden = true; arc.innerHTML = ''; return; }
        if (arc.hidden) { arc.hidden = false; arc.innerHTML = flightArt(reduce); }
        arc.querySelector('[data-from]').textContent = from;
        arc.querySelector('[data-to]').textContent = to;
      };
      $$('[data-party]', body).forEach(b => b.onclick = () => {
        if (W.party === b.dataset.party) return;
        const before = W.travellers;
        W.party = b.dataset.party; W.travellers = PARTY.find(p => p[0] === W.party)[3];
        $$('[data-party]', body).forEach(x => x.setAttribute('aria-pressed', String(x === b)));
        b.classList.remove('pop'); void b.offsetWidth; b.classList.add('pop');
        count(Math.sign(W.travellers - before));
      });
      $$('[data-n]', body).forEach(b => b.onclick = () => {
        const n = Number(b.dataset.n), next = Math.max(1, Math.min(20, W.travellers + n));
        if (next === W.travellers) return;
        W.travellers = next; count(n);
      });
      $('#wFrom', body).oninput = e => { W.departure = e.target.value; flight(); };
      minus.disabled = W.travellers <= 1; plus.disabled = W.travellers >= 20;
      crowd(true);
      flight();
    }

    // Budget: a jar that fills with coins (by money per person per day), a counting number, a slider with
    // steps that suit trips, and three amounts sized to this trip. Empty means no limit.
    function budgetWidget(box) {
      const input = $('.budget-input', box), range = $('.budget-range', box), sub = $('.budget-sub', box), picks = $('.budget-picks', box);
      const coinsG = $('.coins', box), jar = $('.jar', box);
      const people = Math.max(1, W.travellers || 1), days = Math.max(1, W.days || 1);
      const nice = n => n < 1000 ? Math.round(n / 50) * 50 : Math.round(n / 100) * 100;
      const sugg = [45, 90, 170].map(d => nice(d * people * days));
      picks.innerHTML = `<button type="button" class="bpick" data-b="">${esc(t('No limit'))}</button>` + sugg.map(v => `<button type="button" class="bpick" data-b="${v}">${esc(OT.money(v, 'EUR', 0))}</button>`).join('');
      let shown = Number(W.budget) || 0, raf = 0, coins = 0;
      const stepOf = v => { if (!v) return 0; let best = 1; BUDGET_STEPS.forEach((x, i) => { if (i && Math.abs(x - v) < Math.abs(BUDGET_STEPS[best] - v)) best = i; }); return best; };
      const tween = to => {
        cancelAnimationFrame(raf);
        if (document.activeElement === input) return;
        const from = shown, t0 = performance.now(), dur = 420;
        if (!to) { shown = 0; input.value = ''; return; }
        const tick = now => {
          const k = Math.min(1, (now - t0) / dur), e = 1 - Math.pow(1 - k, 3);
          shown = Math.round(from + (to - from) * e);
          input.value = String(shown);
          if (k < 1) raf = requestAnimationFrame(tick); else shown = to;
        };
        raf = requestAnimationFrame(tick);
      };
      const fill = n => {
        const live = [...coinsG.querySelectorAll('.coin-at:not(.gone)')];
        for (let i = live.length; i < n; i++) {
          const [x, y] = COIN_AT[i];
          const g = document.createElementNS('http://www.w3.org/2000/svg', 'g');
          g.setAttribute('class', 'coin-at'); g.setAttribute('transform', `translate(${x} ${y})`);
          g.innerHTML = `<g class="coin" style="animation-delay:${(i - live.length) * 70}ms"><ellipse cy="2.6" rx="14" ry="4.6" fill="#c98a1e"/><ellipse rx="14" ry="4.6" fill="#ffd56b" stroke="#c98a1e" stroke-width="1"/><ellipse rx="8" ry="2.4" fill="none" stroke="#e8b13d" stroke-width="1"/></g>`;
          coinsG.appendChild(g);
        }
        live.slice(n).reverse().forEach((g, j) => { g.classList.add('gone'); setTimeout(() => g.remove(), 420 + j * 40); });
        if (n !== coins) { jar.classList.remove('wobble'); void jar.offsetWidth; jar.classList.add('wobble'); }
        coins = n;
      };
      const paint = (from) => {
        const v = Number(W.budget) || 0;
        const ppd = v ? v / people / days : 0;
        const n = v ? Math.max(1, Math.min(COIN_AT.length, Math.round(Math.sqrt(ppd / 300) * COIN_AT.length))) : 0;
        fill(n);
        box.classList.toggle('none', !v);
        box.classList.toggle('rich', ppd >= 200);
        const idx = stepOf(v);
        if (from !== 'range') range.value = String(idx);
        range.style.setProperty('--p', (idx / (BUDGET_STEPS.length - 1) * 100) + '%');
        sub.innerHTML = v
          ? `<b>≈ ${esc(OT.money(ppd, 'EUR', 0))}</b> ${esc(t('per person a day'))} <span>· ${esc(OT.pl(people, 'traveller'))}, ${esc(OT.pl(days, 'day'))}</span>`
          : esc(t('We’ll keep to your spending style. Slide or pick an amount to set a budget.'));
        $$('.bpick', picks).forEach(b => b.setAttribute('aria-pressed', String((Number(b.dataset.b) || 0) === v)));
        if (from !== 'input') tween(v);
      };
      range.oninput = () => { const v = BUDGET_STEPS[Number(range.value)] || 0; W.budget = v ? String(v) : ''; paint('range'); };
      input.oninput = () => { const v = Math.max(0, Math.round(Number(input.value) || 0)); W.budget = v ? String(v) : ''; shown = v; paint('input'); };
      $$('.bpick', picks).forEach(b => b.onclick = () => { W.budget = b.dataset.b; paint('pick'); b.classList.remove('pop'); void b.offsetWidth; b.classList.add('pop'); });
      paint('init');
    }

    function stepVibe(body) {
      body.innerHTML = `<h1>${esc(t('What’s your kind of trip?'))}</h1><p class="sub">${esc(t('Pick as many as you like. This decides which places make the cut.'))}</p>
        <div class="trip-scene">${tripScene()}<div class="scene-tag"><b></b><span></span></div><p class="scene-hint">${esc(t('Pick what you love — your trip takes shape here.'))}</p></div>
        <div class="chips">${INTERESTS.map(([k, label, icon]) => `<button class="chip" aria-pressed="${W.interests.includes(k)}" data-int="${k}">${I(icon)}${esc(t(label))}</button>`).join('')}</div>
        <div class="row" style="gap:24px;align-items:flex-start">
          <div class="field"><span>${esc(t('Pace'))}</span><div class="seg">${[['relaxed', 'Relaxed'], ['balanced', 'Balanced'], ['fast', 'Packed']].map(([k, l]) => `<button aria-pressed="${W.pace === k}" data-pace="${k}">${esc(t(l))}</button>`).join('')}</div></div>
          <div class="field"><span>${esc(t('Spending style'))}</span><div class="seg">${[['save', 'Save money'], ['value', 'Best value'], ['comfort', 'Comfort']].map(([k, l]) => `<button aria-pressed="${W.style === k}" data-style="${k}">${esc(t(l))}</button>`).join('')}</div></div>
        </div>
        <div class="field budget-field"><span>${esc(t('Total budget, € (optional)'))}</span>
          <div class="budget">
            <div class="jar" aria-hidden="true">${JAR}</div>
            <div class="budget-main">
              <div class="budget-amount"><span class="cur">€</span><input class="budget-input" type="number" inputmode="numeric" min="0" step="50" id="wBudget" value="${esc(W.budget)}" placeholder="${esc(t('No limit'))}" aria-label="${esc(t('Total budget in euros'))}"></div>
              <p class="budget-sub"></p>
              <input class="budget-range" type="range" min="0" max="${BUDGET_STEPS.length - 1}" step="1" aria-label="${esc(t('Total budget in euros'))}">
              <div class="budget-picks"></div>
            </div>
          </div>
        </div>
        <label class="field"><span>${esc(t('Anything else we should know? (optional)'))}</span><textarea class="textarea" id="wNotes" maxlength="600" placeholder="${esc(t('e.g. We love seafood and sunsets, hate long queues, one of us can’t walk far.'))}">${esc(W.notes)}</textarea></label>`;
      const scene = $('.trip-scene', body);
      const paint = () => {
        const on = new Set(W.interests);
        const sky = on.has('nightlife') ? 'night' : on.has('romance') ? 'sunset' : on.has('beaches') ? 'sunny' : 'day';
        scene.className = ['trip-scene', 'sky-' + sky, 'pace-' + W.pace, on.size ? '' : 'empty', ...[...on].map(k => 'on-' + k)].filter(Boolean).join(' ');
        $('.scene-tag b', scene).textContent = W.place ? A.destName(W.place) : '';
        $('.scene-tag span', scene).textContent = `${OT.pl(W.days, 'day')} · ${({ save: '€', value: '€€', comfort: '€€€' })[W.style] || '€€'}`;
      };
      $$('[data-int]', body).forEach(b => b.onclick = () => {
        const k = b.dataset.int; W.interests = W.interests.includes(k) ? W.interests.filter(x => x !== k) : [...W.interests, k];
        b.setAttribute('aria-pressed', String(W.interests.includes(k)));
        if (W.interests.includes(k)) { b.classList.remove('pop'); void b.offsetWidth; b.classList.add('pop'); }
        paint();
      });
      $$('[data-pace]', body).forEach(b => b.onclick = () => { W.pace = b.dataset.pace; $$('[data-pace]', body).forEach(x => x.setAttribute('aria-pressed', String(x === b))); paint(); });
      $$('[data-style]', body).forEach(b => b.onclick = () => { W.style = b.dataset.style; $$('[data-style]', body).forEach(x => x.setAttribute('aria-pressed', String(x === b))); paint(); });
      paint();
      budgetWidget($('.budget', body));
      $('#wNotes', body).oninput = e => { W.notes = e.target.value; };
    }

    async function generate() {
      if (W.days > maxDays) W.days = maxDays;
      if (W.days > userMax) {
        if (!OT.user) { const u = await OT.authModal({ mode: 'signup', reason: t('Create a free account to plan {n} days. Your first trip includes Pro, up to {m} days.', { n: W.days, m: proMax }) }); if (u) { await afterAuth({ stay: true }); setLimits(); if (W.days <= userMax) generate(); else render(); } return; }
        A.upgrade(t('Trips longer than {n} days are part of OTATAM Pro.', { n: userMax }), 'days'); return;
      }
      const v = view();
      const interestsTxt = W.interests.slice(0, 3).map(k => t((INTERESTS.find(i => i[0] === k) || [k, k])[1]).toLowerCase()).join(', ');
      const stages = [
        t('Reading your wishes'),
        interestsTxt ? t('Choosing places for {x}', { x: interestsTxt }) : t('Choosing places'),
        t('Checking every place on Wikipedia and OpenStreetMap'),
        t('Checking the weather for your dates'),
        t('Drawing your route day by day')
      ];
      v.innerHTML = `<div class="wiz"><div class="gen">
        <div class="gen-hero"><div class="gen-img" aria-hidden="true"></div><h1>${esc(t('Planning {d} in {city}…', { d: OT.pl(W.days, 'day'), city: W.place ? W.place.name : W.query }))}</h1><span class="gen-bar" aria-hidden="true"></span></div>
        <ol class="gen-steps">${stages.map((s, i) => `<li data-i="${i}"><i></i>${esc(s)}</li>`).join('')}</ol>
        <p class="small muted" style="margin:0">${esc(t('Usually under a minute. Every stop must pass a real-world check before you see it.'))}</p>
        <section class="dyk" aria-label="${esc(t('Did you know?'))}"></section></div></div>`;
      // Signing up from a tip while the plan is being made: once the trip is saved to the new account, it gets Pro.
      let claimAfter = false;
      const tips = mountTips($('.dyk', v), { trial: !!(OT.user && OT.user.trialAvailable && !OT.isPro()), onSignedUp: () => { claimAfter = true; } });
      A.placePhoto(W.place || { name: W.query }).then(ph => {
        const box = $('.gen-img', v); if (!ph || !box) return;
        const im = new Image(); im.alt = ''; im.referrerPolicy = 'no-referrer';
        im.onload = () => { box.appendChild(im); const h = box.closest('.gen-hero'); h.classList.add('has-photo'); h.insertAdjacentHTML('beforeend', `<a class="gen-credit" href="${esc(ph.page)}" target="_blank" rel="noopener">${esc(t('Photo'))}: ${esc(ph.by)}</a>`); };
        im.src = ph.src;
      });
      const lis = $$('.gen-steps li', v);
      let k = 0;
      const tick = () => { lis.forEach((li, i) => { li.className = i < k ? 'done' : i === k ? 'on' : ''; if (i < k) li.querySelector('i').innerHTML = I('check'); }); };
      tick();
      const timer = setInterval(() => { if (k < lis.length - 1) { k++; tick(); } }, 2600);
      try {
        const body = { destination: W.query, place: W.place, startDate: W.startDate, days: W.days, travellers: W.travellers, party: W.party, pace: W.pace, style: W.style, interests: W.interests, notes: W.notes, budget: Number(W.budget) || 0, departure: W.departure, lang: OT.lang };
        const d = await OT.api('/api/ai?action=generate', { method: 'POST', body, timeout: 100000 });
        clearInterval(timer); k = lis.length; tick();
        const trip = d.trip;
        if (OT.usage && d.usage) OT.usage.plan = d.usage.used;
        if (d.trialTrip && OT.user) { OT.user.trialTrip = d.trialTrip; OT.user.trialAvailable = false; }
        const id = await Store.create(trip);
        if (claimAfter && OT.user && OT.user.trialAvailable && isUuid(id)) {
          try { const r = await OT.api('/api/trips?id=' + id + '&action=trial', { method: 'POST', body: {} }); OT.user.trialTrip = r.trialTrip; OT.user.trialAvailable = false; } catch {}
        }
        tips && tips.stop();
        location.hash = '#/trip/' + id + '?new=1';
      } catch (e) {
        clearInterval(timer);
        tips && tips.stop();
        if (e.code === 'QUOTA') {
          if (!OT.user && A.cfg && !A.cfg.accounts) { e = Object.assign(new Error(t('You’ve made today’s free plans on this device. You can plan again tomorrow.')), { code: 'LIMIT_TODAY' }); }
          else if (!OT.user) { view().innerHTML = ''; const u = await OT.authModal({ mode: 'signup', reason: t('You’ve used today’s free plans. Create a free account for 5 trip plans every month.') }); if (u) { await afterAuth({ stay: true }); setLimits(); generate(); } else render(); return; }
          if (e.code !== 'LIMIT_TODAY') { render(); A.upgrade(t('You’ve used all {n} trip plans included this month.', { n: e.data?.limit || '' }).replace('  ', ' ')); return; }
        }
        if (e.code === 'DAYS_LIMIT') {
          if (!OT.user && A.cfg && A.cfg.accounts) {
            render();
            const u = await OT.authModal({ mode: 'signup', reason: t('Create a free account to plan {n} days. Your first trip includes Pro, up to {m} days.', { n: W.days, m: e.data?.proDays || proMax }) });
            if (u) { await afterAuth({ stay: true }); setLimits(); generate(); } else render();
            return;
          }
          render(); A.upgrade(t('Trips longer than {n} days are part of OTATAM Pro.', { n: e.data?.maxDays || lim.maxDays }), 'days'); return;
        }
        // Fewer full days than asked: offer exactly what the place can fill, in one tap.
        const fit = e.code === 'THIN' && e.data && e.data.fitDays > 0 && e.data.fitDays < W.days ? e.data.fitDays : 0;
        const head = e.code === 'THIN' ? t('Not enough for full days') : e.code === 'DEST_MISMATCH' ? t('Check the destination') : t('That didn’t work');
        v.innerHTML = `<div class="wiz"><h1>${esc(head)}</h1><p class="lead">${esc(e.message)}</p><div class="wiz-nav">${fit ? `<button class="btn btn-go btn-lg" data-fit>${esc(t('Plan {d}', { d: OT.pl(fit, 'day') }))}</button>` : ''}${e.code === 'DEST_MISMATCH' ? '' : `<button class="btn ${fit ? 'btn-line' : 'btn-ink'} btn-lg" data-retry>${esc(t('Try again'))}</button>`}<button class="btn ${e.code === 'DEST_MISMATCH' ? 'btn-ink' : 'btn-line'} btn-lg" data-edit>${esc(t(e.code === 'DEST_MISMATCH' ? 'Choose another place' : 'Change details'))}</button></div></div>`;
        if (fit) $('[data-fit]', v).onclick = () => { W.days = fit; generate(); };
        const rt = $('[data-retry]', v); if (rt) rt.onclick = generate;
        $('[data-edit]', v).onclick = () => { W.step = 0; render(); };
      }
    }

    render();
    if (params.get('auto') === '1' && W.place) generate();
  }

  /* ---------------- Account ---------------- */
  async function account(params) {
    const v = view();
    if (!OT.user) {
      v.innerHTML = `<div class="page"><div class="empty-state"><h1 class="h2">${esc(t('Your account'))}</h1><p class="lead">${esc(t('Sign in to manage your plan, referrals and saved trips.'))}</p><div class="row"><button class="btn btn-ink btn-lg" data-in>${esc(t('Sign in'))}</button><button class="btn btn-line btn-lg" data-up>${esc(t('Create free account'))}</button></div></div></div>`;
      $('[data-in]', v).onclick = async () => { if (await OT.authModal({ mode: 'login' })) afterAuth(); };
      $('[data-up]', v).onclick = async () => { if (await OT.authModal({ mode: 'signup' })) afterAuth(); };
      return;
    }
    const cfg = await OT.config();
    if (new URL(location.href).searchParams.get('checkout') === 'success') {
      history.replaceState(null, '', '/app#/account');
      try { const d = await OT.api('/api/billing?action=sync', { method: 'POST', body: { fromCheckout: true } }); OT.user = d.user; } catch {}
      await OT.me(true);
      if (OT.isPro()) OT.toast(t('Welcome to OTATAM Pro. Enjoy the trip!'));
      renderHeader();
    }
    const u = OT.user, us = OT.usage, refs = OT.referrals || { n: 0, rewarded: 0 };
    const refLink = `${location.origin}/?ref=${u.refCode}`;
    const bar = (used, lim) => `<div class="meter-bar ${used >= lim ? 'full' : ''}"><i style="width:${Math.min(100, (used / Math.max(1, lim)) * 100)}%"></i></div>`;
    const b = u.billing || {};
    const proLine = u.plan === 'pro'
      ? (b.status ? `${esc(t(b.status === 'trialing' ? 'Free trial' : 'Active'))}${b.periodEnd ? ' · ' + esc(b.cancelAtPeriodEnd ? t('ends {d}', { d: OT.date(String(b.periodEnd).slice(0, 10), { day: 'numeric', month: 'long', year: 'numeric' }) }) : t('renews {d}', { d: OT.date(String(b.periodEnd).slice(0, 10), { day: 'numeric', month: 'long', year: 'numeric' }) })) : ''}` : (u.proUntil ? esc(t('Pro from referrals until {d}', { d: OT.date(String(u.proUntil).slice(0, 10), { day: 'numeric', month: 'long', year: 'numeric' }) })) : ''))
      : esc(t('Free plan'));
    v.innerHTML = `<div class="page"><div class="dash-head"><h1>${esc(t('Your account'))}</h1><span class="spacer"></span><button class="btn btn-line btn-sm" data-out>${I('logout')}${esc(t('Sign out'))}</button></div>
      <div class="acct">
        <section class="panel"><h2>${esc(t('Plan'))} ${u.plan === 'pro' ? '<span class="tag tag-pro">PRO</span>' : ''}</h2>
          <p style="margin:0 0 14px">${proLine}</p>
          ${us && us.limits ? `<div class="stack"><div class="meter"><span class="small">${esc(t('Trip plans this month'))}: <b>${us.plan} / ${us.limits.plan}</b></span>${bar(us.plan, us.limits.plan)}</div><div class="meter"><span class="small">${esc(t('Plan edits this month'))}: <b>${us.edit} / ${us.limits.edit}</b></span>${bar(us.edit, us.limits.edit)}</div><span class="small muted">${esc(t('Longest trip: {n}', { n: OT.pl(us.limits.maxDays, 'day') }))}</span>${OT.isPro() ? '' : OT.user.trialAvailable ? `<span class="small">${I('star')} ${esc(t('Free Pro on one trip: available. Your next plan uses it, or turn it on in a saved trip.'))}</span>` : OT.user.trialTrip ? `<span class="small muted">${esc(t('Free Pro on one trip: in use.'))}</span>` : ''}</div>` : ''}
          <div class="actions">${u.plan === 'pro' && b.status ? `<button class="btn btn-ink" data-portal>${esc(t('Manage subscription'))}</button>` : cfg.billing ? `<button class="btn btn-go" data-upgrade>${esc(t('Upgrade to Pro'))}</button>` : !OT.isPro() ? `<button class="btn btn-line" data-upgrade>${esc(t('See OTATAM Pro'))}</button>` : ''}</div>
        </section>
        <section class="panel"><h2>${esc(t('Invite friends, travel free'))}</h2>
          <p class="muted" style="margin:0 0 14px">${esc(t('Friends who join with your link get 3 extra trip plans. When they save their first trip, you get 30 days of Pro — up to 6 months.'))}</p>
          <div class="copy-row"><input class="input" readonly value="${esc(refLink)}" aria-label="${esc(t('Your invite link'))}"><button class="btn btn-ink" data-copy>${I('copy')}${esc(t('Copy'))}</button></div>
          <p class="small muted" style="margin:12px 0 0">${esc(t('{n} joined · {r} rewarded', { n: refs.n, r: refs.rewarded }))}</p>
        </section>
        <section class="panel"><h2>${esc(t('Profile'))}</h2>
          <form class="stack" data-profile><label class="field"><span>${esc(t('Name'))}</span><input class="input" name="name" value="${esc(u.name)}" maxlength="60"></label>
          <label class="field"><span>${esc(t('Email'))}</span><input class="input" value="${esc(u.email)}" disabled></label>
          <button class="btn btn-ink" type="submit" style="justify-self:start">${esc(t('Save profile'))}</button></form>
        </section>
        <section class="panel"><h2>${esc(t('Password'))}</h2>
          <form class="stack" data-pass><label class="field"><span>${esc(t('Current password'))}</span><input class="input" type="password" name="password" autocomplete="current-password" required></label>
          <label class="field"><span>${esc(t('New password'))}</span><input class="input" type="password" name="newPassword" autocomplete="new-password" minlength="8" required></label>
          <p class="err" hidden></p><button class="btn btn-ink" type="submit" style="justify-self:start">${esc(t('Change password'))}</button></form>
        </section>
        <section class="panel" style="grid-column:1/-1"><h2>${esc(t('Delete account'))}</h2>
          <p class="muted" style="margin:0 0 12px">${esc(t('Deletes your account and all saved trips. Any subscription is cancelled immediately.'))}</p>
          <button class="btn btn-danger" data-delete>${esc(t('Delete my account'))}</button>
        </section>
      </div></div>`;
    $('[data-out]', v).onclick = async () => { await OT.api('/api/auth?action=logout', { method: 'POST' }).catch(() => {}); OT.user = null; OT.usage = null; renderHeader(); location.hash = '#/'; };
    const pt = $('[data-portal]', v); if (pt) pt.onclick = async () => { try { const d = await OT.api('/api/billing?action=portal', { method: 'POST', body: {} }); location.href = d.url; } catch (e) { OT.toast(e.message, { bad: true }); } };
    const up = $('[data-upgrade]', v); if (up) up.onclick = () => A.upgrade('');
    $('[data-copy]', v).onclick = async () => {
      try { if (navigator.share && matchMedia('(pointer:coarse)').matches) await navigator.share({ title: 'OTATAM', text: t('Plan your next trip with OTATAM — real places, real routes.'), url: refLink }); else { await navigator.clipboard.writeText(refLink); OT.toast(t('Invite link copied')); } } catch {}
    };
    $('[data-profile]', v).onsubmit = async e => { e.preventDefault(); try { const d = await OT.api('/api/auth?action=update', { method: 'POST', body: { name: e.target.name.value } }); OT.user = d.user; OT.toast(t('Profile saved')); renderHeader(); } catch (ex) { OT.toast(ex.message, { bad: true }); } };
    $('[data-pass]', v).onsubmit = async e => { e.preventDefault(); const f = e.target, er = $('.err', f); er.hidden = true; try { await OT.api('/api/auth?action=update', { method: 'POST', body: { password: f.password.value, newPassword: f.newPassword.value } }); f.reset(); OT.toast(t('Password changed')); } catch (ex) { er.hidden = false; er.textContent = ex.message; } };
    $('[data-delete]', v).onclick = () => {
      const m = OT.modal(`<h2>${esc(t('Delete your account?'))}</h2><p class="muted">${esc(t('This deletes all your trips and cancels any subscription. Enter your password to confirm.'))}</p><input class="input" type="password" autocomplete="current-password" aria-label="${esc(t('Password'))}"><p class="err" hidden></p><div class="actions"><button class="btn btn-danger" data-ok>${esc(t('Delete my account'))}</button><button class="btn btn-line" data-close>${esc(t('Cancel'))}</button></div>`);
      m.el.querySelector('[data-ok]').onclick = async () => {
        try { await OT.api('/api/auth?action=delete', { method: 'POST', body: { password: m.el.querySelector('input').value } }); m.close(); OT.user = null; renderHeader(); location.hash = '#/'; OT.toast(t('Your account was deleted.')); }
        catch (ex) { const er = m.el.querySelector('.err'); er.hidden = false; er.textContent = ex.message; }
      };
    };
  }

  async function resetView(params) {
    const v = view();
    v.innerHTML = `<div class="page"><div class="empty-state" style="max-width:460px"><h1 class="h2">${esc(t('Choose a new password'))}</h1>
      <form class="stack" style="width:100%"><label class="field"><span>${esc(t('New password'))}</span><input class="input" type="password" name="password" minlength="8" autocomplete="new-password" required></label><p class="err" hidden></p><button class="btn btn-ink btn-lg" type="submit">${esc(t('Save new password'))}</button></form></div></div>`;
    $('form', v).onsubmit = async e => {
      e.preventDefault(); const er = $('.err', v); er.hidden = true;
      try { const d = await OT.api('/api/auth?action=reset', { method: 'POST', body: { token: params.get('token'), password: e.target.password.value } }); OT.user = d.user; await OT.me(true); renderHeader(); OT.toast(t('Password updated. You’re signed in.')); location.hash = '#/'; }
      catch (ex) { er.hidden = false; er.textContent = ex.message; }
    };
  }

  async function admin() {
    const v = view();
    v.innerHTML = `<div class="page">${A.loading()}</div>`;
    try {
      const d = await OT.api('/api/public?action=stats&days=30');
      const ev = Object.fromEntries(d.events.map(e => [e.name, e]));
      const funnel = ['landing_view', 'planner_start', 'trip_generated', 'signup', 'trial_started', 'trip_saved', 'trip_shared', 'shared_view', 'paywall_view', 'pro_interest', 'upgrade_prompt', 'checkout_started', 'checkout_success'];
      v.innerHTML = `<div class="page"><div class="dash-head"><h1>${esc(t('Growth, last 30 days'))}</h1></div>
        <div class="budget-top" style="margin-bottom:20px"><div class="stat"><b>${d.users.total}</b><span>${esc(t('Accounts'))} (+${d.users.recent})</span></div><div class="stat"><b>${d.users.paying}</b><span>${esc(t('Pro subscribers'))} (${d.users.trialing} ${esc(t('in trial'))})</span></div><div class="stat"><b>${d.trips.total}</b><span>${esc(t('Saved trips'))} (${d.trips.shared} ${esc(t('shared'))})</span></div></div>
        <table class="stats"><thead><tr><th>${esc(t('Step'))}</th><th>${esc(t('Events'))}</th><th>${esc(t('People'))}</th></tr></thead><tbody>${funnel.map(n => `<tr><td>${esc(n)}</td><td>${ev[n]?.n || 0}</td><td>${ev[n]?.people || 0}</td></tr>`).join('')}</tbody></table>${(d.proList || []).length ? `<h2 class="h3" style="margin-top:28px">${esc(t('Pro launch list'))} (${d.proList.length})</h2><table class="stats"><tbody>${d.proList.map(r => `<tr><td>${esc(r.email)}</td><td>${esc(r.name || '')}</td><td>${esc(OT.date(String(r.at).slice(0, 10), { day: 'numeric', month: 'short' }))}</td></tr>`).join('')}</tbody></table>` : ''}</div>`;
    } catch (e) { v.innerHTML = `<div class="page"><p class="lead">${esc(e.status === 403 ? t('This page is for OTATAM admins.') : e.message)}</p></div>`; }
  }

  /* ---------------- Router ---------------- */
  async function route() {
    if (location.pathname.startsWith('/t/')) { A.shared(location.pathname.split('/')[2]); return; }
    const h = location.hash.slice(1) || '/';
    const [path, qs] = h.split('?');
    const params = new URLSearchParams(qs || '');
    if (A.leaveTrip) A.leaveTrip();
    document.title = 'OTATAM';
    if (path === '/' || path === '') return dashboard();
    if (path === '/new') return wizard(params);
    if (path.startsWith('/trip/')) return A.trip(decodeURIComponent(path.slice(6)), params);
    if (path === '/account') return account(params);
    if (path === '/reset') return resetView(params);
    if (path === '/admin') return admin();
    if (path === '/login' || path === '/signup') { const u = await OT.authModal({ mode: path.slice(1) }); if (u) await afterAuth(); location.hash = params.get('next') ? '#' + params.get('next') : '#/'; return; }
    if (path === '/upgrade') { location.hash = '#/account'; setTimeout(() => A.upgrade(''), 300); return; }
    location.hash = '#/';
  }
  A.route = route;

  addEventListener('hashchange', route);
  document.addEventListener('ot:lang', () => { renderHeader(); route(); });
  document.addEventListener('DOMContentLoaded', async () => {
    view().innerHTML = A.loading();
    [A.cfg] = await Promise.all([OT.config(), OT.me()]);
    renderHeader();
    if (OT.user && Object.keys(Store.local()).length) await afterAuth();
    else route();
    if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
  });
})();
