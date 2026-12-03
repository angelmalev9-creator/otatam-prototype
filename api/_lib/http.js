const crypto = require('crypto');

function send(res, status, data, headers = {}) {
  res.statusCode = status;
  res.setHeader('content-type', 'application/json; charset=utf-8');
  if (!headers['cache-control']) res.setHeader('cache-control', 'no-store');
  for (const [k, v] of Object.entries(headers)) res.setHeader(k, v);
  res.end(JSON.stringify(data));
}

function fail(res, status, code, message, extra = {}) {
  return send(res, status, { error: message || code, code, ...extra });
}

function body(req) {
  const b = req.body;
  if (b && typeof b === 'object' && !Buffer.isBuffer(b)) return b;
  if (typeof b === 'string') { try { return JSON.parse(b); } catch { return {}; } }
  if (Buffer.isBuffer(b)) { try { return JSON.parse(b.toString('utf8')); } catch { return {}; } }
  return {};
}

function rawBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', c => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function cookies(req) {
  const out = {};
  String(req.headers.cookie || '').split(';').forEach(part => {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  });
  return out;
}

function setCookie(res, name, value, opts = {}) {
  const parts = [`${name}=${encodeURIComponent(value)}`, 'Path=/', 'HttpOnly', 'SameSite=Lax'];
  if (opts.maxAge != null) parts.push(`Max-Age=${opts.maxAge}`);
  if (process.env.VERCEL_ENV || opts.secure) parts.push('Secure');
  const prev = res.getHeader('set-cookie');
  const list = prev ? (Array.isArray(prev) ? prev : [prev]) : [];
  list.push(parts.join('; '));
  res.setHeader('set-cookie', list);
}

function ip(req) {
  const xf = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  return xf || String(req.headers['x-real-ip'] || '') || 'unknown';
}

function ipKey(req) {
  return 'ip:' + crypto.createHash('sha256').update(ip(req) + '|otatam').digest('hex').slice(0, 24);
}

function origin(req) {
  const proto = String(req.headers['x-forwarded-proto'] || 'https').split(',')[0];
  const host = req.headers['x-forwarded-host'] || req.headers.host;
  return `${proto}://${host}`;
}

// Reject cross-site state-changing requests (cookie auth + SameSite=Lax is the main guard).
function sameOrigin(req) {
  const o = req.headers.origin;
  if (!o) return true;
  try {
    const host = String(req.headers['x-forwarded-host'] || req.headers.host || '');
    return new URL(o).host === host;
  } catch { return false; }
}

const memoryBuckets = new Map();
// Best-effort in-memory limiter (per function instance). DB-backed quotas handle the costly paths.
function memoryLimit(key, max, windowMs) {
  const now = Date.now();
  const b = memoryBuckets.get(key);
  if (!b || now - b.start > windowMs) { memoryBuckets.set(key, { start: now, n: 1 }); return true; }
  b.n += 1;
  if (memoryBuckets.size > 5000) memoryBuckets.clear();
  return b.n <= max;
}

function q(req, name) {
  if (req.query && req.query[name] != null) return String(req.query[name]);
  try { return new URL(req.url, 'http://x').searchParams.get(name); } catch { return null; }
}

// Free public services ask for gentle use: a few requests at a time per host (Photon), one per second
// for Nominatim, and a short wait and retry when a service says "too many requests".
// Photon allows a burst of about six requests and then answers 503 (and later refuses connections) for a
// while, and the limit is shared by every app on the same cloud addresses. So: one at a time, under one a
// second, and after a refusal leave it alone for a minute; callers fall back to Nominatim or Wikipedia.
// The FOSSGIS router (street routes) asks for at most one request a second.
const LIMITS = { 'photon.komoot.io': { max: 1, gap: 900, cool: 60000 }, 'nominatim.openstreetmap.org': { max: 1, gap: 1100 }, 'routing.openstreetmap.de': { max: 1, gap: 1100, cool: 30000 } };
const cooling = new Map();
const busy = host => (cooling.get(host) || 0) > Date.now();
const lanes = new Map();
async function slot(host) {
  const L = LIMITS[host];
  if (!L) return () => {};
  const lane = lanes.get(host) || { active: 0, last: 0, queue: [] };
  lanes.set(host, lane);
  if (lane.active >= L.max) await new Promise(r => lane.queue.push(r));
  lane.active++;
  const wait = lane.last + L.gap - Date.now();
  lane.last = Math.max(Date.now(), lane.last + L.gap);
  if (wait > 0) await new Promise(r => setTimeout(r, wait));
  return () => { lane.active--; const next = lane.queue.shift(); if (next) next(); };
}

async function getJSON(url, { timeout = 8000, headers = {}, method = 'GET', body: payload, retries = 2 } = {}) {
  let host = '';
  try { host = new URL(url).hostname; } catch {}
  for (let attempt = 0; ; attempt++) {
    if (busy(host)) throw Object.assign(new Error('Provider busy'), { busy: true });
    const release = await slot(host);
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeout);
    let r;
    try {
      r = await fetch(url, {
        method,
        signal: ctl.signal,
        headers: { 'user-agent': 'OTATAM/2.0 (+https://otatam-prod.vercel.app)', accept: 'application/json', ...headers },
        body: payload
      });
      if ((r.status === 429 || r.status === 503) && LIMITS[host]?.cool) { cooling.set(host, Date.now() + LIMITS[host].cool); throw Object.assign(new Error('Provider busy'), { busy: true }); }
      if ((r.status === 429 || r.status === 503) && attempt < retries) {
        const after = Math.min(2500, (Number(r.headers.get('retry-after')) || 0) * 1000 || 400 * (attempt + 1) ** 2);
        await new Promise(res => setTimeout(res, after));
        continue;
      }
      if (!r.ok) throw new Error(`Provider error ${r.status}`);
      return await r.json();
    } catch (e) {
      // A dropped connection ("fetch failed") is usually a stale keep-alive socket: try once more on a fresh one.
      const network = e && e.name !== 'AbortError' && /fetch failed|socket|ECONNRESET|other side closed|terminated/i.test(String(e.message) + ' ' + String(e.cause && (e.cause.code || e.cause.message)));
      if (network && LIMITS[host]?.cool && /ECONNREFUSED/.test(String(e.cause && e.cause.code))) cooling.set(host, Date.now() + LIMITS[host].cool);
      if (network && !busy(host) && attempt < retries) { await new Promise(res => setTimeout(res, 250 + 350 * attempt)); continue; }
      if (e && e.cause && !e.detail) e.detail = String(e.cause.code || e.cause.message || '').slice(0, 80);
      throw e;
    } finally { clearTimeout(timer); release(); }
  }
}

module.exports = { send, fail, body, rawBody, cookies, setCookie, ip, ipKey, origin, sameOrigin, memoryLimit, q, getJSON, busy };
