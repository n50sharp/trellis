// Browser-compatible CDP Network capture for Learn API on attached tabs.
// Noise filter and secret masking match auxiliary/packages/pane/src/driver/netcapture.ts without Node-only imports.

import type { ExtApiCall, ExtApiCaptureSummary } from "./protocol.ts";

export type DropReason = "asset" | "analytics" | "cross_site" | "not_json" | "not_data" | "failed" | "over_cap";

export interface CdpNetTransport {
  send(method: string, params?: Record<string, unknown>): Promise<Record<string, unknown>>;
}

const DEFAULT_MAX_CALLS = 400;
const DEFAULT_MAX_BODY = 200_000;

const ASSET_EXT = /\.(js|mjs|cjs|jsx|ts|css|scss|png|jpe?g|gif|svg|webp|avif|ico|bmp|woff2?|ttf|otf|eot|mp4|webm|ogg|mp3|wav|wasm|map|pdf|zip)$/i;
const DENY_RESOURCE = new Set(["image", "font", "stylesheet", "script", "media", "manifest", "texttrack", "websocket", "preflight", "ping", "cspviolationreport"]);
const DENY_MIME = /^(image|font|video|audio)\/|^text\/(css|javascript)|^application\/(javascript|x-javascript|font|octet-stream|wasm)/i;
const ANALYTICS =
  /google-analytics\.com|googletagmanager\.com|doubleclick\.net|sentry\.io|\/sentry\/|segment\.(io|com)|mixpanel\.com|amplitude\.com|hotjar\.com|facebook\.com\/tr|clarity\.ms|nr-data\.net|datadoghq|\/(collect|beacon|log_event|telemetry|jot|csp-report|client_event|tracking|logging)(\/|\?|$)/i;
const SCRIPTED = new Set(["xhr", "fetch"]);

function requestNoise(type: string, method: string, url: string): DropReason | undefined {
  const t = type.toLowerCase();
  if (method.toUpperCase() === "OPTIONS") return "asset";
  if (DENY_RESOURCE.has(t)) return "asset";
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return "not_data";
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return "not_data";
  if (ANALYTICS.test(url)) return "analytics";
  if (!SCRIPTED.has(t)) return ASSET_EXT.test(u.pathname) ? "asset" : "not_data";
  return undefined;
}

function responseNoise(status: number, mime: string): DropReason | undefined {
  if (status >= 300 && status < 400) return "failed";
  if (/^(image|font|video|audio)\//i.test(mime)) return "asset";
  return undefined;
}

const SECOND_LEVEL = new Set(["co", "com", "org", "net", "gov", "edu", "ac", "or", "ne", "go"]);

function siteOf(host: string): string {
  const h = host.toLowerCase().replace(/^\[|\]$/g, "");
  if (/^[\d.]+$/.test(h) || h.includes(":") || !h.includes(".")) return h;
  const p = h.split(".");
  const n = p.length >= 3 && p[p.length - 1]!.length === 2 && SECOND_LEVEL.has(p[p.length - 2]!) ? 3 : 2;
  return p.slice(-n).join(".");
}

function sameSite(a: string, b: string): boolean {
  return siteOf(a) === siteOf(b);
}

const MASK = "[masked]";
const SENSITIVE_KEY = /(pass(word|wd|phrase)?$|^pwd|secret|token|api[-_]?key|apikey|auth(?!or)|cookie|session|csrf|xsrf|credential|private[-_]?key|signature|^sig$|bearer|otp|cvv|cvc|card[-_]?number|^pin$)/i;
const SENSITIVE_HEADER = /^(cookie|set-cookie|authorization|proxy-authorization|x-csrf-token|x-xsrf-token)$|token|secret|api[-_]?key|auth(?!or)|csrf|xsrf|session/i;

function luhn(digits: string): boolean {
  let sum = 0;
  let alt = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let n = digits.charCodeAt(i) - 48;
    if (alt) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    sum += n;
    alt = !alt;
  }
  return sum % 10 === 0;
}

function looksSecret(v: string): boolean {
  const t = v.trim();
  if (t.length < 8) return false;
  if (/^eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*$/.test(t)) return true;
  if (/(^|[^A-Za-z0-9])(sk|pk|rk|ghp|gho|ghs|xox[abprs]|AKIA|AIza)[-_A-Za-z0-9]{12,}/.test(t)) return true;
  if (/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(t)) return true;
  if (/^(bearer|basic)\s+\S{12,}$/i.test(t)) return true;
  const digits = t.replace(/[\s-]/g, "");
  if (/^\d{13,19}$/.test(digits) && luhn(digits)) return true;
  if (!/\s/.test(t) && t.length >= 40 && /^[A-Za-z0-9+/=_-]+$/.test(t) && /[a-z]/.test(t) && /[A-Z]/.test(t) && /\d/.test(t)) return true;
  return false;
}

function maskText(s: string): string {
  return s
    .replace(/eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*/g, MASK)
    .replace(/(^|[^A-Za-z0-9])((?:sk|pk|rk|ghp|gho|ghs|xox[abprs]|AKIA|AIza)[-_A-Za-z0-9]{12,})/g, `$1${MASK}`)
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)/g, MASK);
}

function walk(v: unknown, key: string, depth: number): unknown {
  if (depth > 12) return MASK;
  if (typeof v === "string") return (key && SENSITIVE_KEY.test(key)) || looksSecret(v) ? MASK : maskText(v);
  if (Array.isArray(v)) return v.map((x) => walk(x, key, depth + 1));
  if (v && typeof v === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
      out[k] = SENSITIVE_KEY.test(k) && x !== null && typeof x !== "boolean" ? MASK : walk(x, k, depth + 1);
    }
    return out;
  }
  if ((typeof v === "number" || typeof v === "bigint") && key && SENSITIVE_KEY.test(key)) return MASK;
  return v;
}

function maskBody(text: string, contentType = ""): string {
  const t = text.trim();
  if (t === "") return text;
  if (t[0] === "{" || t[0] === "[") {
    try {
      return JSON.stringify(walk(JSON.parse(t), "", 0));
    } catch {
      /* fall through */
    }
  }
  if (/x-www-form-urlencoded/i.test(contentType) || (/^[^\s=&]+=[^\s]*(&[^\s=&]+=[^\s]*)*$/.test(t) && !t.includes("<"))) {
    const p = new URLSearchParams(t);
    const out = new URLSearchParams();
    for (const [k, v] of p) out.append(k, SENSITIVE_KEY.test(k) || looksSecret(v) ? MASK : maskText(v));
    return out.toString().replace(/%5Bmasked%5D/gi, MASK);
  }
  return maskText(text);
}

function maskUrl(raw: string): string {
  try {
    const u = new URL(raw);
    u.username = "";
    u.password = "";
    for (const [k, v] of [...u.searchParams]) if (SENSITIVE_KEY.test(k) || looksSecret(v)) u.searchParams.set(k, MASK);
    u.hash = "";
    return u.toString().replace(/%5Bmasked%5D/gi, MASK);
  } catch {
    return maskText(raw);
  }
}

function maskHeaders(h: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!h || typeof h !== "object") return out;
  for (const [k, v] of Object.entries(h as Record<string, unknown>)) {
    const name = k.toLowerCase();
    const val = typeof v === "string" ? v : String(v ?? "");
    out[name] = SENSITIVE_HEADER.test(name) || looksSecret(val) ? MASK : maskText(val);
  }
  return out;
}

const enc = new TextEncoder();
const dec = new TextDecoder();

async function sha256Hex(s: string): Promise<string> {
  const bytes = enc.encode(s);
  const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

function decodeBase64Utf8(b64: string): string {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return dec.decode(bytes);
}

function shrinkJsonValue(v: unknown, maxItems: number, maxStr: number, maxDepth: number, depth = 0): unknown {
  if (typeof v === "string") return v.length > maxStr ? `${v.slice(0, Math.max(0, maxStr - 3))}...` : v;
  if (Array.isArray(v)) {
    if (depth >= maxDepth) return [];
    return v.slice(0, maxItems).map((x) => shrinkJsonValue(x, maxItems, maxStr, maxDepth, depth + 1));
  }
  if (v && typeof v === "object") {
    if (depth >= maxDepth) return {};
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
      out[k] = shrinkJsonValue(x, maxItems, maxStr, maxDepth, depth + 1);
    }
    return out;
  }
  return v;
}

function cutUtf8(s: string, maxBytes: number): { text: string; cut: boolean } {
  const bytes = enc.encode(s);
  if (bytes.byteLength <= maxBytes) return { text: s, cut: false };
  const stripped = stripXssi(s).trimStart();
  if (stripped[0] === "{" || stripped[0] === "[") {
    try {
      const parsed = JSON.parse(stripped) as unknown;
      for (const [items, strLen, depth] of [
        [2, 200, 5],
        [1, 60, 3],
      ] as const) {
        const next = JSON.stringify(shrinkJsonValue(parsed, items, strLen, depth));
        if (enc.encode(next).byteLength <= maxBytes) return { text: next, cut: true };
      }
    } catch {
      // not valid JSON: fall back to raw byte cut
    }
  }
  return { text: dec.decode(bytes.subarray(0, maxBytes)), cut: true };
}

interface PendingReq {
  t: number;
  method: string;
  url: string;
  resource: "xhr" | "fetch";
  headers: unknown;
  postData?: string;
  hasPostData: boolean;
  status?: number;
  mime?: string;
  resHeaders?: unknown;
}

const num = (v: unknown, d = 0): number => (typeof v === "number" && Number.isFinite(v) ? v : d);
const str = (v: unknown): string => (typeof v === "string" ? v : "");
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" ? (v as Record<string, unknown>) : {});

function stripXssi(s: string): string {
  return s.replace(/^\)\]\}',?\n?/, "").replace(/^(for\s*\(;;\);|while\s*\(1\);)/, "");
}

function jsonLike(body: string, mime: string): boolean {
  const b = stripXssi(body).trimStart();
  if (b === "") return false;
  if (/json/i.test(mime)) return true;
  if (b[0] !== "{" && b[0] !== "[") return false;
  if (DENY_MIME.test(mime) && !/javascript/i.test(mime)) return false;
  try {
    JSON.parse(b);
    return true;
  } catch {
    return false;
  }
}

function graphqlOf(url: URL, method: string, body: string | undefined): ExtApiCall["graphql"] | undefined {
  const looksUrl = /graphql/i.test(url.pathname);
  let q = "";
  let op = "";
  if (body) {
    try {
      const j = JSON.parse(body) as unknown;
      const first = Array.isArray(j) ? obj(j[0]) : obj(j);
      q = str(first["query"]);
      op = str(first["operationName"]);
    } catch {
      /* not JSON */
    }
  } else if (method.toUpperCase() === "GET") {
    q = url.searchParams.get("query") ?? "";
    op = url.searchParams.get("operationName") ?? "";
  }
  if (!looksUrl && !(q && /^\s*(query|mutation|subscription|\{)/.test(q))) return undefined;
  const kind = /^\s*mutation\b/.test(q) ? "mutation" : /^\s*subscription\b/.test(q) ? "subscription" : q ? "query" : "unknown";
  return { ...(op ? { operation: op.slice(0, 120) } : {}), query_kind: kind };
}

export class ExtNetCapture {
  private readonly transport: CdpNetTransport;
  private readonly origin: string;
  private readonly originHost: string;
  private readonly now: () => number;
  private readonly maxCalls: number;
  private readonly maxBody: number;
  private readonly onCall?: (call: ExtApiCall) => void;
  private readonly pending = new Map<string, PendingReq>();
  private readonly inflight = new Set<Promise<void>>();
  private readonly drops: Record<DropReason, number> = {
    asset: 0,
    analytics: 0,
    cross_site: 0,
    not_json: 0,
    not_data: 0,
    failed: 0,
    over_cap: 0,
  };
  private readonly calls: ExtApiCall[] = [];
  private seen = 0;
  private startedAt = 0;
  private active = false;
  private enabled = false;

  constructor(
    transport: CdpNetTransport,
    opts: { origin: string; now?: () => number; maxCalls?: number; maxBodyBytes?: number; onCall?: (call: ExtApiCall) => void },
  ) {
    this.transport = transport;
    this.origin = opts.origin;
    this.now = opts.now ?? (() => Date.now());
    this.maxCalls = opts.maxCalls ?? DEFAULT_MAX_CALLS;
    this.maxBody = opts.maxBodyBytes ?? DEFAULT_MAX_BODY;
    this.onCall = opts.onCall;
    try {
      this.originHost = new URL(opts.origin).hostname;
    } catch {
      this.originHost = opts.origin;
    }
  }

  async start(): Promise<void> {
    if (this.active) return;
    this.startedAt = this.now();
    await this.transport.send("Network.enable", { maxTotalBufferSize: 20_000_000, maxResourceBufferSize: 2_000_000 });
    this.enabled = true;
    this.active = true;
  }

  async stop(disableNetwork = true): Promise<ExtApiCaptureSummary> {
    this.active = false;
    await Promise.race([Promise.allSettled([...this.inflight]), new Promise((r) => setTimeout(r, 2_000))]);
    if (this.enabled && disableNetwork) {
      this.enabled = false;
      await this.transport.send("Network.disable").catch(() => {});
    } else {
      this.enabled = false;
    }
    this.pending.clear();
    return {
      origin: this.origin,
      started_at: this.startedAt,
      stopped_at: this.now(),
      seen: this.seen,
      dropped: { ...this.drops },
      calls: this.calls.slice(),
    };
  }

  handleCdpEvent(method: string, params: Record<string, unknown>): void {
    if (!this.active) return;
    if (method === "Network.requestWillBeSent") this.onRequest(params);
    else if (method === "Network.responseReceived") this.onResponse(params);
    else if (method === "Network.loadingFailed") this.onFailed(params);
    else if (method === "Network.loadingFinished") {
      const p = this.onFinished(params);
      this.inflight.add(p);
      void p.finally(() => this.inflight.delete(p));
    }
  }

  private onRequest(p: Record<string, unknown>): void {
    const id = str(p["requestId"]);
    const req = obj(p["request"]);
    const url = str(req["url"]);
    const method = str(req["method"]) || "GET";
    if (!id || !url) return;
    if (p["redirectResponse"]) this.pending.delete(id);
    this.seen++;
    const type = str(p["type"]);
    const noise = requestNoise(type, method, url);
    if (noise) {
      this.drops[noise]++;
      return;
    }
    let host = "";
    try {
      host = new URL(url).hostname;
    } catch {
      this.drops.not_data++;
      return;
    }
    if (!sameSite(host, this.originHost)) {
      this.drops.cross_site++;
      return;
    }
    this.pending.set(id, {
      t: this.now(),
      method: method.toUpperCase(),
      url,
      resource: type.toLowerCase() === "fetch" ? "fetch" : "xhr",
      headers: req["headers"],
      ...(typeof req["postData"] === "string" ? { postData: req["postData"] as string } : {}),
      hasPostData: req["hasPostData"] === true || typeof req["postData"] === "string",
    });
  }

  private onResponse(p: Record<string, unknown>): void {
    const e = this.pending.get(str(p["requestId"]));
    if (!e) return;
    const r = obj(p["response"]);
    e.status = num(r["status"]);
    e.mime = str(r["mimeType"]);
    e.resHeaders = r["headers"];
  }

  private onFailed(p: Record<string, unknown>): void {
    const id = str(p["requestId"]);
    if (this.pending.delete(id)) this.drops.failed++;
  }

  private async onFinished(p: Record<string, unknown>): Promise<void> {
    const id = str(p["requestId"]);
    const e = this.pending.get(id);
    if (!e) return;
    this.pending.delete(id);
    const status = e.status ?? 0;
    const mime = e.mime ?? "";
    if (status === 0 || status >= 400) {
      this.drops.failed++;
      return;
    }
    const noise = responseNoise(status, mime);
    if (noise) {
      this.drops[noise]++;
      return;
    }
    if (this.calls.length >= this.maxCalls) {
      this.drops.over_cap++;
      return;
    }
    let raw = "";
    try {
      const r = obj(await this.transport.send("Network.getResponseBody", { requestId: id }));
      const b = str(r["body"]);
      raw = r["base64Encoded"] === true ? decodeBase64Utf8(b) : b;
    } catch {
      this.drops.failed++;
      return;
    }
    if (!jsonLike(raw, mime)) {
      this.drops.not_json++;
      return;
    }
    let post = e.postData;
    if (post === undefined && e.hasPostData) {
      try {
        post = str(obj(await this.transport.send("Network.getRequestPostData", { requestId: id }))["postData"]);
      } catch {
        post = undefined;
      }
    }
    if (this.calls.length >= this.maxCalls) {
      this.drops.over_cap++;
      return;
    }
    await this.keep(e, status, mime, raw, post, p);
  }

  private async keep(e: PendingReq, status: number, mime: string, rawBody: string, post: string | undefined, fin: Record<string, unknown>): Promise<void> {
    const u = new URL(e.url);
    const reqHeaders = maskHeaders(e.headers);
    const ctype = reqHeaders["content-type"] ?? "";
    const gql = graphqlOf(u, e.method, post);
    const resBody = cutUtf8(maskBody(stripXssi(rawBody), mime), this.maxBody);
    const reqBody = post !== undefined && post !== "" ? cutUtf8(maskBody(post, ctype), this.maxBody) : undefined;
    const write = !["GET", "HEAD"].includes(e.method) && !(gql && gql.query_kind === "query");
    const [reqSha, resSha] = await Promise.all([
      reqBody ? sha256Hex(reqBody.text) : Promise.resolve(undefined),
      sha256Hex(resBody.text),
    ]);
    const call: ExtApiCall = {
      n: this.calls.length + 1,
      t: e.t,
      dur_ms: Math.max(0, this.now() - e.t),
      method: e.method,
      url: maskUrl(e.url),
      host: u.hostname,
      path: u.pathname,
      resource: e.resource,
      ...(gql ? { graphql: gql } : {}),
      write,
      status,
      mime,
      request: { headers: reqHeaders, ...(reqBody ? { body: reqBody.text, ...(reqSha ? { body_sha256: reqSha } : {}) } : {}) },
      response: {
        headers: maskHeaders(e.resHeaders),
        body: resBody.text,
        bytes: num(fin["encodedDataLength"], enc.encode(rawBody).byteLength),
        truncated: resBody.cut,
        sha256: resSha,
      },
    };
    this.calls.push(call);
    try {
      this.onCall?.(call);
    } catch {
      /* observer error must not break capture */
    }
  }
}
