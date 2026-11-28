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

async function getJSON(url, { timeout = 8000, headers = {}, method = 'GET', body: payload } = {}) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeout);
  try {
    const r = await fetch(url, {
      method,
      signal: ctl.signal,
      headers: { 'user-agent': 'OTATAM/2.0 (+https://otatam-prod.vercel.app)', accept: 'application/json', ...headers },
      body: payload
    });
    if (!r.ok) throw new Error(`Provider error ${r.status}`);
    return await r.json();
  } finally { clearTimeout(timer); }
}

module.exports = { send, fail, body, rawBody, cookies, setCookie, ip, ipKey, origin, sameOrigin, memoryLimit, q, getJSON };
