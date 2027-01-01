/**
 * EDH Lite — Deck Import Proxy (Cloudflare Worker)
 *
 * Strictly scoped read-only relay for importing public decks from:
 *   - Moxfield  (api2.moxfield.com)
 *   - Archidekt (archidekt.com)
 *   - TappedOut (tappedout.net)
 *
 * Security & abuse controls:
 *   - Strict Origin validation against ALLOWED_ORIGINS (blocks missing Origin / curl scrapers)
 *   - Strict upstream host + path allowlist with query-string stripping (prevents cache-busting)
 *   - Validated manual redirect handling & 5 MB response cap
 *   - Edge cache (default 5 min) so popular decks only hit upstream once
 *   - Optional whitelisted User-Agent read from secret `MOXFIELD_USER_AGENT`
 *     (never committed to GitHub!)
 */

const PROD_AND_STAGING_ORIGINS = new Set([
  'https://edhlite.app',
  'https://www.edhlite.app',
  'https://joshisnothere-branch.github.io'
]);

const LOCAL_DEV_ORIGINS = new Set([
  'http://localhost:8000',
  'http://localhost:5500',
  'http://127.0.0.1:8000',
  'http://127.0.0.1:5500'
]);

const CACHE_TTL_SECONDS = 300; // 5 minutes
const UPSTREAM_TIMEOUT_MS = 10000;
const MAX_UPSTREAM_BYTES = 5 * 1024 * 1024; // 5 MB safety cap
const MAX_REDIRECTS = 2;
const RATE_LIMIT_WINDOW_MS = 60000;
const RATE_LIMIT_MAX_REQ = 30; // Max uncached upstream fetches per IP per minute
const ipRateBuckets = new Map();

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': "default-src 'none'; sandbox",
  'Referrer-Policy': 'no-referrer'
};

function checkIpRateLimit(ip) {
  if (!ip) return true;
  const now = Date.now();
  if (ipRateBuckets.size > 2000) {
    for (const [k, b] of ipRateBuckets.entries()) {
      if (now - b.start >= RATE_LIMIT_WINDOW_MS) ipRateBuckets.delete(k);
    }
  }
  const cur = ipRateBuckets.get(ip);
  if (!cur || now - cur.start >= RATE_LIMIT_WINDOW_MS) {
    ipRateBuckets.set(ip, { start: now, count: 1 });
    return true;
  }
  if (cur.count >= RATE_LIMIT_MAX_REQ) return false;
  cur.count += 1;
  return true;
}

function isOriginAllowed(origin, env) {
  if (!origin) return false;
  if (PROD_AND_STAGING_ORIGINS.has(origin)) return true;
  if (env && env.ALLOW_LOCALHOST === 'true' && LOCAL_DEV_ORIGINS.has(origin)) return true;
  return false;
}

function corsHeadersFor(origin, env) {
  const allowed = isOriginAllowed(origin, env) ? origin : 'https://edhlite.app';
  return {
    'Access-Control-Allow-Origin': allowed,
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Accept',
    'Access-Control-Expose-Headers': 'X-EDHLite-Cache',
    'Access-Control-Max-Age': '86400',
    'Vary': 'Origin'
  };
}

function jsonError(status, message, cors) {
  return new Response(JSON.stringify({ error: message }), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...SECURITY_HEADERS,
      ...cors
    }
  });
}

function validateAllowedTarget(rawUrl) {
  let u;
  try {
    u = new URL(rawUrl);
  } catch (_) {
    return null;
  }
  if (u.protocol !== 'https:') return null;

  const host = u.hostname.toLowerCase();
  const path = u.pathname;

  // Moxfield: v2/v3 deck JSON or v2 plain-text export (strip query strings to prevent cache-busting)
  if (host === 'api2.moxfield.com') {
    const cleanPath = path.replace(/\/+$/, '');
    if (/^\/v[23]\/decks\/all\/[A-Za-z0-9_-]{8,40}(\/export)?$/.test(cleanPath)) {
      return { url: `https://api2.moxfield.com${cleanPath}`, source: 'moxfield' };
    }
    return null;
  }

  // Archidekt: public deck JSON API (normalize trailing slash & strip query strings)
  if (host === 'archidekt.com' || host === 'www.archidekt.com') {
    const m = path.match(/^\/api\/decks\/(\d+)\/?$/);
    if (m) {
      return { url: `https://archidekt.com/api/decks/${m[1]}/`, source: 'archidekt' };
    }
    return null;
  }

  // TappedOut: plain-text deck export (force canonical ?fmt=txt only)
  if (host === 'tappedout.net' || host === 'www.tappedout.net') {
    const m = path.match(/^\/mtg-decks\/([A-Za-z0-9_-]+)\/?$/);
    if (m) {
      return { url: `https://tappedout.net/mtg-decks/${m[1]}/?fmt=txt`, source: 'tappedout' };
    }
    return null;
  }

  // Deckstats: plain-text deck export (?include_comments=1&export_dec=1 | export_mtgarena=1 | export_txt=1)
  if (host === 'deckstats.net' || host === 'www.deckstats.net') {
    const m = path.match(/^\/decks\/(\d+)\/(\d+)/);
    if (m) {
      const mode = u.searchParams.get('export_mtgarena') === '1'
        ? 'export_mtgarena=1'
        : (u.searchParams.get('export_txt') === '1' ? 'export_txt=1' : 'export_dec=1');
      return { url: `https://deckstats.net/decks/${m[1]}/${m[2]}?include_comments=1&${mode}`, source: 'deckstats' };
    }
    return null;
  }

  // MTGGoldfish: plain-text deck download (/deck/download/<numericId>)
  if (host === 'mtggoldfish.com' || host === 'www.mtggoldfish.com') {
    const m = path.match(/^\/deck\/download\/(\d+)\/?$/);
    if (m) {
      return { url: `https://www.mtggoldfish.com/deck/download/${m[1]}`, source: 'mtggoldfish' };
    }
    return null;
  }

  return null;
}

async function readBodyWithCap(response, maxBytes) {
  const declared = Number(response.headers.get('content-length') || 0);
  if (declared > maxBytes) {
    throw new Error('OversizedResponse');
  }
  if (!response.body) return new Uint8Array(0);

  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      try { await reader.cancel(); } catch (_) {}
      throw new Error('OversizedResponse');
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const ch of chunks) {
    out.set(ch, offset);
    offset += ch.byteLength;
  }
  return out;
}

export default {
  async fetch(request, env, ctx) {
    const origin = request.headers.get('Origin') || '';
    const cors = corsHeadersFor(origin, env);

    if (request.method === 'OPTIONS') {
      if (!isOriginAllowed(origin, env)) {
        return jsonError(403, 'Origin not allowed.', cors);
      }
      return new Response(null, { status: 204, headers: cors });
    }
    if (request.method !== 'GET') {
      return jsonError(405, 'Method not allowed.', cors);
    }

    const reqUrl = new URL(request.url);
    if (reqUrl.pathname === '/health') {
      return new Response(JSON.stringify({ ok: true, service: 'edh-lite-import-proxy' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json; charset=utf-8', ...SECURITY_HEADERS, ...cors }
      });
    }

    // Require an approved browser Origin on all proxy calls (blocks Origin-less curl/script scraping)
    if (!isOriginAllowed(origin, env)) {
      return jsonError(403, 'Origin not allowed.', cors);
    }

    const rawTarget = reqUrl.searchParams.get('url');
    if (!rawTarget) {
      return jsonError(400, 'Missing ?url= parameter.', cors);
    }

    let target = validateAllowedTarget(rawTarget);
    if (!target) {
      return jsonError(403, 'Target URL is not in the allowlist.', cors);
    }

    // Edge cache keyed strictly by canonicalized upstream URL
    const cache = caches.default;
    const cacheKey = new Request(target.url, { method: 'GET' });
    const cached = await cache.match(cacheKey);
    if (cached) {
      const headers = new Headers(cached.headers);
      Object.entries(SECURITY_HEADERS).forEach(([k, v]) => headers.set(k, v));
      Object.entries(cors).forEach(([k, v]) => headers.set(k, v));
      headers.set('X-EDHLite-Cache', 'HIT');
      return new Response(cached.body, { status: cached.status, headers });
    }

    // Per-IP rate limit on uncached upstream fetches (mitigates Origin-spoofing curl scrapers)
    const clientIp = request.headers.get('CF-Connecting-IP') || '';
    if (!checkIpRateLimit(clientIp)) {
      return jsonError(429, 'Too many deck import requests. Please wait a minute and try again.', cors);
    }

    const buildHeaders = (t) => ({
      'Accept': t.source === 'tappedout' || t.url.endsWith('/export')
        ? 'text/plain,*/*'
        : 'application/json',
      'User-Agent':
        t.source === 'moxfield' && env.MOXFIELD_USER_AGENT
          ? env.MOXFIELD_USER_AGENT
          : 'EDHLite/1.0 (+https://edhlite.app)'
    });

    let upstreamRes;
    try {
      let currentTarget = target;
      for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
        upstreamRes = await fetch(currentTarget.url, {
          method: 'GET',
          headers: buildHeaders(currentTarget),
          redirect: 'manual',
          signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS)
        });
        if ([301, 302, 303, 307, 308].includes(upstreamRes.status)) {
          const loc = upstreamRes.headers.get('Location');
          if (!loc || hop === MAX_REDIRECTS) {
            return jsonError(502, 'Upstream redirect rejected.', cors);
          }
          const nextUrl = new URL(loc, currentTarget.url).toString();
          const validatedNext = validateAllowedTarget(nextUrl);
          if (!validatedNext) {
            return jsonError(403, 'Upstream redirect left allowlist.', cors);
          }
          currentTarget = validatedNext;
          continue;
        }
        break;
      }
    } catch (err) {
      const msg = err?.name === 'TimeoutError' ? 'Upstream request timed out.' : 'Upstream fetch failed.';
      return jsonError(504, msg, cors);
    }

    let body;
    try {
      body = await readBodyWithCap(upstreamRes, MAX_UPSTREAM_BYTES);
    } catch (err) {
      if (err?.message === 'OversizedResponse') {
        return jsonError(502, 'Upstream response exceeded size limit.', cors);
      }
      return jsonError(502, 'Failed reading upstream response.', cors);
    }

    // Never reflect arbitrary upstream Content-Type (e.g. text/html or image/svg+xml); enforce strict JSON or plain-text
    const expectsJson = (target.source === 'moxfield' && !target.url.endsWith('/export')) || target.source === 'archidekt';
    const safeContentType = expectsJson ? 'application/json; charset=utf-8' : 'text/plain; charset=utf-8';
    const respHeaders = {
      'Content-Type': safeContentType,
      'Cache-Control': upstreamRes.ok ? `public, max-age=${CACHE_TTL_SECONDS}` : 'no-store',
      'X-EDHLite-Cache': 'MISS',
      ...SECURITY_HEADERS,
      ...cors
    };

    const response = new Response(body, {
      status: upstreamRes.status,
      headers: respHeaders
    });

    if (upstreamRes.ok) {
      ctx.waitUntil(cache.put(cacheKey, response.clone()));
    }

    return response;
  }
};
