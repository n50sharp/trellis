// Core API Unix-socket / named-pipe bridge for fleet.status, live.subscribe, and HTTP POST /live.publish
// (docs/spec/05-design.md sections 2.1, 10.1-10.4; specs/008-app-control-slice design decision 6).

import { createHash, randomUUID } from "node:crypto";
import http from "node:http";
import net from "node:net";

import type {
  CoreBridge,
  FleetStatusResult,
  LiveHeader,
  LiveMessage,
  LiveWatchPayload,
} from "./types.ts";

/** Serialize value as deterministic JCS-ordered JSON (sorted object keys recursively). */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return "[" + value.map((v) => canonicalJson(v === undefined ? null : v)).join(",") + "]";
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort();
  return "{" + keys.map((k) => JSON.stringify(k) + ":" + canonicalJson(obj[k])).join(",") + "}";
}

function parseNodeFromSubject(subject?: string): string {
  if (!subject) return "";
  // trellis.v1.m.<node>.live.<kind>.<pane>
  if (!subject.startsWith("trellis.v1.m.")) return "";
  const rest = subject.slice("trellis.v1.m.".length);
  const dot = rest.indexOf(".");
  return dot > 0 ? rest.slice(0, dot) : "";
}

function decodeBodyBytes(rawBody: unknown): Uint8Array {
  if (typeof rawBody === "string" && rawBody.length > 0) {
    return new Uint8Array(Buffer.from(rawBody, "base64"));
  }
  if (rawBody instanceof Uint8Array) {
    return rawBody;
  }
  if (Array.isArray(rawBody)) {
    return new Uint8Array(rawBody as number[]);
  }
  return new Uint8Array(0);
}

function parseLiveMessage(raw: Record<string, unknown>): LiveMessage | null {
  const header = raw.header;
  if (!header || typeof header !== "object" || Array.isArray(header)) {
    return null;
  }
  const hdr = header as LiveHeader;
  const body = decodeBodyBytes(raw.body);
  let jsonBody: Record<string, unknown> | null = null;
  if (
    body.byteLength > 0 &&
    (hdr.body_type === "application/json" || hdr.kind === "live.overlay" || hdr.kind === "live.withheld")
  ) {
    try {
      const parsed = JSON.parse(Buffer.from(body).toString("utf8")) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        jsonBody = parsed as Record<string, unknown>;
      }
    } catch {
      jsonBody = null;
    }
  }
  const from =
    (typeof raw.from === "string" && raw.from) ||
    (typeof hdr.sender === "string" && hdr.sender) ||
    parseNodeFromSubject(typeof raw.subject === "string" ? raw.subject : undefined);

  return {
    subject: typeof raw.subject === "string" ? raw.subject : undefined,
    from,
    header: hdr,
    body,
    jsonBody,
  };
}

/**
 * CoreBridge implementation communicating directly over the local core socket / pipe.
 */
export class SocketCoreBridge implements CoreBridge {
  readonly #endpoint: string;

  constructor(endpoint: string) {
    if (!endpoint.trim()) {
      throw new Error("SocketCoreBridge requires a non-empty core endpoint");
    }
    this.#endpoint = endpoint.trim();
  }

  fleetStatus(signal?: AbortSignal): Promise<FleetStatusResult> {
    return new Promise((resolve, reject) => {
      const socket = net.createConnection({ path: this.#endpoint });
      const id = randomUUID();
      let buf = Buffer.alloc(0);
      let settled = false;

      const finish = (err?: Error, res?: FleetStatusResult): void => {
        if (settled) return;
        settled = true;
        if (signal) signal.removeEventListener("abort", onAbort);
        socket.destroy();
        if (err) reject(err);
        else resolve(res ?? {});
      };

      const onAbort = (): void => {
        finish(new Error("fleet.status aborted"));
      };
      if (signal) {
        if (signal.aborted) {
          finish(new Error("fleet.status aborted"));
          return;
        }
        signal.addEventListener("abort", onAbort, { once: true });
      }

      socket.on("error", (err) => finish(err));
      socket.on("close", () => finish(new Error("core socket closed before fleet.status reply")));
      socket.on("connect", () => {
        const req = JSON.stringify({
          jsonrpc: "2.0",
          id,
          request_id: id,
          method: "fleet.status",
          params: { request_id: id },
        });
        socket.write(req + "\n", "utf8");
      });
      socket.on("data", (chunk: Buffer) => {
        buf = buf.length === 0 ? chunk : Buffer.concat([buf, chunk]);
        const nl = buf.indexOf(0x0a);
        if (nl === -1) return;
        const line = buf.subarray(0, nl).toString("utf8").trim();
        try {
          const msg = JSON.parse(line) as { result?: FleetStatusResult; error?: { message?: string } };
          if (msg.error) {
            finish(new Error(msg.error.message || "fleet.status failed"));
            return;
          }
          finish(undefined, msg.result ?? {});
        } catch (err) {
          finish(err instanceof Error ? err : new Error(String(err)));
        }
      });
    });
  }

  publishWatch(nodeId: string, payload: LiveWatchPayload): Promise<boolean> {
    const bodyText = canonicalJson(payload);
    const bodyBuf = Buffer.from(bodyText, "utf8");
    const sha = "sha256:" + createHash("sha256").update(bodyBuf).digest("hex");
    const liveReqHdr = JSON.stringify({
      v: 1,
      kind: "live.watch",
      origin: "aux",
      pane_id: payload.pane_id,
      corr_id: null,
      body_type: "application/json",
      body_len: bodyBuf.byteLength,
      body_sha256: sha,
    });

    return new Promise((resolve, reject) => {
      const req = http.request(
        {
          socketPath: this.#endpoint,
          agent: false,
          method: "POST",
          path: `/live.publish?to=${encodeURIComponent(nodeId)}`,
          headers: {
            Host: "core",
            Connection: "close",
            "Trellis-Live-Req": liveReqHdr,
            "Trellis-Live-To": nodeId,
            "Content-Type": "application/json",
            "Content-Length": String(bodyBuf.byteLength),
          },
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (c: Buffer) => chunks.push(c));
          res.on("end", () => {
            const text = Buffer.concat(chunks).toString("utf8");
            if ((res.statusCode ?? 500) >= 400) {
              reject(new Error(`live.publish failed (${res.statusCode}): ${text}`));
              return;
            }
            try {
              const parsed = JSON.parse(text) as { dropped?: boolean };
              resolve(Boolean(parsed.dropped));
            } catch {
              resolve(false);
            }
          });
        },
      );
      req.on("error", reject);
      req.end(bodyBuf);
    });
  }

  subscribeLive(
    kinds: string[],
    onMessage: (msg: LiveMessage) => void,
    onDisconnect: (err?: Error) => void,
  ): Promise<{ close(): void }> {
    return new Promise((resolve, reject) => {
      const socket = net.createConnection({ path: this.#endpoint });
      const id = randomUUID();
      let buf = Buffer.alloc(0);
      let subscribed = false;
      let closedByCaller = false;

      const handleDisconnect = (err?: Error): void => {
        if (!subscribed) {
          reject(err ?? new Error("live.subscribe closed before handshake"));
          return;
        }
        if (!closedByCaller) {
          onDisconnect(err);
        }
      };

      socket.on("error", (err) => handleDisconnect(err));
      socket.on("close", () => handleDisconnect());
      socket.on("connect", () => {
        const req = JSON.stringify({
          jsonrpc: "2.0",
          id,
          request_id: id,
          method: "live.subscribe",
          params: { request_id: id, kinds },
        });
        socket.write(req + "\n", "utf8");
      });

      socket.on("data", (chunk: Buffer) => {
        buf = buf.length === 0 ? chunk : Buffer.concat([buf, chunk]);
        let nl: number;
        while ((nl = buf.indexOf(0x0a)) !== -1) {
          const line = buf.subarray(0, nl).toString("utf8").trim();
          buf = buf.subarray(nl + 1);
          if (!line) continue;

          let parsed: Record<string, unknown>;
          try {
            parsed = JSON.parse(line) as Record<string, unknown>;
          } catch {
            continue;
          }

          if (!subscribed) {
            if (parsed.error && typeof parsed.error === "object") {
              const errMsg = (parsed.error as { message?: string }).message || "live.subscribe failed";
              socket.destroy();
              reject(new Error(errMsg));
              return;
            }
            subscribed = true;
            resolve({
              close() {
                closedByCaller = true;
                socket.destroy();
              },
            });
            continue;
          }

          const liveMsg = parseLiveMessage(parsed);
          if (liveMsg) {
            onMessage(liveMsg);
          }
        }
      });
    });
  }
}
