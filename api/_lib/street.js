// Street-level photos from Mapillary (CC BY-SA 4.0, faces and number plates blurred by Mapillary) for stops
// that have no photo of their own: the picture taken from the street closest to the place, with the camera
// pointing at it. Switched on by MAPILLARY_TOKEN (a free client token, "MLY|…"); without it nothing changes.
//
// Mapillary's picture addresses are signed and expire, so a stop keeps /api/search?type=street&id=… and that
// address sends the browser on to a fresh one (streetUrl).
const { getJSON } = require('./http');

const token = () => String(process.env.MAPILLARY_TOKEN || '').trim();
const enabled = () => /^MLY\|/.test(token());

const RAD = Math.PI / 180;
function meters(la1, lo1, la2, lo2) {
  const x = (lo2 - lo1) * RAD * Math.cos(((la1 + la2) / 2) * RAD), y = (la2 - la1) * RAD;
  return Math.sqrt(x * x + y * y) * 6371000;
}
function bearing(la1, lo1, la2, lo2) {
  const y = Math.sin((lo2 - lo1) * RAD) * Math.cos(la2 * RAD);
  const x = Math.cos(la1 * RAD) * Math.sin(la2 * RAD) - Math.sin(la1 * RAD) * Math.cos(la2 * RAD) * Math.cos((lo2 - lo1) * RAD);
  return (Math.atan2(y, x) / RAD + 360) % 360;
}

/** Picks the best street picture of a spot from Mapillary's list (exported for tests).
 *  A normal photo has to look at the place; a 360° one can always be turned towards it, so it is used when no
 *  normal photo does: `pan` is where the place sits across the panorama (0–1, 0.5 = the middle). */
function pick(list, lat, lon, { now = Date.now(), maxDist = 55, maxDiff = 40, panos = true, panoDist = maxDist } = {}) {
  let best = null;
  for (const im of list || []) {
    if (!im) continue;
    const g = (im.computed_geometry || im.geometry || {}).coordinates;
    if (!Array.isArray(g)) continue;
    const [ilon, ilat] = g.map(Number);
    const dist = meters(ilat, ilon, lat, lon);
    if (!(dist >= 6 && dist <= Math.max(maxDist, panoDist))) continue; // standing in the doorway or streets away shows nothing
    const ang = Number(im.computed_compass_angle ?? im.compass_angle);
    if (!Number.isFinite(ang)) continue;
    const rel = ((bearing(ilat, ilon, lat, lon) - ang + 540) % 360) - 180; // -180…180, 0 = straight ahead
    const pano = !!im.is_pano;
    if (pano ? !panos || dist > panoDist : dist > maxDist) continue;
    if (!pano && Math.abs(rel) > maxDiff) continue; // the camera has to look at the place
    const years = im.captured_at ? (now - Number(im.captured_at)) / (365.25 * 864e5) : 6;
    const sc = (pano ? -1.2 : -Math.abs(rel) / maxDiff) - Math.abs(dist - 18) / 35 - Math.max(0, years - 3) * 0.15;
    if (!best || sc > best.sc) best = { im, sc, pano, pan: pano ? Math.round((0.5 + rel / 360) * 1000) / 1000 : null, dist: Math.round(dist), diff: Math.round(Math.abs(rel)) };
  }
  return best;
}

async function near(lat, lon, m) {
  const dLat = m / 111320, dLon = m / (111320 * Math.max(0.2, Math.cos(lat * RAD)));
  const bbox = [lon - dLon, lat - dLat, lon + dLon, lat + dLat].map(v => v.toFixed(6)).join(',');
  const d = await getJSON('https://graph.mapillary.com/images?' + new URLSearchParams({
    access_token: token(), bbox, limit: '80',
    fields: 'id,computed_geometry,geometry,computed_compass_angle,compass_angle,captured_at,is_pano,creator'
  }), { timeout: 8000, retries: 1 });
  return (d && d.data) || [];
}

async function streetPhoto(lat, lon, { V = require('./photos').PHOTO_V } = {}) {
  if (!enabled() || !Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  // Close by first; then from further down the street, but only looking straight at it.
  let b = pick(await near(lat, lon, 56), lat, lon);
  if (!b) b = pick(await near(lat, lon, 95), lat, lon, { maxDist: 90, maxDiff: 25, panoDist: 75 });
  if (!b) return null;
  const id = String(b.im.id);
  if (!/^\d{5,25}$/.test(id)) return null;
  const by = b.im.creator && b.im.creator.username ? String(b.im.creator.username).slice(0, 60) : '';
  return {
    // A panorama is fetched larger and turned towards the place in the card (#pan, read by the app).
    image: `/api/search?type=street&id=${id}${b.pano ? `&w=2048#pan=${b.pan}` : ''}`, imageSource: 'street',
    imagePage: `https://www.mapillary.com/app/?pKey=${id}&focus=photo`,
    imageBy: [by, 'Mapillary', 'CC BY-SA 4.0'].filter(Boolean).join(' · '), imageScore: -3, imgV: V
  };
}

/** A fresh address for a Mapillary picture (they expire), 1024 or 2048 px wide. */
async function streetUrl(id, w = 1024) {
  if (!enabled() || !/^\d{5,25}$/.test(String(id))) return null;
  const f = w > 1024 ? 'thumb_2048_url' : 'thumb_1024_url';
  const d = await getJSON(`https://graph.mapillary.com/${id}?` + new URLSearchParams({ access_token: token(), fields: f }), { timeout: 8000, retries: 1 });
  const u = d && d[f];
  return typeof u === 'string' && /^https:\/\//.test(u) ? u : null;
}

module.exports = { streetPhoto, streetUrl, pick, near, enabled, meters, bearing };
