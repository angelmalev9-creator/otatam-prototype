/* Landing page: destination autocomplete that hands off straight into planning. */
(function () {
  const OT = window.OT;
  OT.track('landing_view', { lang: OT.lang, ref: !!OT.ref() });

  document.querySelectorAll('form[data-plan]').forEach(form => {
    const inp = form.querySelector('input[name=dest]'), box = form.querySelector('.suggest');
    let results = [], act = -1, picked = null;
    const close = () => { box.hidden = true; act = -1; };
    const go = place => {
      const days = form.days.value || '3';
      const q = new URLSearchParams({ dest: place ? place.name : inp.value.trim(), days });
      if (place) { q.set('lat', place.lat); q.set('lon', place.lon); q.set('country', place.country || ''); q.set('cc', place.countryCode || ''); }
      location.href = '/app#/new?' + q.toString();
    };
    const search = OT.debounce(async q => {
      if (q.length < 2) return close();
      try {
        const r = await OT.api('/api/search?type=city&lang=' + OT.lang + '&q=' + encodeURIComponent(q));
        results = r.results || [];
        box.innerHTML = results.map((x, i) => `<button type="button" role="option" data-i="${i}">${OT.icon('pin')}<span><b>${OT.esc(x.name)}</b><br><small>${OT.esc([x.admin, x.country].filter(Boolean).join(', '))}</small></span></button>`).join('');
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
})();
