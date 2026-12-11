/**
 * evanle.dev game proxy (Cloudflare Worker).
 *
 * Serves blocked/iframe-hostile game origins through our own domain so they
 * load from school networks:
 *
 *   https://games.evanle.dev/p/https://slither.io/
 *   https://games.evanle.dev/p/https://slither.io/play
 *
 * Every proxied URL keeps the target origin embedded in the path, so links,
 * redirects, and subresources rewritten by this worker stay inside the proxy.
 *
 * Rewrites (text responses only):
 *   - absolute URLs:  https://host/x  ->  /p/https://host/x
 *   - root-relative attribute URLs in HTML:  src="/x"  ->  /p/<TARGET>/x
 *   - CSS url() / @import root-relative paths
 *   - Location headers, and Set-Cookie Domain attributes are stripped
 * Strips X-Frame-Options and CSP frame-ancestors so the player page can frame it.
 *
 * Known limits: URLs built at runtime inside JS from relative parts are not
 * rewritten; games that need them need the heavier service-worker approach.
 */

import { handleVpn } from './vpn.js';

// Wrangler requires Durable Object classes to be exported from the entrypoint.
export { VpnSession } from './vpn.js';

const PROXY_PREFIX = '/p/';
const SELF_HOSTS = ['games.evanle.dev', 'evanle.dev', 'www.evanle.dev', 'localhost', '127.0.0.1'];

/** Parse "/p/https://host/path?query" into a URL, or null when malformed. */
function parseProxiedUrl(requestUrl) {
  const url = new URL(requestUrl);
  let rest = url.pathname + url.search;
  if (!rest.startsWith(PROXY_PREFIX)) return null;
  rest = rest.slice(PROXY_PREFIX.length);
  // Tolerate browsers collapsing "//" after the scheme.
  if (!/^https?:\/\//.test(rest)) rest = 'https://' + rest;
  try {
    return new URL(rest);
  } catch (_) {
    return null;
  }
}

/** Rewrite an absolute or root-relative URL to route back through the proxy. */
function proxify(targetUrl, raw) {
  if (!raw) return raw;
  if (/^(data:|blob:|javascript:|mailto:|about:|#)/i.test(raw)) return raw;
  let resolved;
  try {
    resolved = new URL(raw, targetUrl);
  } catch (_) {
    return raw;
  }
  if (resolved.protocol !== 'https:' && resolved.protocol !== 'http:') return raw;
  if (SELF_HOSTS.includes(resolved.hostname)) return raw;
  return PROXY_PREFIX + resolved.href;
}

/** Escape a URL for safe use inside a quoted HTML attribute. */
function attrSafe(url) {
  return url.replace(/&/g, '%26').replace(/"/g, '%22');
}

/**
 * Rewrite text content for a given proxied target.
 * kind: 'html' | 'css' | 'js' | 'other'
 */
function rewriteText(text, targetUrl, kind) {
  let out = text;

  // Absolute http(s) URLs anywhere in the document (HTML attributes, inline
  // scripts, CSS, JS string literals). Exclude our own hosts so relative
  // references to the worker itself survive.
  out = out.replace(/https?:\/\/[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}[^\s"'()<>\\]*/g, (match) => {
    const candidate = proxify(targetUrl, match);
    return candidate === match ? match : candidate;
  });

  if (kind === 'html') {
    // Root-relative and scheme-relative URLs in common attributes.
    // (?!\/p\/) skips URLs this pass already proxied via the absolute rewrite.
    out = out.replace(
      /\s(href|src|action|poster|formaction|data-src)\s*=\s*(["'])\s*(\/(?!\/|p\/)[^"']*)\2/gi,
      (match, attr, quote, path) => ` ${attr}=${quote}${attrSafe(proxify(targetUrl, path))}${quote}`
    );
    // Protocol-relative //host/path in attributes.
    out = out.replace(
      /\s(href|src|action|poster|formaction|data-src)\s*=\s*(["'])\s*\/\/([^"']+)\2/gi,
      (match, attr, quote, rest) => ` ${attr}=${quote}${attrSafe(proxify(targetUrl, 'https://' + rest))}${quote}`
    );
  }

  if (kind === 'css' || kind === 'html') {
    // CSS url("/path") and url(/path) plus @import "/path".
    out = out.replace(/url\(\s*(["']?)(\/(?!\/)[^"')]*)\1\s*\)/gi, (match, quote, path) => {
      return `url(${quote}${proxify(targetUrl, path)}${quote})`;
    });
    out = out.replace(/@import\s+(["'])(\/(?!\/)[^"']*)\1/gi, (match, quote, path) => {
      return `@import ${quote}${proxify(targetUrl, path)}${quote}`;
    });
  }

  return out;
}

function textKind(contentType) {
  if (!contentType) return 'other';
  if (contentType.includes('text/html') || contentType.includes('application/xhtml')) return 'html';
  if (contentType.includes('text/css')) return 'css';
  if (
    contentType.includes('javascript') ||
    contentType.includes('ecmascript') ||
    contentType.includes('application/json')
  ) {
    return 'js';
  }
  return 'other';
}

const STRIP_RESPONSE_HEADERS = [
  'x-frame-options',
  'content-security-policy',
  'content-security-policy-report-only',
  'permissions-policy',
  'clear-site-data',
];

/** Only known game hosts may be proxied; this is not an open proxy. */
const ALLOWED_PROXY_HOSTS = new Set([
  'j0n12.github.io',
  'slither.io',
  'diep.io',
  'krunker.io',
  'shellshock.io',
  'zombsroyale.io',
  'skribbl.io',
  'territorial.io',
]);

async function handleProxy(request) {
  const target = parseProxiedUrl(request.url);
  const requestHost = new URL(request.url).hostname;
  if (target && target.hostname === requestHost) {
    // Never proxy our own origin: that would bypass the Turnstile gate entirely.
    return new Response('Same-host proxying is not allowed.\n', { status: 403 });
  }
  if (target && !ALLOWED_PROXY_HOSTS.has(target.hostname)) {
    return new Response('Host not allowed.\n', { status: 403 });
  }
  if (!target) {
    return new Response('Bad proxy URL. Use /p/https://example.com/path\n', {
      status: 400,
      headers: { 'content-type': 'text/plain; charset=utf-8' },
    });
  }

  const upstreamHeaders = new Headers(request.headers);
  upstreamHeaders.set('referer', target.origin + '/');
  upstreamHeaders.set('origin', target.origin);
  // Request an uncompressed body: we may need to rewrite the text, and
  // upstream.text() cannot see through content-encoding in local dev.
  upstreamHeaders.delete('accept-encoding');
  upstreamHeaders.set('accept-encoding', 'identity');

  const upstreamRequest = new Request(target.href, {
    method: request.method,
    headers: upstreamHeaders,
    body: ['GET', 'HEAD'].includes(request.method) ? undefined : request.body,
    redirect: 'manual',
    // Worker fetches carry their own client context; a bare request is cleaner.
    cf: { scrapeShield: false },
  });

  let upstream;
  try {
    upstream = await fetch(upstreamRequest);
  } catch (err) {
    return new Response(`Upstream fetch failed: ${err.message}\n`, {
      status: 502,
      headers: { 'content-type': 'text/plain; charset=utf-8' },
    });
  }

  const responseHeaders = new Headers();
  upstream.headers.forEach((value, name) => {
    const lower = name.toLowerCase();
    if (STRIP_RESPONSE_HEADERS.includes(lower)) return;
    if (lower === 'set-cookie') {
      // Drop Domain/Secure attributes so cookies stay scoped to our subdomain.
      responseHeaders.append('set-cookie', value.replace(/domain=[^;]+;?/gi, '').replace(/;\s*secure/gi, ''));
      return;
    }
    if (lower === 'content-security-policy' || lower.startsWith('cross-origin-')) return;
    if (lower === 'link' || lower === 'source-map' || lower === 'report-to' || lower === 'reporting-endpoints') return;
    responseHeaders.append(name, value);
  });

  responseHeaders.set('x-proxied-by', 'evanle-games-proxy');
  responseHeaders.set('access-control-allow-origin', '*');

  if (upstream.status >= 300 && upstream.status < 400) {
    const location = upstream.headers.get('location');
    if (location) responseHeaders.set('location', proxify(target, location));
    return new Response(null, { status: upstream.status, headers: responseHeaders });
  }

  const kind = textKind(upstream.headers.get('content-type'));
  if (kind === 'other') {
    return new Response(upstream.body, { status: upstream.status, headers: responseHeaders });
  }

  const rawBody = await upstream.text();
  const rewritten = rewriteText(rawBody, target, kind);
  responseHeaders.delete('content-length');
  responseHeaders.delete('content-encoding');
  responseHeaders.set('content-type', upstream.headers.get('content-type'));
  return new Response(rewritten, { status: upstream.status, headers: responseHeaders });
}

/**
 * WebSocket forwarder for Wisp relays: /wisp/<upstream-host>/<upstream-path>
 * The school network only ever sees games.evanle.dev; the Worker opens the
 * outbound WebSocket to the relay and pipes frames both ways. No UDP is needed
 * for this hop (the relay handles UDP to the game server itself).
 */
const WISP_UPSTREAMS = new Set([
  'studyworkandmore.uk',
  'lichology.com',
  'mages.io',
  'petezahgames.com',
  'wisp.mercurywork.shop',
]);

async function handleWispForward(request, url) {
  if ((request.headers.get('upgrade') || '').toLowerCase() !== 'websocket') {
    return new Response('Wisp forwarder. Use wss://games.evanle.dev/wisp/<host>/<path>\n', {
      status: 426,
      headers: { 'content-type': 'text/plain; charset=utf-8' },
    });
  }

  const rest = url.pathname.slice('/wisp/'.length);
  const slash = rest.indexOf('/');
  const host = slash === -1 ? rest : rest.slice(0, slash);
  if (!WISP_UPSTREAMS.has(host)) {
    return new Response('Upstream not allowed.\n', { status: 403 });
  }
  // workerd's fetch does not accept wss://; outbound WebSockets use https://.
  const upstreamUrl = `https://${host}${slash === -1 ? '/' : rest.slice(slash)}${url.search}`;

  const upstreamHeaders = { upgrade: 'websocket' };
  // Forward the browser's Origin so relays with origin policies see the real site.
  const origin = request.headers.get('origin');
  if (origin) upstreamHeaders.origin = origin;

  let upstreamResponse;
  try {
    upstreamResponse = await fetch(upstreamUrl, { headers: upstreamHeaders });
  } catch (err) {
    return new Response(`Upstream Wisp unreachable: ${err.message}\n`, { status: 502 });
  }

  const upstreamSocket = upstreamResponse.webSocket;
  if (!upstreamSocket) {
    return new Response('Upstream refused the WebSocket upgrade.\n', { status: 502 });
  }

  const [client, browser] = new WebSocketPair();
  browser.accept();
  upstreamSocket.accept();

  browser.addEventListener('message', (event) => {
    try { upstreamSocket.send(event.data); } catch (_) { /* closing */ }
  });
  upstreamSocket.addEventListener('message', (event) => {
    try { browser.send(event.data); } catch (_) { /* closing */ }
  });
  browser.addEventListener('close', () => {
    try { upstreamSocket.close(1000); } catch (_) { /* already closed */ }
  });
  upstreamSocket.addEventListener('close', () => {
    try { browser.close(1000); } catch (_) { /* already closed */ }
  });
  browser.addEventListener('error', () => {
    try { upstreamSocket.close(1011); } catch (_) { /* already closed */ }
  });
  upstreamSocket.addEventListener('error', () => {
    try { browser.close(1011); } catch (_) { /* already closed */ }
  });

  return new Response(null, { status: 101, webSocket: client });
}

/**
 * Human-verified launcher: POST /app with token=<h-captcha-response>
 * Verifies the token with hCaptcha siteverify before serving the ro26 launcher
 * HTML (kept off the public Pages site). A <base> tag points all relative assets
 * at the Pages origin, so scripts/styles/service workers resolve normally.
 */
async function verifyHuman(token, request, env) {
  if (!token) return false;
  const ip = request.headers.get('cf-connecting-ip');

  // hCaptcha is the gate now. Turnstile is still accepted so a page served
  // from a cached or not-yet-updated origin cannot lock anyone out mid-switch.
  if (env.HCAPTCHA_SECRET) {
    const form = new URLSearchParams();
    form.set('secret', env.HCAPTCHA_SECRET);
    form.set('response', token);
    if (env.HCAPTCHA_SITEKEY) form.set('sitekey', env.HCAPTCHA_SITEKEY);
    if (ip) form.set('remoteip', ip);
    try {
      const res = await fetch('https://api.hcaptcha.com/siteverify', {
        method: 'POST',
        body: form,
      });
      const data = await res.json();
      if (data.success === true) return true;
    } catch (_) {
      // fall through to the legacy provider
    }
  }

  if (env.TURNSTILE_SECRET) {
    const form = new URLSearchParams();
    form.set('secret', env.TURNSTILE_SECRET);
    form.set('response', token);
    if (ip) form.set('remoteip', ip);
    try {
      const res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
        method: 'POST',
        body: form,
      });
      const data = await res.json();
      if (data.success === true) return true;
    } catch (_) {
      // both providers failed
    }
  }

  return false;
}

/** Sign a verification cookie with an hourly timestamp so it cannot be forged. */
async function signVerified(secret, host) {
  const ts = Math.floor(Date.now() / 3600000);
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  // The host is part of the signed payload, so a cookie minted on one host
  // cannot be replayed on another.
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`ro26:${host}:${ts}`));
  const hex = Array.from(new Uint8Array(sig)).map((b) => b.toString(16).padStart(2, '0')).join('');
  return `${ts}.${hex}`;
}

async function handleAppLaunch(request, url, env) {
  if (request.method === 'POST') {
    // Token arrives in the POST body, never in a URL (no history/referrer leakage).
    const body = await request.text();
    const token = new URLSearchParams(body).get('token') || body.trim();
    const ok = await verifyHuman(token, request, env);
    if (!ok) return new Response('Human verification required.\n', { status: 403 });
  } else if (request.method === 'GET' || request.method === 'HEAD') {
    if (!(await hasVerifiedSession(request, env))) {
      return new Response('Human verification required.\n', { status: 403 });
    }
  } else {
    return new Response('Method not allowed.\n', { status: 405 });
  }

  const upstream = await fetch('https://raw.githubusercontent.com/lolwutboi987/ro26/main/src/app.html');
  if (!upstream.ok) return new Response('Launcher unavailable.\n', { status: 502 });
  let html = await upstream.text();
  html = html.replace(/<head>/i, `<head>\n\t\t<base href="https://${url.host}/" />`);
  return new Response(html, {
    status: 200,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      // One verification unlocks the rest of the session's game paths.
      'set-cookie': `ro26_verified=${await signVerified(env.SESSION_SECRET, url.host)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=21600`,
    },
  });
}

/** Constant-time-ish equality for equal-length hex strings. */
function hexEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/**
 * Game-only paths (browser shell, player) require the verified cookie.
 * The cookie value is "<hour>.<hmac>" and is checked as a whole: the exact hour
 * is parsed out and re-signed, then compared in full (no substring matching),
 * with a window matching the 6-hour cookie lifetime.
 */
async function hasVerifiedSession(request, env) {
  const cookie = request.headers.get('cookie') || '';
  const match = cookie.match(/(?:^|;\s*)ro26_verified=(\d+)\.([0-9a-f]{64})(?:;|$)/);
  if (!match) return false;
  const ts = Number(match[1]);
  const now = Math.floor(Date.now() / 3600000);
  if (ts > now || ts < now - 5) return false; // current hour plus 5 prior hours = 6 hours
  const host = new URL(request.url).host;
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(env.SESSION_SECRET),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`ro26:${host}:${ts}`));
  const expected = Array.from(new Uint8Array(sig)).map((b) => b.toString(16).padStart(2, '0')).join('');
  return hexEqual(match[2], expected);
}

async function handleGatedGamePath(request, url, env) {
  if (!['GET', 'HEAD'].includes(request.method)) {
    return new Response('Method not allowed.\n', { status: 405 });
  }
  if (!(await hasVerifiedSession(request, env))) {
    return new Response('Human verification required.\n', { status: 403 });
  }
  if (url.pathname === '/browser.html') {
    const upstream = await fetch('https://raw.githubusercontent.com/lolwutboi987/ro26/main/src/browser.html');
    if (!upstream.ok) return new Response('Browser unavailable.\n', { status: 502 });
    let html = await upstream.text();
    html = html.replace(/<head>/i, `<head>\n\t\t<base href="https://${url.host}/" />`);
    return new Response(html, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } });
  }
  return handleSitePassthrough(request, url);
}

/**
 * Pass the rest of the calculator site through to its Pages origin, so the
 * Worker can front solver.evanle.dev entirely and only gate /app.
 */
async function handleSitePassthrough(request, url) {
  const upstreamUrl = `https://${url.host}${url.pathname}${url.search}`;
  const upstreamRequest = new Request(upstreamUrl, {
    method: request.method,
    headers: request.headers,
    body: ['GET', 'HEAD'].includes(request.method) ? undefined : request.body,
  });
  return fetch(upstreamRequest);
}

/** Same as /app but for the evanle.dev/calculator catalog. */
async function handleCatalogApp(request, url, env) {
  if (request.method === 'POST') {
    const body = await request.text();
    const token = new URLSearchParams(body).get('token') || body.trim();
    const ok = await verifyHuman(token, request, env);
    if (!ok) return new Response('Human verification required.\n', { status: 403 });
  } else if (request.method === 'GET' || request.method === 'HEAD') {
    if (!(await hasVerifiedSession(request, env))) {
      return new Response('Human verification required.\n', { status: 403 });
    }
  } else {
    return new Response('Method not allowed.\n', { status: 405 });
  }

  const upstream = await fetch('https://raw.githubusercontent.com/lolwutboi987/evanle.dev/main/calculator/catalog-index.html');
  if (!upstream.ok) return new Response('Catalog unavailable.\n', { status: 502 });
  let html = await upstream.text();
  html = html.replace(/<head>/i, `<head>\n    <base href="https://${url.host}/calculator/" />`);
  return new Response(html, {
    status: 200,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'set-cookie': `ro26_verified=${await signVerified(env.SESSION_SECRET, url.host)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=21600`,
    },
  });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    // Cloudflare serves its default content-signals file on this host, which
    // tells crawlers the opposite of what we want. Answer it ourselves.
    if (url.pathname === '/robots.txt') {
      return new Response('User-agent: *\nDisallow: /\n', {
        status: 200,
        headers: {
          'content-type': 'text/plain; charset=utf-8',
          'cache-control': 'public, max-age=3600',
        },
      });
    }
    if (url.pathname === '/calculator/app') {
      return handleCatalogApp(request, url, env);
    }
    if (url.pathname === '/calculator/play.html') {
      if (!(await hasVerifiedSession(request, env))) {
        return new Response('Human verification required.\n', { status: 403 });
      }
      return handleSitePassthrough(request, url);
    }
    if (url.pathname === '/app') {
      return handleAppLaunch(request, url, env);
    }
    if (url.pathname === '/browser.html' || url.pathname.startsWith('/player/') ||
        url.pathname.startsWith('/js/') || url.pathname.startsWith('/scramjet/') ||
        url.pathname.startsWith('/controller/')) {
      return handleGatedGamePath(request, url, env);
    }
    if (url.pathname.startsWith('/vpn/')) {
      return handleVpn(request, url, env);
    }
    if (url.pathname.startsWith('/wisp/')) {
      return handleWispForward(request, url);
    }
    if (!url.pathname.startsWith(PROXY_PREFIX)) {
      if (['solver.evanle.dev', 'www.evanle.dev'].includes(url.host)) {
        return handleSitePassthrough(request, url);
      }
      return new Response('evanle games proxy. Usage: /p/https://example.com/\n', {
        status: 404,
        headers: { 'content-type': 'text/plain; charset=utf-8' },
      });
    }
    return handleProxy(request);
  },
};
