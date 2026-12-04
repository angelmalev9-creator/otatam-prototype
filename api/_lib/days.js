// The calendar of a trip (weekday, public holiday, sunset for each day) and a check that fixes what a traveller
// would notice on the spot: a place that is closed that day, lunch where only dinner is served, the same
// restaurant twice, a sunset stop after dark. Times are estimated the same way the app shows them.
const C = require('../../public/assets/calendar.js');
const geo = require('./geo');

const WEEKDAY = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const DINNER = { ES: 21 * 60, PT: 20 * 60, IT: 20 * 60, GR: 20 * 60 + 30, HR: 20 * 60, ME: 20 * 60, CY: 20 * 60 };
const plain = n => String(n || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9Ѐ-ӿ]+/g, '');

/** One entry per day: { date, weekday, holiday, sunset (minutes or null) }. */
function calendar({ startDate, days, cc, admin, lat, lon, tz, weather }) {
  const daily = (weather && weather.daily) || [];
  return Array.from({ length: days }, (_, i) => {
    const date = startDate ? geo.addDays(startDate, i) : null;
    const w = daily.find(x => x && x.date === date) || daily[i];
    const sunset = (w && C.minutesOf(w.sunset)) ?? (date ? C.sunsetMin(lat, lon, date, tz) : null);
    return { date, weekday: date ? WEEKDAY[new Date(date + 'T12:00:00Z').getUTCDay()] : null, holiday: date ? C.holidayOn(date, cc, admin) : null, sunset };
  });
}

/** "Day 1: Friday 2026-12-25 — public holiday (Christmas Day): …; sunset 17:27" lines for the planner. */
function calendarLines(cal) {
  return cal.map((c, i) => {
    if (!c.date) return null;
    const bits = [`Day ${i + 1}: ${c.weekday} ${c.date}`];
    if (c.holiday) bits.push(`public holiday (${c.holiday})${C.bigClosure(c.date) ? ': most museums, ticketed monuments and archaeological sites, markets and shops are closed — plan churches, squares, viewpoints, parks and walks' : ': many shops and some museums are closed'}`);
    if (c.sunset != null) bits.push(`sunset ${C.clock(c.sunset)}`);
    return bits.join(' — ');
  }).filter(Boolean);
}

function legMin(a, b) {
  const k = geo.km(a.lat, a.lon, b.lat, b.lon) * 1.3;
  return k <= 2.2 ? Math.max(2, Math.round(k / 4.6 * 60)) : Math.round(k / 18 * 60 + 8);
}
function anchorOf(s, sun, cc) {
  if (s.role === 'breakfast') return 8 * 60 + 30;
  if (s.role === 'lunch' || s.slot === 'lunch') return 12 * 60 + 30;
  if (s.role === 'sunset') return sun != null ? sun - 35 : 17 * 60 + 30;
  if (s.role === 'dinner') return Math.max(DINNER[cc] || 19 * 60 + 30, sun != null ? sun + 30 : 0);
  if (s.slot === 'evening') return 18 * 60;
  return null;
}
/** Arrival and suggested start for every stop (minutes), as the app's day view computes them. */
function times(stops, sun, cc) {
  let clock = stops[0] && stops[0].role === 'breakfast' ? 8 * 60 + 30 : 9 * 60 + 30;
  return stops.map((s, i) => {
    if (i) clock += legMin(stops[i - 1], s) + 5;
    const arrive = clock, a = anchorOf(s, sun, cc);
    if (a != null && clock < a) clock = a;
    const start = Math.round(clock / 5) * 5;
    clock += Number(s.minutes) || 60;
    return { arrive, start };
  });
}

// When a meal or break must find the place open: [from, to, minutes needed].
function windowOf(role, cc) {
  if (role === 'breakfast') return [8 * 60, 10 * 60 + 30, 45];
  if (role === 'lunch') return [12 * 60, 15 * 60 + 30, 45];
  if (role === 'coffee') return [10 * 60, 18 * 60, 30];
  if (role === 'shopping') return [10 * 60, 19 * 60, 45];
  if (role === 'dinner') { const d = DINNER[cc] || 19 * 60 + 30; return [d - 30, d + 150, 60]; }
  if (role === 'evening') return [21 * 60, 25 * 60, 45];
  return null;
}

/** True when a sight with known hours is open at that start for at least an hour (or its visit, if shorter). */
function fitsAt(s, start, c) {
  if (!c || !c.date || !s.hours) return true;
  const h = C.hoursOn(s.hours, c.date, !!c.holiday);
  if (!h || !h.open) return !(h && h.closed);
  const need = Math.min(Number(s.minutes) || 60, 60);
  return C.ranges(h.open).some(([a, b]) => start >= a - 15 && start + need <= b);
}
/** The part of the day a stop belongs to at position p of a list (never "lunch": that slot means a meal). */
function slotAt(list, p) {
  const prev = list[p - 1], next = list[p];
  if (!prev) return next && next.slot && next.slot !== 'lunch' ? next.slot : 'morning';
  if (prev.slot === 'lunch' || prev.role === 'lunch') return 'afternoon';
  return prev.slot || 'afternoon';
}
/** How many sights of the day would arrive outside their opening hours. */
function misfits(stops, c, cc) {
  const t = times(stops, c && c.sunset, cc);
  return stops.reduce((n, s, k) => n + (s.role === 'visit' && !fitsAt(s, t[k].start, c) ? 1 : 0), 0);
}

function closedOn(s, c) {
  if (!c || !c.date) return null;
  const h = C.hoursOn(s.hours, c.date, !!c.holiday);
  if (h && h.closed) return c.holiday ? 'holiday' : 'closed';
  // On Christmas Day and New Year's Day museums, ticketed sights (the Colosseum, palaces, towers), markets and
  // shops are shut unless their hours name public holidays ("PH 10:00-14:00"); ordinary weekday hours do not
  // count for those two days. A sight that is open after all only moves to another day of the trip.
  if (C.bigClosure(c.date) && (s.kind === 'museum' || s.kind === 'shopping' || s.role === 'shopping' || (s.role === 'visit' && s.book)) && !(h && h.open && /\bPH\b/.test(s.hours || ''))) return 'holiday';
  return null;
}

/**
 * Fix closures and repeats in place. Visits that are closed move to a day when they are open (trading places
 * with a sight that is open on this day) or are dropped when the day keeps enough sights. Meals, breaks, shops,
 * bars and sunset spots that are closed, not open at the right time, or already used are taken out and
 * returned so the caller can put a real, open place of the same kind in their spot.
 */
function check(days, cal, { cc = '', minVisits = 2 } = {}) {
  const removed = [], moved = [], dropped = [];
  const seen = new Set();
  days.forEach((d, di) => {
    const c = cal[di];
    for (let i = 0; i < d.stops.length; i++) {
      const s = d.stops[i];
      let why = closedOn(s, c);
      if (!why && s.role !== 'visit' && c && c.date) {
        const h = C.hoursOn(s.hours, c.date, !!c.holiday), w = windowOf(s.role, cc);
        if (w && h && h.open && !C.openBetween(h.open, w[0], w[1], w[2])) why = 'hours';
      }
      if (s.role !== 'visit') {
        const keys = [plain(s.name), s.osm].filter(Boolean);
        if (!why && keys.some(k => seen.has(k))) why = 'repeat';
        if (!why) keys.forEach(k => seen.add(k)); // only places that stay count as used
      }
      if (!why) continue;
      if (s.role === 'visit') {
        // Trade places with the closest sight on another day, if each is open on the other's day at the time
        // it would be visited there.
        let best = null;
        days.forEach((o, dj) => {
          if (dj === di || closedOn(s, cal[dj])) return;
          o.stops.forEach((v, k) => {
            if (v.role !== 'visit' || closedOn(v, c)) return;
            const there = o.stops.slice(); there[k] = { ...s, slot: v.slot };
            const here = d.stops.slice(); here[i] = { ...v, slot: s.slot };
            if (!fitsAt(s, times(there, cal[dj] && cal[dj].sunset, cc)[k].start, cal[dj]) || !fitsAt(v, times(here, c && c.sunset, cc)[i].start, c)) return;
            const dist = geo.km(s.lat, s.lon, v.lat, v.lon);
            if (!best || dist < best.dist) best = { dj, k, v, dist };
          });
        });
        if (best) {
          [s.slot, best.v.slot] = [best.v.slot, s.slot]; // each takes the part of the day it moves into
          days[best.dj].stops[best.k] = s; d.stops[i] = best.v;
          moved.push({ name: s.name, from: di, to: best.dj, why });
        } else if (d.stops.filter(x => x.role === 'visit').length > minVisits) {
          d.stops.splice(i, 1); i--;
          dropped.push({ name: s.name, day: di, why });
        }
        continue;
      }
      d.stops.splice(i, 1);
      removed.push({ d, di, at: i, s, role: s.role, date: c && c.date, holiday: !!(c && c.holiday), why });
      i--;
    }
  });
  return { removed, moved, dropped };
}

/**
 * Keep one sunset stop per day and make sure it starts before sunset: move it to the latest point of the
 * afternoon that gets there in time, or, when nothing after lunch does, keep the place as an ordinary stop.
 * A coffee break that the move pushes into the evening goes just before the sunset stop (filling the wait
 * for the light) or, when it does not fit there, is left out.
 */
function fixSunsets(days, cal, cc = '') {
  const out = [];
  days.forEach((d, di) => {
    const sun = cal[di] && cal[di].sunset;
    // One sunset per day: a second one only makes the evening longer.
    let first = true;
    d.stops = d.stops.filter(s => { if (s.role !== 'sunset') return true; if (first) { first = false; return true; } out.push({ name: s.name, day: di, to: 'removed (second sunset)' }); return false; });
    const i = d.stops.findIndex(s => s.role === 'sunset');
    if (i < 0 || sun == null) return;
    if (times(d.stops, sun, cc)[i].arrive <= sun - 10) return;
    const before = misfits(d.stops, cal[di], cc);
    const s = d.stops.splice(i, 1)[0];
    const lunch = d.stops.findIndex(x => x.role === 'lunch');
    const from = lunch >= 0 ? lunch + 1 : 1;
    let at = -1;
    // The latest point that reaches the light in time without pushing a sight past its closing time.
    for (let p = d.stops.length; p >= from; p--) {
      const trial = d.stops.slice(0, p).concat([s], d.stops.slice(p));
      if (times(trial, sun, cc)[p].arrive <= sun - 10 && misfits(trial, cal[di], cc) <= before) { at = p; break; }
    }
    if (at >= 0) {
      s.slot = slotAt(d.stops, at) === 'morning' ? 'afternoon' : slotAt(d.stops, at);
      d.stops.splice(at, 0, s);
      out.push({ name: s.name, day: di, to: 'before sunset' });
      // A coffee break now pushed past 18:30 moves in front of the sunset stop, if the sunset is still reached.
      const t = times(d.stops, sun, cc);
      const ci = d.stops.findIndex((x, k) => x.role === 'coffee' && k > at && t[k].start > 18 * 60 + 30);
      if (ci >= 0) {
        const cf = d.stops.splice(ci, 1)[0];
        const trial = d.stops.slice(0, at).concat([{ ...cf, slot: 'afternoon' }], d.stops.slice(at));
        if (times(trial, sun, cc)[at + 1].arrive <= sun - 10) { cf.slot = 'afternoon'; d.stops.splice(at, 0, cf); }
        else out.push({ name: cf.name, day: di, to: 'removed (coffee after dark)' });
      }
    } else {
      d.stops.splice(i, 0, s);
      s.role = 'visit';
      out.push({ name: s.name, day: di, to: 'ordinary stop' });
    }
  });
  return out;
}

/** Stops with known hours that would arrive when the place is shut, plus a sunset stop that misses the light. */
const MOVABLE = ['visit', 'shopping', 'coffee'];
function badness(stops, c, cc) {
  const t = times(stops, c && c.sunset, cc);
  let n = 0;
  stops.forEach((s, k) => {
    if (MOVABLE.includes(s.role) && !fitsAt(s, t[k].start, c)) n++;
    if (s.role === 'sunset' && c && c.sunset != null && t[k].arrive > c.sunset - 10) n++;
  });
  return n;
}

/**
 * A sight, shop or coffee stop with known hours that would arrive after closing (or before opening) moves to
 * the nearest point of its day when it is open, without making anything else miss its hours or the sunset.
 * A shop or café that fits nowhere that day is left out; a sight stays where it was.
 */
function fitTimes(days, cal, cc = '') {
  const out = [];
  days.forEach((d, di) => {
    const c = cal[di];
    if (!c || !c.date) return;
    for (let pass = 0; pass < 4; pass++) {
      const t = times(d.stops, c.sunset, cc);
      const k = d.stops.findIndex((s, i) => MOVABLE.includes(s.role) && s.hours && !fitsAt(s, t[i].start, c));
      if (k < 0) break;
      const before = badness(d.stops, c, cc);
      const s = d.stops.splice(k, 1)[0];
      let best = -1, score = Infinity;
      for (let p = 0; p <= d.stops.length; p++) {
        const trial = d.stops.slice(0, p).concat([{ ...s, slot: slotAt(d.stops, p) }], d.stops.slice(p));
        if (!fitsAt(s, times(trial, c.sunset, cc)[p].start, c)) continue;
        const bad = badness(trial, c, cc);
        if (bad >= before) continue;
        const sc = bad * 100 + Math.abs(p - k);
        if (sc < score) { score = sc; best = p; }
      }
      if (best >= 0) {
        s.slot = slotAt(d.stops, best);
        d.stops.splice(best, 0, s);
        out.push({ name: s.name, day: di, to: 'open time' });
      } else if (s.role !== 'visit') {
        out.push({ name: s.name, day: di, to: 'removed (shut all day for this plan)' });
      } else {
        d.stops.splice(k, 0, s);
        break;
      }
    }
  });
  return out;
}

module.exports = { calendar, calendarLines, times, windowOf, check, fixSunsets, fitTimes, closedOn, DINNER };
