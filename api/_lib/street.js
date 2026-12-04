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

/** Picks the best street picture of a spot from Mapillary's list (exported for tests). */
function pick(list, lat, lon, now = Date.now()) {
  let best = null;
  for (const im of list || []) {
    if (!im || im.is_pano) continue; // a 360° picture shown flat is a smeared strip
    const g = (im.computed_geometry || im.geometry || {}).coordinates;
    if (!Array.isArray(g)) continue;
    const [ilon, ilat] = g.map(Number);
    const dist = meters(ilat, ilon, lat, lon);
    if (!(dist >= 6 && dist <= 55)) continue; // standing in the doorway or two streets away shows nothing
    const ang = Number(im.computed_compass_angle ?? im.compass_angle);
    if (!Number.isFinite(ang)) continue;
    const diff = Math.abs(((bearing(ilat, ilon, lat, lon) - ang + 540) % 360) - 180);
    if (diff > 40) continue; // the camera has to look at the place
    const years = im.captured_at ? (now - Number(im.captured_at)) / (365.25 * 864e5) : 6;
    const sc = -diff / 40 - Math.abs(dist - 18) / 35 - Math.max(0, years - 3) * 0.15;
    if (!best || sc > best.sc) best = { im, sc, dist: Math.round(dist), diff: Math.round(diff) };
  }
  return best;
}

async function streetPhoto(lat, lon, { V = require('./photos').PHOTO_V } = {}) {
  if (!enabled() || !Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  const dLat = 60 / 111320, dLon = 60 / (111320 * Math.max(0.2, Math.cos(lat * RAD)));
  const bbox = [lon - dLon, lat - dLat, lon + dLon, lat + dLat].map(v => v.toFixed(6)).join(',');
  const d = await getJSON('https://graph.mapillary.com/images?' + new URLSearchParams({
    access_token: token(), bbox, limit: '100',
    fields: 'id,computed_geometry,geometry,computed_compass_angle,compass_angle,captured_at,is_pano,creator'
  }), { timeout: 5000, retries: 1 });
  const b = pick(d && d.data, lat, lon);
  if (!b) return null;
  const id = String(b.im.id);
  if (!/^\d{5,25}$/.test(id)) return null;
  const by = b.im.creator && b.im.creator.username ? String(b.im.creator.username).slice(0, 60) : '';
  return {
    image: `/api/search?type=street&id=${id}`, imageSource: 'street',
    imagePage: `https://www.mapillary.com/app/?pKey=${id}&focus=photo`,
    imageBy: [by, 'Mapillary', 'CC BY-SA 4.0'].filter(Boolean).join(' · '), imageScore: -3, imgV: V
  };
}

/** A fresh address for a Mapillary picture (they expire), 1024 or 2048 px wide. */
async function streetUrl(id, w = 1024) {
  if (!enabled() || !/^\d{5,25}$/.test(String(id))) return null;
  const f = w > 1024 ? 'thumb_2048_url' : 'thumb_1024_url';
  const d = await getJSON(`https://graph.mapillary.com/${id}?` + new URLSearchParams({ access_token: token(), fields: f }), { timeout: 5000, retries: 1 });
  const u = d && d[f];
  return typeof u === 'string' && /^https:\/\//.test(u) ? u : null;
}

module.exports = { streetPhoto, streetUrl, pick, enabled, meters, bearing };
