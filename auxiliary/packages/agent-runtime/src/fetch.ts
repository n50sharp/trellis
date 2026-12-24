// Core socket / named-pipe fetch adapter for pi-ai and web_fetch (port of spike X1).
// Spec: docs/spikes/X1-pi-socket.md, docs/spec/05-design.md section 2.1 net.request and 2.3 egress profiles.

import { request, type IncomingMessage } from "node:http";
import { Readable } from "node:stream";

/** Placeholder apiKey passed to pi-ai adapters; stripped by fetch and injected by core. */
export const PLACEHOLDER_API_KEY = "trellis-core-injects-the-key";

const DROPPED_HEADERS = new Set([
  "authorization",
  "x-api-key",
  "api-key",
  "host",
  "connection",
  "content-length",
  "keep-alive",
  "transfer-encoding",
]);

const NULL_BODY_STATUSES = new Set([101, 103, 204, 205, 304]);

/** Rewrites `https://api.example.com/v1/messages?beta=true` to `/egress/<profile>/v1/messages?beta=true`. */
export function egressPath(url: string, profile: string): string {
  const u = new URL(url);
  if (u.protocol !== "https:" && u.protocol !== "http:") {
    throw new TypeError(`core fetch: unsupported scheme ${u.protocol}`);
  }
  if (!/^[A-Za-z0-9_.-]+$/.test(profile)) {
    throw new TypeError(`core fetch: bad egress profile ${JSON.stringify(profile)}`);
  }
  return `/egress/${profile}${u.pathname}${u.search}`;
}

function abortReason(signal: AbortSignal): Error {
  const r: unknown = signal.reason;
  return r instanceof Error ? r : new DOMException("This operation was aborted", "AbortError");
}

type Body = string | ArrayBuffer | ArrayBufferView | ReadableStream<Uint8Array> | Blob | URLSearchParams | null | undefined;

async function bodyBytes(body: Body): Promise<Uint8Array | ReadableStream<Uint8Array> | undefined> {
  if (body == null) return undefined;
  if (typeof body === "string") return Buffer.from(body, "utf8");
  if (body instanceof URLSearchParams) return Buffer.from(body.toString(), "utf8");
  if (body instanceof ArrayBuffer) return new Uint8Array(body);
  if (ArrayBuffer.isView(body)) return new Uint8Array(body.buffer, body.byteOffset, body.byteLength);
  if (body instanceof Blob) return new Uint8Array(await body.arrayBuffer());
  if (body instanceof ReadableStream) return body;
  throw new TypeError("core fetch: unsupported body type");
}

function webBody(res: IncomingMessage, onCancel: (reason: unknown) => void): ReadableStream<Uint8Array> {
  let done = false;
  return new ReadableStream<Uint8Array>(
    {
      start(controller) {
        res.on("data", (chunk: Buffer) => {
          controller.enqueue(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength));
          if ((controller.desiredSize ?? 1) <= 0) res.pause();
        });
        res.on("end", () => {
          done = true;
          controller.close();
        });
        const fail = (cause: unknown) => {
          if (done) return;
          done = true;
          controller.error(
            cause instanceof DOMException && cause.name === "AbortError"
              ? cause
              : new TypeError("terminated", { cause }),
          );
        };
        res.on("error", fail);
        res.on("close", () => {
          if (!done && !res.complete) {
            fail(Object.assign(new Error("other side closed"), { code: "UND_ERR_SOCKET" }));
          }
        });
      },
      pull() {
        res.resume();
      },
      cancel(reason) {
        done = true;
        onCancel(reason);
      },
    },
    { highWaterMark: 16 },
  );
}

/**
 * Returns a WHATWG fetch bound to the core Unix socket or Windows named pipe.
 * Drops credential headers, sets `X-Trellis-Purpose`, rewrites URL to `/egress/<profile>/<path>?<q>`,
 * and streams both request and response bodies without buffering.
 */
export function makeCoreFetch(socketPath: string, profile: string, purpose = "model"): typeof fetch {
  const coreFetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const req0 = input instanceof Request ? input : undefined;
    const url = req0 ? req0.url : String(input);
    const method = (init?.method ?? req0?.method ?? "GET").toUpperCase();
    const signal = init?.signal ?? req0?.signal ?? undefined;
    const inHeaders = new Headers(init?.headers ?? req0?.headers);
    const path = egressPath(url, profile);
    const body = await bodyBytes((init?.body ?? (init && "body" in init ? null : req0?.body)) as Body);

    const headers: Record<string, string> = {};
    inHeaders.forEach((value, name) => {
      if (!DROPPED_HEADERS.has(name.toLowerCase())) headers[name] = value;
    });
    headers["host"] = "trellis";
    headers["x-trellis-purpose"] = purpose;
    if (profile === "web" || purpose === "tool") headers["x-trellis-target"] = url;
    if (body instanceof Uint8Array) headers["content-length"] = String(body.byteLength);

    if (signal?.aborted) throw abortReason(signal);

    return await new Promise<Response>((resolve, reject) => {
      let settled = false;
      let bodyController: (() => void) | undefined;
      const req = request({ socketPath, method, path, headers });

      const onAbort = () => {
        const err = abortReason(signal!);
        req.destroy(err);
        if (!settled) {
          settled = true;
          reject(err);
        }
        bodyController?.();
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      const cleanup = () => signal?.removeEventListener("abort", onAbort);

      req.on("error", (err) => {
        cleanup();
        if (settled) return;
        settled = true;
        reject(new TypeError("fetch failed", { cause: err }));
      });

      req.on("response", (res) => {
        settled = true;
        res.on("close", cleanup);
        const rh = new Headers();
        for (let i = 0; i < res.rawHeaders.length; i += 2) {
          rh.append(res.rawHeaders[i]!, res.rawHeaders[i + 1]!);
        }
        const status = res.statusCode ?? 502;
        let stream: ReadableStream<Uint8Array> | null = null;
        if (NULL_BODY_STATUSES.has(status) || method === "HEAD") {
          res.resume();
        } else {
          stream = webBody(res, () => req.destroy());
          bodyController = () => res.destroy(abortReason(signal!));
          res.on("error", () => {});
        }
        const response = new Response(stream, { status, statusText: res.statusMessage ?? "", headers: rh });
        Object.defineProperty(response, "url", { value: url });
        resolve(response);
      });

      if (body instanceof ReadableStream) {
        const src = Readable.fromWeb(body as import("node:stream/web").ReadableStream<Uint8Array>);
        src.on("error", (err) => req.destroy(err));
        src.pipe(req);
      } else {
        req.end(body);
      }
    });
  };
  return coreFetch as typeof fetch;
}
