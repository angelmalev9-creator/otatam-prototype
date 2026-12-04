/* Landing page: destination autocomplete, hero slideshow, destination strip, animated "how it works". */
(function () {
  const OT = window.OT, t = OT.t, esc = OT.esc;
  const DEST = OT.DEST || {}, SPOTS = OT.SPOTS || {};
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const CHECK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
  OT.track('landing_view', { lang: OT.lang, ref: !!OT.ref() });

  /* ---------- Plan forms with city autocomplete ---------- */
  document.querySelectorAll('form[data-plan]').forEach(form => {
    const inp = form.querySelector('input[name=dest]'), box = form.querySelector('.suggest');
    let results = [], act = -1, picked = null;
    const close = () => { box.hidden = true; act = -1; };
    const go = place => {
      const days = form.days.value || '3';
      const q = new URLSearchParams({ dest: place ? place.name : inp.value.trim(), days });
      if (place) { q.set('lat', place.lat); q.set('lon', place.lon); q.set('country', place.country || ''); q.set('cc', place.countryCode || ''); if (place.timezone && place.timezone !== 'auto') q.set('tz', place.timezone); if (place.admin) q.set('admin', place.admin); }
      location.href = '/app#/new?' + q.toString();
    };
    const search = OT.debounce(async q => {
      if (q.length < 2) return close();
      try {
        const r = await OT.api('/api/search?type=city&lang=' + OT.lang + '&q=' + encodeURIComponent(q));
        results = r.results || [];
        box.innerHTML = results.map((x, i) => `<button type="button" role="option" data-i="${i}">${OT.icon('pin')}<span><b>${esc(x.name)}</b><br><small>${esc([x.admin, x.country].filter(Boolean).join(', '))}</small></span></button>`).join('');
        box.hidden = !results.length; act = -1;
        box.querySelectorAll('button').forEach(b => b.onclick = () => { picked = results[+b.dataset.i]; inp.value = picked.name; close(); go(picked); });
      } catch { close(); }
    }, 200);
    inp.addEventListener('input', () => { picked = null; search(inp.value.trim()); });
    inp.addEventListener('keydown', e => {
      const items = [...box.querySelectorAll('button')];
      if (e.key === 'ArrowDown' && items.length) { e.preventDefault(); act = Math.min(items.length - 1, act + 1); items.forEach((b, i) => b.classList.toggle('act', i === act)); }
      else if (e.key === 'ArrowUp' && items.length) { e.preventDefault(); act = Math.max(0, act - 1); items.forEach((b, i) => b.classList.toggle('act', i === act)); }
      else if (e.key === 'Escape') close();
    });
    document.addEventListener('click', e => { if (!form.contains(e.target)) close(); });
    form.addEventListener('submit', e => {
      e.preventDefault();
      if (!inp.value.trim()) { inp.focus(); return; }
      if (!box.hidden && results.length) { picked = results[act >= 0 ? act : 0]; }
      go(picked);
    });
  });

  /* ---------- Photos referenced by data attributes ---------- */
  const photoOf = el => (el.dataset.photo ? DEST[el.dataset.photo] : SPOTS[el.dataset.spot]);
  document.querySelectorAll('img[data-photo],img[data-spot]').forEach(img => {
    const p = photoOf(img); if (p) img.src = p.src(Number(img.dataset.w) || 500);
  });

  const creditLink = (c, label) => `<a href="${esc(c.page)}" target="_blank" rel="noopener">${esc(label)}</a>`;

  /* ---------- Hero: example trips, one destination at a time ---------- */
  const SLIDES = [
    { key: 'positano', c: 'var(--d6)', kx: '-3%', ky: '-1%', pos: '28% 50%', stops: [['Spiaggia Grande', 'Beach'], ['Chiesa di Santa Maria Assunta', 'Church'], ['Path of the Gods', 'Hike']] },
    { key: 'santorini', c: 'var(--d3)', kx: '2%', ky: '-1.5%', pos: '50% 50%', stops: [['Akrotiri', 'Archaeological site'], ['Fira', 'Town'], ['Oia Castle', 'Viewpoint']] },
    { key: 'bled', c: 'var(--d7)', kx: '-2%', ky: '1%', pos: '55% 50%', stops: [['Bled Castle', 'Castle'], ['Bled Island', 'Island'], ['Vintgar Gorge', 'Nature']] },
    { key: 'kyoto', c: 'var(--d4)', kx: '0%', ky: '-3%', pos: '50% 50%', stops: [['Fushimi Inari-taisha', 'Shrine'], ['Kiyomizu-dera', 'Temple'], ['Arashiyama Bamboo Grove', 'Nature']] },
    { key: 'lisbon', c: 'var(--d2)', kx: '-2.5%', ky: '-1%', pos: '45% 50%', stops: [['Belém Tower', 'Landmark'], ['Alfama', 'Neighbourhood'], ['Miradouro da Senhora do Monte', 'Viewpoint']] }
  ].filter(s => DEST[s.key]);
  const hero = document.querySelector('[data-hero]');
  if (hero && SLIDES.length) {
    const slidesEl = hero.querySelector('.hv-slides'), bars = hero.querySelector('.hv-bars'), place = hero.querySelector('.hv-place'), card = hero.querySelector('.hv-card'), credit = hero.querySelector('.hv-credit');
    const DUR = 7;
    slidesEl.innerHTML = SLIDES.map((s, i) => `<img alt="" decoding="async" referrerpolicy="no-referrer" style="object-position:${s.pos};--kx:${s.kx};--ky:${s.ky}" sizes="(max-width: 980px) 100vw, 560px" ${i === 0 ? 'fetchpriority="high"' : ''}>`).join('');
    const imgs = [...slidesEl.children];
    const load = i => { const img = imgs[i]; if (img && !img.src) { const d = DEST[SLIDES[i].key]; img.srcset = `${d.src(960)} 960w, ${d.src(1280)} 1280w`; img.src = d.src(1280); } };
    bars.style.setProperty('--dur', DUR + 's');
    let cur = -1;
    const renderText = i => {
      const s = SLIDES[i], d = DEST[s.key];
      place.innerHTML = `<b>${esc(t(d.name))}</b><span>${esc(t(d.country))}</span>`;
      card.innerHTML = `<div class="hc-head" style="--c:${s.c}"><b>${esc(t('Day {n}', { n: 1 }))}</b><span>${esc(t('Example plan'))}</span></div>
        <ol class="hc-stops" style="--c:${s.c}">${s.stops.map(([n, k], j) => `<li style="--i:${j}"><i></i><div><b>${esc(n)}</b><small>${esc(t(k))}</small></div><span class="ok" title="${esc(t('On the map'))}">${CHECK}</span></li>`).join('')}</ol>
        <a class="btn btn-go" href="${esc(OT.planHref(d))}" data-plan-dest="${esc(s.key)}">${esc(t('Plan a trip to {city}', { city: t(d.name) }))}</a>`;
      credit.innerHTML = `${esc(t('Photo'))}: ${creditLink(d.credit, d.credit.author)}, ${esc(d.credit.license)}`;
      bars.querySelectorAll('button').forEach((b, j) => { b.setAttribute('aria-label', t(DEST[SLIDES[j].key].name)); });
    };
    bars.innerHTML = SLIDES.map((s, i) => `<button type="button" aria-label="${esc(t(DEST[s.key].name))}"><span><i></i></span></button>`).join('');
    const show = i => {
      if (i === cur) return;
      load(i); load((i + 1) % SLIDES.length);
      imgs.forEach((img, j) => {
        if (j === i) { img.classList.remove('out'); img.classList.add('on'); }
        else if (j === cur) { img.classList.remove('on'); img.classList.add('out'); setTimeout(() => img.classList.remove('out'), 1400); }
        else img.classList.remove('on', 'out');
      });
      [...bars.children].forEach((b, j) => {
        b.classList.remove('on'); b.classList.toggle('done', j < i);
        b.setAttribute('aria-current', j === i ? 'true' : 'false');
      });
      const bar = bars.children[i]; void bar.offsetWidth; bar.classList.add('on');
      cur = i; renderText(i);
    };
    bars.addEventListener('click', e => { const b = e.target.closest('button'); if (b) show([...bars.children].indexOf(b)); });
    bars.addEventListener('animationend', e => { if (e.animationName === 'fillbar') show((cur + 1) % SLIDES.length); });
    card.addEventListener('click', e => { const a = e.target.closest('[data-plan-dest]'); if (a) OT.track('landing_example_plan', { dest: a.dataset.planDest }); });
    // Pause while the visitor is looking closely, or when the slideshow is off screen.
    const holds = new Set();
    const hold = (k, on) => { on ? holds.add(k) : holds.delete(k); hero.classList.toggle('paused', holds.size > 0); };
    hero.addEventListener('mouseenter', () => hold('hover', true));
    hero.addEventListener('mouseleave', () => hold('hover', false));
    hero.addEventListener('focusin', () => hold('focus', true));
    hero.addEventListener('focusout', e => { if (!hero.contains(e.relatedTarget)) hold('focus', false); });
    if ('IntersectionObserver' in window) new IntersectionObserver(([en]) => hold('away', !en.isIntersecting)).observe(hero);
    document.addEventListener('ot:lang', () => renderText(cur));
    show(0);
    // With reduced motion there is no progress animation: change the photo slowly, with a plain cross-fade.
    if (still) setInterval(() => { if (!holds.size && !document.hidden) show((cur + 1) % SLIDES.length); }, 9000);
  }

  /* ---------- Destination strip ---------- */
  const ROWS = [
    ['rome', 'paris', 'barcelona', 'santorini', 'kyoto', 'istanbul', 'prague', 'vienna', 'athens', 'dubrovnik', 'venice'],
    ['budapest', 'london', 'amsterdam', 'porto', 'sofia', 'plovdiv', 'positano', 'bled', 'hallstatt', 'tbilisi', 'lisbon']
  ];
  const marquee = document.querySelector('[data-marquee]');
  const renderMarquee = () => {
    if (!marquee) return;
    const tile = (d, hidden) => `<a class="dest" href="${esc(OT.planHref(d))}" data-dest="${esc(d.key)}"${hidden ? ' aria-hidden="true" tabindex="-1"' : ''}><img src="${esc(d.src(500))}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer"><em>${esc(t('Start planning'))}</em><span><b>${esc(t(d.name))}</b><small>${esc(t(d.country))}</small></span></a>`;
    marquee.innerHTML = ROWS.map((row, r) => {
      const list = row.map(k => DEST[k]).filter(Boolean);
      return `<div class="mq-row${r ? ' rev' : ''}" style="--mq:${list.length * 7}s">${list.map(d => tile(d)).join('')}${list.map(d => tile(d, true)).join('')}</div>`;
    }).join('');
  };
  renderMarquee();
  if (marquee) marquee.addEventListener('click', e => { const a = e.target.closest('[data-dest]'); if (a) OT.track('landing_destination', { dest: a.dataset.dest }); });
  document.addEventListener('ot:lang', renderMarquee);

  /* ---------- How it works: each card plays when it scrolls into view ---------- */
  const typeInto = (el, text) => {
    if (still) { el.textContent = text; return; }
    el.textContent = ''; let i = 0;
    setTimeout(function step() { el.textContent = text.slice(0, ++i); if (i < text.length) setTimeout(step, 55); }, 350);
  };
  const play = card => {
    if (card.classList.contains('play')) return;
    card.classList.add('play');
    const typed = card.querySelector('.typed'); if (typed) typeInto(typed, t(typed.dataset.type));
    const walker = card.querySelector('.walker');
    if (walker && !still) setTimeout(() => { walker.classList.add('go'); const m = walker.querySelector('animateMotion'); if (m && m.beginElement) m.beginElement(); }, 2500);
  };
  const cards = document.querySelectorAll('[data-how]');
  if ('IntersectionObserver' in window && !still) {
    const io = new IntersectionObserver(ens => ens.forEach(en => { if (en.isIntersecting) { play(en.target); io.unobserve(en.target); } }), { threshold: 0.4 });
    cards.forEach(c => io.observe(c));
  } else cards.forEach(play);
  document.addEventListener('ot:lang', () => document.querySelectorAll('.typed').forEach(el => { if (el.closest('.play')) el.textContent = t(el.dataset.type); }));

  // Column label used when the plan table turns into cards on phones.
  const labelCompare = () => document.querySelectorAll('.compare td[data-label]').forEach(td => { td.dataset.label = t('Free'); });
  labelCompare(); document.addEventListener('ot:lang', labelCompare);

  /* ---------- Photo credits ---------- */
  const creditsEl = document.querySelector('[data-credits]');
  const renderCredits = () => {
    if (!creditsEl) return;
    const all = [...Object.values(DEST), ...['jeronimos', 'belem', 'pena'].map(k => SPOTS[k]).filter(Boolean)];
    creditsEl.innerHTML = all.map(p => `<li>${creditLink(p.credit, t(p.name))}: ${esc(p.credit.author)}, ${esc(p.credit.license)}</li>`).join('');
  };
  renderCredits();
  document.addEventListener('ot:lang', renderCredits);
})();
