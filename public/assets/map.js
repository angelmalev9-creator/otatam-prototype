/* OTATAM map: a vector map (OpenFreeMap tiles drawn with MapLibre GL, free and keyless). Three themes:
   "real" (the default: a realistic 3D world like an open-world game — real hills and mountains, buildings in
   real-world colours by height, warm sunlight, a sky with a glowing horizon, a globe when zoomed far out),
   "day" (OTATAM greens, lime highways) and "night" (deep forest green, glowing routes). Labels in the app
   language. Browsers without WebGL keep the plain OpenStreetMap map (Leaflet). */
(function () {
  const OT = window.OT;
  const VER = '5.24.0';
  // Elevation tiles for 3D hills and mountains: AWS Terrain Tiles (public AWS Open Data, free, no key).
  const DEM = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png';
  const DEM_CREDIT = '<a href="https://github.com/tilezen/joerd/blob/master/docs/attribution.md" target="_blank" rel="noopener">Terrain: Mapzen / AWS Open Data</a>';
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

  /* ---------- the OTATAM styles ---------- */
  // Height of a building in metres (OpenMapTiles render_height), for its colour in 3D.
  const HEIGHT = ['to-number', ['get', 'render_height'], 8];
  // Real: what the place looks like from a helicopter on a clear late afternoon. Sandstone and plaster towns,
  // grey asphalt, yellow motorways, deep blue sea, rich greens, warm sunlight from the south-west, a blue sky
  // fading to a golden horizon. Low houses are warm plaster; towers turn to concrete and blue glass.
  const REAL = {
    land: '#ebe4d6', urban: '#e3dbcc', industrial: '#dcd7cd', retail: '#e8ddcd',
    park: '#93c972', wood: '#6fb058', grass: '#acd68a', farm: '#dde4b8', wet: '#9fd0bd', sand: '#efdcab', ice: '#ffffff', rock: '#d6cfc2',
    cemetery: '#b2d29b', school: '#ece1cc', hospital: '#efd9d3', pitch: '#86c264',
    water: '#2f9fd8', waterText: '#0b4f78', waterHalo: 'rgba(255,255,255,.75)',
    building: '#d9cfbf', buildingLine: '#c4b8a5',
    building3d: ['interpolate', ['linear'], HEIGHT, 0, '#efe5d3', 10, '#e6dac6', 25, '#d8d3ca', 60, '#c3cbd2', 120, '#a9bccd', 250, '#93abc4'],
    // Facades with windows: houses, plastered blocks, then glass towers; roofs in terracotta, gravel and steel.
    facade: ['step', HEIGHT, 'ot-win-house', 12, 'ot-win-block', 35, 'ot-win-glass'],
    roof: ['step', HEIGHT, '#c98b66', 12, '#cdc5b8', 35, '#a7b3bd'],
    aeroway: '#dcd6ca', runway: '#a7a59f', area: '#f2eee6',
    road: '#fbfaf7', major: '#ffffff', roadCase: '#bdb4a5', majorCase: '#a99f8f', tunnel: '#efebe4',
    mw: '#f4c24f', mwCase: '#b9861d', trunk: '#f8d77f', trunkCase: '#c89f3c',
    path: '#c2b398', rail: '#97928a', ferry: '#1b78ad', boundary: '#9a8fa6', state: '#c9bfb0',
    text: '#26231e', text2: '#4a443b', text3: '#776e61', roadText: '#433e36', halo: 'rgba(255,255,255,.93)',
    sky: { 'sky-color': '#3f95e3', 'horizon-color': '#ffd2a1', 'fog-color': '#f4e6d2', 'sky-horizon-blend': .5, 'horizon-fog-blend': .55, 'fog-ground-blend': .45, 'atmosphere-blend': ['interpolate', ['linear'], ['zoom'], 0, 1, 5, 1, 8, 0] },
    light: { anchor: 'map', color: '#fff0d9', intensity: .45, position: [1.15, 215, 40] },
    hill: { 'hillshade-shadow-color': '#4f3f2e', 'hillshade-highlight-color': '#fff8ea', 'hillshade-accent-color': '#7a6a55', 'hillshade-exaggeration': .38, 'hillshade-illumination-direction': 300 },
    relief: { 'raster-opacity': ['interpolate', ['linear'], ['zoom'], 0, .9, 6, .55, 8, 0], 'raster-saturation': .2, 'raster-contrast': .08 },
    exag: 1.35
  };
  // Day: bright and sunny, in OTATAM's own colours: mint land, rich greens, teal water, white streets,
  // lime highways (the brand accent), forest-green text, and a teal sky with soft haze when the map is tilted.
  const DAY = {
    land: '#edf5ea', urban: '#e5efe1', industrial: '#e3eadf', retail: '#e9f0e0',
    park: '#aee09a', wood: '#97d686', grass: '#c3ebb0', farm: '#e3f1cf', wet: '#b5e3d2', sand: '#f4ecc8', ice: '#ffffff', rock: '#dfe6dc',
    cemetery: '#c6e6b8', school: '#eef0dc', hospital: '#f5e2df', pitch: '#aee09a',
    water: '#8fd4e8', waterText: '#1c6a7e', waterHalo: 'rgba(255,255,255,.8)',
    building: '#dce8d8', buildingLine: '#c9d9c4', building3d: '#eef5eb', aeroway: '#e4ece0', runway: '#cfdbcb', area: '#f8fbf6',
    road: '#ffffff', major: '#ffffff', roadCase: '#d0dccd', majorCase: '#bccbb8', tunnel: '#f1f6ef',
    mw: '#dff98f', mwCase: '#9fc24a', trunk: '#ecfcbf', trunkCase: '#b9d47a',
    path: '#b3c9ae', rail: '#b9c7b8', ferry: '#2b8fae', boundary: '#8aa597', state: '#bfd0c4',
    text: '#173f33', text2: '#3c5e51', text3: '#6a8679', roadText: '#4f6a5f', halo: 'rgba(255,255,255,.95)',
    sky: { 'sky-color': '#6cc4dc', 'horizon-color': '#e2f5ee', 'fog-color': '#edf5ea', 'sky-horizon-blend': .55, 'horizon-fog-blend': .6, 'fog-ground-blend': .35 },
    relief: { 'raster-opacity': ['interpolate', ['linear'], ['zoom'], 0, .8, 6, .5, 8, 0], 'raster-saturation': .1, 'raster-contrast': .05 },
    light: { anchor: 'map', color: '#ffffff', intensity: .35, position: [1.15, 210, 35] },
    hill: { 'hillshade-shadow-color': '#3f6b55', 'hillshade-highlight-color': '#ffffff', 'hillshade-accent-color': '#5d8a72', 'hillshade-exaggeration': .3, 'hillshade-illumination-direction': 300 },
    exag: 1.3
  };
  const NIGHT = {
    land: '#11261e', urban: '#142b22', industrial: '#162a23', retail: '#172e25',
    park: '#173f2c', wood: '#163b29', grass: '#173d2b', farm: '#142a21', wet: '#13342b', sand: '#28301f', ice: '#1e302b', rock: '#1b2b25',
    cemetery: '#173628', school: '#1c2f26', hospital: '#2a2627', pitch: '#19432e',
    water: '#0b3341', waterText: '#72b8c8', waterHalo: 'rgba(11,51,65,.8)',
    building: '#1a3328', buildingLine: '#21402f', building3d: '#25463a',
    // At night the windows are lit.
    facade: ['step', HEIGHT, 'ot-win-night-low', 35, 'ot-win-night'],
    roof: '#1b2e26', aeroway: '#19302a', runway: '#24402f', area: '#1d382d',
    road: '#28473a', major: '#3a6153', roadCase: '#0d1f18', majorCase: '#0b1a14', tunnel: '#1d362c',
    mw: '#c2e065', mwCase: '#3d5820', trunk: '#93b44e', trunkCase: '#33491d',
    path: '#3b5c4e', rail: '#36504a', ferry: '#3f8ea3', boundary: '#5c7c6e', state: '#3b584c',
    text: '#e8f2ec', text2: '#bfd3c8', text3: '#8ca99b', roadText: '#a5bdb1', halo: 'rgba(13,31,24,.92)',
    sky: { 'sky-color': '#0a1c26', 'horizon-color': '#1d3d45', 'fog-color': '#11261e', 'sky-horizon-blend': .6, 'horizon-fog-blend': .7, 'fog-ground-blend': .4 },
    relief: { 'raster-opacity': ['interpolate', ['linear'], ['zoom'], 0, .5, 6, .3, 8, 0], 'raster-saturation': -.4, 'raster-brightness-max': .35 },
    light: { anchor: 'map', color: '#b9d8ff', intensity: .28, position: [1.15, 40, 50] },
    hill: { 'hillshade-shadow-color': '#04100c', 'hillshade-highlight-color': '#2c5a46', 'hillshade-accent-color': '#0a1f17', 'hillshade-exaggeration': .3, 'hillshade-illumination-direction': 300 },
    exag: 1.3
  };
  OT.MAP_NIGHT = NIGHT; OT.MAP_DAY = DAY; OT.MAP_REAL = REAL;
  const THEMES = { real: REAL, day: DAY, night: NIGHT };
  // Viewer's map choices: theme (real/day/night) and 3D (tilt, buildings, hills). Kept on this device.
  // (New key: everyone starts on the realistic 3D map.)
  OT.mapPrefs = () => { const p = Object.assign({ theme: 'real', d3: true }, OT.LS.get('otatam_map3', {}) || {}); if (!THEMES[p.theme]) p.theme = 'real'; return p; };
  OT.setMapPrefs = p => OT.LS.set('otatam_map3', Object.assign(OT.mapPrefs(), p));
  OT.MAP_THEMES = ['real', 'day', 'night'];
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
    const C = THEMES[theme] || REAL;
    const name = lang === 'bg'
      ? ['coalesce', ['get', 'name:bg'], ['get', 'name:latin'], ['get', 'name']]
      : ['coalesce', ['get', 'name:en'], ['get', 'name_en'], ['get', 'name:latin'], ['get', 'name']];
    const halo = { 'text-halo-color': C.halo, 'text-halo-width': 1.6, 'text-halo-blur': .4 };
    const omt = (id, type, layer, rest) => Object.assign({ id, type, source: 'openmaptiles', 'source-layer': layer }, rest);
    return {
      version: 8,
      name: 'OTATAM ' + ({ real: 'Real', day: 'Day', night: 'Night' }[theme] || 'Real'),
      transition: { duration: 0, delay: 0 },
      // A globe when zoomed far out (the whole trip from space), flat at city zoom.
      projection: { type: 'globe' },
      sky: C.sky,
      light: C.light,
      glyphs: 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf',
      sources: {
        // Shaded relief for the far-out view (Natural Earth, from OpenFreeMap); it fades out before city zooms.
        relief: { type: 'raster', tiles: ['https://tiles.openfreemap.org/natural_earth/ne2sr/{z}/{x}/{y}.png'], tileSize: 256, maxzoom: 6, attribution: 'Natural Earth' },
        // Real hills and mountains: AWS Terrain Tiles (Mapzen terrarium, public AWS Open Data, free, no key).
        // One source raises the ground in 3D, a second one shades the slopes.
        dem: { type: 'raster-dem', tiles: [DEM], encoding: 'terrarium', tileSize: 256, maxzoom: 15, attribution: DEM_CREDIT },
        hills: { type: 'raster-dem', tiles: [DEM], encoding: 'terrarium', tileSize: 256, maxzoom: 15 },
        openmaptiles: {
          type: 'vector', url: 'https://tiles.openfreemap.org/planet',
          attribution: '<a href="https://openfreemap.org" target="_blank" rel="noopener">OpenFreeMap</a> <a href="https://www.openmaptiles.org/" target="_blank" rel="noopener">© OpenMapTiles</a> Data from <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>'
        }
      },
      layers: [
        { id: 'background', type: 'background', paint: { 'background-color': C.land } },
        { id: 'relief', type: 'raster', source: 'relief', maxzoom: 8, paint: C.relief },
        omt('landcover', 'fill', 'landcover', { paint: { 'fill-color': ['match', CLS, 'wood', C.wood, 'grass', C.grass, 'wetland', C.wet, 'sand', C.sand, 'ice', C.ice, 'farmland', C.farm, 'rock', C.rock, C.grass], 'fill-opacity': LIN([[4, .55], [10, .8], [15, .9]]) } }),
        omt('landuse', 'fill', 'landuse', {
          filter: isCls(['residential', 'suburb', 'quarter', 'neighbourhood', 'commercial', 'retail', 'industrial', 'railway', 'garages', 'cemetery', 'hospital', 'school', 'university', 'college', 'kindergarten', 'stadium', 'pitch', 'playground', 'track', 'theme_park', 'zoo']),
          paint: {
            'fill-color': ['match', CLS, ['residential', 'suburb', 'quarter', 'neighbourhood'], C.urban, ['commercial', 'retail'], C.retail, ['industrial', 'railway', 'garages'], C.industrial, 'cemetery', C.cemetery, 'hospital', C.hospital, ['school', 'university', 'college', 'kindergarten'], C.school, ['theme_park', 'zoo'], C.park, C.pitch],
            'fill-opacity': LIN([[8, .6], [12, .95]])
          }
        }),
        omt('park', 'fill', 'park', { paint: { 'fill-color': C.park, 'fill-opacity': LIN([[5, .45], [11, .85]]) } }),
        { id: 'hillshade', type: 'hillshade', source: 'hills', minzoom: 5, paint: C.hill },
        omt('water', 'fill', 'water', { filter: ['!=', BR, 'tunnel'], paint: { 'fill-color': C.water } }),
        omt('river', 'line', 'waterway', { minzoom: 8, filter: ['all', ['!=', BR, 'tunnel'], isCls(['river', 'canal'])], layout: { 'line-cap': 'round' }, paint: { 'line-color': C.water, 'line-width': Z([[8, .6], [12, 1.6], [16, 5], [20, 14]]) } }),
        omt('stream', 'line', 'waterway', { minzoom: 13, filter: ['all', ['!=', BR, 'tunnel'], ['!', isCls(['river', 'canal'])]], layout: { 'line-cap': 'round' }, paint: { 'line-color': C.water, 'line-width': Z([[13, .5], [16, 1.4], [20, 4]]) } }),
        omt('aeroway-area', 'fill', 'aeroway', { minzoom: 11, filter: POLY, paint: { 'fill-color': C.aeroway } }),
        omt('aeroway-runway', 'line', 'aeroway', { minzoom: 11, filter: ['all', LINE, isCls(['runway', 'taxiway'])], paint: { 'line-color': C.runway, 'line-width': Z([[11, 1], [14, 6], [18, 40]]) } }),
        omt('building', 'fill', 'building', { minzoom: 14, paint: { 'fill-color': C.building, 'fill-outline-color': C.buildingLine, 'fill-opacity': LIN([[14, 0], [15, 1]]) } }),
        // 3D buildings, shown when the viewer turns 3D on (and in the tilted place view).
        omt('building-3d', 'fill-extrusion', 'building', { minzoom: 13.5, layout: { visibility: 'none' }, paint: { 'fill-extrusion-color': C.building3d, 'fill-extrusion-vertical-gradient': true, 'fill-extrusion-height': ['interpolate', ['linear'], ['zoom'], 13.5, 0, 15, ['to-number', ['get', 'render_height'], 8]], 'fill-extrusion-base': ['interpolate', ['linear'], ['zoom'], 13.5, 0, 15, ['to-number', ['get', 'render_min_height'], 0]], 'fill-extrusion-opacity': theme === 'real' ? .97 : .88 } }),
        // Facades with windows (images drawn in addImages) and a roof cap on top, so the roof shows no windows.
        ...(C.facade ? [
          omt('building-facade', 'fill-extrusion', 'building', { minzoom: 15, layout: { visibility: 'none' }, paint: { 'fill-extrusion-pattern': C.facade, 'fill-extrusion-height': ['-', HEIGHT, .3], 'fill-extrusion-base': ['to-number', ['get', 'render_min_height'], 0], 'fill-extrusion-opacity': ['interpolate', ['linear'], ['zoom'], 15, 0, 15.8, 1], 'fill-extrusion-vertical-gradient': true } }),
          omt('building-roof', 'fill-extrusion', 'building', { minzoom: 15, layout: { visibility: 'none' }, paint: { 'fill-extrusion-color': C.roof, 'fill-extrusion-height': ['+', HEIGHT, .25], 'fill-extrusion-base': ['-', HEIGHT, .35], 'fill-extrusion-opacity': ['interpolate', ['linear'], ['zoom'], 15, 0, 15.8, 1] } })
        ] : []),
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
  // Facade textures for 3D buildings (one storey by one window bay each, repeated up the walls).
  // Soft edges and gentle contrast, so the windows don't shimmer on far walls.
  function facade(m, id, wall, glass, frame) {
    if (m.hasImage(id)) return;
    const w = 12, h = 12;
    m.addImage(id, img(w, h, x => {
      x.fillStyle = wall; x.fillRect(0, 0, w, h);
      const g = x.createLinearGradient(0, 3, 0, 10);
      g.addColorStop(0, glass[0]); g.addColorStop(1, glass[1]);
      x.fillStyle = frame; x.fillRect(2.5, 2.5, 7, 7.5);
      x.fillStyle = g; x.fillRect(3, 3, 6, 6.5);
    }), { pixelRatio: 2 });
  }
  function addFacades(m) {
    facade(m, 'ot-win-house', '#efe3cf', ['#a9b8c3', '#8c9daa'], '#e0d2ba');
    facade(m, 'ot-win-block', '#e2d8c8', ['#b0c0cc', '#8fa1af'], '#d3c7b3');
    if (!m.hasImage('ot-win-glass')) m.addImage('ot-win-glass', img(12, 12, x => {
      const g = x.createLinearGradient(0, 0, 12, 12);
      g.addColorStop(0, '#c9dcea'); g.addColorStop(.5, '#93afc6'); g.addColorStop(1, '#7895ad');
      x.fillStyle = g; x.fillRect(0, 0, 12, 12);
      x.fillStyle = 'rgba(70,92,112,.3)'; x.fillRect(0, 11, 12, 1); x.fillRect(11, 0, 1, 12);
      x.fillStyle = 'rgba(255,255,255,.18)'; x.fillRect(1, 1, 4, 9);
    }), { pixelRatio: 2 });
    // Night: dark walls, many windows lit warm (a 4×4 block of windows, so the lights don't repeat in stripes).
    ['ot-win-night', 'ot-win-night-low'].forEach((id, k) => {
      if (m.hasImage(id)) return;
      m.addImage(id, img(24, 24, x => {
        x.fillStyle = k ? '#22352c' : '#1c2c33'; x.fillRect(0, 0, 24, 24);
        for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) {
          const on = ((i * 7 + j * 11 + k * 5) % 10) < (k ? 4 : 6);
          x.fillStyle = on ? (((i + j) % 3) ? '#ffd27a' : '#fff0c2') : '#2f4550';
          x.fillRect(i * 6 + 1.5, j * 6 + 1.5, 3.2, 3.4);
        }
      }), { pixelRatio: 2 });
    });
  }
  function addImages(m) {
    addFacades(m);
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

  /* ---------- street routes between stops ----------
     Walking routes from the FOSSGIS OSRM server (OpenStreetMap data, free, no key). Its rules: at most one request
     a second, no heavy use, a real referrer, credit on the map. So: one request per day of stops, queued a little
     over a second apart, kept on this device for 30 days. If the browser can't reach the router, /api/search asks
     it instead (and the CDN keeps the answer). Routes follow streets and footpaths, legs too long to walk included. */
  const RT = 'https://routing.openstreetmap.de/routed-foot/route/v1/driving/';
  const RT_LS = 'otatam_routes1', RT_KEEP = 80, RT_DAYS = 30;
  const r5 = v => Math.round(Number(v) * 1e5) / 1e5;
  const rtKey = pts => pts.map(p => r5(p[0]) + ',' + r5(p[1])).join(';');
  const rtMem = new Map(), rtWait = new Map(), rtFail = new Map();
  let rtDisk = null, rtLast = 0, rtQueue = Promise.resolve();
  OT.ROUTE_CREDIT = () => `${OT.t('Routes')}: <a href="https://routing.openstreetmap.de/about.html" target="_blank" rel="noopener">FOSSGIS OSRM</a> · <a href="https://www.openstreetmap.org/fixthemap" target="_blank" rel="noopener">${OT.t('Fix the map')}</a>`;
  function disk() {
    if (!rtDisk) { const d = OT.LS.get(RT_LS, null); rtDisk = d && typeof d === 'object' && !Array.isArray(d) ? d : {}; }
    return rtDisk;
  }
  function keep(k, v) {
    const d = disk(), byAge = () => Object.keys(d).sort((a, b) => (d[a].t || 0) - (d[b].t || 0));
    d[k] = Object.assign({ t: Date.now() }, v);
    const ks = byAge();
    ks.slice(0, Math.max(0, ks.length - RT_KEEP)).forEach(x => delete d[x]);
    if (!OT.LS.set(RT_LS, d)) { // storage full: keep the newer half
      const all = byAge();
      all.slice(0, Math.ceil(all.length / 2)).forEach(x => { if (x !== k) delete d[x]; });
      OT.LS.set(RT_LS, d);
    }
  }
  // Fewer points, same shape (Douglas–Peucker, about 1.5 m), rounded to about a metre.
  function simplify(pts, tol = 1.4e-5) {
    if (pts.length < 3) return pts.map(p => [r5(p[0]), r5(p[1])]);
    const on = new Uint8Array(pts.length), t2 = tol * tol, stack = [[0, pts.length - 1]];
    on[0] = on[pts.length - 1] = 1;
    while (stack.length) {
      const [a, b] = stack.pop(), [ax, ay] = pts[a], dx = pts[b][0] - ax, dy = pts[b][1] - ay, L = dx * dx + dy * dy;
      let far = -1, fd = t2;
      for (let i = a + 1; i < b; i++) {
        const px = pts[i][0], py = pts[i][1];
        const u = L ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / L)) : 0;
        const ex = ax + u * dx - px, ey = ay + u * dy - py, d = ex * ex + ey * ey;
        if (d > fd) { fd = d; far = i; }
      }
      if (far > 0) { on[far] = 1; stack.push([a, far], [far, b]); }
    }
    return pts.filter((_, i) => on[i]).map(p => [r5(p[0]), r5(p[1])]);
  }
  // The router draws the whole day as one line; cut it at each stop's point on the street, one piece per leg.
  function split(d, n) {
    const g = d && d.code === 'Ok' && d.routes && d.routes[0] && d.routes[0].geometry && d.routes[0].geometry.coordinates;
    const wp = d && d.waypoints;
    if (!Array.isArray(g) || g.length < 2 || !Array.isArray(wp) || wp.length !== n) return null;
    const legs = [];
    let from = 0;
    for (let i = 1; i < n; i++) {
      let at = g.length - 1;
      if (i < n - 1) {
        const [x, y] = wp[i].location;
        let bd = Infinity;
        for (let j = from; j < g.length; j++) {
          const dd = (g[j][0] - x) ** 2 + (g[j][1] - y) ** 2;
          if (dd < bd) { bd = dd; at = j; if (dd < 1e-12) break; }
        }
      }
      const leg = simplify(g.slice(from, at + 1));
      legs.push(leg.every(p => p[0] === leg[0][0] && p[1] === leg[0][1]) ? leg.slice(0, 1) : leg); // two stops on one street point
      from = at;
    }
    return { legs, snap: wp.map(w => [r5(w.location[0]), r5(w.location[1])]) };
  }
  async function ask(url, ms) {
    const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), ms);
    try {
      const r = await fetch(url, { signal: ctl.signal, credentials: url.startsWith('/') ? 'same-origin' : 'omit' });
      const j = await r.json().catch(() => null);
      return r.ok || (j && j.code) ? j : null; // "no route here" comes back as 400 with a code
    } catch { return null; } finally { clearTimeout(timer); }
  }
  // What is known about the street route through these [lon, lat] points without asking: the route,
  // null (there is none, or the router can't be reached just now) or undefined (not asked yet).
  OT.routeKnown = function (pts) {
    const k = rtKey(pts);
    if (rtMem.has(k)) return rtMem.get(k);
    if ((rtFail.get(k) || 0) > Date.now()) return null;
    const v = disk()[k];
    if (v && Array.isArray(v.legs) && Date.now() - (v.t || 0) < RT_DAYS * 864e5) { rtMem.set(k, v); return v; }
    return undefined;
  };
  // Street route through the points: { legs: one line per pair of stops, snap: each stop's point on the street }, or null.
  OT.route = function (pts) {
    if (!Array.isArray(pts) || pts.length < 2 || pts.length > 25) return Promise.resolve(null);
    const known = OT.routeKnown(pts);
    if (known !== undefined) return Promise.resolve(known);
    const k = rtKey(pts);
    if (rtWait.has(k)) return rtWait.get(k);
    const job = rtQueue.then(async () => {
      const gap = rtLast + 1100 - Date.now();
      if (gap > 0) await new Promise(r => setTimeout(r, gap));
      rtLast = Date.now();
      let d = await ask(RT + k + '?overview=full&geometries=geojson&alternatives=false', 12000);
      if (!d) d = await ask('/api/search?type=route&c=' + encodeURIComponent(k), 15000);
      const v = d && d.code === 'Ok' ? split(d, pts.length) : null;
      if (v) { rtMem.set(k, v); keep(k, v); }
      else if (d && d.code) rtMem.set(k, null); // the router answered: no route (an island, a stop off the network)
      else rtFail.set(k, Date.now() + 120e3); // unreachable: try again in a couple of minutes
      return v;
    }).catch(() => null);
    rtQueue = job;
    rtWait.set(k, job);
    job.then(() => rtWait.delete(k));
    return job;
  };

  // 3D on or off: the ground rises with the real hills and mountains, and the buildings stand up.
  OT.map3d = function (m, on) {
    const C = THEMES[m.otTheme] || REAL;
    try { m.setTerrain(on ? { source: 'dem', exaggeration: C.exag } : null); } catch { /* no terrain: buildings still stand up */ }
    ['building-3d', 'building-facade', 'building-roof'].forEach(id => { if (m.getLayer(id)) m.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none'); });
  };
  // A map in an OTATAM style. Like a game camera: drag with the right mouse button (or two fingers) to turn
  // and tilt it; the compass button turns north back up. opts.d3 overrides the viewer's 3D choice.
  OT.vmap = function (el, opts = {}) {
    const p = OT.mapPrefs(), o = Object.assign({}, opts), theme = THEMES[o.theme] ? o.theme : p.theme, d3 = o.d3 != null ? !!o.d3 : !!p.d3;
    delete o.d3; delete o.theme;
    el.classList.toggle('map-night', theme === 'night');
    el.classList.toggle('map-real', theme === 'real');
    const m = new window.maplibregl.Map(Object.assign({
      container: el, style: OT.mapStyle(OT.lang, theme), attributionControl: { compact: true }, maxPitch: 80, fadeDuration: 180
    }, o));
    m.otTheme = theme;
    m.on('load', () => { addImages(m); OT.map3d(m, d3); });
    m.on('styleimagemissing', () => addImages(m));
    return m;
  };

  /* ---------- a 3D view of a spot, for stops without a photo of their own ----------
     One hidden map draws the realistic 3D view of each place (its exact spot from a low helicopter angle, a pin on
     it, buildings and hills around) and keeps it as a picture: accurate, unlike a photo of somewhere nearby.
     One at a time; kept for the visit; the hidden map is let go a minute after the last one. */
  const shots = new Map();
  let shotMap = null, shotQueue = Promise.resolve(), shotBye = 0;
  function spotPin(m) {
    if (m.hasImage('ot-spot-pin')) return;
    m.addImage('ot-spot-pin', img(30, 40, x => {
      const cx = 15, cy = 14, R = 11, ty = 36, b = Math.acos(R / (ty - cy));
      const drop = () => { x.beginPath(); x.moveTo(cx, ty); x.arc(cx, cy, R, Math.PI / 2 - b, Math.PI / 2 + b, true); x.closePath(); };
      x.save(); x.shadowColor = 'rgba(8,30,22,.45)'; x.shadowBlur = 5; x.shadowOffsetY = 2; drop(); x.lineJoin = 'round'; x.lineWidth = 4; x.strokeStyle = '#fff'; x.stroke(); x.fillStyle = '#fff'; x.fill(); x.restore();
      drop(); const g = x.createLinearGradient(0, cy - R, 0, ty); g.addColorStop(0, '#2f7a62'); g.addColorStop(1, '#173f33'); x.fillStyle = g; x.fill();
      x.beginPath(); x.arc(cx, cy, 4.6, 0, Math.PI * 2); x.fillStyle = '#dff98f'; x.fill();
    }), { pixelRatio: 2 });
  }
  async function shotEngine(lon, lat) {
    if (shotMap) return shotMap;
    const lib = await OT.mapLib();
    if (!lib) return null;
    const el = document.createElement('div');
    el.setAttribute('aria-hidden', 'true');
    el.style.cssText = 'position:fixed;left:-10000px;top:0;width:520px;height:340px;pointer-events:none;';
    document.body.appendChild(el);
    const m = OT.vmap(el, { theme: 'real', d3: true, center: [lon, lat], zoom: 17.1, pitch: 63, interactive: false, attributionControl: false, fadeDuration: 0, pixelRatio: Math.min(2, Math.max(1.5, window.devicePixelRatio || 1)), canvasContextAttributes: { preserveDrawingBuffer: true, antialias: true } });
    const ok = await new Promise(res => { const t = setTimeout(() => res(false), 15000); m.once('load', () => { clearTimeout(t); res(true); }); });
    if (!ok) { try { m.remove(); } catch {} el.remove(); return null; }
    spotPin(m);
    m.addSource('ot-spot', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
    m.addLayer({ id: 'ot-spot-glow', type: 'circle', source: 'ot-spot', paint: { 'circle-radius': 26, 'circle-color': '#dff98f', 'circle-opacity': .35, 'circle-blur': .9, 'circle-pitch-alignment': 'map' } });
    m.addLayer({ id: 'ot-spot', type: 'symbol', source: 'ot-spot', layout: { 'icon-image': 'ot-spot-pin', 'icon-anchor': 'bottom', 'icon-allow-overlap': true, 'icon-ignore-placement': true, 'icon-pitch-alignment': 'viewport' } });
    shotMap = { m, el };
    return shotMap;
  }
  /** A picture (data URL) of the realistic 3D view of a spot, or null when this browser can't draw it. */
  OT.spotShot = function (lat, lon) {
    lat = Number(lat); lon = Number(lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return Promise.resolve(null);
    const k = lat.toFixed(5) + ',' + lon.toFixed(5);
    if (shots.has(k)) return shots.get(k);
    const job = shotQueue.then(async () => {
      clearTimeout(shotBye);
      const e = await shotEngine(lon, lat).catch(() => null);
      if (!e) return null;
      const { m } = e;
      m.getSource('ot-spot').setData({ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [lon, lat] } });
      // Each place from its own angle, looking roughly north so the afternoon sun lights the facades.
      const bearing = -35 + (Math.abs(Math.round(lat * 7919 + lon * 104729)) % 70);
      m.jumpTo({ center: [lon, lat], zoom: 17.1, pitch: 63, bearing });
      await new Promise(res => { const t = setTimeout(res, 10000); m.once('idle', () => { clearTimeout(t); res(); }); m.triggerRepaint(); });
      let url = null;
      try { url = m.getCanvas().toDataURL('image/jpeg', .86); } catch { url = null; }
      shotBye = setTimeout(() => { if (shotMap) { try { shotMap.m.remove(); } catch {} shotMap.el.remove(); shotMap = null; } }, 60000);
      return url && url.length > 4000 ? url : null;
    }).catch(() => null);
    shotQueue = job;
    shots.set(k, job);
    return job;
  };
  /** Draws the 3D views into the photo frames without a photo (OT.photo with geo) under root, as they come into view. */
  OT.hydrateShots = function (root) {
    if (!root || !('IntersectionObserver' in window)) return;
    const els = [...root.querySelectorAll('.ph-wrap.has-map[data-geo]:not([data-shot])')];
    if (!els.length) return;
    els.forEach(el => { el.dataset.shot = '1'; });
    OT.mapLib().then(lib => {
      if (!lib) return;
      const io = new IntersectionObserver(entries => entries.forEach(en => {
        if (!en.isIntersecting) return;
        io.unobserve(en.target);
        OT.putShot(en.target);
      }), { rootMargin: '300px 0px' });
      els.forEach(el => io.observe(el));
    });
  };
  /** Puts the 3D view of a frame's spot (data-geo="lat,lon") into it, fading in over the flat map. */
  OT.putShot = function (el, geo) {
    const [la, lo] = String(geo || el.dataset.geo || '').split(',').map(Number);
    return OT.spotShot(la, lo).then(url => {
      if (!url || !el.isConnected || el.querySelector('.ph-shot')) return;
      el.insertAdjacentHTML('beforeend', `<img class="ph-shot" alt="" src="${url}"><span class="ph-note ph-3d" title="${OT.esc(OT.t('3D view of the spot'))}">${OT.icon('globe')}<span class="ph-3d-t">${OT.esc(OT.t('3D view of the spot'))}</span><b class="ph-3d-s">3D</b></span>`);
      requestAnimationFrame(() => el.classList.add('shot-on'));
    });
  };
})();
