// App Canvas panes in aux-node (specs/008-app-control-slice T096, design decisions 1-6, 10;
// docs/spec/05-design.md 10.1-10.7): starts A10 PaneController + live loop when [pane] is enabled,
// and starts the @trellis/canvas HTTP server on the overlord.
import { randomUUID } from "node:crypto";
import http from "node:http";
import net from "node:net";
import { Duplex } from "node:stream";

import type { CoreClient } from "@trellis/aux-sdk";

import {
  PaneControlError,
  PaneController,
  type ControllerOptions,
  type CoreApi,
  type LeaseRequest,
  type OpenParams,
  type Pane,
  type PaneInfo,
} from "../../pane/src/index.ts";
import type { CdpStream } from "../../pane/src/driver/cdp.ts";
import {
  FrameLoop,
  InputForwarder,
  OverlayPublisher,
  SerialPublisher,
  WatchTracker,
  decodeJsonBody,
  type HumanPaneAction,
  type LiveCore,
  type LiveMessage,
  type LivePublishHeader,
  type LivePublishResult,
  type LiveSubscriber,
  type OverlayAction,
  type OverlayActionUpdate,
  type OverlayLease,
} from "../../pane/src/live/index.ts";
import {
  SocketCoreBridge,
  startCanvasServer,
  type CanvasLogger,
  type CanvasServerHandle,
} from "../../canvas/src/server/index.ts";

export interface PanesContext {
  core: CoreClient | null;
  configDir?: string;
  canvasSocketPath?: string;
  onError?: (err: unknown) => void;
}

export interface PanesHandle {
  role: string;
  controller: PaneController | null;
  canvas: CanvasServerHandle | null;
  close(): Promise<void>;
}

interface RpcResponse<T> {
  result?: T;
  error?: { code?: number; message?: string; data?: { code?: string; message?: string } };
}

class SocketCoreApi implements CoreApi, LiveCore, LiveSubscriber {
  private readonly endpoint: string;
  private readonly onError?: (err: unknown) => void;
  private readonly bridge: SocketCoreBridge;
  private readonly subs = new Set<{ kinds: Set<string>; fn: (m: LiveMessage) => void }>();
  private subHandle: { close(): void } | null = null;
  private closed = false;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(endpoint: string, onError?: (err: unknown) => void) {
    this.endpoint = endpoint;
    this.onError = onError;
    this.bridge = new SocketCoreBridge(endpoint);
  }

  call<T = unknown>(
    method: string,
    params?: unknown,
    opts?: { signal?: AbortSignal; timeoutMs?: number },
  ): Promise<T> {
    return new Promise((resolve, reject) => {
      const socket = net.createConnection({ path: this.endpoint });
      const id = randomUUID();
      let buf = Buffer.alloc(0);
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | undefined;

      const finish = (err?: unknown, res?: T): void => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        opts?.signal?.removeEventListener("abort", onAbort);
        socket.destroy();
        if (err !== undefined) reject(err);
        else resolve(res as T);
      };

      const onAbort = (): void => finish(new PaneControlError("E_ABORTED", `${method} aborted`));
      if (opts?.signal) {
        if (opts.signal.aborted) {
          onAbort();
          return;
        }
        opts.signal.addEventListener("abort", onAbort, { once: true });
      }
      if (opts?.timeoutMs && opts.timeoutMs > 0) {
        timer = setTimeout(() => finish(new PaneControlError("E_TIMEOUT", `${method} timed out`)), opts.timeoutMs);
        timer.unref?.();
      }

      socket.on("error", (err) => finish(err));
      socket.on("close", () => finish(new PaneControlError("E_UNAVAILABLE", `${method}: core socket closed`)));
      socket.on("connect", () => {
        const wireParams =
          params && typeof params === "object" && !Array.isArray(params)
            ? { ...(params as Record<string, unknown>), request_id: id }
            : params;
        const req = JSON.stringify({ jsonrpc: "2.0", id, request_id: id, method, params: wireParams });
        socket.write(`${req}\n`, "utf8");
      });
      socket.on("data", (chunk: Buffer) => {
        buf = buf.length === 0 ? chunk : Buffer.concat([buf, chunk]);
        const nl = buf.indexOf(0x0a);
        if (nl === -1) return;
        const line = buf.subarray(0, nl).toString("utf8").trim();
        try {
          const msg = JSON.parse(line) as RpcResponse<T>;
          if (msg.error) {
            const code = msg.error.data?.code ?? (msg.error.code === -32601 ? "E_NOT_FOUND" : "E_INTERNAL");
            finish(new PaneControlError(code, msg.error.data?.message || msg.error.message || `${method} failed`));
            return;
          }
          finish(undefined, msg.result as T);
        } catch (err) {
          finish(err);
        }
      });
    });
  }

  openStream(method: string, params: unknown): Promise<CdpStream> {
    return new Promise((resolve, reject) => {
      const socket = net.createConnection({ path: this.endpoint });
      const id = randomUUID();
      let buf = Buffer.alloc(0);
      let handshaken = false;

      socket.once("error", (err) => {
        if (!handshaken) reject(err);
      });
      socket.once("close", () => {
        if (!handshaken) reject(new PaneControlError("E_UNAVAILABLE", `${method}: stream closed before handshake`));
      });
      socket.on("connect", () => {
        const wireParams =
          params && typeof params === "object" && !Array.isArray(params)
            ? { ...(params as Record<string, unknown>), request_id: id }
            : params;
        socket.write(`${JSON.stringify({ jsonrpc: "2.0", id, request_id: id, method, params: wireParams })}\n`, "utf8");
      });

      const onData = (chunk: Buffer): void => {
        buf = buf.length === 0 ? chunk : Buffer.concat([buf, chunk]);
        const nl = buf.indexOf(0x0a);
        if (nl === -1) return;
        socket.off("data", onData);
        const line = buf.subarray(0, nl).toString("utf8").trim();
        const rest = buf.subarray(nl + 1);
        let parsed: RpcResponse<unknown>;
        try {
          parsed = JSON.parse(line) as RpcResponse<unknown>;
        } catch (err) {
          socket.destroy();
          reject(err);
          return;
        }
        if (parsed.error) {
          socket.destroy();
          const code = parsed.error.data?.code ?? (parsed.error.code === -32601 ? "E_NOT_FOUND" : "E_INTERNAL");
          reject(new PaneControlError(code, parsed.error.data?.message || parsed.error.message || `${method} failed`));
          return;
        }
        handshaken = true;
        if (rest.length > 0) socket.unshift(rest);
        const duplex = new Duplex({
          read() {
            socket.resume();
          },
          write(chunkData, enc, cb) {
            socket.write(chunkData, enc, cb);
          },
          final(cb) {
            socket.end(cb);
          },
          destroy(err, cb) {
            socket.destroy(err ?? undefined);
            cb(null);
          },
        });
        socket.on("data", (d) => {
          if (!duplex.push(d)) socket.pause();
        });
        socket.on("end", () => duplex.push(null));
        socket.on("error", (err) => duplex.destroy(err));
        socket.on("close", () => {
          if (!duplex.destroyed) duplex.destroy();
        });
        resolve(duplex);
      };
      socket.on("data", onData);
    });
  }

  publish(header: LivePublishHeader, body: Uint8Array): Promise<LivePublishResult> {
    return new Promise((resolve, reject) => {
      const req = http.request(
        {
          socketPath: this.endpoint,
          agent: false,
          method: "POST",
          path: "/live.publish",
          headers: {
            Host: "core",
            Connection: "close",
            "Trellis-Live-Req": JSON.stringify(header),
            "Content-Type": header.body_type,
            "Content-Length": String(body.byteLength),
          },
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (c: Buffer) => chunks.push(c));
          res.on("end", () => {
            const text = Buffer.concat(chunks).toString("utf8");
            if ((res.statusCode ?? 500) >= 400) {
              reject(new PaneControlError("E_UNAVAILABLE", `live.publish failed (${res.statusCode}): ${text}`));
              return;
            }
            try {
              const parsed = JSON.parse(text) as { dropped?: boolean };
              resolve({ dropped: Boolean(parsed.dropped) });
            } catch {
              resolve({ dropped: false });
            }
          });
        },
      );
      req.on("error", reject);
      req.end(body);
    });
  }

  async connectLive(kinds: string[]): Promise<boolean> {
    if (this.closed) return false;
    try {
      this.subHandle = await this.bridge.subscribeLive(
        kinds,
        (msg) => {
          const lm: LiveMessage = {
            subject: msg.subject,
            from: msg.from,
            header: msg.header as LiveMessage["header"],
            body: msg.body,
          };
          for (const sub of this.subs) {
            if (sub.kinds.size === 0 || sub.kinds.has(lm.header.kind)) {
              sub.fn(lm);
            }
          }
        },
        (err) => {
          this.subHandle = null;
          if (!this.closed) {
            this.onError?.(err ?? new Error("live.subscribe closed"));
            this.scheduleReconnect(kinds);
          }
        },
      );
      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes("Method not found") || msg.includes("E_NOT_FOUND") || msg.includes("E_UNAVAILABLE")) {
        return false;
      }
      this.onError?.(err);
      return false;
    }
  }

  private scheduleReconnect(kinds: string[]): void {
    if (this.closed || this.reconnectTimer) return;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.connectLive(kinds);
    }, 500);
    this.reconnectTimer.unref?.();
  }

  subscribe(kinds: string[], onMessage: (m: LiveMessage) => void): () => void {
    const entry = { kinds: new Set(kinds), fn: onMessage };
    this.subs.add(entry);
    return () => {
      this.subs.delete(entry);
    };
  }

  close(): void {
    this.closed = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.subHandle?.close();
    this.subHandle = null;
    this.subs.clear();
  }
}

interface PaneLiveRuntime {
  overlay: OverlayPublisher;
  watch: WatchTracker;
  frames: FrameLoop;
  input: InputForwarder;
  cleanup: Array<() => void>;
}

class LivePaneController extends PaneController {
  private readonly liveRuntimes = new Map<string, PaneLiveRuntime>();
  private readonly liveCore: SocketCoreApi;
  private readonly publisher: SerialPublisher;

  constructor(opts: ControllerOptions, liveCore: SocketCoreApi, publisher: SerialPublisher) {
    super({
      ...opts,
      onOverlay: (paneId, item) => {
        opts.onOverlay?.(paneId, item);
        this.publishOverlay(paneId, item);
      },
    });
    this.liveCore = liveCore;
    this.publisher = publisher;
  }

  override async open(params: OpenParams): Promise<{ pane: PaneInfo; snapshot?: string }> {
    const out = await super.open(params);
    const pane = this.get(out.pane.pane_id);
    if (pane) this.attachLive(pane);
    return out;
  }

  override async close(paneId: string, reason: string): Promise<void> {
    this.detachLive(paneId);
    await super.close(paneId, reason);
  }

  private attachLive(pane: Pane): void {
    if (this.liveRuntimes.has(pane.id)) return;
    const overlay = new OverlayPublisher({ publisher: this.publisher, paneId: pane.id, paneClock: pane.clock });
    const frames = new FrameLoop({
      cdp: pane.page,
      publisher: this.publisher,
      paneId: pane.id,
      paneClock: pane.clock,
      state: () => {
        const l = pane.lease.state();
        return { step: pane.actor.nextStep - 1, lease: { state: l.state, holder: l.holder } };
      },
    });
    const watch = new WatchTracker({
      paneId: pane.id,
      onChange: (active) => void frames.setActive(active),
    });
    let humanStep = 0;
    const input = new InputForwarder({
      cdp: pane.page,
      paneId: pane.id,
      lease: () => pane.lease.state(),
      append: async (ev: HumanPaneAction) => {
        const res = await this.liveCore.call<Array<{ event_id: string }>>("ledger.append", {
          events: [{ agent_id: pane.agentId, ...(pane.ev.sessionId ? { session_id: pane.ev.sessionId } : {}), kind: "pane_action", sensitivity: "internal", payload: ev }],
        });
        const event_id = Array.isArray(res) ? res[0]?.event_id : undefined;
        if (!event_id) throw new PaneControlError("E_INTERNAL", "ledger.append returned no event_id");
        return { event_id };
      },
      nextStep: () => {
        humanStep = Math.max(humanStep + 1, pane.actor.nextStep);
        return humanStep;
      },
      paneClock: pane.clock,
      overlay,
      onActivity: () => pane.lease.humanInput(),
    });
    const cleanup = [watch.attach(this.liveCore), input.attach(this.liveCore)];
    this.liveRuntimes.set(pane.id, { overlay, watch, frames, input, cleanup });
  }

  private detachLive(paneId: string): void {
    const rt = this.liveRuntimes.get(paneId);
    if (!rt) return;
    this.liveRuntimes.delete(paneId);
    for (const off of rt.cleanup) off();
    rt.watch.close();
    void rt.frames.close();
  }

  private publishOverlay(paneId: string, item: Record<string, unknown>): void {
    const rt = this.liveRuntimes.get(paneId);
    if (!rt) return;
    const kind = item.item;
    if (kind === "action") void rt.overlay.action(item as unknown as OverlayAction).catch(() => {});
    else if (kind === "action_update") void rt.overlay.actionUpdate(item as unknown as OverlayActionUpdate).catch(() => {});
    else if (kind === "lease") void rt.overlay.lease(item as unknown as OverlayLease).catch(() => {});
  }
}

export async function startPanes(ctx: PanesContext): Promise<PanesHandle | void> {
  if (!ctx.core) return;
  let role = "minion";
  try {
    const hello = await ctx.core.hello({ api: ["core.v1"] }, { timeoutMs: 1000 });
    role = hello.role || "minion";
  } catch (err) {
    ctx.onError?.(err);
    return;
  }
  const endpoint = ctx.core.endpoint;

  let canvas: CanvasServerHandle | null = null;
  if (role === "overlord") {
    const log: CanvasLogger = (_level, msg, fields) => {
      if (_level === "error") ctx.onError?.(new Error(`${msg}${fields ? ` ${JSON.stringify(fields)}` : ""}`));
    };
    try {
      canvas = await startCanvasServer({
        core: new SocketCoreBridge(endpoint),
        socketPath: ctx.canvasSocketPath,
        configDir: ctx.configDir,
        log,
      });
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (!ctx.canvasSocketPath && (code === "EACCES" || code === "EPERM" || code === "EROFS")) {
        ctx.onError?.(err);
      } else {
        throw err;
      }
    }
  }

  const coreApi = new SocketCoreApi(endpoint, ctx.onError);
  let paneEnabled = false;
  try {
    await coreApi.call("pane.cdp", {});
    paneEnabled = true;
  } catch (err) {
    paneEnabled = err instanceof PaneControlError && err.code === "E_BAD_REQUEST";
  }

  let controller: PaneController | null = null;
  let unsubLease: (() => void) | null = null;
  if (paneEnabled) {
    const publisher = new SerialPublisher(coreApi);
    controller = new LivePaneController({ api: coreApi }, coreApi, publisher);
    unsubLease = coreApi.subscribe(["live.lease"], (m) => {
      void (async () => {
        try {
          const req = decodeJsonBody(m.body) as LeaseRequest;
          const reply = await controller!.applyLease(req);
          if (m.header.corr_id) {
            await coreApi.call("live.reply", { corr_id: m.header.corr_id, payload: reply });
          }
        } catch (err) {
          ctx.onError?.(err);
        }
      })();
    });
    await coreApi.connectLive(["live.watch", "live.lease", "live.input"]);
  } else {
    coreApi.close();
  }

  return {
    role,
    controller,
    canvas,
    async close(): Promise<void> {
      unsubLease?.();
      await controller?.closeAll("stop");
      if (paneEnabled) coreApi.close();
      await canvas?.close();
    },
  };
}
