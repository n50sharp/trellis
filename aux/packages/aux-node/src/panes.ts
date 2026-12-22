// App Canvas panes in aux-node (specs/008-app-control-slice, design decisions 1-6, 10;
// docs/spec/05-design.md 10.1-10.7): starts A10 PaneController + live loop when [pane] is enabled,
// and starts the @trellis/canvas HTTP server on the overlord. It also serves the agent pane tools
// (pane.open, pane.snapshot, pane.act, pane.lease, pane.list) on the node-local pane socket the core proxies to.
import { emitPaneCanvas, emitPaneUse, slotOf } from "./pane_canvas.ts";
import { agentLearn } from "./wire_learn.ts";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import path from "node:path";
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
  type MissionMountableCanvasHandle,
} from "../../canvas/src/server/index.ts";
import type { CoreBridge, LiveMessage } from "../../canvas/src/server/types.ts";
import { createBrowserExt, extOwnerApprove, type BrowserExtWiring } from "./browser_ext.ts";
import type { ExtApprove } from "../../mission/src/browserext/service.ts";
import { resolveAuxStateDir } from "./memory.ts";
import { sharedSkillsDir } from "./skills_home.ts";
import { driversForApp } from "../../skills/src/driver.ts";
import { loadSkills } from "../../skills/src/loader.ts";
import { makeCoreFetch } from "../../agent-runtime/src/fetch.ts";
import { appOrigin, recordOpEvents, setNodeLearnedOps, type AppOpRequest, type LearnedOpsNode } from "../../pane/src/controller/app_ops.ts";
import type { OpFetch, OpLike } from "../../pane/src/driver/op_call.ts";
import { nodeHolds, scopePanesToMission, setNodeHolds } from "../../mission/src/browserext/index.ts";
import { overlordVoiceUpgrade } from "./wire_voice.ts";
import { isDesktopPaneId } from "../../mission/src/openapp/minion.ts";
import { composeAppOpHosts, withAppCommands, type AppOpCallView, type AppOpHost, type AppOpInfoView } from "../../tools/src/app_op.ts";
import { askOwnerToRun, type OwnerAskDeps, type OwnerAskNotice } from "../../tools/src/owner_ask.ts";
import type { ModeGate } from "../../pane/src/index.ts";
import { createNodeDesktop, desktopSupported, helperLayer, isDesktopApp, type NodeDesktop, type UiaOpLike, type DesktopOpRunnerDeps } from "../../pane/src/desktop/index.ts";
import { DESKTOP_APPS_FILE, DesktopConsent, fileConsentStore, type ConsentStore } from "../../pane/src/desktop/consent.ts";
import { setNodeDesktopApps } from "./desktop_apps_http.ts";
import { resolveAuxConfigDir } from "./config.ts";

export interface PanesContext {
  core: CoreClient | null;
  configDir?: string;
  canvasSocketPath?: string;
  /** Pane tools socket the core proxies agent pane.* calls to (default resolvePaneSocketPath()). */
  paneSocketPath?: string;
  /** The node's state dir (skills live in <stateDir>/skills); default: the aux state dir (resolveAuxStateDir). */
  stateDir?: string;
  /** The learned ops of this node (default: the app-driver skills' read_ops in <stateDir>/skills, public ops through core egress). */
  learnedOps?: LearnedOpsNode;
  /**
   * This node's Windows desktop (UI Automation): learned `desktop:<app>` ops and the desktop_snapshot / desktop_act tools.
   * Default: on a Windows node, one over the user-session helper (started on first use) with the app-driver skills' `uia` ops, the
   * node's trust-mode gate and the owner's approval card; on any other node none (the agent is then not offered the tools).
   * null: none, even on Windows.
   */
  desktop?: NodeDesktop | null;
  /** Agent control from Agent Chat (agent_control.ts): owner turns and the approvals the chat shows. */
  agentControl?: Pick<import("./agent_control.ts").AgentControl, "ownerTurns" | "onApprovalNotice" | "localDecisions">;
  /** Test seam: the owner's OK for a Delete, Buy, Send, Save or Upload on an add-on tab (default: extOwnerApprove on the core's escalation wire). */
  extApprove?: ExtApprove;
  onError?: (err: unknown) => void;
}

export interface PanesHandle {
  role: string;
  controller: PaneController | null;
  canvas: MissionMountableCanvasHandle | null;
  paneSocket: PaneSocketHandle | null;
  /** The browser extension of this node (pairing, session, attached tabs as panes). */
  browserExt: BrowserExtWiring;
  close(): Promise<void>;
}

interface RpcResponse<T> {
  result?: T;
  error?: { code?: number; message?: string; data?: { code?: string; message?: string } };
}

/** The core takes at most 512 KiB of body per live.publish (core/internal/live MaxBodyBytes). */
const PUBLISH_MAX_BYTES = 512 * 1024;
/** Waits before the 2nd and 3rd try of a publish whose connection the core dropped. */
const PUBLISH_RETRY_WAITS_MS = [30, 120];

export class SocketCoreApi implements CoreApi, LiveCore, LiveSubscriber {
  private readonly endpoint: string;
  private readonly onError?: (err: unknown) => void;
  private readonly bridge: SocketCoreBridge;
  private readonly subs = new Set<{ kinds: Set<string>; fn: (m: LiveMessage) => void }>();
  private subHandle: { close(): void } | null = null;
  private closed = false;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;

  private readonly publishTimeoutMs: number;

  /** `publishTimeoutMs` is how long one live.publish may wait for the core's answer (default 8 s). */
  constructor(endpoint: string, onError?: (err: unknown) => void, opts: { publishTimeoutMs?: number } = {}) {
    this.endpoint = endpoint;
    this.onError = onError;
    this.bridge = new SocketCoreBridge(endpoint);
    this.publishTimeoutMs = opts.publishTimeoutMs ?? 8000;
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

  /**
   * Every publish is its own short connection to the core. When the core closes one before it has taken the request (EPIPE /
   * ECONNRESET: the "read EPIPE" the add-on's frames, nav items and action items logged about 20 times a minute), the same message is
   * sent again on a fresh connection, so one dropped connection costs nothing; a failure after the last try is the caller's to count.
   * Up to three tries in all, a short wait between them (a Windows named pipe that is busy for a moment answers EBUSY or drops the
   * first connection of a quick pair), and a body over the core's 512 KiB cap is refused here: the core answers that early and closes
   * the connection while the body is still being written, which the caller saw as a dead link ("read EPIPE") every few minutes.
   */
  async publish(header: LivePublishHeader, body: Uint8Array): Promise<LivePublishResult> {
    if (body.byteLength > PUBLISH_MAX_BYTES) {
      throw new PaneControlError("E_BAD_REQUEST", `live.publish failed (400): body of ${body.byteLength} bytes is over the core's 512 KiB limit`);
    }
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.publishOnce(header, body);
      } catch (err) {
        const code = (err as NodeJS.ErrnoException | null)?.code;
        if (this.closed || attempt >= PUBLISH_RETRY_WAITS_MS.length || (code !== "EPIPE" && code !== "ECONNRESET" && code !== "EBUSY")) throw err;
        await new Promise<void>((r) => setTimeout(r, PUBLISH_RETRY_WAITS_MS[attempt]));
      }
    }
  }

  private publishOnce(header: LivePublishHeader, body: Uint8Array): Promise<LivePublishResult> {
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
      // A core that took the connection and never answers must not hold the line (every later frame of the pane waits behind it in
      // the serial publisher); the request ends with an error the caller counts like any other link failure
      req.setTimeout(this.publishTimeoutMs, () => req.destroy(Object.assign(new Error(`live.publish timed out after ${Math.round(this.publishTimeoutMs / 1000)} s`), { code: "ETIMEDOUT" })));
      req.end(body);
    });
  }

  /**
   * `retry` is set by the reconnect timer: a try that fails for a reason that may pass (the core is not back yet) is tried again
   * (before, one failed try after a close ended the subscription for good and watch / lease / input never came again).
   */
  async connectLive(kinds: string[], retry = false): Promise<boolean> {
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
      // a core without live.subscribe never gets it; E_UNAVAILABLE on the first try means the same, but on a retry it is a core that is
      // not back yet
      if (msg.includes("Method not found") || msg.includes("E_NOT_FOUND") || (!retry && msg.includes("E_UNAVAILABLE"))) {
        return false;
      }
      this.onError?.(err);
      if (retry) this.scheduleReconnect(kinds);
      return false;
    }
  }

  private scheduleReconnect(kinds: string[]): void {
    if (this.closed || this.reconnectTimer) return;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.connectLive(kinds, true);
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

export class LivePaneController extends PaneController {
  private readonly liveRuntimes = new Map<string, PaneLiveRuntime>();
  private readonly liveCore: SocketCoreApi;
  private readonly publisher: SerialPublisher;
  private readonly onError: ((err: unknown) => void) | undefined;
  /** Told the trust-mode gate whenever wireTrustMinion sets or clears it, so the desktop runs the same gate as the panes. */
  onModeGate?: (gate: ModeGate | null) => void;

  override setModeGate(gate: ModeGate | null): void {
    super.setModeGate(gate);
    this.onModeGate?.(gate);
  }

  constructor(opts: ControllerOptions, liveCore: SocketCoreApi, publisher: SerialPublisher, onError?: (err: unknown) => void) {
    super({
      ...opts,
      onOverlay: (paneId, item) => {
        opts.onOverlay?.(paneId, item);
        this.publishOverlay(paneId, item);
      },
    });
    this.liveCore = liveCore;
    this.publisher = publisher;
    this.onError = onError;
  }

  override async open(params: OpenParams): Promise<{ pane: PaneInfo; snapshot?: string }> {
    let out: { pane: PaneInfo; snapshot?: string };
    try {
      out = await super.open(params);
    } catch (err) {
      // An unreachable address keeps the pane open (E_UNREACHABLE carries its id): stream it too, so a later failed or
      // fixed navigation reaches the canvas, and replay the nav_error that fired before the live runtime existed.
      const kept = err instanceof PaneControlError && err.paneId ? this.get(err.paneId) : undefined;
      if (kept) {
        this.attachLive(kept);
        if (kept.navError) this.publishOverlay(kept.id, { item: "nav_error", t_ms: Math.floor(kept.clock()), ...kept.navError });
      }
      throw err;
    }
    const pane = this.get(out.pane.pane_id);
    if (pane) this.attachLive(pane);
    return out;
  }

  /**
   * The canvas of this node's own page (minion_pages.ts) gets frames from here, not from the core: a minion's core only
   * subscribes watch/lease/input and sends frames to the overlord over NATS, so live.subscribe(frame) and a live.watch to
   * itself reach nobody. Frames, overlays and withheld notices the panes publish are copied to
   * the local viewers, and a viewer's watch goes straight to the pane's WatchTracker.
   */
  canvasBridge(from: () => string = () => "local"): CoreBridge {
    if (this.bridge) return this.bridge;
    const sinks = new Set<(m: LiveMessage) => void>();
    const seqs = new Map<string, number>();
    this.publisher.tap = (header, body) => {
      if (sinks.size === 0) return;
      const kind = header.kind as string;
      if (kind !== "live.frame" && kind !== "live.overlay" && kind !== "live.withheld") return;
      const key = `${header.pane_id}\u0000${kind}`;
      const seq = (seqs.get(key) ?? 0) + 1;
      seqs.set(key, seq);
      let jsonBody: Record<string, unknown> | null = null;
      if (kind !== "live.frame" && body.byteLength > 0) {
        try {
          const parsed = JSON.parse(Buffer.from(body).toString("utf8")) as unknown;
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) jsonBody = parsed as Record<string, unknown>;
        } catch {
          jsonBody = null;
        }
      }
      const msg: LiveMessage = { from: from(), header: { ...header, seq, sender: from() } as never, body, jsonBody };
      for (const f of [...sinks]) f(msg);
    };
    this.bridge = {
      fleetStatus: async () => ({ nodes: [] }) as never,
      publishWatch: async (_node, payload) => {
        for (const rt of this.liveRuntimes.values()) rt.watch.handle(payload as never);
        return true;
      },
      subscribeLive: async (_kinds, onMessage) => {
        sinks.add(onMessage);
        return { close: () => void sinks.delete(onMessage) };
      },
    };
    return this.bridge;
  }
  private bridge: CoreBridge | null = null;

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
    // A rejected live.publish never fails the action, but it must reach the aux log (an agent act once
    // produced no overlay item and nothing said why).
    const report = (err: unknown) =>
      this.onError?.(new Error(`pane ${paneId}: live.overlay ${String(kind)} publish failed: ${err instanceof Error ? err.message : String(err)}`));
    if (kind === "action") void rt.overlay.action(item as unknown as OverlayAction).catch(report);
    else if (kind === "action_update") void rt.overlay.actionUpdate(item as unknown as OverlayActionUpdate).catch(report);
    else if (kind === "lease") void rt.overlay.lease(item as unknown as OverlayLease).catch(report);
    else if (kind === "nav_error") void rt.overlay.navError(item as unknown as { code: string; message: string; url: string; t_ms?: number }).catch(report);
    else if (kind === "nav_ok") void rt.overlay.navOk(typeof item.t_ms === "number" ? item.t_ms : undefined).catch(report);
  }
}

/**
 * The node's learned ops. Ops are the `read_ops` of the app-driver skills in the skills folder (docs/app-ops.md), found by the
 * app's origin; the folder is read again at most every few seconds, so an op saved a moment ago is seen. Public (`auth: none`) ops
 * go out through core egress, the same path as the web tool (no browser needed, nothing of the owner's login). Stale marks are
 * kept by the controller.
 */
export function learnedOpsFromSkills(o: { skillsDir: string; egressFetch?: OpFetch; ttlMs?: number; now?: () => number }): LearnedOpsNode {
  const ttl = o.ttlMs ?? 3_000;
  const now = o.now ?? Date.now;
  let loadedAt = -Infinity;
  let skills: unknown[] = [];
  let byApp = new Map<string, OpLike[]>();
  let inflight: Promise<void> | null = null;
  return {
    async refresh(): Promise<void> {
      if (now() - loadedAt < ttl) return;
      inflight ??= (async () => {
        try {
          skills = (await loadSkills(o.skillsDir)).skills as unknown[];
        } catch {
          skills = [];
        }
        byApp = new Map();
        loadedAt = now();
      })().finally(() => {
        inflight = null;
      });
      await inflight;
    },
    ops(app: string): readonly OpLike[] {
      const key = appOrigin(app);
      const hit = byApp.get(key);
      if (hit) return hit;
      const out: OpLike[] = [];
      const seen = new Set<string>();
      for (const d of driversForApp(skills, key)) {
        for (const op of d.read_ops) {
          const x = op as OpLike | null;
          if (!x || typeof x !== "object" || typeof x.name !== "string" || x.kind !== "http" || seen.has(x.name)) continue;
          seen.add(x.name);
          out.push(x);
        }
      }
      byApp.set(key, out);
      return out;
    },
    ...(o.egressFetch ? { egressFetch: o.egressFetch } : {}),
  };
}

/**
 * The learned `uia` ops of a Windows desktop app: the `read_ops` of the app-driver skills whose app_origins name the app
 * (`desktop:notepad`), kind "uia" only (the web side takes kind "http"). Same cache as learnedOpsFromSkills: the folder is read again
 * at most every few seconds.
 */
export function desktopOpsFromSkills(o: { skillsDir: string; ttlMs?: number; now?: () => number }): { refresh(): Promise<void>; ops(app: string): readonly UiaOpLike[] } {
  const ttl = o.ttlMs ?? 3_000;
  const now = o.now ?? Date.now;
  let loadedAt = -Infinity;
  let skills: unknown[] = [];
  let inflight: Promise<void> | null = null;
  return {
    async refresh(): Promise<void> {
      if (now() - loadedAt < ttl) return;
      inflight ??= (async () => {
        try {
          skills = (await loadSkills(o.skillsDir)).skills as unknown[];
        } catch {
          skills = [];
        }
        loadedAt = now();
      })().finally(() => {
        inflight = null;
      });
      await inflight;
    },
    ops(app: string): readonly UiaOpLike[] {
      const out: UiaOpLike[] = [];
      const seen = new Set<string>();
      for (const d of driversForApp(skills, app.trim())) {
        for (const op of d.read_ops) {
          const x = op as (UiaOpLike & { kind?: unknown }) | null;
          if (!x || typeof x !== "object" || typeof x.name !== "string" || x.kind !== "uia" || seen.has(x.name)) continue;
          seen.add(x.name);
          out.push(x);
        }
      }
      return out;
    },
  };
}

/**
 * v1.4.0 cu8 (design 6.2; 11b Q4, Q8): the owner's per-app yes for this node's Windows desktop. The ask is the desktop's own
 * owner ask (askOwnerToRun: the broker's fixed 15 minute ticket, owner_ask.ts OWNER_ASK_TICKET_TTL_S), announced with
 * agentControl.onApprovalNotice for the agent that acts, with its mission (Cheng 10 Dec: approvals in the mission chat; outside a
 * mission, the Agent Chat it came from). Always is kept in <configDir>/desktop-apps.json (ids and names only, never typed text).
 * Today's chat card answers Approve or Deny only: Approve means "Allow for this mission", so Always cannot be given from the chat
 * until the card offers a third answer (owner_ask.ts, agent_control.ts and the chat's approvals are not cu8's files).
 */
export function desktopConsent(o: { configDir: string; store?: ConsentStore; call: OwnerAskDeps["call"]; agentControl: PanesContext["agentControl"]; missionOfAgent?: (agentId: string) => string | undefined }): DesktopConsent {
  const ac = o.agentControl;
  return new DesktopConsent({
    store: o.store ?? fileConsentStore(path.join(o.configDir, DESKTOP_APPS_FILE)),
    ...(o.missionOfAgent ? { missionOf: o.missionOfAgent } : {}),
    ask: async (q) => {
      const a = await askOwnerToRun(
        {
          call: o.call,
          ...(ac
            ? {
                notice: (n: OwnerAskNotice) => ac.onApprovalNotice(q.agentId, { ...n, ...(q.missionId ? { mission_id: q.missionId } : {}) } as never),
                watch: (id: string) => ac.localDecisions.watch(id),
              }
            : {}),
        },
        { command: q.question, agentId: q.agentId, workspace: "desktop", pane_id: "desktop", kind: "desktop", origin: q.origin, summary: `${q.question} Approve = for this mission.` },
      );
      return a.approved ? { choice: "mission" } : { choice: "no", ...(a.message ? { message: a.message } : {}) };
    },
  });
}

/**
 * This node's desktop, on a Windows node only. The UIA layer is the user-session helper (started on first use), the ops are
 * the skills' `uia` ops, the gate is the node's trust-mode gate (what wireTrustMinion installs on the pane controller), the
 * approval is the owner's card (the same wire as the terminal's and the pane's), the per-app yes is `consent` (cu8), and each
 * run is one timeline step (tier UIA).
 */
function productionDesktop(o: { skillsDir: string; gate: () => ModeGate | null; coreApi: SocketCoreApi; agentControl: PanesContext["agentControl"]; consent: DesktopConsent; onError?: (e: unknown) => void }): NodeDesktop {
  const skills = desktopOpsFromSkills({ skillsDir: o.skillsDir });
  const helper = helperLayer();
  const deps: DesktopOpRunnerDeps = {
    layer: () => helper.layer(),
    ops: (app) => skills.ops(app),
    gate: (info) => o.gate()?.(info) ?? null,
    consent: o.consent,
    approve: (req) =>
      askOwnerToRun(
        {
          call: (method, params, timeoutMs) => o.coreApi.call(method, params, { timeoutMs }),
          ...(o.agentControl
            ? {
                notice: (n: OwnerAskNotice) => o.agentControl!.onApprovalNotice(req.agent_id, { ...n, pane_id: "desktop", kind: "desktop", summary: `Windows desktop: ${req.summary}`.slice(0, 160) } as never),
                watch: (id: string) => o.agentControl!.localDecisions.watch(id),
              }
            : {}),
        },
        { command: req.summary, agentId: req.agent_id, workspace: "desktop" },
      ),
    record: async (step) => {
      // best effort, never throws: the ledger's op_called event (hashes and counts only, no window content)
      await recordOpEvents(o.coreApi, { agentId: step.agent_id }, step as never, { app: step.app });
    },
  };
  return createNodeDesktop({ ...deps, refresh: () => skills.refresh(), close: () => helper.close() });
}

/** The web tool's egress path on this node's own core socket, as the op engine's fetch. */
function coreEgressFetch(endpoint: string): OpFetch {
  const f = makeCoreFetch(endpoint, "web", "tool");
  return async (url, init) => {
    const r = await f(url, { method: init.method, ...(init.headers ? { headers: init.headers } : {}), ...(init.signal ? { signal: init.signal } : {}) } as never);
    return { status: r.status, headers: { get: (n: string) => r.headers.get(n) }, text: () => r.text() };
  };
}

export const DEFAULT_LINUX_PANE_SOCKET = "/run/trellis/aux/pane.sock";
export const DEFAULT_WINDOWS_PANE_PIPE = "\\\\.\\pipe\\trellis-aux-pane";
const PANE_WINDOWS_PIPE_RE = /^\\\\[.?]\\pipe\\[^\\]+/;

/** Pane tools socket: explicit path, else $TRELLIS_PANE_SOCKET, else the platform default (core matches it). */
export function resolvePaneSocketPath(override?: string): string {
  const fromArg = override?.trim();
  if (fromArg) return fromArg;
  const fromEnv = process.env.TRELLIS_PANE_SOCKET?.trim();
  if (fromEnv) return fromEnv;
  return process.platform === "win32" ? DEFAULT_WINDOWS_PANE_PIPE : DEFAULT_LINUX_PANE_SOCKET;
}

/** The part of the A10 PaneController the pane tools socket serves. */
export type PaneRpcController = Pick<PaneController, "open" | "snapshot" | "act" | "yieldLease" | "list"> & Partial<Pick<PaneController, "setCanvas" | "appOp">>;

export interface PaneSocketHandle {
  readonly socketPath: string;
  close(): Promise<void>;
}

const EXT_PANE_CODES = new Set(["stale_ref", "approval_denied", "timeout", "detached"]);

class PaneRpcError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

function paneStr(p: Record<string, unknown>, key: string, method: string, required = true): string | undefined {
  const v = p[key];
  if (v === undefined || v === null) {
    if (required) throw new PaneRpcError("E_BAD_REQUEST", `${method}: ${key} is required`);
    return undefined;
  }
  if (typeof v !== "string" || (required && !v.trim())) throw new PaneRpcError("E_BAD_REQUEST", `${method}: ${key} must be a non-empty string`);
  return v;
}

/**
 * The agent's learned-op calls (tool app_op, pane_act kind read). They ride pane.act as {kind:"app_op", action, app, ...}
 * because the core only forwards its fixed pane.* methods (like app_learn); a direct `pane.op` method answers the same. The
 * node's own egress serves public ops: a function cannot cross this socket, so the agent's fetch is never sent.
 */
async function appOpRpc(ctl: PaneRpcController, agentId: string, paneId: string | undefined, rq: Record<string, unknown>, signal: AbortSignal, method: string, desktop?: NodeDesktop | null): Promise<unknown> {
  const action = rq.action;
  if (action !== "list" && action !== "match" && action !== "call") throw new PaneRpcError("E_BAD_REQUEST", `${method}: action must be list, match or call`);
  const app = typeof rq.app === "string" ? rq.app.trim() : "";
  if (!app) throw new PaneRpcError("E_BAD_REQUEST", `${method}: app is required`);
  const op = typeof rq.op === "string" && rq.op ? rq.op : undefined;
  if (action === "call" && !op) throw new PaneRpcError("E_BAD_REQUEST", `${method}: op is required for call`);
  const args = rq.args && typeof rq.args === "object" && !Array.isArray(rq.args) ? (rq.args as Record<string, unknown>) : undefined;
  const sessionId = typeof rq.session_id === "string" && rq.session_id ? rq.session_id : undefined;
  // A Windows desktop app (desktop:<name>) is the desktop host's; everything else is the pane controller's (composeAppOpHosts).
  const deskHost = desktop ? desktopOpHost(desktop) : undefined;
  if (isDesktopApp(app) && !deskHost) {
    if (action === "call") return { ok: false, code: "op_unavailable", message: NO_DESKTOP_MESSAGE, step: { tier: "UIA" } } satisfies AppOpCallView;
    throw new PaneRpcError("E_UNAVAILABLE", NO_DESKTOP_MESSAGE);
  }
  // The app's learned commands (the ones the mission runner runs) join the learned ops, by the same app key (origin or app name)
  const commands = isDesktopApp(app) ? undefined : (nodeCommandOps ?? undefined);
  if (!ctl.appOp && !commands && !deskHost?.handles?.(app)) throw new PaneRpcError("E_UNAVAILABLE", "this node has no pane controller for learned ops");
  const host = composeAppOpHosts(withAppCommands(webOpHost(ctl), commands), deskHost)!;
  if (action === "list") return host.list(app, agentId);
  if (action === "match") return (typeof rq.text === "string" && host.match ? await host.match(app, rq.text, agentId) : undefined) ?? null;
  return host.call({ agentId, ...(sessionId ? { sessionId } : {}), app, op: op!, args: args ?? {}, ...(paneId && paneId !== "*" ? { paneId } : {}), ...(rq.batched === true ? { batched: true } : {}), signal });
}

const NO_DESKTOP_MESSAGE = "no Windows desktop session on this node";

/**
 * The node's learned commands of its apps for the agent (mission plan/command_ops.ts over the learn wiring's skills). Set by the learn
 * wiring (wire_learn.ts createLearnWiring) and cleared when it closes; null on a node without it (the agent then sees only the learned ops).
 */
let nodeCommandOps: AppOpHost | null = null;
export function setNodeCommandOps(h: AppOpHost | null): void {
  nodeCommandOps = h;
}

/** The pane controller's learned ops as an AppOpHost (the web half of composeAppOpHosts). */
function webOpHost(ctl: PaneRpcController): AppOpHost | undefined {
  const appOp = ctl.appOp?.bind(ctl);
  if (!appOp) return undefined;
  return {
    list: async (app, agentId) => (await appOp({ action: "list", agentId, app })) as AppOpInfoView[],
    match: async (app, text, agentId) => ((await appOp({ action: "match", agentId, app, text })) as { name: string } | null) ?? undefined,
    call: async (req) => (await appOp({ action: "call", agentId: req.agentId, app: req.app, op: req.op, args: req.args, ...(req.sessionId ? { sessionId: req.sessionId } : {}), ...(req.paneId ? { paneId: req.paneId } : {}), ...(req.signal ? { signal: req.signal } : {}) })) as AppOpCallView,
  };
}

/** The desktop op runner as an AppOpHost; the node's skills folder is read again (cached a few seconds) before every list and call. */
function desktopOpHost(d: NodeDesktop): AppOpHost {
  const h = d.runner.asAppOpHost();
  return {
    handles: (app) => h.handles(app),
    list: async (app, agentId) => (await d.refresh?.().catch(() => undefined), h.list(app, agentId)),
    call: async (req) => (await d.refresh?.().catch(() => undefined), h.call(req)),
  };
}

/**
 * One picture of a window Open app started (pane id desktop:<handle>), for the vision tool. Only those windows: the owner's other
 * windows are never pictured. The picture is the app's own content (untrusted); nothing in it is redacted, as it is on the screen.
 * {ok:true, screenshot:{media_type, base64}, w, h}; a failure is E_NOT_FOUND (no such window, or the owner closed it) or E_UNAVAILABLE.
 */
async function desktopShotRpc(desktop: NodeDesktop, paneId: string | undefined): Promise<unknown> {
  if (!paneId || !isDesktopPaneId(paneId)) throw new PaneRpcError("E_BAD_REQUEST", "pane.act desktop shot: give the pane id of a desktop window, as pane_list shows it (desktop:<id>)");
  try {
    const r = await desktop.shot(paneId);
    return { ok: true, screenshot: { media_type: "image/jpeg", base64: r.jpeg }, w: r.w, h: r.h, trust: "untrusted" };
  } catch (e) {
    const code = (e as { code?: unknown })?.code;
    const msg = (e as Error)?.message ?? String(e);
    throw new PaneRpcError(code === "uia_no_window" ? "E_NOT_FOUND" : "E_UNAVAILABLE", msg);
  }
}

// The agent's pane list always carries the owner's add-on tabs. While the add-on link is down (right after a
// restart, or a dropped connection the add-on is about to redo) the tabs it had are still listed, marked link "reconnecting", and a
// paired add-on that has not come back yet shows as one "reconnecting" row, so the agent says "reconnecting", never "gone".
const ADDON_RECONNECT_WINDOW_MS = 90_000;
export const ADDON_RECONNECTING_PANE_ID = "x-addon-reconnecting";
const ADDON_RECONNECTING_MESSAGE = "the browser add-on is reconnecting; this tab will work again in a moment, try again shortly (the tab is not lost)";
type LinkRow = { pane_id: string; source?: unknown; link?: unknown } & Record<string, unknown>;

export interface AddonLinkOptions {
  isExtId: (paneId: string) => boolean;
  /** true while the add-on has a live session with this node */
  connected: () => boolean;
  /** true while its pairing is still good (connected or not) */
  paired: () => boolean;
  missionOfAgent: (agentId: string) => string | undefined;
  now?: () => number;
  windowMs?: number;
}

/** One shared memory for the node's pane controllers; `wrap` puts it in front of any pane controller (already merged with the add-on's tabs). */
export function createAddonLink(o: AddonLinkOptions): { wrap: <T extends object>(base: T) => T; isReconnecting: () => boolean } {
  const now = o.now ?? Date.now;
  const windowMs = o.windowMs ?? ADDON_RECONNECT_WINDOW_MS;
  const startedAt = now();
  let lastConnectedAt = o.connected() ? startedAt : 0;
  const lastRows = new Map<string, { rows: LinkRow[]; at: number }>();
  const placeholder = (): LinkRow => ({
    pane_id: ADDON_RECONNECTING_PANE_ID,
    app: "browser add-on",
    url: "",
    title: "Browser add-on reconnecting: the owner's attached tabs show again here when it is back",
    source: "browser_ext",
    opened_by: "",
    opened_at: "",
    in_canvas: "none",
    link: "reconnecting",
    lease: { state: "human", holder: "owner" },
  });
  const refuse = (paneId: string): void => {
    if (paneId === ADDON_RECONNECTING_PANE_ID) throw Object.assign(new Error(ADDON_RECONNECTING_MESSAGE), { code: "E_UNAVAILABLE" });
  };
  const list = (base: { list?: (agentId?: string) => unknown }, agentId?: string): unknown => {
    const all = base.list ? base.list(agentId) : [];
    if (!Array.isArray(all)) return all;
    const t = now();
    const connected = o.connected();
    if (connected) lastConnectedAt = t;
    const rows = (all as LinkRow[]).map((r) => {
      if (r.mission_id || (r.source !== "mission_task" && r.opened_by !== "mission")) return r;
      const aid = typeof r.agent_id === "string" ? r.agent_id : "";
      const mid = aid ? o.missionOfAgent(aid) : undefined;
      return mid ? { ...r, mission_id: mid } : r;
    });
    const ext = rows.filter((r) => r.source === "browser_ext" && o.isExtId(r.pane_id));
    const key = agentId ?? "";
    if (connected || ext.length > 0) {
      if (ext.length > 0) lastRows.set(key, { rows: ext, at: t });
      else lastRows.delete(key);
      return rows;
    }
    // the add-on link is down and no tab is listed
    const seen = lastRows.get(key);
    if (seen && t - seen.at <= windowMs) return [...rows, ...seen.rows.map((r) => ({ ...r, link: "reconnecting" }))];
    if (!o.paired() || t - Math.max(startedAt, lastConnectedAt) > windowMs) return rows;
    if (agentId !== undefined && o.missionOfAgent(agentId) !== undefined) return rows; // a mission's agent meets only its mission's tabs
    return [...rows, placeholder()];
  };
  const isReconnecting = (): boolean => {
    const t = now();
    const connected = o.connected();
    if (connected) {
      lastConnectedAt = t;
      return false;
    }
    if (!o.paired()) return false;
    if (t - Math.max(startedAt, lastConnectedAt) <= windowMs) return true;
    for (const seen of lastRows.values()) {
      if (t - seen.at <= windowMs) return true;
    }
    return false;
  };
  return {
    isReconnecting,
    wrap<T extends object>(base: T): T {
      type Ctl = { list?: (a?: string) => unknown; snapshot?: (...a: unknown[]) => Promise<unknown>; act?: (...a: unknown[]) => Promise<unknown> };
      const b = base as Ctl;
      const over: Record<string, unknown> = {
        list: (agentId?: string) => list(b, agentId),
        ...(b.snapshot ? { snapshot: async (paneId: string, ...rest: unknown[]) => (refuse(paneId), b.snapshot!(paneId, ...rest)) } : {}),
        ...(b.act ? { act: async (paneId: string, ...rest: unknown[]) => (refuse(paneId), b.act!(paneId, ...rest)) } : {}),
      };
      return new Proxy(base as object, {
        get(t, p) {
          if (typeof p === "string" && Object.prototype.hasOwnProperty.call(over, p)) return over[p];
          const v = Reflect.get(t, p, t);
          return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(t) : v;
        },
      }) as T;
    },
  };
}

/**
 * The controller's pane list plus the windows Open app started on this node's desktop (source "desktop", app "desktop:<name>"), so
 * pane_list, the minion page and the canvas see them like any pane. The rows are the last look at the desktop (list is sync); a window
 * the owner closed drops out on the next look. Without a desktop the controller comes back as it is.
 */
export function withDesktopPanes<T extends object>(base: T, desktop: NodeDesktop | null | undefined): T {
  if (!desktop) return base;
  const b = base as { list?: (agentId?: string) => unknown };
  return new Proxy(base as object, {
    get(t, p) {
      if (p === "list") {
        return (agentId?: string) => {
          const rows = b.list ? b.list(agentId) : [];
          const extra = desktop.known();
          if (!Array.isArray(rows) || !extra.length) return rows;
          const have = new Set((rows as Array<{ pane_id?: unknown }>).map((r) => r.pane_id));
          // the agent's pane_list reads lease and stamp (Open app is the owner's doing: its stamp says so); the owner holds no lease on a window
          return [...rows, ...extra.filter((x) => !have.has(x.pane_id)).map((x) => ({ ...x, url: x.app, lease: { state: "agent", holder: "" }, stamp: { source: "owner_open_app", title: x.title } }))];
        };
      }
      const v = Reflect.get(t, p, t);
      return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(t) : v;
    },
  }) as T;
}

const DESKTOP_VERBS = new Set(["invoke", "select", "toggle", "expand", "collapse", "focus", "setvalue", "click", "double_click", "right_click", "type", "key", "scroll", "drag"]);
const strField = (o: unknown, k: string): string | undefined => {
  const v = o && typeof o === "object" ? (o as Record<string, unknown>)[k] : undefined;
  return typeof v === "string" && v ? v : undefined;
};
/** A point {x, y} of finite numbers (picture pixels), else undefined; anything else in the field is a bad request. */
function pointField(rq: Record<string, unknown>, k: string): { x: number; y: number } | undefined {
  const v = rq[k];
  if (v === undefined || v === null) return undefined;
  const p = v as { x?: unknown; y?: unknown };
  if (typeof v !== "object" || typeof p.x !== "number" || typeof p.y !== "number" || !Number.isFinite(p.x) || !Number.isFinite(p.y)) throw new PaneRpcError("E_BAD_REQUEST", `pane.act desktop: ${k} must be {x, y} in picture pixels`);
  return { x: p.x, y: p.y };
}
const numField = (rq: Record<string, unknown>, k: string): number | undefined => (typeof rq[k] === "number" && Number.isFinite(rq[k]) ? (rq[k] as number) : undefined);

/**
 * The desktop tools ride pane.act as {kind:"desktop", action: status | snapshot | act}, like app_learn and app_op. `status` says
 * whether this node has a Windows desktop (the agent's host offers the tools only then); a UI Automation failure comes back as
 * {ok:false, code, message} (uia_no_window, uia_elevated...) because the model reads those codes. The snapshot is always redacted
 * (the owner's window titles and tabs stay hidden) and an act goes through the trust-mode gate and the owner's card on this node.
 * v1.4.0 cu7: `picture: true` on a snapshot adds the window's picture and the boxes in picture pixels (a computer_use model);
 * an act may be a pointer or key verb with point/to (picture pixels), text, key, dy/dx, route, batched and capture_after, and its
 * answer says its verdict (and carries the picture when capture_after asked for it).
 */
async function desktopRpc(desktop: NodeDesktop | null | undefined, agentId: string, rq: Record<string, unknown>, paneId?: string, signal?: AbortSignal): Promise<unknown> {
  const action = rq.action;
  if (action === "status") return { available: Boolean(desktop) };
  if (action !== "snapshot" && action !== "act" && action !== "shot") throw new PaneRpcError("E_BAD_REQUEST", "pane.act desktop: action must be status, snapshot, act or shot");
  if (!desktop) throw new PaneRpcError("E_UNAVAILABLE", NO_DESKTOP_MESSAGE);
  if (action === "shot") return desktopShotRpc(desktop, strField(rq, "pane_id") ?? paneId);
  const w = rq.window && typeof rq.window === "object" && !Array.isArray(rq.window) ? rq.window : {};
  const window = { ...(strField(w, "name") ? { name: strField(w, "name")! } : {}), ...(strField(w, "cls") ? { cls: strField(w, "cls")! } : {}), ...(strField(w, "process") ? { process: strField(w, "process")! } : {}), ...(strField(w, "handle") ? { handle: strField(w, "handle")! } : {}) };
  if (action === "snapshot") {
    try {
      const r = await desktop.driver.snapshot(window, rq.picture === true ? { picture: true } : {});
      return { ok: true, text: r.text, nodes: r.nodes, truncated: r.truncated, ...(r.picture ? { picture: r.picture, rects: r.rects ?? {} } : {}) };
    } catch (e) {
      const code = (e as { code?: unknown })?.code;
      return { ok: false, code: typeof code === "string" && code.startsWith("uia_") ? code : "uia_failed", message: (e as Error)?.message ?? String(e) };
    }
  }
  const verb = rq.verb;
  if (typeof verb !== "string" || !DESKTOP_VERBS.has(verb)) throw new PaneRpcError("E_BAD_REQUEST", `pane.act desktop: verb must be one of ${[...DESKTOP_VERBS].join(", ")}`);
  const route = rq.route;
  if (route !== undefined && route !== "background" && route !== "foreground") throw new PaneRpcError("E_BAD_REQUEST", "pane.act desktop: route must be background or foreground");
  const ref = strField(rq, "ref");
  const l = rq.locator && typeof rq.locator === "object" && !Array.isArray(rq.locator) ? rq.locator : undefined;
  const locator = l ? { ...(strField(l, "id") ? { id: strField(l, "id")! } : {}), ...(strField(l, "name") ? { name: strField(l, "name")! } : {}), ...(strField(l, "type") ? { type: strField(l, "type")! } : {}), ...(strField(l, "cls") ? { cls: strField(l, "cls")! } : {}) } : undefined;
  const point = pointField(rq, "point");
  const to = pointField(rq, "to");
  const dy = numField(rq, "dy");
  const dx = numField(rq, "dx");
  const r = await desktop.driver.act({
    agentId,
    window,
    verb: verb as never,
    ...(ref ? { ref } : {}),
    ...(locator ? { locator } : {}),
    ...(typeof rq.value === "string" ? { value: rq.value } : {}),
    ...(point ? { point } : {}),
    ...(to ? { to } : {}),
    ...(typeof rq.text === "string" ? { text: rq.text } : {}),
    ...(strField(rq, "key") ? { key: strField(rq, "key")! } : {}),
    ...(dy !== undefined ? { dy } : {}),
    ...(dx !== undefined ? { dx } : {}),
    ...(route ? { route } : {}),
    ...(rq.batched === true ? { batched: true } : {}),
    ...(rq.capture_after === true ? { captureAfter: true } : {}),
    ...(signal ? { signal } : {}),
  });
  return r.ok
    ? { ok: true, verdict: r.verdict, step: { tier: "UIA" }, ...(r.route ? { route: r.route, via: r.via, focus_changed: r.focusChanged === true } : {}), ...(r.picture ? { picture: r.picture } : {}) }
    : { ok: false, verdict: r.verdict, code: r.code, message: r.message, step: { tier: "UIA" } };
}

async function paneRpcCall(ctl: PaneRpcController, method: string, raw: unknown, signal: AbortSignal, desktop?: NodeDesktop | null): Promise<unknown> {
  // The node's pane list carries the desktop windows Open app started (idempotent: a list that has them already is left as it is)
  ctl = withDesktopPanes(ctl, desktop);
  const p = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  // The core stamps agent_id from the caller's principal; the controller enforces pane ownership per agent.
  const agentId = paneStr(p, "agent_id", method)!;
  switch (method) {
    case "pane.open": {
      const url = paneStr(p, "url", method)!;
      const sessionId = paneStr(p, "session_id", method, false);
      const vp = p.viewport as { w?: unknown; h?: unknown } | undefined;
      const viewport = vp && typeof vp.w === "number" && typeof vp.h === "number" ? { w: vp.w, h: vp.h } : undefined;
      const canvasRaw = paneStr(p, "canvas", method, false);
      const slot = canvasRaw ? slotOf(canvasRaw) : null;
      if (canvasRaw && !slot) throw new PaneRpcError("E_BAD_REQUEST", 'pane.open: canvas must be "main" or "canvas2"');
      // pane_open's real_browser (false = Kheira's own pane while the add-on is paired) reaches the opener
      const realBrowser = typeof p.real_browser === "boolean" ? p.real_browser : undefined;
      const r = await ctl.open({ agentId, url, ...(sessionId ? { sessionId } : {}), ...(viewport ? { viewport } : {}), ...(slot ? { stamp: { in_canvas: slot } } : {}), ...(realBrowser !== undefined ? { real_browser: realBrowser } : {}) } as never);
      if (slot) emitPaneCanvas({ agent_id: agentId, pane_id: r.pane.pane_id, slot, opened: true, app: r.pane.app, url: r.pane.url, ...(r.pane.title ? { title: r.pane.title } : {}) });
      // The agent works in the pane it opened: the Main canvas follows it (unless it asked for Canvas 2 itself)
      if (slot !== "second") emitPaneUse({ agent_id: agentId, pane_id: r.pane.pane_id });
      return r;
    }
    case "pane.canvas_show": {
      const paneId = paneStr(p, "pane_id", method)!;
      const canvasRaw = paneStr(p, "canvas", method)!;
      const slot = slotOf(canvasRaw);
      if (!slot) throw new PaneRpcError("E_BAD_REQUEST", 'pane.canvas_show: canvas must be "main" or "canvas2"');
      const mine = ctl.list(agentId).find((x) => x.pane_id === paneId);
      if (!mine) throw new PaneRpcError("E_NOT_FOUND", `no open pane ${paneId}`);
      const now = ctl.list();
      const cur = (s: "main" | "second") => now.find((x) => x.in_canvas === s)?.pane_id ?? null;
      ctl.setCanvas?.({ main: cur("main"), second: cur("second"), [slot]: paneId });
      emitPaneCanvas({ agent_id: agentId, pane_id: paneId, slot, opened: false, app: mine.app, url: mine.url, ...(mine.title ? { title: mine.title } : {}) });
      return { pane_id: paneId, canvas: canvasRaw };
    }
    case "pane.snapshot": {
      const paneId = paneStr(p, "pane_id", method)!;
      const snap = await ctl.snapshot(paneId, agentId, { full: p.full === true });
      emitPaneUse({ agent_id: agentId, pane_id: paneId }); // R180: the agent looks at this pane: the canvas shows it (whoever opened it)
      return snap;
    }
    case "pane.act": {
      const paneId = paneStr(p, "pane_id", method)!;
      const req = p.request;
      if (!req || typeof req !== "object" || Array.isArray(req)) throw new PaneRpcError("E_BAD_REQUEST", "pane.act: request must be an object");
      // The agent's app_learn tool rides pane.act as {kind:"app_learn", action, app_name?}: the learn service (wire_learn.ts) answers
      // it, not the pane actor (its one owner approval card is the gate). pane_id "*" means "my own session" for stop / status.
      const rq = req as { kind?: unknown; action?: unknown; app_name?: unknown };
      if (rq.kind === "app_learn") {
        if (rq.action !== "start" && rq.action !== "stop" && rq.action !== "status") throw new PaneRpcError("E_BAD_REQUEST", "app_learn: action must be start, stop or status");
        return agentLearn({ action: rq.action, agent_id: agentId, pane_id: paneId, ...(typeof rq.app_name === "string" && rq.app_name ? { app_name: rq.app_name } : {}), signal });
      }
      if ((rq as { kind?: unknown }).kind === "app_op") return appOpRpc(ctl, agentId, paneId, req as Record<string, unknown>, signal, "pane.act app_op", desktop);
      if ((rq as { kind?: unknown }).kind === "desktop") return desktopRpc(desktop, agentId, req as Record<string, unknown>, paneId, signal);
      // The vision tool asks any pane for kind "screenshot"; a window Open app started answers from this node's desktop
      if (desktop && isDesktopPaneId(paneId) && (rq as { kind?: unknown }).kind === "screenshot") return desktopShotRpc(desktop, paneId);
      const intent = paneStr(p, "intent", method, false);
      // The agent's chat session id rides in the request (agent-runtime pane-host.ts): it names the session that holds
      // the tab (mission/src/browserext/scope.ts) and is not part of the action itself
      const { session_id: chatSession, ...action } = req as Record<string, unknown>;
      const acted = await ctl.act(paneId, agentId, action as Parameters<PaneController["act"]>[2], { ...(intent ? { intent } : {}), signal, ...(typeof chatSession === "string" && chatSession ? { sessionId: chatSession } : {}) });
      emitPaneUse({ agent_id: agentId, pane_id: paneId }); // R180: the agent acts in this pane: the canvas shows it (whoever opened it)
      return acted;
    }
    case "pane.op":
      return appOpRpc(ctl, agentId, paneStr(p, "pane_id", method, false), p, signal, method, desktop);
    case "pane.lease": {
      const paneId = paneStr(p, "pane_id", method)!;
      if (p.op !== "yield") throw new PaneRpcError("E_FORBIDDEN", "pane.lease: the agent may only yield a pane");
      const reason = paneStr(p, "reason", method, false);
      return ctl.yieldLease(paneId, agentId, reason || undefined);
    }
    case "pane.list":
      return { panes: ctl.list(agentId) };
    case "pane.canvas": {
      // The Operation page reports which pane each canvas shows; pane.list then answers in_canvas.
      const slot = (k: string): string | null => (typeof p[k] === "string" && p[k] ? (p[k] as string) : null);
      ctl.setCanvas?.({ main: slot("main"), second: slot("second") });
      return { ok: true };
    }
    default:
      throw new PaneRpcError("E_NOT_FOUND", `unknown method ${method}`);
  }
}

/** Serves pane.* (newline JSON-RPC 2.0, aux.v1 envelope) for the core's agent pane tools proxy. Mode 0600. */
export async function startPaneSocket(ctl: PaneRpcController, socketPath: string, opts: { desktop?: NodeDesktop | null } = {}): Promise<PaneSocketHandle> {
  const isPipe = PANE_WINDOWS_PIPE_RE.test(socketPath);
  if (!isPipe) {
    fs.mkdirSync(path.dirname(socketPath), { recursive: true });
    try {
      if (fs.lstatSync(socketPath).isSocket()) fs.unlinkSync(socketPath); // stale socket from a previous run
    } catch {
      // not there
    }
  }
  const conns = new Set<net.Socket>();
  const server = net.createServer((sock) => {
    conns.add(sock);
    const inflight = new Set<AbortController>();
    sock.on("close", () => {
      conns.delete(sock);
      for (const ac of inflight) ac.abort();
    });
    sock.on("error", () => {});
    let buf = "";
    sock.setEncoding("utf8");
    sock.on("data", (chunk: string) => {
      buf += chunk;
      let nl: number;
      while ((nl = buf.indexOf("\n")) !== -1) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        let req: { id?: unknown; method?: unknown; params?: unknown };
        try {
          req = JSON.parse(line) as typeof req;
        } catch {
          sock.write(`${JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } })}\n`);
          continue;
        }
        const id = req.id ?? null;
        const method = typeof req.method === "string" ? req.method : "";
        const ac = new AbortController();
        inflight.add(ac);
        void paneRpcCall(ctl, method, req.params, ac.signal, opts.desktop).then(
          (result) => {
            if (!sock.destroyed) sock.write(`${JSON.stringify({ jsonrpc: "2.0", id, result: result ?? null })}\n`);
          },
          (err: unknown) => {
            const code = (err as { code?: unknown })?.code;
            // E_* codes, and the browser extension's own (stale_ref, approval_denied, timeout, detached)
            const c = typeof code === "string" && (code.startsWith("E_") || EXT_PANE_CODES.has(code)) ? code : "E_INTERNAL";
            const message = err instanceof Error ? err.message : String(err);
            const rpc = c === "E_BAD_REQUEST" ? -32602 : c === "E_NOT_FOUND" && message.startsWith("unknown method") ? -32601 : -32000;
            if (!sock.destroyed) sock.write(`${JSON.stringify({ jsonrpc: "2.0", id, error: { code: rpc, message, data: { code: c, message } } })}\n`);
          },
        ).finally(() => inflight.delete(ac));
      }
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(socketPath, () => {
      server.removeListener("error", reject);
      try {
        if (!isPipe) fs.chmodSync(socketPath, 0o600);
        resolve();
      } catch (err) {
        server.close(() => reject(err));
      }
    });
  });
  return {
    socketPath,
    async close() {
      for (const c of conns) c.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

// This node's desktop, for Open app (a desktop app is started by name). Same idea as setNodeLearnedOps: the pane service sets it
// when it starts and clears it when it stops; the overlord's and the minion's Open app handlers read it through a getter.
let nodeDesktopNow: NodeDesktop | null = null;
export function setNodeDesktop(d: NodeDesktop | null): void {
  nodeDesktopNow = d;
}
/** The Windows desktop of this node, or null on a node that is not Windows (or before the pane service started). */
export function nodeDesktop(): NodeDesktop | null {
  return nodeDesktopNow;
}

export async function startPanes(ctx: PanesContext): Promise<PanesHandle | void> {
  if (!ctx.core) return;
  let role = "minion";
  let nodeId = "";
  try {
    const hello = await ctx.core.hello({ api: ["core.v1"] }, { timeoutMs: 1000 });
    role = hello.role || "minion";
    nodeId = hello.node_id || "";
  } catch (err) {
    ctx.onError?.(err);
    return;
  }
  const endpoint = ctx.core.endpoint;

  let canvas: MissionMountableCanvasHandle | null = null;
  if (role === "overlord") {
    const log: CanvasLogger = (_level, msg, fields) => {
      if (_level === "error" || _level === "warn") ctx.onError?.(new Error(`canvas ${_level}: ${msg}${fields ? ` ${JSON.stringify(fields)}` : ""}`));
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
  const publisher = new SerialPublisher(coreApi);
  // The pairing file goes in the folder given with --aux-state (ctx.stateDir), like the skills do
  let addonLink: ReturnType<typeof createAddonLink> | undefined;
  // sf2: a Delete, Buy, Send, Save or Upload on an add-on tab asks the owner, like the terminal and the desktop do
  const browserExt = createBrowserExt({ nodeId: () => nodeId, core: coreApi, publisher, approve: ctx.extApprove ?? extOwnerApprove({ call: (method, params, timeoutMs) => coreApi.call(method, params, { timeoutMs }), agentControl: ctx.agentControl }), ...(ctx.stateDir ? { stateDir: ctx.stateDir } : {}), ...(ctx.onError ? { onError: ctx.onError } : {}), ...(ctx.agentControl ? { ownerTurns: ctx.agentControl.ownerTurns } : {}), isReconnecting: () => addonLink?.isReconnecting() ?? false });
  setNodeHolds(browserExt.service.holds); // R180: one session per tab, for the explore chat too
  // Attached tabs belong to a mission: a mission's agent meets only its mission's tabs.
  // One memory of the add-on link for every controller of this node
  addonLink = createAddonLink({
    isExtId: (id) => browserExt.service.isExtId(id),
    connected: () => browserExt.service.status().connected,
    paired: () => browserExt.service.isPaired(),
    missionOfAgent: (a) => browserExt.service.missionOfAgent(a),
  });
  const withTabs = <T extends object>(base: T | null): T =>
    addonLink.wrap(scopePanesToMission(browserExt.panes<T>(base), { missionOfAgent: (a) => browserExt.service.missionOfAgent(a), isExtId: (id) => browserExt.service.isExtId(id), holds: browserExt.service.holds })); // R180: one session per tab
  // The extension session upgrades on the overlord canvas server (a minion mounts it on its loopback page server).
  // The voice socket (/mission/api/voice) shares the one upgrade handler: the browser extension first, then voice.
  canvas?.mountUpgrade((req, socket, head) => browserExt.http.upgrade(req, socket, head) || overlordVoiceUpgrade(req, socket, head));
  let paneEnabled = false;
  try {
    await coreApi.call("pane.cdp", {});
    paneEnabled = true;
  } catch (err) {
    paneEnabled = err instanceof PaneControlError && err.code === "E_BAD_REQUEST";
  }

  let controller: LivePaneController | null = null;
  let unsubLease: (() => void) | null = null;
  let paneSocket: PaneSocketHandle | null = null;
  // Rung 0 of the driver ladder. The ops come from the node's skills folder; egress is the web tool's path on this core socket.
  const learnedOps: LearnedOpsNode = ctx.learnedOps ?? learnedOpsFromSkills({ skillsDir: sharedSkillsDir(resolveAuxStateDir(ctx.stateDir)), egressFetch: coreEgressFetch(endpoint) });
  setNodeLearnedOps(learnedOps);
  // The Windows desktop (none on a node that is not Windows). The gate follows the pane controller's (wireTrustMinion sets it there).
  let nodeGate: ModeGate | null = null;
  // cu8e: the Always apps of this node, listed on the Owner and AI page (desktop_apps_http.ts); only a node that builds its own desktop has them
  const appsStore: ConsentStore | null = ctx.desktop === undefined && desktopSupported() ? fileConsentStore(path.join(resolveAuxConfigDir(ctx.configDir), DESKTOP_APPS_FILE)) : null;
  const desktop: NodeDesktop | null =
    ctx.desktop !== undefined
      ? ctx.desktop
      : appsStore
        ? productionDesktop({
            skillsDir: sharedSkillsDir(resolveAuxStateDir(ctx.stateDir)),
            gate: () => nodeGate,
            coreApi,
            agentControl: ctx.agentControl,
            // cu8: Always in the node's aux config dir (main.ts gives no configDir here: TRELLIS_AUX_CONFIG or the platform default)
            consent: desktopConsent({ configDir: resolveAuxConfigDir(ctx.configDir), store: appsStore, call: (method, params, timeoutMs) => coreApi.call(method, params, { timeoutMs }), agentControl: ctx.agentControl, missionOfAgent: (a) => browserExt.service.missionOfAgent(a) }),
            ...(ctx.onError ? { onError: ctx.onError } : {}),
          })
        : null;
  setNodeDesktop(desktop);
  setNodeDesktopApps(appsStore);
  if (paneEnabled) {
    controller = new LivePaneController({ api: coreApi, learnedOps, ...(ctx.agentControl ? { ownerTurns: ctx.agentControl.ownerTurns, onApprovalNotice: ctx.agentControl.onApprovalNotice, localDecisions: ctx.agentControl.localDecisions } : {}) }, coreApi, publisher, ctx.onError);
    controller.onModeGate = (g) => {
      nodeGate = g;
    };
    const leaseTarget = withTabs(controller!);
    unsubLease = coreApi.subscribe(["live.lease"], (m) => {
      void (async () => {
        try {
          const req = decodeJsonBody(m.body) as LeaseRequest;
          const reply = await leaseTarget.applyLease(req);
          if (m.header.corr_id) {
            await coreApi.call("live.reply", { corr_id: m.header.corr_id, payload: reply });
          }
        } catch (err) {
          ctx.onError?.(err);
        }
      })();
    });
    await coreApi.connectLive(["live.watch", "live.lease", "live.input"]);
    const sockPath = resolvePaneSocketPath(ctx.paneSocketPath);
    const explicit = Boolean(ctx.paneSocketPath?.trim() || process.env.TRELLIS_PANE_SOCKET?.trim());
    try {
      paneSocket = await startPaneSocket(withTabs(controller!), sockPath, { desktop });
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (explicit || !(code === "EACCES" || code === "EPERM" || code === "EROFS" || code === "ENOENT")) {
        await controller!.closeAll("stop");
        unsubLease?.();
        coreApi.close();
        throw err;
      }
      ctx.onError?.(err); // unprivileged run on the default path: agents get E_UNAVAILABLE from the core
    }
  } else {
    // No CDP on this node: the agent still reaches the owner's attached browser tabs through the pane tools.
    const noCdpPanes = withTabs<PaneRpcController>(null);
    unsubLease = coreApi.subscribe(["live.lease"], (m) => {
      void (async () => {
        try {
          const req = decodeJsonBody(m.body) as LeaseRequest;
          const reply = await noCdpPanes.applyLease(req);
          if (m.header.corr_id) {
            await coreApi.call("live.reply", { corr_id: m.header.corr_id, payload: reply });
          }
        } catch (err) {
          ctx.onError?.(err);
        }
      })();
    });
    await coreApi.connectLive(["live.lease"]).catch(() => {});
    const sockPath = resolvePaneSocketPath(ctx.paneSocketPath);
    try {
      paneSocket = await startPaneSocket(noCdpPanes, sockPath, { desktop });
    } catch (err) {
      ctx.onError?.(err);
    }
  }

  return {
    role,
    controller: controller ? withDesktopPanes(withTabs(controller), desktop) : null,
    canvas,
    paneSocket,
    browserExt,
    async close(): Promise<void> {
      setNodeLearnedOps(null);
      if (nodeDesktopNow === desktop) setNodeDesktop(null);
      if (appsStore) setNodeDesktopApps(null);
      await paneSocket?.close();
      await desktop?.close().catch(() => undefined);
      browserExt.service.close();
      if (nodeHolds() === browserExt.service.holds) setNodeHolds(null);
      unsubLease?.();
      await controller?.closeAll("stop");
      coreApi.close();
      await canvas?.close();
    },
  };
}
