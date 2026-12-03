/* OTATAM map: a branded vector map (OpenFreeMap tiles drawn with MapLibre GL, free and keyless)
   in OTATAM greens, with an in-car look. Two themes: "night" (deep forest green, glowing routes, the default)
   and "day" (soft land, white streets). Lime highways in both, labels in the app language, optional 3D buildings.
   Browsers without WebGL keep the plain OpenStreetMap map (Leaflet). */
(function () {
  const OT = window.OT;
  const VER = '5.24.0';
  const CDNS = [`https://unpkg.com/maplibre-gl@${VER}/dist/`, `https://cdn.jsdelivr.net/npm/maplibre-gl@${VER}/dist/`];

  /* ---------- loading the map engine (only when a map is first shown) ---------- */
  function webgl() {
    try { const c = document.createElement('canvas'); return !!(window.WebGLRenderingContext && (c.getContext('webgl2') || c.getContext('webgl'))); } catch { return false; }
  }
  function add(tag, attrs, ms = 15000) {
    return new Promise((res, rej) => {
      const el = Object.assign(document.createElement(tag), attrs);
      const timer = setTimeout(() => { el.remove(); rej(new Error('timeout')); }, ms);
      el.onload = () => { clearTimeout(timer); res(el); };
      el.onerror = () => { clearTimeout(timer); el.remove(); rej(new Error('load')); };
      document.head.appendChild(el);
    });
  }
  let loading = null;
  // Resolves to maplibregl, or null when this browser should keep the raster map.
  OT.mapLib = function () {
    if (loading) return loading;
    if (window.maplibregl) return (loading = Promise.resolve(window.maplibregl));
    if (!webgl() || /[?&]map=basic\b/.test(location.search)) return (loading = Promise.resolve(null));
    loading = (async () => {
      for (const base of CDNS) {
        try {
          await Promise.all([add('script', { src: base + 'maplibre-gl.js', async: true, crossOrigin: 'anonymous' }), add('link', { rel: 'stylesheet', href: base + 'maplibre-gl.css', crossOrigin: 'anonymous' })]);
          if (window.maplibregl) return window.maplibregl;
        } catch { /* try the next CDN */ }
      }
      return null;
    })();
    return loading;
  };

  /* ---------- the OTATAM style ---------- */
  const DAY = {
    land: '#eef3ec', urban: '#e7eee5', industrial: '#e8eae2', retail: '#ecefe5',
    park: '#cfe8c5', wood: '#c6e2bb', grass: '#d6ecca', farm: '#e8f0e0', wet: '#d4e9de', sand: '#f3ecd4', ice: '#f4f8f8', rock: '#e5e9e3',
    cemetery: '#d8e7d2', school: '#f0ebdc', hospital: '#f2e5e3', pitch: '#cbe6c2',
    water: '#a6d6e2', waterText: '#3b7b8b', waterHalo: 'rgba(255,255,255,.7)',
    building: '#e1e8df', buildingLine: '#d2dbd0', building3d: '#e4ebe2', aeroway: '#e3e9e2', runway: '#d4ddd4', area: '#f8faf6',
    road: '#ffffff', major: '#ffffff', roadCase: '#d8e0d6', majorCase: '#c6d1c5', tunnel: '#f3f6f1',
    mw: '#dcf28d', mwCase: '#a7c35a', trunk: '#ecf8bb', trunkCase: '#bdd282',
    path: '#b5c6b3', rail: '#bcc7be', ferry: '#6fa8ba', boundary: '#94a99d', state: '#bfcdc4',
    text: '#1d3a31', text2: '#4b665b', text3: '#71877d', roadText: '#5a6e65', halo: 'rgba(255,255,255,.94)'
  };
  const NIGHT = {
    land: '#11261e', urban: '#142b22', industrial: '#162a23', retail: '#172e25',
    park: '#173f2c', wood: '#163b29', grass: '#173d2b', farm: '#142a21', wet: '#13342b', sand: '#28301f', ice: '#1e302b', rock: '#1b2b25',
    cemetery: '#173628', school: '#1c2f26', hospital: '#2a2627', pitch: '#19432e',
    water: '#0b3341', waterText: '#72b8c8', waterHalo: 'rgba(11,51,65,.8)',
    building: '#1a3328', buildingLine: '#21402f', building3d: '#25463a', aeroway: '#19302a', runway: '#24402f', area: '#1d382d',
    road: '#28473a', major: '#3a6153', roadCase: '#0d1f18', majorCase: '#0b1a14', tunnel: '#1d362c',
    mw: '#c2e065', mwCase: '#3d5820', trunk: '#93b44e', trunkCase: '#33491d',
    path: '#3b5c4e', rail: '#36504a', ferry: '#3f8ea3', boundary: '#5c7c6e', state: '#3b584c',
    text: '#e8f2ec', text2: '#bfd3c8', text3: '#8ca99b', roadText: '#a5bdb1', halo: 'rgba(13,31,24,.92)'
  };
  OT.MAP_NIGHT = NIGHT; OT.MAP_DAY = DAY;
  // Viewer's map choices: theme (night/day) and 3D buildings. Kept on this device.
  OT.mapPrefs = () => Object.assign({ theme: 'night', d3: false }, OT.LS.get('otatam_map', {}) || {});
  OT.setMapPrefs = p => OT.LS.set('otatam_map', Object.assign(OT.mapPrefs(), p));
  const R = ['Noto Sans Regular'], B = ['Noto Sans Bold'], IT = ['Noto Sans Italic'];
  const Z = (pairs, base = 1.4) => ['interpolate', ['exponential', base], ['zoom'], ...pairs.flat()];
  const LIN = pairs => ['interpolate', ['linear'], ['zoom'], ...pairs.flat()];
  const CLS = ['to-string', ['get', 'class']];
  const BR = ['to-string', ['get', 'brunnel']];
  const isCls = list => ['match', CLS, list, true, false];
  const LINE = ['match', ['geometry-type'], ['LineString', 'MultiLineString'], true, false];
  const POLY = ['match', ['geometry-type'], ['Polygon', 'MultiPolygon'], true, false];
  const POINT = ['match', ['geometry-type'], ['Point', 'MultiPoint'], true, false];
  // Pedestrian streets draw like small streets (old towns stay readable); other paths are dashed.
  const KEY = ['case', ['all', ['==', CLS, 'path'], ['==', ['to-string', ['get', 'subclass']], 'pedestrian']], 'minor', CLS];

  const RDS = C => [
    { k: 'service', c: ['service', 'track'], f: C.road, s: C.roadCase, z: 13, w: [[14, .6], [16, 3], [18, 7], [20, 14]], cw: [[14, 1.1], [16, 4.4], [18, 9], [20, 16.5]] },
    { k: 'minor', c: ['minor'], f: C.road, s: C.roadCase, z: 11, w: [[12, .5], [14, 2], [16, 6], [18, 13], [20, 24]], cw: [[12, .9], [14, 3.2], [16, 7.8], [18, 15.5], [20, 27]] },
    { k: 'sec', c: ['secondary', 'tertiary'], f: C.major, s: C.majorCase, z: 8, w: [[9, .5], [12, 1.4], [14, 3.8], [16, 8.5], [18, 17], [20, 31]], cw: [[9, 1], [12, 2.5], [14, 5.6], [16, 10.8], [18, 20], [20, 35]] },
    { k: 'pri', c: ['primary'], f: C.major, s: C.majorCase, z: 6, w: [[7, .5], [10, 1.2], [12, 2.3], [14, 5], [16, 10.5], [18, 21], [20, 37]], cw: [[7, .9], [10, 2.2], [12, 3.7], [14, 7], [16, 13], [18, 24.5], [20, 41]] },
    { k: 'trunk', c: ['trunk'], f: C.trunk, s: C.trunkCase, z: 5, w: [[5, .5], [8, 1.1], [10, 1.8], [12, 3], [14, 5.6], [16, 11], [18, 22], [20, 40]], cw: [[5, 1], [8, 2], [10, 3], [12, 4.6], [14, 7.8], [16, 13.8], [18, 25.5], [20, 44]] },
    { k: 'mw', c: ['motorway'], f: C.mw, s: C.mwCase, z: 4, w: [[4, .6], [8, 1.3], [10, 2], [12, 3.4], [14, 6.2], [16, 12], [18, 24], [20, 43]], cw: [[4, 1.1], [8, 2.3], [10, 3.3], [12, 5.2], [14, 8.6], [16, 15], [18, 27.5], [20, 47]] }
  ];
  function roads(tier, C) {
    const RD = RDS(C);
    const br = tier === 'road' ? ['!', ['match', BR, ['tunnel', 'bridge'], true, false]] : ['==', BR, tier];
    const f = g => ['all', LINE, br, ['match', KEY, g.c, true, false]];
    const L = { 'line-cap': tier === 'road' ? 'round' : 'butt', 'line-join': 'round' };
    const src = { type: 'line', source: 'openmaptiles', 'source-layer': 'transportation' };
    return [
      ...RD.map(g => ({ id: `${tier}-${g.k}-case`, ...src, minzoom: g.z, filter: f(g), layout: L, paint: Object.assign({ 'line-color': g.s, 'line-width': Z(g.cw) }, tier === 'tunnel' ? { 'line-dasharray': [.6, .4], 'line-opacity': .75 } : {}) })),
      ...RD.map(g => ({ id: `${tier}-${g.k}`, ...src, minzoom: g.z, filter: f(g), layout: L, paint: { 'line-color': tier === 'tunnel' ? C.tunnel : g.f, 'line-width': Z(g.w) } }))
    ];
  }

  OT.mapStyle = function (lang, theme) {
    const C = theme === 'day' ? DAY : NIGHT;
    const name = lang === 'bg'
      ? ['coalesce', ['get', 'name:bg'], ['get', 'name:latin'], ['get', 'name']]
      : ['coalesce', ['get', 'name:en'], ['get', 'name_en'], ['get', 'name:latin'], ['get', 'name']];
    const halo = { 'text-halo-color': C.halo, 'text-halo-width': 1.6, 'text-halo-blur': .4 };
    const omt = (id, type, layer, rest) => Object.assign({ id, type, source: 'openmaptiles', 'source-layer': layer }, rest);
    return {
      version: 8,
      name: 'OTATAM ' + (theme === 'day' ? 'Day' : 'Night'),
      transition: { duration: 0, delay: 0 },
      glyphs: 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf',
      sources: {
        openmaptiles: {
          type: 'vector', url: 'https://tiles.openfreemap.org/planet',
          attribution: '<a href="https://openfreemap.org" target="_blank" rel="noopener">OpenFreeMap</a> <a href="https://www.openmaptiles.org/" target="_blank" rel="noopener">© OpenMapTiles</a> Data from <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>'
        }
      },
      layers: [
        { id: 'background', type: 'background', paint: { 'background-color': C.land } },
        omt('landcover', 'fill', 'landcover', { paint: { 'fill-color': ['match', CLS, 'wood', C.wood, 'grass', C.grass, 'wetland', C.wet, 'sand', C.sand, 'ice', C.ice, 'farmland', C.farm, 'rock', C.rock, C.grass], 'fill-opacity': LIN([[4, .55], [10, .8], [15, .9]]) } }),
        omt('landuse', 'fill', 'landuse', {
          filter: isCls(['residential', 'suburb', 'quarter', 'neighbourhood', 'commercial', 'retail', 'industrial', 'railway', 'garages', 'cemetery', 'hospital', 'school', 'university', 'college', 'kindergarten', 'stadium', 'pitch', 'playground', 'track', 'theme_park', 'zoo']),
          paint: {
            'fill-color': ['match', CLS, ['residential', 'suburb', 'quarter', 'neighbourhood'], C.urban, ['commercial', 'retail'], C.retail, ['industrial', 'railway', 'garages'], C.industrial, 'cemetery', C.cemetery, 'hospital', C.hospital, ['school', 'university', 'college', 'kindergarten'], C.school, ['theme_park', 'zoo'], C.park, C.pitch],
            'fill-opacity': LIN([[8, .6], [12, .95]])
          }
        }),
        omt('park', 'fill', 'park', { paint: { 'fill-color': C.park, 'fill-opacity': LIN([[5, .45], [11, .85]]) } }),
        omt('water', 'fill', 'water', { filter: ['!=', BR, 'tunnel'], paint: { 'fill-color': C.water } }),
        omt('river', 'line', 'waterway', { minzoom: 8, filter: ['all', ['!=', BR, 'tunnel'], isCls(['river', 'canal'])], layout: { 'line-cap': 'round' }, paint: { 'line-color': C.water, 'line-width': Z([[8, .6], [12, 1.6], [16, 5], [20, 14]]) } }),
        omt('stream', 'line', 'waterway', { minzoom: 13, filter: ['all', ['!=', BR, 'tunnel'], ['!', isCls(['river', 'canal'])]], layout: { 'line-cap': 'round' }, paint: { 'line-color': C.water, 'line-width': Z([[13, .5], [16, 1.4], [20, 4]]) } }),
        omt('aeroway-area', 'fill', 'aeroway', { minzoom: 11, filter: POLY, paint: { 'fill-color': C.aeroway } }),
        omt('aeroway-runway', 'line', 'aeroway', { minzoom: 11, filter: ['all', LINE, isCls(['runway', 'taxiway'])], paint: { 'line-color': C.runway, 'line-width': Z([[11, 1], [14, 6], [18, 40]]) } }),
        omt('building', 'fill', 'building', { minzoom: 14, paint: { 'fill-color': C.building, 'fill-outline-color': C.buildingLine, 'fill-opacity': LIN([[14, 0], [15, 1]]) } }),
        // 3D buildings, shown when the viewer turns 3D on (and in the tilted place view).
        omt('building-3d', 'fill-extrusion', 'building', { minzoom: 14, layout: { visibility: 'none' }, paint: { 'fill-extrusion-color': C.building3d, 'fill-extrusion-height': ['interpolate', ['linear'], ['zoom'], 14, 0, 15.5, ['to-number', ['get', 'render_height'], 8]], 'fill-extrusion-base': ['interpolate', ['linear'], ['zoom'], 14, 0, 15.5, ['to-number', ['get', 'render_min_height'], 0]], 'fill-extrusion-opacity': .88 } }),
        ...roads('tunnel', C),
        omt('road-area', 'fill', 'transportation', { minzoom: 13, filter: POLY, paint: { 'fill-color': C.area, 'fill-opacity': .9 } }),
        omt('path', 'line', 'transportation', { minzoom: 14, filter: ['all', LINE, ['==', KEY, 'path']], layout: { 'line-join': 'round' }, paint: { 'line-color': C.path, 'line-width': Z([[14, .7], [16, 1.4], [18, 2.4], [20, 4]]), 'line-dasharray': [2, 1.2] } }),
        ...roads('road', C),
        omt('rail', 'line', 'transportation', { minzoom: 9, filter: ['all', LINE, isCls(['rail', 'transit']), ['!=', BR, 'tunnel']], paint: { 'line-color': C.rail, 'line-width': Z([[9, .5], [14, 1.2], [18, 2.4]]) } }),
        omt('rail-hatch', 'line', 'transportation', { minzoom: 14, filter: ['all', LINE, isCls(['rail', 'transit']), ['!=', BR, 'tunnel']], paint: { 'line-color': C.rail, 'line-width': Z([[14, 3], [18, 6]]), 'line-dasharray': [.15, 6] } }),
        omt('ferry', 'line', 'transportation', { minzoom: 8, filter: ['all', LINE, ['==', CLS, 'ferry']], paint: { 'line-color': C.ferry, 'line-width': 1.2, 'line-dasharray': [2, 2], 'line-opacity': .8 } }),
        ...roads('bridge', C),
        omt('boundary-state', 'line', 'boundary', { minzoom: 5, filter: ['all', ['==', ['get', 'admin_level'], 4], ['!=', ['get', 'maritime'], 1]], paint: { 'line-color': C.state, 'line-width': LIN([[5, .6], [12, 1.2]]), 'line-dasharray': [2, 2] } }),
        omt('boundary-country', 'line', 'boundary', { filter: ['all', ['==', ['get', 'admin_level'], 2], ['!=', ['get', 'maritime'], 1]], paint: { 'line-color': C.boundary, 'line-width': LIN([[3, .6], [8, 1.4], [14, 2]]), 'line-dasharray': [3, 2] } }),
        omt('waterway-name', 'symbol', 'waterway', { minzoom: 13, filter: ['has', 'name'], layout: { 'text-field': name, 'text-font': IT, 'text-size': 11, 'symbol-placement': 'line', 'text-letter-spacing': .05 }, paint: { 'text-color': C.waterText, 'text-halo-color': C.waterHalo, 'text-halo-width': 1.2 } }),
        omt('water-name-line', 'symbol', 'water_name', { filter: LINE, layout: { 'text-field': name, 'text-font': IT, 'text-size': LIN([[8, 11], [14, 13]]), 'symbol-placement': 'line', 'text-letter-spacing': .08 }, paint: { 'text-color': C.waterText, 'text-halo-color': C.waterHalo, 'text-halo-width': 1.2 } }),
        omt('water-name', 'symbol', 'water_name', { filter: POINT, layout: { 'text-field': name, 'text-font': IT, 'text-size': LIN([[2, 11], [8, 13], [14, 15]]), 'text-max-width': 7, 'text-letter-spacing': .08 }, paint: { 'text-color': C.waterText, 'text-halo-color': C.waterHalo, 'text-halo-width': 1.2 } }),
        omt('road-name-minor', 'symbol', 'transportation_name', { minzoom: 15.5, filter: isCls(['minor', 'service', 'path']), layout: { 'text-field': name, 'text-font': R, 'text-size': LIN([[15, 10.5], [18, 12.5]]), 'symbol-placement': 'line', 'text-rotation-alignment': 'map' }, paint: Object.assign({ 'text-color': C.roadText }, halo) }),
        omt('road-name', 'symbol', 'transportation_name', { minzoom: 12.5, filter: isCls(['motorway', 'trunk', 'primary', 'secondary', 'tertiary']), layout: { 'text-field': name, 'text-font': R, 'text-size': LIN([[13, 10.5], [17, 13]]), 'symbol-placement': 'line', 'text-rotation-alignment': 'map', 'symbol-spacing': 320 }, paint: Object.assign({ 'text-color': C.roadText }, halo) }),
        omt('poi', 'symbol', 'poi', { minzoom: 15.5, filter: ['all', ['has', 'name'], isCls(['attraction', 'museum', 'castle', 'monument', 'place_of_worship', 'theatre', 'stadium', 'zoo', 'park', 'railway', 'ferry_terminal'])], layout: { 'text-field': name, 'text-font': IT, 'text-size': 11, 'text-max-width': 8, 'symbol-sort-key': ['to-number', ['get', 'rank'], 99] }, paint: Object.assign({ 'text-color': C.text3 }, halo) }),
        omt('place-neighbourhood', 'symbol', 'place', { minzoom: 12, maxzoom: 17, filter: isCls(['suburb', 'quarter', 'neighbourhood']), layout: { 'text-field': name, 'text-font': B, 'text-size': LIN([[12, 9.5], [16, 12]]), 'text-transform': 'uppercase', 'text-letter-spacing': .14, 'text-max-width': 8 }, paint: Object.assign({ 'text-color': C.text3 }, halo) }),
        omt('place-village', 'symbol', 'place', { minzoom: 10, maxzoom: 16, filter: isCls(['village', 'hamlet', 'island']), layout: { 'text-field': name, 'text-font': R, 'text-size': LIN([[10, 10.5], [14, 13]]), 'text-max-width': 8 }, paint: Object.assign({ 'text-color': C.text2 }, halo) }),
        omt('place-town', 'symbol', 'place', { minzoom: 7, maxzoom: 15, filter: ['==', CLS, 'town'], layout: { 'text-field': name, 'text-font': B, 'text-size': LIN([[7, 10.5], [11, 13], [14, 16]]), 'text-max-width': 8 }, paint: Object.assign({ 'text-color': C.text }, halo) }),
        omt('place-city', 'symbol', 'place', { minzoom: 4, maxzoom: 15, filter: ['==', CLS, 'city'], layout: { 'text-field': name, 'text-font': B, 'text-size': LIN([[4, 11], [8, 14], [12, 19], [14, 21]]), 'text-max-width': 8, 'symbol-sort-key': ['to-number', ['get', 'rank'], 99] }, paint: Object.assign({ 'text-color': C.text }, halo, { 'text-halo-width': 2 }) }),
        omt('place-state', 'symbol', 'place', { minzoom: 4, maxzoom: 8, filter: isCls(['state', 'province']), layout: { 'text-field': name, 'text-font': B, 'text-size': 10.5, 'text-transform': 'uppercase', 'text-letter-spacing': .15, 'text-max-width': 8 }, paint: Object.assign({ 'text-color': C.text3 }, halo) }),
        omt('place-country', 'symbol', 'place', { maxzoom: 7, filter: ['==', CLS, 'country'], layout: { 'text-field': name, 'text-font': B, 'text-size': LIN([[2, 11], [6, 15]]), 'text-max-width': 7, 'text-letter-spacing': .05 }, paint: Object.assign({ 'text-color': C.text2 }, halo, { 'text-halo-width': 2 }) })
      ]
    };
  };

  /* ---------- images drawn on the fly (route arrows, label pills) ---------- */
  function img(w, h, draw) {
    const s = 2, c = document.createElement('canvas');
    c.width = w * s; c.height = h * s;
    const x = c.getContext('2d'); x.scale(s, s); draw(x);
    return x.getImageData(0, 0, w * s, h * s);
  }
  function addImages(m) {
    if (!m.hasImage('ot-arrow')) m.addImage('ot-arrow', img(20, 20, x => {
      x.strokeStyle = '#fff'; x.lineWidth = 2.8; x.lineCap = 'round'; x.lineJoin = 'round';
      x.beginPath(); x.moveTo(7.5, 5.5); x.lineTo(13, 10); x.lineTo(7.5, 14.5); x.stroke();
    }), { pixelRatio: 2 });
    if (!m.hasImage('ot-pill')) m.addImage('ot-pill', img(20, 20, x => {
      const r = 8, a = .5, b = 19.5;
      x.beginPath(); x.moveTo(a + r, a); x.lineTo(b - r, a); x.arcTo(b, a, b, a + r, r); x.lineTo(b, b - r); x.arcTo(b, b, b - r, b, r); x.lineTo(a + r, b); x.arcTo(a, b, a, b - r, r); x.lineTo(a, a + r); x.arcTo(a, a, a + r, a, r); x.closePath();
      x.fillStyle = 'rgba(255,255,255,.97)'; x.fill(); x.strokeStyle = 'rgba(29,58,49,.16)'; x.lineWidth = 1; x.stroke();
    }), { pixelRatio: 2, stretchX: [[18, 22]], stretchY: [[18, 22]] });
    if (!m.hasImage('ot-pill-dark')) m.addImage('ot-pill-dark', img(20, 20, x => {
      const r = 8, a = .5, b = 19.5;
      x.beginPath(); x.moveTo(a + r, a); x.lineTo(b - r, a); x.arcTo(b, a, b, a + r, r); x.lineTo(b, b - r); x.arcTo(b, b, b - r, b, r); x.lineTo(a + r, b); x.arcTo(a, b, a, b - r, r); x.lineTo(a, a + r); x.arcTo(a, a, a + r, a, r); x.closePath();
      x.fillStyle = 'rgba(23,63,51,.94)'; x.fill(); x.strokeStyle = 'rgba(223,249,143,.45)'; x.lineWidth = 1; x.stroke();
    }), { pixelRatio: 2, stretchX: [[18, 22]], stretchY: [[18, 22]] });
  }

  // A map in the OTATAM style. North stays up; tilt comes only from the 3D button, so routes read the same way.
  OT.vmap = function (el, opts = {}) {
    const theme = OT.mapPrefs().theme;
    el.classList.toggle('map-night', theme !== 'day');
    const m = new window.maplibregl.Map(Object.assign({
      container: el, style: OT.mapStyle(OT.lang, theme), attributionControl: { compact: true },
      dragRotate: false, pitchWithRotate: false, touchPitch: false, maxPitch: 60, fadeDuration: 180
    }, opts));
    m.otTheme = theme;
    if (m.touchZoomRotate) m.touchZoomRotate.disableRotation();
    if (m.keyboard && m.keyboard.disableRotation) m.keyboard.disableRotation();
    m.on('load', () => addImages(m));
    m.on('styleimagemissing', () => addImages(m));
    return m;
  };
})();
