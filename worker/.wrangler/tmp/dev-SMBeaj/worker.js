var __defProp = Object.defineProperty;
var __name = (target, value) => __defProp(target, "name", { value, configurable: true });

// src/worker.js
var PROXY_PREFIX = "/p/";
var SELF_HOSTS = ["games.evanle.dev", "evanle.dev", "www.evanle.dev", "localhost", "127.0.0.1"];
function parseProxiedUrl(requestUrl) {
  const url = new URL(requestUrl);
  let rest = url.pathname + url.search;
  if (!rest.startsWith(PROXY_PREFIX)) return null;
  rest = rest.slice(PROXY_PREFIX.length);
  if (!/^https?:\/\//.test(rest)) rest = "https://" + rest;
  try {
    return new URL(rest);
  } catch (_) {
    return null;
  }
}
__name(parseProxiedUrl, "parseProxiedUrl");
function proxify(targetUrl, raw) {
  if (!raw) return raw;
  if (/^(data:|blob:|javascript:|mailto:|about:|#)/i.test(raw)) return raw;
  let resolved;
  try {
    resolved = new URL(raw, targetUrl);
  } catch (_) {
    return raw;
  }
  if (resolved.protocol !== "https:" && resolved.protocol !== "http:") return raw;
  if (SELF_HOSTS.includes(resolved.hostname)) return raw;
  return PROXY_PREFIX + resolved.href;
}
__name(proxify, "proxify");
function attrSafe(url) {
  return url.replace(/&/g, "%26").replace(/"/g, "%22");
}
__name(attrSafe, "attrSafe");
function rewriteText(text, targetUrl, kind) {
  let out = text;
  out = out.replace(/https?:\/\/[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}[^\s"'()<>\\]*/g, (match) => {
    const candidate = proxify(targetUrl, match);
    return candidate === match ? match : candidate;
  });
  if (kind === "html") {
    out = out.replace(
      /\s(href|src|action|poster|formaction|data-src)\s*=\s*(["'])\s*(\/(?!\/|p\/)[^"']*)\2/gi,
      (match, attr, quote, path) => ` ${attr}=${quote}${attrSafe(proxify(targetUrl, path))}${quote}`
    );
    out = out.replace(
      /\s(href|src|action|poster|formaction|data-src)\s*=\s*(["'])\s*\/\/([^"']+)\2/gi,
      (match, attr, quote, rest) => ` ${attr}=${quote}${attrSafe(proxify(targetUrl, "https://" + rest))}${quote}`
    );
  }
  if (kind === "css" || kind === "html") {
    out = out.replace(/url\(\s*(["']?)(\/(?!\/)[^"')]*)\1\s*\)/gi, (match, quote, path) => {
      return `url(${quote}${proxify(targetUrl, path)}${quote})`;
    });
    out = out.replace(/@import\s+(["'])(\/(?!\/)[^"']*)\1/gi, (match, quote, path) => {
      return `@import ${quote}${proxify(targetUrl, path)}${quote}`;
    });
  }
  return out;
}
__name(rewriteText, "rewriteText");
function textKind(contentType) {
  if (!contentType) return "other";
  if (contentType.includes("text/html") || contentType.includes("application/xhtml")) return "html";
  if (contentType.includes("text/css")) return "css";
  if (contentType.includes("javascript") || contentType.includes("ecmascript") || contentType.includes("application/json")) {
    return "js";
  }
  return "other";
}
__name(textKind, "textKind");
var STRIP_RESPONSE_HEADERS = [
  "x-frame-options",
  "content-security-policy",
  "content-security-policy-report-only",
  "permissions-policy",
  "clear-site-data"
];
async function handleProxy(request) {
  const target = parseProxiedUrl(request.url);
  if (!target) {
    return new Response("Bad proxy URL. Use /p/https://example.com/path\n", {
      status: 400,
      headers: { "content-type": "text/plain; charset=utf-8" }
    });
  }
  const upstreamHeaders = new Headers(request.headers);
  upstreamHeaders.set("referer", target.origin + "/");
  upstreamHeaders.set("origin", target.origin);
  upstreamHeaders.delete("accept-encoding");
  upstreamHeaders.set("accept-encoding", "identity");
  const upstreamRequest = new Request(target.href, {
    method: request.method,
    headers: upstreamHeaders,
    body: ["GET", "HEAD"].includes(request.method) ? void 0 : request.body,
    redirect: "manual",
    // Worker fetches carry their own client context; a bare request is cleaner.
    cf: { scrapeShield: false }
  });
  let upstream;
  try {
    upstream = await fetch(upstreamRequest);
  } catch (err) {
    return new Response(`Upstream fetch failed: ${err.message}
`, {
      status: 502,
      headers: { "content-type": "text/plain; charset=utf-8" }
    });
  }
  const responseHeaders = new Headers();
  upstream.headers.forEach((value, name) => {
    const lower = name.toLowerCase();
    if (STRIP_RESPONSE_HEADERS.includes(lower)) return;
    if (lower === "set-cookie") {
      responseHeaders.append("set-cookie", value.replace(/domain=[^;]+;?/gi, "").replace(/;\s*secure/gi, ""));
      return;
    }
    if (lower === "content-security-policy" || lower.startsWith("cross-origin-")) return;
    if (lower === "link" || lower === "source-map" || lower === "report-to" || lower === "reporting-endpoints") return;
    responseHeaders.append(name, value);
  });
  responseHeaders.set("x-proxied-by", "evanle-games-proxy");
  responseHeaders.set("access-control-allow-origin", "*");
  if (upstream.status >= 300 && upstream.status < 400) {
    const location = upstream.headers.get("location");
    if (location) responseHeaders.set("location", proxify(target, location));
    return new Response(null, { status: upstream.status, headers: responseHeaders });
  }
  const kind = textKind(upstream.headers.get("content-type"));
  if (kind === "other") {
    return new Response(upstream.body, { status: upstream.status, headers: responseHeaders });
  }
  const rawBody = await upstream.text();
  const rewritten = rewriteText(rawBody, target, kind);
  responseHeaders.delete("content-length");
  responseHeaders.delete("content-encoding");
  responseHeaders.set("content-type", upstream.headers.get("content-type"));
  return new Response(rewritten, { status: upstream.status, headers: responseHeaders });
}
__name(handleProxy, "handleProxy");
var worker_default = {
  async fetch(request) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith(PROXY_PREFIX)) {
      return new Response("evanle games proxy. Usage: /p/https://example.com/\n", {
        status: 404,
        headers: { "content-type": "text/plain; charset=utf-8" }
      });
    }
    return handleProxy(request);
  }
};

// ../../../.npm/_npx/d77349f55c2be1c0/node_modules/wrangler/templates/middleware/middleware-ensure-req-body-drained.ts
var drainBody = /* @__PURE__ */ __name(async (request, env, _ctx, middlewareCtx) => {
  try {
    return await middlewareCtx.next(request, env);
  } finally {
    try {
      if (request.body !== null && !request.bodyUsed) {
        const reader = request.body.getReader();
        while (!(await reader.read()).done) {
        }
      }
    } catch (e) {
      console.error("Failed to drain the unused request body.", e);
    }
  }
}, "drainBody");
var middleware_ensure_req_body_drained_default = drainBody;

// ../../../.npm/_npx/d77349f55c2be1c0/node_modules/wrangler/templates/middleware/middleware-miniflare3-json-error.ts
function reduceError(e) {
  return {
    name: e?.name,
    message: e?.message ?? String(e),
    stack: e?.stack,
    cause: e?.cause === void 0 ? void 0 : reduceError(e.cause)
  };
}
__name(reduceError, "reduceError");
var jsonError = /* @__PURE__ */ __name(async (request, env, _ctx, middlewareCtx) => {
  try {
    return await middlewareCtx.next(request, env);
  } catch (e) {
    const error = reduceError(e);
    const body = JSON.stringify(error);
    const headers = {
      "Content-Type": "application/json",
      "MF-Experimental-Error-Stack": "true"
    };
    const encoded = encodeURIComponent(body);
    if (encoded.length <= 8192) {
      headers["MF-Experimental-Error-Stack-Payload"] = encoded;
    }
    return new Response(body, { status: 500, headers });
  }
}, "jsonError");
var middleware_miniflare3_json_error_default = jsonError;

// .wrangler/tmp/bundle-uzIrMZ/middleware-insertion-facade.js
var __INTERNAL_WRANGLER_MIDDLEWARE__ = [
  middleware_ensure_req_body_drained_default,
  middleware_miniflare3_json_error_default
];
var middleware_insertion_facade_default = worker_default;

// ../../../.npm/_npx/d77349f55c2be1c0/node_modules/wrangler/templates/middleware/common.ts
var __facade_middleware__ = [];
function __facade_register__(...args) {
  __facade_middleware__.push(...args.flat());
}
__name(__facade_register__, "__facade_register__");
function __facade_invokeChain__(request, env, ctx, dispatch, middlewareChain) {
  const [head, ...tail] = middlewareChain;
  const middlewareCtx = {
    dispatch,
    next(newRequest, newEnv) {
      return __facade_invokeChain__(newRequest, newEnv, ctx, dispatch, tail);
    }
  };
  return head(request, env, ctx, middlewareCtx);
}
__name(__facade_invokeChain__, "__facade_invokeChain__");
function __facade_invoke__(request, env, ctx, dispatch, finalMiddleware) {
  return __facade_invokeChain__(request, env, ctx, dispatch, [
    ...__facade_middleware__,
    finalMiddleware
  ]);
}
__name(__facade_invoke__, "__facade_invoke__");

// .wrangler/tmp/bundle-uzIrMZ/middleware-loader.entry.ts
var __Facade_ScheduledController__ = class ___Facade_ScheduledController__ {
  constructor(scheduledTime, cron, noRetry) {
    this.scheduledTime = scheduledTime;
    this.cron = cron;
    this.#noRetry = noRetry;
  }
  scheduledTime;
  cron;
  static {
    __name(this, "__Facade_ScheduledController__");
  }
  #noRetry;
  noRetry() {
    if (!(this instanceof ___Facade_ScheduledController__)) {
      throw new TypeError("Illegal invocation");
    }
    this.#noRetry();
  }
};
function wrapExportedHandler(worker) {
  if (__INTERNAL_WRANGLER_MIDDLEWARE__ === void 0 || __INTERNAL_WRANGLER_MIDDLEWARE__.length === 0) {
    return worker;
  }
  for (const middleware of __INTERNAL_WRANGLER_MIDDLEWARE__) {
    __facade_register__(middleware);
  }
  const fetchDispatcher = /* @__PURE__ */ __name(function(request, env, ctx) {
    if (worker.fetch === void 0) {
      throw new Error("Handler does not export a fetch() function.");
    }
    return worker.fetch(request, env, ctx);
  }, "fetchDispatcher");
  return {
    ...worker,
    fetch(request, env, ctx) {
      const dispatcher = /* @__PURE__ */ __name(function(type, init) {
        if (type === "scheduled" && worker.scheduled !== void 0) {
          const controller = new __Facade_ScheduledController__(
            Date.now(),
            init.cron ?? "",
            () => {
            }
          );
          return worker.scheduled(controller, env, ctx);
        }
      }, "dispatcher");
      return __facade_invoke__(request, env, ctx, dispatcher, fetchDispatcher);
    }
  };
}
__name(wrapExportedHandler, "wrapExportedHandler");
function wrapWorkerEntrypoint(klass) {
  if (__INTERNAL_WRANGLER_MIDDLEWARE__ === void 0 || __INTERNAL_WRANGLER_MIDDLEWARE__.length === 0) {
    return klass;
  }
  for (const middleware of __INTERNAL_WRANGLER_MIDDLEWARE__) {
    __facade_register__(middleware);
  }
  return class extends klass {
    #fetchDispatcher = /* @__PURE__ */ __name((request, env, ctx) => {
      this.env = env;
      this.ctx = ctx;
      if (super.fetch === void 0) {
        throw new Error("Entrypoint class does not define a fetch() function.");
      }
      return super.fetch(request);
    }, "#fetchDispatcher");
    #dispatcher = /* @__PURE__ */ __name((type, init) => {
      if (type === "scheduled" && super.scheduled !== void 0) {
        const controller = new __Facade_ScheduledController__(
          Date.now(),
          init.cron ?? "",
          () => {
          }
        );
        return super.scheduled(controller);
      }
    }, "#dispatcher");
    fetch(request) {
      return __facade_invoke__(
        request,
        this.env,
        this.ctx,
        this.#dispatcher,
        this.#fetchDispatcher
      );
    }
  };
}
__name(wrapWorkerEntrypoint, "wrapWorkerEntrypoint");
var WRAPPED_ENTRY;
if (typeof middleware_insertion_facade_default === "object") {
  WRAPPED_ENTRY = wrapExportedHandler(middleware_insertion_facade_default);
} else if (typeof middleware_insertion_facade_default === "function") {
  WRAPPED_ENTRY = wrapWorkerEntrypoint(middleware_insertion_facade_default);
}
var middleware_loader_entry_default = WRAPPED_ENTRY;
export {
  __INTERNAL_WRANGLER_MIDDLEWARE__,
  middleware_loader_entry_default as default
};
//# sourceMappingURL=worker.js.map
