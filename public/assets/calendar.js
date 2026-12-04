/* OTATAM calendar: public holidays, opening hours on a date, and sunset. Shared by the browser (window.OTCal)
   and the API (require). Keep it dependency-free. */
(function (root) {
  const DAY = 86400000;
  const iso = ms => new Date(ms).toISOString().slice(0, 10);

  // Easter Sunday: western (Gregorian computus) and Orthodox (Julian computus, shown in the Gregorian calendar; 1900–2099).
  function easter(y) {
    const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3);
    const h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
    const n = h + l - 7 * m + 114;
    return Date.UTC(y, Math.floor(n / 31) - 1, (n % 31) + 1);
  }
  function orthodoxEaster(y) {
    const a = y % 4, b = y % 7, c = y % 19, d = (19 * c + 15) % 30, e = (2 * a + 4 * b - d + 34) % 7, n = d + e + 114;
    return Date.UTC(y, Math.floor(n / 31) - 1, (n % 31) + 1) + 13 * DAY;
  }
  const ORTHODOX = 'GR BG CY RO RS ME MK GE UA RU BY MD';
  const has = (list, cc) => list === '*' || (' ' + list + ' ').includes(' ' + cc + ' ');
  // Nationwide fixed-date holidays: month-day → [name, countries ('*' = nearly everywhere)].
  const FIXED = {
    '01-01': ['New Year’s Day', '*'],
    '01-06': ['Epiphany', 'AT ES IT PL SE FI HR SK GR CY'],
    '03-03': ['Liberation Day', 'BG'],
    '03-25': ['Independence Day', 'GR CY'],
    '04-25': ['Liberation Day', 'IT PT'],
    '05-01': ['Labour Day', 'AT BE BG CY CZ DE EE ES FI FR GR HR HU IT LT LU LV MT PL PT RO SE SI SK NO IS TR RS ME BA MK AL CH'],
    '05-06': ['St George’s Day', 'BG'],
    '05-08': ['Victory in Europe Day', 'FR CZ SK'],
    '05-24': ['Day of Bulgarian Culture', 'BG'],
    '06-02': ['Republic Day', 'IT'],
    '06-10': ['Portugal Day', 'PT'],
    '07-14': ['Bastille Day', 'FR'],
    '08-15': ['Assumption Day', 'AT BE ES FR IT PL PT SI HR GR CY LT LU MT RO'],
    '09-06': ['Unification Day', 'BG'],
    '09-22': ['Independence Day', 'BG'],
    '10-03': ['German Unity Day', 'DE'],
    '10-05': ['Republic Day', 'PT'],
    '10-12': ['National Day', 'ES'],
    '10-28': ['Ohi Day', 'GR'],
    '11-01': ['All Saints’ Day', 'AT BE ES FR IT PL PT SI HR SK LT LU HU'],
    '11-11': ['Armistice Day', 'FR BE'],
    '12-01': ['Restoration of Independence', 'PT'],
    '12-08': ['Immaculate Conception', 'AT IT ES PT MT'],
    '12-24': ['Christmas Eve', 'BG CZ SK DK FI EE LT'],
    '12-25': ['Christmas Day', '*'],
    '12-26': ['St Stephen’s Day', 'AT BG CZ DE DK EE FI GB HR HU IE IT LT LU LV NL NO PL RO SE SI SK GR CY IS CH AU NZ CA']
  };
  // Regional ones where a big destination observes more than its country (region matched on the admin name).
  const REGIONAL = [
    { cc: 'ES', re: /catal|balear/i, days: { '12-26': 'St Stephen’s Day', '06-24': 'Sant Joan', '09-11': 'National Day of Catalonia' }, easterMonday: true }
  ];

  /** Name of the public holiday on this date at the destination, or null. */
  function holidayOn(date, cc, admin) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '')) return null;
    cc = String(cc || '').toUpperCase();
    const md = date.slice(5), y = +date.slice(0, 4);
    const f = FIXED[md];
    if (f && has(f[1], cc)) return f[0];
    const reg = REGIONAL.find(r => r.cc === cc && r.re.test(admin || ''));
    if (reg && reg.days[md]) return reg.days[md];
    const orth = has(ORTHODOX, cc), e = orth ? orthodoxEaster(y) : easter(y);
    const rel = Math.round((Date.parse(date + 'T00:00:00Z') - e) / DAY);
    if (rel === 0 && cc) return 'Easter Sunday';
    if (rel === -2 && (orth ? has('GR BG CY RO RS ME MK', cc) : has('GB DE DK FI NO SE CZ HU PT ES MT IS CH AU NZ CA BR AR CO PE CL MX', cc))) return 'Good Friday';
    if (rel === 1 && (orth ? has('GR BG CY RO RS', cc) : has('AT BE CZ DE DK FI FR GB HU IE IT LU NL NO PL SE SI SK HR IS CH AU NZ', cc) || (reg && reg.easterMonday))) return 'Easter Monday';
    return null;
  }
  /** Days when nearly every museum, market and shop is shut. */
  const bigClosure = date => /-(12-25|01-01)$/.test(date || '');

  /** Opening hours on one date from an OpenStreetMap opening_hours value (the common simple forms).
   *  { open: '10:00–18:00' } | { open: '24/7' } | { closed: true } | null when unknown.
   *  On a public holiday a PH rule wins: "PH off", "PH 10:00-14:00", "Mo-Sa,PH 09:00-20:00". */
  const WD = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'];
  const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const TIMES = /^(?:\d{1,2}:\d{2}-\d{1,2}:\d{2}\+?,?)+$/;
  // "Jan 1,May 1,Dec 24-26 off" (after spaces around , and - are removed): closing days or special hours on dates.
  const DATES = /^((?:(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{1,2}(?:-\d{1,2})?,?)+) (off|closed|(?:\d{1,2}:\d{2}-\d{1,2}:\d{2}\+?,?)+)$/;
  function hoursOn(spec, date, holiday) {
    if (!spec || !date) return null;
    if (/^\s*24\/7\s*$/.test(spec)) return { open: '24/7' };
    const day = new Date(date + 'T12:00:00Z').getUTCDay();
    const mon = +date.slice(5, 7) - 1, dom = +date.slice(8, 10);
    let res = null, ph = null, onDate = null, sawDays = false;
    for (const raw of String(spec).split(';')) {
      const r = raw.trim().replace(/\s*-\s*/g, '-').replace(/\s*,\s*/g, ',');
      if (!r) continue;
      const dm = DATES.exec(r);
      if (dm) {
        const hit = dm[1].split(',').filter(Boolean).some(tok => {
          const [m, d] = tok.split(' '), [a, b] = d.split('-').map(Number);
          return MON.indexOf(m) === mon && dom >= a && dom <= (b || a);
        });
        if (hit) onDate = dm[2] === 'off' || dm[2] === 'closed' ? { closed: true } : { open: dm[2].replace(/\+/g, '').replace(/-/g, '–').replace(/,/g, ', ') };
        continue;
      }
      let sel = '', val = r;
      const m = /^(\S+)\s+(.+)$/.exec(r);
      if (m && !TIMES.test(r)) { sel = m[1]; val = m[2].trim(); }
      const off = val === 'off' || val === 'closed';
      if (!off && !TIMES.test(val)) return null; // a form we do not read (months, weeks, sunrise…)
      const v = off ? { closed: true } : { open: val.replace(/\+/g, '').replace(/-/g, '–').replace(/,/g, ', ') };
      if (!sel) { res = v; continue; }
      let hitDay = false, hitPH = false;
      for (const tok of sel.split(',').filter(Boolean)) {
        if (tok === 'PH') { hitPH = true; continue; }
        if (tok === 'SH') continue;
        const [a, b] = tok.split('-'), ia = WD.indexOf(a), ib = b ? WD.indexOf(b) : ia;
        if (ia < 0 || ib < 0) return null;
        sawDays = true;
        if (ia <= ib ? day >= ia && day <= ib : day >= ia || day <= ib) hitDay = true;
      }
      if (hitPH) ph = v;
      if (hitDay) res = v;
    }
    if (onDate) return onDate; // a rule for this very date is what the mapper meant, wherever it stands
    if (holiday && ph) return ph;
    return res || (sawDays ? { closed: true } : null);
  }
  /** Minute ranges from an hoursOn() "open" value; a range past midnight ends after 24:00. */
  function ranges(open) {
    if (!open) return [];
    if (open === '24/7') return [[0, 1440]];
    return String(open).split(',').map(x => x.trim().split('–').map(t => { const [h, mm] = t.split(':'); return +h * 60 + (+mm || 0); }))
      .filter(r => r.length === 2 && r.every(Number.isFinite)).map(([a, b]) => [a, b <= a ? b + 1440 : b]);
  }
  /** True when the place is open for at least `need` minutes between from and to (minutes after midnight). */
  function openBetween(open, from, to, need) {
    return ranges(open).some(([a, b]) => Math.min(b, to) - Math.max(a, from) >= need);
  }

  /** UTC offset in minutes for an IANA time zone on a date, or null. */
  function tzOffset(tz, date) {
    if (!tz || tz === 'auto') return null;
    try {
      const v = (new Intl.DateTimeFormat('en-US', { timeZone: tz, timeZoneName: 'shortOffset' }).formatToParts(new Date(date + 'T12:00:00Z')).find(p => p.type === 'timeZoneName') || {}).value || '';
      const m = /GMT(?:([+-])(\d{1,2})(?::(\d{2}))?)?/.exec(v);
      return m ? (m[1] ? (m[1] === '-' ? -1 : 1) * (+m[2] * 60 + (+m[3] || 0)) : 0) : null;
    } catch (e) { return null; }
  }
  /** Local sunset in minutes after midnight (NOAA approximation, within a few minutes), or null in polar night/day. */
  function sunsetMin(lat, lon, date, tz) {
    if (!Number.isFinite(+lat) || !Number.isFinite(+lon) || !/^\d{4}-\d{2}-\d{2}$/.test(date || '')) return null;
    const t = Date.parse(date + 'T12:00:00Z'), y = new Date(t).getUTCFullYear();
    const n = Math.round((t - Date.UTC(y, 0, 1, 12)) / DAY) + 1;
    const g = 2 * Math.PI / 365 * (n - 1);
    const eq = 229.18 * (0.000075 + 0.001868 * Math.cos(g) - 0.032077 * Math.sin(g) - 0.014615 * Math.cos(2 * g) - 0.040849 * Math.sin(2 * g));
    const decl = 0.006918 - 0.399912 * Math.cos(g) + 0.070257 * Math.sin(g) - 0.006758 * Math.cos(2 * g) + 0.000907 * Math.sin(2 * g) - 0.002697 * Math.cos(3 * g) + 0.00148 * Math.sin(3 * g);
    const la = +lat * Math.PI / 180;
    const c = Math.cos(90.833 * Math.PI / 180) / (Math.cos(la) * Math.cos(decl)) - Math.tan(la) * Math.tan(decl);
    if (c < -1 || c > 1) return null;
    const ha = Math.acos(c) * 180 / Math.PI;
    const off = tzOffset(tz, date);
    const local = 720 - 4 * (+lon - ha) - eq + (off != null ? off : Math.round(+lon / 15) * 60);
    return Math.round(((local % 1440) + 1440) % 1440);
  }
  /** "17:27" from an Open-Meteo local time such as "2026-12-25T17:27", in minutes; null otherwise. */
  function minutesOf(localIso) { const m = /T(\d{2}):(\d{2})/.exec(localIso || ''); return m ? +m[1] * 60 + +m[2] : null; }
  const clock = m => `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

  const api = { holidayOn, bigClosure, hoursOn, ranges, openBetween, sunsetMin, tzOffset, minutesOf, clock, easter, orthodoxEaster };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.OTCal = api;
})(typeof window !== 'undefined' ? window : this);
