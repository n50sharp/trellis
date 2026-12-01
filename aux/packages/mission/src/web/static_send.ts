// R82-C4 (v0.11.1): one sender for page files (mission/static, minion pages, canvas/static).
// docs/research/v0111-performance-review.md finding 8 / card C4: pages went out with no ETag, no gzip and a
// readFileSync per request. This keeps Cache-Control: no-cache (the browser must ask again, so an upgrade shows
// new files at once) but adds an ETag so the answer to "did it change?" is a 304 with no body, gzips text files
// once per file version, and keeps the bytes in memory instead of re-reading the disk. node:fs and node:zlib only.
import crypto from "node:crypto";
import fs from "node:fs";
import type http from "node:http";
import zlib from "node:zlib";

// Files above this are not held in memory: they are read per request and tagged by size + time only.
const MAX_CACHED_BYTES = 2 * 1024 * 1024;
// Below this a gzip copy is not worth a Content-Encoding header.
const MIN_GZIP_BYTES = 256;
const MAX_ENTRIES = 512;

interface Entry {
  size: number;
  mtimeMs: number;
  ctimeMs: number;
  data: Buffer;
  tag: string; // opaque, no quotes
  gzip?: Buffer | null; // undefined: not tried yet; null: not worth it
  /** D52d: pages built from this file (e.g. operate.html = minion-operate.html + the Terminal panel), one per variant name. Dropped with the entry when the file changes. */
  derived?: Map<string, Entry>;
}

export interface SendOptions {
  /** D52d: builds the bytes sent from the file's text (once per file version, cached under `variant`). */
  transform?: (text: string) => string;
  /** Names the transform in the cache; required with `transform`. */
  variant?: string;
  /** Smallest size that is still gzipped (default 256). */
  minGzipBytes?: number;
}

const cache = new Map<string, Entry>();

export function isCompressibleType(contentType: string): boolean {
  const t = contentType.split(";")[0]!.trim().toLowerCase();
  return (
    t.startsWith("text/") ||
    t === "application/javascript" ||
    t === "application/json" ||
    t === "application/xml" ||
    t === "image/svg+xml" ||
    t.endsWith("+json") ||
    t.endsWith("+xml")
  );
}

function acceptsGzip(header: string | string[] | undefined): boolean {
  const h = Array.isArray(header) ? header.join(",") : header;
  if (!h) return false;
  for (const part of h.split(",")) {
    const [name, ...params] = part.trim().split(";");
    if (name!.trim().toLowerCase() !== "gzip" && name!.trim() !== "*") continue;
    const q = params.map((p) => p.trim()).find((p) => p.toLowerCase().startsWith("q="));
    if (q !== undefined && !(Number(q.slice(2)) > 0)) {
      if (name!.trim().toLowerCase() === "gzip") return false;
      continue;
    }
    return true;
  }
  return false;
}

function matches(header: string | string[] | undefined, etag: string): boolean {
  const h = Array.isArray(header) ? header.join(",") : header;
  if (!h) return false;
  if (h.trim() === "*") return true;
  const strip = (s: string) => s.trim().replace(/^W\//, "");
  return h.split(",").some((t) => strip(t) === etag);
}

function load(file: string): Entry | null {
  let st: fs.Stats;
  try {
    st = fs.statSync(file);
  } catch {
    return null;
  }
  if (!st.isFile()) return null;
  const hit = cache.get(file);
  if (hit && hit.size === st.size && hit.mtimeMs === st.mtimeMs && hit.ctimeMs === st.ctimeMs) {
    // refresh recency
    cache.delete(file);
    cache.set(file, hit);
    return hit;
  }
  cache.delete(file);
  let data: Buffer;
  try {
    data = fs.readFileSync(file);
  } catch {
    return null;
  }
  const hash = st.size <= MAX_CACHED_BYTES ? crypto.createHash("sha1").update(data).digest("hex").slice(0, 16) : "x";
  const entry: Entry = {
    size: st.size,
    mtimeMs: st.mtimeMs,
    ctimeMs: st.ctimeMs,
    data,
    tag: `${st.size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}-${hash}`,
  };
  if (st.size <= MAX_CACHED_BYTES) {
    cache.set(file, entry);
    while (cache.size > MAX_ENTRIES) cache.delete(cache.keys().next().value as string);
  }
  return entry;
}

function makeEntry(data: Buffer, st: { size: number; mtimeMs: number; ctimeMs: number }): Entry {
  const hash = crypto.createHash("sha1").update(data).digest("hex").slice(0, 16);
  return { size: data.byteLength, mtimeMs: st.mtimeMs, ctimeMs: st.ctimeMs, data, tag: `${data.byteLength.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}-${hash}` };
}

function respond(
  req: Pick<http.IncomingMessage, "method" | "headers">,
  res: http.ServerResponse,
  entry: Entry,
  contentType: string,
  minGzipBytes: number,
): void {
  const compressible = isCompressibleType(contentType);
  let body = entry.data;
  let tag = entry.tag;
  let gzipped = false;
  if (compressible && entry.size >= minGzipBytes && acceptsGzip(req.headers["accept-encoding"])) {
    if (entry.gzip === undefined) {
      const z = zlib.gzipSync(entry.data, { level: 9 });
      entry.gzip = z.byteLength < entry.data.byteLength ? z : null;
    }
    if (entry.gzip) {
      body = entry.gzip;
      tag = `${entry.tag}-gz`;
      gzipped = true;
    }
  }
  const etag = `"${tag}"`;
  const headers: http.OutgoingHttpHeaders = {
    "Content-Type": contentType,
    "Cache-Control": "no-cache",
    ETag: etag,
    "X-Content-Type-Options": "nosniff",
  };
  if (compressible) headers["Vary"] = "Accept-Encoding";

  if (matches(req.headers["if-none-match"], etag)) {
    res.writeHead(304, headers);
    res.end();
    return;
  }
  if (gzipped) headers["Content-Encoding"] = "gzip";
  headers["Content-Length"] = String(body.byteLength);
  res.writeHead(200, headers);
  res.end(req.method === "HEAD" ? undefined : body);
}

/**
 * Sends one file. Returns false (nothing written) when the file is missing or not a regular file, so the caller
 * answers its own 404 in its own format. Path checks stay with the caller.
 * D52d: with `opts.transform` the bytes sent are built from the file's text (cached per file version and variant).
 */
export function sendStaticFile(
  req: Pick<http.IncomingMessage, "method" | "headers">,
  res: http.ServerResponse,
  file: string,
  contentType: string,
  opts: SendOptions = {},
): boolean {
  const entry = load(file);
  if (!entry) return false;
  let sent = entry;
  if (opts.transform) {
    const key = opts.variant ?? "transform";
    let d = entry.derived?.get(key);
    if (!d) {
      d = makeEntry(Buffer.from(opts.transform(entry.data.toString("utf8")), "utf8"), entry);
      (entry.derived ??= new Map()).set(key, d);
    }
    sent = d;
  }
  respond(req, res, sent, contentType, opts.minGzipBytes ?? MIN_GZIP_BYTES);
  return true;
}

// D52d: text that is not a file (the minion terminal mount shim). Kept by name; a new text replaces the old entry.
const texts = new Map<string, Entry>();

/** Sends a text built in code through the same ETag / 304 / gzip path as a file. The tag follows the text itself. */
export function sendStaticText(
  req: Pick<http.IncomingMessage, "method" | "headers">,
  res: http.ServerResponse,
  name: string,
  text: string,
  contentType: string,
  opts: Pick<SendOptions, "minGzipBytes"> = {},
): void {
  let e = texts.get(name);
  if (!e || e.data.toString("utf8") !== text) {
    e = makeEntry(Buffer.from(text, "utf8"), { size: 0, mtimeMs: 0, ctimeMs: 0 });
    texts.set(name, e);
  }
  respond(req, res, e, contentType, opts.minGzipBytes ?? MIN_GZIP_BYTES);
}
