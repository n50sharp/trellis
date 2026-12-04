// Network capture for the Learn API session (R75-2, docs/research/api-anything-proposal.md sections 3.2 and 3.3).
// While (and only while) a learn session is on, this listens on the pane's EXISTING CDP session (the A10 pipe: no second
// browser, no cookie import) for Network.requestWillBeSent / responseReceived / loadingFinished and keeps the page's own
// data calls: same-site XHR / fetch / GraphQL with a JSON answer. Assets, analytics, cross-site calls and non-JSON answers
// are dropped (counted, never kept). Everything kept is masked before it leaves this module: Cookie / Authorization / CSRF
// headers, secret-looking keys and values, secret query parameters.
//
// The noise filter (ASSET_EXT, DENY_RESOURCE, DENY_MIME, ANALYTICS, the data/scripted resource sets and the isNoise rules)
// is ported from API-Anything src/learn.ts at commit 5787947.
//   MIT License. Copyright (c) 2026 Tianjun Zheng. Permission is hereby granted, free of charge, to any person obtaining a
//   copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction,
//   including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies
//   of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:
//   The above copyright notice and this permission notice shall be included in all copies or substantial portions of the
//   Software. THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED. (Full text: THIRD_PARTY_NOTICES.md.)

import { createHash } from "node:crypto";

/** The slice of a CDP session this module uses (CdpSession / CdpClient.session satisfy it structurally). */
export interface NetSession {
  send(method: string, params?: Record<string, unknown>): Promise<unknown>;
  on(method: string, handler: (params: Record<string, unknown>) => void): () => void;
}

/**
 * R115 (fix of the R114 review): every request Kheira's own app reading (seed_probe.ts seedFetchExpression) makes in the page carries this
 * header, so the capture can tell it from the app's own traffic and never keeps it as a data call or an op candidate.
 */
export const SEED_PROBE_HEADER = "x-kheira-seed-read";

export type DropReason = "asset" | "analytics" | "cross_site" | "not_json" | "not_data" | "failed" | "over_cap";

export interface CapturedCall {
  /** 1-based order of capture. */
  n: number;
  /** Epoch ms when the request was sent (the learn session links calls to Watch-me steps by this time). */
  t: number;
  dur_ms: number;
  method: string;
  /** Masked absolute URL. */
  url: string;
  host: string;
  path: string;
  resource: "xhr" | "fetch";
  graphql?: { operation?: string; query_kind?: "query" | "mutation" | "subscription" | "unknown" };
  /** A call that changes something (not GET / HEAD, and not a GraphQL query). Seen, never saved as an op in R75. */
  write: boolean;
  status: number;
  mime: string;
  request: { headers: Record<string, string>; body?: string; body_sha256?: string };
  response: { headers: Record<string, string>; body: string; bytes: number; truncated: boolean; sha256: string };
}

export interface CaptureSummary {
  origin: string;
  started_at: number;
  stopped_at: number;
  /** Every request the page made while the session ran (kept and dropped). */
  seen: number;
  dropped: Record<DropReason, number>;
  calls: CapturedCall[];
}

export interface NetCaptureOptions {
  /** The app's origin (scheme://host:port). Only calls to the same site are kept unless approveHost permits a public outside feed. */
  origin: string;
  now?: () => number;
  /** Most calls kept; the rest count as over_cap. */
  maxCalls?: number;
  /** Longest response / request body kept (bytes of text); a longer JSON body is trimmed to a sample + field list. */
  maxBodyBytes?: number;
  /** Called for every kept call (already masked). Never throws into the capture. */
  onCall?: (c: CapturedCall) => void;
  /** R117: optional per-host approval for public outside GET/HEAD JSON feeds during exploring. */
  approveHost?: (info: { host: string; origin: string; url: string; method: string }) => Promise<boolean> | boolean;
}

const DEFAULT_MAX_CALLS = 400;
const DEFAULT_MAX_BODY = 200_000;

/* ---------------------------------------------------------------- noise filter (API-Anything 5787947, ported) */

const ASSET_EXT = /\.(js|mjs|cjs|jsx|ts|css|scss|png|jpe?g|gif|svg|webp|avif|ico|bmp|woff2?|ttf|otf|eot|mp4|webm|ogg|mp3|wav|wasm|map|pdf|zip)$/i;
const DENY_RESOURCE = new Set(["image", "font", "stylesheet", "script", "media", "manifest", "texttrack", "websocket", "preflight", "ping", "cspviolationreport"]);
const DENY_MIME = /^(image|font|video|audio)\/|^text\/(css|javascript)|^application\/(javascript|x-javascript|font|octet-stream|wasm)/i;
const ANALYTICS =
  /google-analytics\.com|googletagmanager\.com|doubleclick\.net|sentry\.io|\/sentry\/|segment\.(io|com)|mixpanel\.com|amplitude\.com|hotjar\.com|facebook\.com\/tr|clarity\.ms|nr-data\.net|datadoghq|\/(collect|beacon|log_event|telemetry|jot|csp-report|client_event|tracking|logging)(\/|\?|$)/i;
/** The requests a page's script makes for data. */
const SCRIPTED = new Set(["xhr", "fetch"]);

/** Why a request is noise before it has an answer (type, address); undefined = keep looking. */
export function requestNoise(type: string, method: string, url: string): DropReason | undefined {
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
  if (!SCRIPTED.has(t)) return ASSET_EXT.test(u.pathname) ? "asset" : "not_data"; // documents and "other" are pages, not data calls
  return undefined;
}

/** Media is never data, even fetched by XHR; a redirect is not an answer. */
function responseNoise(status: number, mime: string): DropReason | undefined {
  if (status >= 300 && status < 400) return "failed";
  if (/^(image|font|video|audio)\//i.test(mime)) return "asset";
  return undefined;
}

/* ---------------------------------------------------------------- same site */

const SECOND_LEVEL = new Set(["co", "com", "org", "net", "gov", "edu", "ac", "or", "ne", "go"]);

/** A small registrable-domain guess (no public suffix list): a.b.example.com -> example.com, x.example.co.uk -> example.co.uk. */
export function siteOf(host: string): string {
  const h = host.toLowerCase().replace(/^\[|\]$/g, "");
  if (/^[\d.]+$/.test(h) || h.includes(":") || !h.includes(".")) return h; // ip address, ipv6, localhost
  const p = h.split(".");
  const n = p.length >= 3 && p[p.length - 1]!.length === 2 && SECOND_LEVEL.has(p[p.length - 2]!) ? 3 : 2;
  return p.slice(-n).join(".");
}

export function sameSite(a: string, b: string): boolean {
  return siteOf(a) === siteOf(b);
}

/* ---------------------------------------------------------------- masking */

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

/** True when a text value looks like a credential (JWT, vendor key, PEM, bearer value, card number, long generated key). */
export function looksSecret(v: string): boolean {
  const t = v.trim();
  if (t.length < 8) return false;
  if (/^eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*$/.test(t)) return true;
  if (/(^|[^A-Za-z0-9])(sk|pk|rk|ghp|gho|ghs|xox[abprs]|AKIA|AIza)[-_A-Za-z0-9]{12,}/.test(t)) return true;
  if (/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(t)) return true;
  if (/^(bearer|basic)\s+\S{12,}$/i.test(t)) return true;
  const digits = t.replace(/[\s-]/g, "");
  if (/^\d{13,19}$/.test(digits) && luhn(digits)) return true;
  // one long unbroken generated string (mixed case and digits); a UUID or a plain id is data, not a key
  if (!/\s/.test(t) && t.length >= 40 && /^[A-Za-z0-9+/=_-]+$/.test(t) && /[a-z]/.test(t) && /[A-Z]/.test(t) && /\d/.test(t)) return true;
  return false;
}

/** Secret-looking pieces inside free text (not valid JSON, not a form). */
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

/** A JSON text with secret keys and values replaced; a non-JSON text is form-decoded or scanned for secret shapes. */
export function maskBody(text: string, contentType = ""): string {
  const t = text.trim();
  if (t === "") return text;
  if (t[0] === "{" || t[0] === "[") {
    try {
      return JSON.stringify(walk(JSON.parse(t), "", 0));
    } catch {
      // not JSON after all: fall through to the text scan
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

export function maskUrl(raw: string): string {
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

export function maskHeaders(h: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!h || typeof h !== "object") return out;
  for (const [k, v] of Object.entries(h as Record<string, unknown>)) {
    const name = k.toLowerCase();
    const val = typeof v === "string" ? v : String(v ?? "");
    out[name] = SENSITIVE_HEADER.test(name) || looksSecret(val) ? MASK : maskText(val);
  }
  return out;
}

export const sha256 = (s: string): string => createHash("sha256").update(s, "utf8").digest("hex");

/* ---------------------------------------------------------------- the capture */

interface Pending {
  t: number;
  method: string;
  url: string;
  resource: "xhr" | "fetch";
  headers: unknown;
  postData?: string;
  hasPostData: boolean;
  crossSite?: boolean;
  status?: number;
  mime?: string;
  resHeaders?: unknown;
}

const num = (v: unknown, d = 0): number => (typeof v === "number" && Number.isFinite(v) ? v : d);
const str = (v: unknown): string => (typeof v === "string" ? v : "");
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" ? (v as Record<string, unknown>) : {});

function emptyDrops(): Record<DropReason, number> {
  return { asset: 0, analytics: 0, cross_site: 0, not_json: 0, not_data: 0, failed: 0, over_cap: 0 };
}

/** Strips the anti-XSSI prefixes some JSON APIs send ()]}', for(;;);, while(1);). */
function stripXssi(s: string): string {
  return s.replace(/^\)\]\}',?\n?/, "").replace(/^(for\s*\(;;\);|while\s*\(1\);)/, "");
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

/** R117: trims a large JSON answer to valid JSON keeping a sample and the full field list, falling back to raw byte cut only if needed. */
export function trimJsonBody(maskedText: string, maxBytes: number): { text: string; cut: boolean } {
  if (Buffer.byteLength(maskedText, "utf8") <= maxBytes) return { text: maskedText, cut: false };
  const stripped = stripXssi(maskedText).trimStart();
  if (stripped[0] === "{" || stripped[0] === "[") {
    try {
      const parsed = JSON.parse(stripped) as unknown;
      for (const [items, strLen, depth] of [
        [2, 200, 5],
        [1, 60, 3],
      ] as const) {
        const next = JSON.stringify(shrinkJsonValue(parsed, items, strLen, depth));
        if (Buffer.byteLength(next, "utf8") <= maxBytes) return { text: next, cut: true };
      }
    } catch {
      // not valid JSON: fall back to raw byte cut
    }
  }
  return { text: Buffer.from(maskedText, "utf8").subarray(0, maxBytes).toString("utf8"), cut: true };
}

function jsonLike(body: string, mime: string): boolean {
  const b = stripXssi(body).trimStart();
  if (b === "") return false;
  if (/json/i.test(mime)) return true;
  if (b[0] !== "{" && b[0] !== "[") return false;
  if (DENY_MIME.test(mime) && !/javascript/i.test(mime)) return false; // text/javascript can carry JSON (GraphQL); other denied types cannot
  try {
    JSON.parse(b);
    return true;
  } catch {
    return false;
  }
}

function graphqlOf(url: URL, method: string, body: string | undefined): CapturedCall["graphql"] | undefined {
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
      // not a JSON body
    }
  } else if (method.toUpperCase() === "GET") {
    q = url.searchParams.get("query") ?? "";
    op = url.searchParams.get("operationName") ?? "";
  }
  if (!looksUrl && !(q && /^\s*(query|mutation|subscription|\{)/.test(q))) return undefined;
  const kind = /^\s*mutation\b/.test(q) ? "mutation" : /^\s*subscription\b/.test(q) ? "subscription" : q ? "query" : "unknown";
  return { ...(op ? { operation: op.slice(0, 120) } : {}), query_kind: kind };
}

export class NetCapture {
  private readonly session: NetSession;
  private readonly now: () => number;
  private readonly maxCalls: number;
  private readonly maxBody: number;
  private readonly onCall: ((c: CapturedCall) => void) | undefined;
  private readonly approveHost: NetCaptureOptions["approveHost"];
  private readonly originHost: string;
  private readonly origin: string;
  private readonly pending = new Map<string, Pending>();
  private readonly inflight = new Set<Promise<void>>();
  private readonly offs: Array<() => void> = [];
  private readonly drops = emptyDrops();
  private readonly calls: CapturedCall[] = [];
  private seen = 0;
  private startedAt = 0;
  private on_ = false;
  private enabled = false;

  constructor(session: NetSession, o: NetCaptureOptions) {
    this.session = session;
    this.origin = o.origin;
    this.now = o.now ?? Date.now;
    this.maxCalls = o.maxCalls ?? DEFAULT_MAX_CALLS;
    this.maxBody = o.maxBodyBytes ?? DEFAULT_MAX_BODY;
    this.onCall = o.onCall;
    this.approveHost = o.approveHost;
    let host = "";
    try {
      host = new URL(o.origin).hostname;
    } catch {
      host = o.origin;
    }
    this.originHost = host;
  }

  get active(): boolean {
    return this.on_;
  }

  counts(): { seen: number; kept: number; dropped: Record<DropReason, number>; writes: number } {
    return { seen: this.seen, kept: this.calls.length, dropped: { ...this.drops }, writes: this.calls.filter((c) => c.write).length };
  }

  /** Turns the Network domain on for this pane and starts listening. Throws when the pane cannot be looked at. */
  async start(): Promise<void> {
    if (this.on_) return;
    this.startedAt = this.now();
    this.offs.push(
      this.session.on("Network.requestWillBeSent", (p) => this.onRequest(p)),
      this.session.on("Network.responseReceived", (p) => this.onResponse(p)),
      this.session.on("Network.loadingFinished", (p) => this.track(this.onFinished(p))),
      this.session.on("Network.loadingFailed", (p) => this.onFailed(p)),
    );
    try {
      await this.session.send("Network.enable", { maxTotalBufferSize: 20_000_000, maxResourceBufferSize: 2_000_000 });
    } catch (e) {
      this.unlisten();
      throw e;
    }
    this.enabled = true;
    this.on_ = true;
  }

  /** Ends the capture: stops listening, switches the Network domain off, waits for bodies being read. */
  async stop(): Promise<CaptureSummary> {
    this.on_ = false;
    this.unlisten();
    const settled = Promise.allSettled([...this.inflight]);
    await Promise.race([settled, new Promise((r) => setTimeout(r, 2_000).unref?.())]);
    if (this.enabled) {
      this.enabled = false;
      try {
        await this.session.send("Network.disable");
      } catch {
        // the pane may already be gone
      }
    }
    this.pending.clear();
    return { origin: this.origin, started_at: this.startedAt, stopped_at: this.now(), seen: this.seen, dropped: { ...this.drops }, calls: this.calls.slice() };
  }

  private unlisten(): void {
    for (const off of this.offs.splice(0)) {
      try {
        off();
      } catch {
        // already removed
      }
    }
  }

  private track(p: Promise<void>): void {
    this.inflight.add(p);
    void p.finally(() => this.inflight.delete(p));
  }

  private drop(r: DropReason): void {
    this.drops[r]++;
  }

  private onRequest(p: Record<string, unknown>): void {
    if (!this.on_) return;
    const id = str(p["requestId"]);
    const req = obj(p["request"]);
    const url = str(req["url"]);
    const method = str(req["method"]) || "GET";
    if (!id || !url) return;
    if (p["redirectResponse"]) this.pending.delete(id); // the first leg of a redirect is not the call
    // R115: Kheira's own seed read is not the app's traffic: not kept, not counted
    if (Object.keys(obj(req["headers"])).some((h) => h.toLowerCase() === SEED_PROBE_HEADER)) return;
    this.seen++;
    const type = str(p["type"]);
    const noise = requestNoise(type, method, url);
    if (noise) return this.drop(noise);
    let host = "";
    try {
      host = new URL(url).hostname;
    } catch {
      return this.drop("not_data");
    }
    const crossSite = !sameSite(host, this.originHost);
    if (crossSite) {
      const m = method.toUpperCase();
      if (!this.approveHost || (m !== "GET" && m !== "HEAD")) return this.drop("cross_site");
    }
    this.pending.set(id, {
      t: this.now(),
      method: method.toUpperCase(),
      url,
      resource: type.toLowerCase() === "fetch" ? "fetch" : "xhr",
      headers: req["headers"],
      ...(typeof req["postData"] === "string" ? { postData: req["postData"] as string } : {}),
      hasPostData: req["hasPostData"] === true || typeof req["postData"] === "string",
      ...(crossSite ? { crossSite: true } : {}),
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
    if (this.pending.delete(id)) this.drop("failed");
  }

  private async onFinished(p: Record<string, unknown>): Promise<void> {
    const id = str(p["requestId"]);
    const e = this.pending.get(id);
    if (!e) return;
    this.pending.delete(id);
    const status = e.status ?? 0;
    const mime = e.mime ?? "";
    if (status === 0) return this.drop("failed");
    const noise = responseNoise(status, mime);
    if (noise) return this.drop(noise);
    if (status >= 400) return this.drop("failed");
    if (this.calls.length >= this.maxCalls) return this.drop("over_cap");
    let raw = "";
    try {
      const r = obj(await this.session.send("Network.getResponseBody", { requestId: id }));
      const b = str(r["body"]);
      raw = r["base64Encoded"] === true ? Buffer.from(b, "base64").toString("utf8") : b;
    } catch {
      return this.drop("failed"); // body evicted or the page went away
    }
    if (!jsonLike(raw, mime)) return this.drop("not_json");
    if (e.crossSite && this.approveHost) {
      let allowed = false;
      try {
        const u = new URL(e.url);
        allowed = await this.approveHost({ host: u.hostname, origin: u.origin, url: maskUrl(e.url), method: e.method });
      } catch {
        allowed = false;
      }
      if (!allowed) return this.drop("cross_site");
    }
    let post = e.postData;
    if (post === undefined && e.hasPostData) {
      try {
        post = str(obj(await this.session.send("Network.getRequestPostData", { requestId: id }))["postData"]);
      } catch {
        post = undefined;
      }
    }
    if (this.calls.length >= this.maxCalls) return this.drop("over_cap");
    this.keep(e, status, mime, raw, post, p);
  }

  private keep(e: Pending, status: number, mime: string, rawBody: string, post: string | undefined, fin: Record<string, unknown>): void {
    const u = new URL(e.url);
    const reqHeaders = maskHeaders(e.headers);
    const ctype = reqHeaders["content-type"] ?? "";
    const gql = graphqlOf(u, e.method, post);
    const resBody = trimJsonBody(maskBody(stripXssi(rawBody), mime), this.maxBody);
    const reqBody = post !== undefined && post !== "" ? trimJsonBody(maskBody(post, ctype), this.maxBody) : undefined;
    const write = !["GET", "HEAD"].includes(e.method) && !(gql && gql.query_kind === "query");
    const call: CapturedCall = {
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
      request: { headers: reqHeaders, ...(reqBody ? { body: reqBody.text, body_sha256: sha256(reqBody.text) } : {}) },
      response: { headers: maskHeaders(e.resHeaders), body: resBody.text, bytes: num(fin["encodedDataLength"], Buffer.byteLength(rawBody, "utf8")), truncated: resBody.cut, sha256: sha256(resBody.text) },
    };
    this.calls.push(call);
    try {
      this.onCall?.(call);
    } catch {
      // an observer must not break the capture
    }
  }
}
