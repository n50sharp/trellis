// R114 (Kheira v1.0.6): the page side of the feature seed list (mission/src/learn/seed.ts). Two read-only expressions run in the app's OWN
// page through CDP Runtime.evaluate (the page's own sign-in applies, nothing leaves the machine):
//   - seedFactsExpression: names only (address keys, saved-state names, script addresses, routes of network calls, page-made objects with
//     functions). It never reads a value, never runs a getter, never changes the page.
//   - seedFetchExpression: one same-site request, cut at a size. Only GET, plus the tool-list handshake (initialize / tools/list).
// The pass never calls a tool and never writes. Design: docs/68 item 1.

/** The slice of a CDP session the probe needs (netcapture.ts NetSession has it). */
export interface SeedSession {
  send(method: string, params?: Record<string, unknown>): Promise<unknown>;
}

export interface SeedPageFacts {
  url: string;
  scripts: string[];
  inlineScripts: string[];
  addressKeys: string[];
  storageKeys: string[];
  globals: Array<{ name: string; members: string[] }>;
  routes: string[];
}

export interface SeedFetchResult {
  status: number;
  text: string;
  headers?: Record<string, string>;
}

const INLINE_MAX = 200_000;

/** The expression that gathers the page facts; it answers one JSON string. Self-contained, so it can be run in a fake page in a test. */
export function seedFactsExpression(): string {
  return `(() => {
  const out = { url: "", scripts: [], inlineScripts: [], addressKeys: [], storageKeys: [], globals: [], routes: [] };
  const dec = (s) => { try { return decodeURIComponent(s); } catch (e) { return s; } };
  const keysOf = (s) => String(s || "").split("&").map((p) => dec(p.split("=")[0] || "")).filter((k) => /^[A-Za-z_][\\w.-]{0,39}$/.test(k));
  const guard = (fn) => { try { fn(); } catch (e) { /* a part of the page that refuses is skipped */ } };
  guard(() => { out.url = String(location.origin || "") + String(location.pathname || ""); });
  guard(() => {
    const h = String(location.hash || "").replace(/^#/, "");
    const hashQuery = h.indexOf("?") >= 0 ? h.slice(h.indexOf("?") + 1) : (h.indexOf("=") >= 0 ? h : "");
    out.addressKeys = [...new Set([...keysOf(String(location.search || "").replace(/^\\?/, "")), ...keysOf(hashQuery)])].slice(0, 50);
  });
  guard(() => {
    const names = [];
    for (const st of [localStorage, sessionStorage]) {
      guard(() => { const n = Number(st.length) || 0; for (let i = 0; i < n && i < 100; i++) { const k = st.key(i); if (typeof k === "string" && k.length <= 80) names.push(k); } });
    }
    out.storageKeys = [...new Set(names)].slice(0, 100);
  });
  guard(() => {
    const list = Array.from(document.scripts || []);
    out.scripts = list.map((s) => String(s.src || "")).filter((s) => s !== "").slice(0, 60);
    out.inlineScripts = list.filter((s) => !s.src && s.textContent).map((s) => String(s.textContent).slice(0, ${INLINE_MAX})).slice(0, 10);
  });
  guard(() => {
    out.routes = performance.getEntriesByType("resource").filter((e) => e.initiatorType === "fetch" || e.initiatorType === "xmlhttprequest").map((e) => String(e.name).split("?")[0].split("#")[0]).slice(0, 100);
  });
  guard(() => {
    const native = (f) => { try { return /\\[native code\\]/.test(Function.prototype.toString.call(f)); } catch (e) { return true; } };
    const SKIP = /^(window|self|top|parent|frames|globalThis|location|document|localStorage|sessionStorage|performance|navigator|history|console|screen|crypto|caches|indexedDB|speechSynthesis|visualViewport|chrome|google|dataLayer|gtag|ga|__REACT|__REDUX|__VUE|__NEXT|__NUXT|webpack|_gaq)/;
    const fnNames = (obj) => {
      const names = [];
      let o = obj;
      for (let depth = 0; o && depth < 2; depth++) {
        for (const k of Object.getOwnPropertyNames(o)) {
          if (k === "constructor" || k.charAt(0) === "_") continue;
          const d = Object.getOwnPropertyDescriptor(o, k);
          if (d && typeof d.value === "function" && !native(d.value)) names.push(k);
        }
        o = Object.getPrototypeOf(o);
      }
      return [...new Set(names)].slice(0, 30);
    };
    const loose = [];
    for (const k of Object.getOwnPropertyNames(window)) {
      if (out.globals.length >= 30) break;
      if (SKIP.test(k)) continue;
      const d = Object.getOwnPropertyDescriptor(window, k);
      if (!d || !("value" in d)) continue;
      const v = d.value;
      if (typeof v === "function") { if (!native(v) && k.charAt(0) !== "_") loose.push(k); continue; }
      if (v && typeof v === "object" && Object.prototype.toString.call(v) === "[object Object]") {
        const members = fnNames(v);
        if (members.length > 0) out.globals.push({ name: k, members });
      }
    }
    if (loose.length > 0) out.globals.push({ name: "window", members: loose.slice(0, 30) });
  });
  return JSON.stringify(out);
})()`;
}

/** The expression for one same-site request, cut at `maxBytes`. Answers null when it was refused or failed. */
export function seedFetchExpression(url: string, init: { method?: string; body?: string; headers?: Record<string, string> }, maxBytes: number, timeoutMs: number, credentials: "same-origin" | "omit" = "same-origin"): string {
  const q = { url, method: init.method === "POST" ? "POST" : "GET", ...(init.body !== undefined ? { body: init.body } : {}), headers: init.headers ?? {} };
  return `(async () => {
  const q = ${JSON.stringify(q)};
  try {
    const u = new URL(q.url, location.href);
    if (u.origin !== location.origin) return null;
    const init = { method: q.method, headers: Object.assign({}, q.headers, { "X-Kheira-Seed-Read": "1" }), credentials: ${JSON.stringify(credentials)}, redirect: "follow" };
    if (q.body !== undefined) init.body = q.body;
    if (typeof AbortSignal !== "undefined" && AbortSignal.timeout) init.signal = AbortSignal.timeout(${Math.max(1, Math.floor(timeoutMs))});
    const r = await fetch(u.href, init);
    if (new URL(r.url || u.href).origin !== location.origin) return null;
    const t = await r.text();
    const headers = {};
    const sid = r.headers && r.headers.get ? r.headers.get("mcp-session-id") : null;
    if (sid) headers["mcp-session-id"] = sid;
    return { status: r.status, text: t.length > ${Math.floor(maxBytes)} ? t.slice(0, ${Math.floor(maxBytes)}) : t, headers };
  } catch (e) {
    return null;
  }
})()`;
}

/** The only POST bodies the probe sends: the tool-list handshake. A tool is never called. */
const HANDSHAKE_BODY = /"method"\s*:\s*"(initialize|notifications\/initialized|tools\/list)"/;

const strs = (v: unknown, cap: number, max = 2_000): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x.length <= max).slice(0, cap) : []);

async function evaluate(session: SeedSession, expression: string, timeoutMs: number): Promise<unknown> {
  const res = (await session.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true, timeout: timeoutMs })) as { result?: { value?: unknown }; exceptionDetails?: unknown } | undefined;
  if (res?.exceptionDetails) throw new Error("the page refused");
  return res?.result?.value;
}

/** A SeedProbe (mission/src/learn/seed.ts) over the pane's CDP session. Structurally typed so the pane package needs no mission import. */
export function cdpSeedProbe(session: SeedSession, origin: string, o: { maxBytes?: number; timeoutMs?: number } = {}) {
  const maxBytes = o.maxBytes ?? 400_000;
  const timeoutMs = o.timeoutMs ?? 5_000;
  return {
    origin,
    async facts(): Promise<SeedPageFacts> {
      const v = await evaluate(session, seedFactsExpression(), timeoutMs);
      const j = JSON.parse(typeof v === "string" ? v : "{}") as Record<string, unknown>;
      const globals = Array.isArray(j["globals"]) ? (j["globals"] as unknown[]) : [];
      return {
        url: typeof j["url"] === "string" ? j["url"] : "",
        scripts: strs(j["scripts"], 60),
        inlineScripts: strs(j["inlineScripts"], 10, INLINE_MAX),
        addressKeys: strs(j["addressKeys"], 50, 80),
        storageKeys: strs(j["storageKeys"], 100, 80),
        globals: globals
          .map((g) => g as { name?: unknown; members?: unknown })
          .filter((g) => typeof g?.name === "string")
          .slice(0, 30)
          .map((g) => ({ name: g.name as string, members: strs(g.members, 30, 80) })),
        routes: strs(j["routes"], 100),
      };
    },
    async fetch(url: string, init: { method?: "GET" | "POST"; body?: string; headers?: Record<string, string> } = {}): Promise<SeedFetchResult | undefined> {
      try {
        if (new URL(url, origin).origin !== origin) return undefined;
        if (init.method === "POST" && !HANDSHAKE_BODY.test(init.body ?? "")) return undefined;
        const v = (await evaluate(session, seedFetchExpression(url, init, maxBytes, timeoutMs), timeoutMs + 2_000)) as SeedFetchResult | null | undefined;
        if (!v || typeof v.status !== "number" || typeof v.text !== "string") return undefined;
        return { status: v.status, text: v.text, ...(v.headers ? { headers: v.headers } : {}) };
      } catch {
        return undefined;
      }
    },
  };
}

/** R116: the only POST bodies a tool call sends: the handshake and one tools/call (the tool list question is the seed pass's own). */
const TOOL_BODY = /"method"\s*:\s*"(initialize|notifications\/initialized|tools\/call)"/;

/**
 * R116: a same-site fetcher for the app's own tools, over the pane's CDP session. Unlike the seed probe it sends NO sign-in (credentials "omit"),
 * so a tool that needs the owner's login answers 401 and is left alone. Only GET, the MCP handshake and `tools/call` are sent; the answer is cut
 * at a size and the call times out. Structurally typed like cdpSeedProbe.
 */
export function cdpToolFetch(session: SeedSession, origin: string, o: { maxBytes?: number; timeoutMs?: number } = {}): (url: string, init?: { method?: "GET" | "POST"; body?: string; headers?: Record<string, string> }) => Promise<SeedFetchResult | undefined> {
  const maxBytes = o.maxBytes ?? 100_000;
  const timeoutMs = o.timeoutMs ?? 6_000;
  return async (url, init = {}) => {
    try {
      if (new URL(url, origin).origin !== origin) return undefined;
      if (init.method === "POST" && !TOOL_BODY.test(init.body ?? "")) return undefined;
      const v = (await evaluate(session, seedFetchExpression(url, init, maxBytes, timeoutMs, "omit"), timeoutMs + 2_000)) as SeedFetchResult | null | undefined;
      if (!v || typeof v.status !== "number" || typeof v.text !== "string") return undefined;
      return { status: v.status, text: v.text, ...(v.headers ? { headers: v.headers } : {}) };
    } catch {
      return undefined;
    }
  };
}
