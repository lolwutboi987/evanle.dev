/**
 * HTTP-carried Wisp tunnel ("in-web VPN").
 *
 * School DPI blocks WebSocket upgrades, so the browser never opens one. It
 * speaks ordinary HTTPS to our own origin instead, and this Durable Object
 * holds the upstream Wisp WebSocket on the other side:
 *
 *   POST /vpn/open?sid=<id>    {"url":"wss://relay/wisp/"}  -> connect upstream
 *   GET  /vpn/stream?sid=<id>  text/event-stream            -> server -> browser
 *   POST /vpn/send?sid=<id>    binary body                  -> browser -> server
 *   POST /vpn/close?sid=<id>                                -> tear down
 *
 * One instance per session id keeps the stream and the POSTs on the same
 * object. Frames are base64 inside SSE comments-free `data:` lines, so every
 * packet on the wire is a normal HTTPS request or a normal event-stream body.
 */

const TEXT = { 'content-type': 'text/plain; charset=utf-8' };
const MAX_QUEUE = 8192;

/** Only these relays may be reached; this is not an open tunnel. */
const TUNNEL_UPSTREAMS = new Set([
  'studyworkandmore.uk',
  'lichology.com',
  'mages.io',
  'petezahgames.com',
  'wisp.mercurywork.shop',
]);

/** WebSocket payloads arrive as ArrayBuffer, Blob, or string; unify to bytes. */
async function toBytes(data) {
  if (data == null) return new Uint8Array(0);
  if (typeof data === 'string') return new TextEncoder().encode(data);
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  if (typeof data.arrayBuffer === 'function') return new Uint8Array(await data.arrayBuffer());
  return new Uint8Array(0);
}

function toBase64(bytes) {
  const arr = new Uint8Array(bytes);
  let out = '';
  for (let i = 0; i < arr.length; i += 0x8000) {
    out += String.fromCharCode.apply(null, arr.subarray(i, i + 0x8000));
  }
  return btoa(out);
}

function fromBase64(text) {
  const bin = atob(text);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export class VpnSession {
  constructor(state, env) {
    this.state = state;
    this.env = env;
    this.upstream = null;
    this.controllers = new Set();
    this.queue = [];
    this.encoder = new TextEncoder();
  }

  /** Queue a downstream frame, or fan it out to any open streams. */
  emit(chunk) {
    const frame = `data: ${toBase64(chunk)}\n\n`;
    if (this.controllers.size === 0) {
      if (this.queue.length >= MAX_QUEUE) this.queue.shift();
      this.queue.push(frame);
      return;
    }
    const bytes = this.encoder.encode(frame);
    for (const controller of this.controllers) {
      try {
        controller.enqueue(bytes);
      } catch (_) {
        this.controllers.delete(controller);
      }
    }
  }

  async open(request) {
    if (this.upstream) return new Response('Session already open.\n', { status: 409, headers: TEXT });

    let target;
    try {
      target = JSON.parse(await request.text()).url;
    } catch (_) {
      return new Response('Bad session request.\n', { status: 400, headers: TEXT });
    }

    let parsed;
    try {
      parsed = new URL(target);
    } catch (_) {
      return new Response('Bad relay URL.\n', { status: 400, headers: TEXT });
    }
    if (parsed.protocol !== 'wss:' && parsed.protocol !== 'ws:') {
      return new Response('Relay URL must be ws:// or wss://.\n', { status: 400, headers: TEXT });
    }

    // The client's default points at our own /wisp/<host>/<path> forwarder, so
    // the browser only ever names one host. Resolve that to the real relay here,
    // where the school cannot see it.
    if (parsed.hostname === 'games.evanle.dev' || parsed.hostname === 'solver.evanle.dev') {
      const rest = parsed.pathname.replace(/^\/wisp\//, '');
      const slash = rest.indexOf('/');
      const relayHost = slash === -1 ? rest : rest.slice(0, slash);
      if (!TUNNEL_UPSTREAMS.has(relayHost)) {
        return new Response('Relay host not allowed.\n', { status: 403, headers: TEXT });
      }
      parsed = new URL(`https://${relayHost}${slash === -1 ? '/' : rest.slice(slash)}${parsed.search}`);
    } else if (!TUNNEL_UPSTREAMS.has(parsed.hostname)) {
      return new Response('Relay host not allowed.\n', { status: 403, headers: TEXT });
    }

    // workerd will not fetch wss://; outbound WebSockets go over https://.
    const upstreamUrl = `https://${parsed.host}${parsed.pathname}${parsed.search}`;
    let response;
    try {
      response = await fetch(upstreamUrl, { headers: { upgrade: 'websocket' } });
    } catch (err) {
      return new Response(`Relay unreachable: ${err.message}\n`, { status: 502, headers: TEXT });
    }

    const socket = response.webSocket;
    if (!socket) return new Response('Relay refused the upgrade.\n', { status: 502, headers: TEXT });

    socket.accept();
    this.upstream = socket;

    socket.addEventListener('message', async (event) => {
      const data = await toBytes(event.data);
      if (data.byteLength) this.emit(data);
    });
    socket.addEventListener('close', () => {
      for (const controller of this.controllers) {
        try {
          controller.close();
        } catch (_) {
          // already closed
        }
      }
      this.controllers.clear();
      this.upstream = null;
    });
    socket.addEventListener('error', () => {
      try {
        socket.close(1011);
      } catch (_) {
        // already closed
      }
    });

    return new Response('open\n', { status: 200, headers: TEXT });
  }

  stream() {
    let controller;
    let heartbeat;
    const body = new ReadableStream({
      start: (c) => {
        controller = c;
        this.controllers.add(c);
        for (const frame of this.queue) c.enqueue(this.encoder.encode(frame));
        this.queue.length = 0;
        // An idle stream is closed by proxies and the edge; a comment line keeps
        // the connection warm without being mistaken for a frame.
        heartbeat = setInterval(() => {
          try {
            c.enqueue(this.encoder.encode(': keepalive\n\n'));
          } catch (_) {
            clearInterval(heartbeat);
          }
        }, 15000);
      },
      cancel: () => {
        clearInterval(heartbeat);
        this.controllers.delete(controller);
      },
    });
    return new Response(body, {
      status: 200,
      headers: {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-store',
        'x-accel-buffering': 'no',
        connection: 'keep-alive',
      },
    });
  }

  async send(request) {
    if (!this.upstream) return new Response('Session is not open.\n', { status: 409, headers: TEXT });
    const body = await request.arrayBuffer();
    if (body.byteLength) {
      try {
        this.upstream.send(body);
      } catch (_) {
        return new Response('Relay closed.\n', { status: 502, headers: TEXT });
      }
    }
    return new Response(null, { status: 204 });
  }

  close() {
    if (this.upstream) {
      try {
        this.upstream.close(1000);
      } catch (_) {
        // already closed
      }
    }
    this.upstream = null;
    for (const controller of this.controllers) {
      try {
        controller.close();
      } catch (_) {
        // already closed
      }
    }
    this.controllers.clear();
    return new Response('closed\n', { status: 200, headers: TEXT });
  }

  async fetch(request) {
    const path = new URL(request.url).pathname;
    if (path.endsWith('/open')) return this.open(request);
    if (path.endsWith('/stream')) return this.stream();
    if (path.endsWith('/send')) return this.send(request);
    if (path.endsWith('/close')) return this.close();
    return new Response('Unknown tunnel operation.\n', { status: 404, headers: TEXT });
  }
}

// The launcher runs on solver.evanle.dev and the tunnel on games.evanle.dev,
// so every call here is cross-origin. Without these headers the browser blocks
// them before the request is ever sent.
const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, OPTIONS',
  'access-control-allow-headers': 'content-type',
  'access-control-max-age': '86400',
};

/** Route /vpn/<op>?sid=<id> into the session object for that id. */
export async function handleVpn(request, url, env) {
  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: CORS });
  }
  const op = url.pathname.slice('/vpn/'.length);
  if (!['open', 'stream', 'send', 'close'].includes(op)) {
    return new Response('Unknown tunnel operation.\n', { status: 404, headers: TEXT });
  }
  const sid = url.searchParams.get('sid') || '';
  if (!/^[a-zA-Z0-9_-]{16,64}$/.test(sid)) {
    return new Response('Bad session id.\n', { status: 400, headers: TEXT });
  }
  const id = env.VPN_SESSION.idFromName(sid);
  // Pass the original request through: rebuilding it would drop POST bodies.
  const response = await env.VPN_SESSION.get(id).fetch(request);
  const headers = new Headers(response.headers);
  for (const [name, value] of Object.entries(CORS)) headers.set(name, value);
  return new Response(response.body, { status: response.status, headers });
}
