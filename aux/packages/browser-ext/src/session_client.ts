// Pairing (POST /mission/api/browser/pair) and WebSocket session client with backoff reconnect.
// Implements docs/spec/01-prd.md E16-S18 shared contract.

import {
  type ActRequestMsg,
  type AttachedTabInfo,
  buildSessionWsUrl,
  type ExtApiCaptureSummary,
  ExtError,
  type ExtToNodeMsg,
  isLoopbackHost,
  type LearnApiStartMsg,
  type LearnApiStopMsg,
  type LearnRecStartMsg,
  type LearnRecStopMsg,
  normalizeNodeOrigin,
  type NodeToExtMsg,
  type OpenTabMsg,
  type DetachTabMsg,
  type PairResult,
  type ShotRequestMsg,
  type SnapshotRequestMsg,
} from "./protocol.ts";

/** D67: the node asks the add-on to attach the tab the browser was started on (found by its address); answered with attach_tab_result. */
export interface AttachTabMsg {
  type: "attach_tab";
  req_id: string;
  url: string;
}

export type SessionStatus = "disconnected" | "connecting" | "connected" | "error";

export async function pairWithNode(
  input: { nodeOrigin: string; ticket: string },
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<PairResult> {
  const origin = normalizeNodeOrigin(input.nodeOrigin);
  const ticket = input.ticket.trim();
  if (!ticket) {
    throw new ExtError("E_BAD_REQUEST", "Pairing ticket is required");
  }

  const post = (o: string) =>
    fetchImpl(`${o}/mission/api/browser/pair`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ticket }),
    });
  // An old http address for a non-loopback node upgrades to https when https answers (R35/R36); otherwise stay on http.
  let res: Response;
  let usedOrigin = origin;
  if (origin.startsWith("http:") && !isLoopbackHost(origin)) {
    const secure = origin.replace(/^http:/i, "https:");
    try {
      res = await post(secure);
      usedOrigin = secure;
    } catch {
      res = await post(origin);
    }
  } else {
    res = await post(origin);
  }

  let data: Record<string, unknown> = {};
  try {
    data = (await res.json()) as Record<string, unknown>;
  } catch {
    /* non-JSON response */
  }

  if (!res.ok) {
    const errObj = (data.error ?? {}) as { code?: string; message?: string };
    throw new ExtError(errObj.code ?? "E_INTERNAL", errObj.message ?? `Pairing failed (${res.status})`);
  }

  if (typeof data.session_token !== "string" || !data.session_token) {
    throw new ExtError("E_INTERNAL", "Missing session_token in pair response");
  }

  return {
    session_token: data.session_token,
    node_id: typeof data.node_id === "string" ? data.node_id : usedOrigin,
    expires_at: typeof data.expires_at === "string" ? data.expires_at : "",
    node_origin: usedOrigin,
  };
}

export interface BrowserSessionClientOptions {
  nodeOrigin: string;
  sessionToken: string;
  extVersion: string;
  getAttachedTabs: () => AttachedTabInfo[];
  /** D105: the socket is open and hello and the attached tabs have been sent (every connect, also after a node restart): start the tabs' live pictures again. */
  onConnected?: () => void;
  onSnapshot: (req: SnapshotRequestMsg) => Promise<unknown>;
  onAct: (req: ActRequestMsg) => Promise<unknown>;
  /** D36: a one-off picture at a given quality for the overlord; an extension without it answers E_BAD_REQUEST. */
  onShot?: (req: ShotRequestMsg) => Promise<{ jpeg_b64: string; w: number; h: number }>;
  /** R99a: opens the address in a normal tab of this browser and attaches it; an extension without it answers E_BAD_REQUEST. */
  onOpenTab?: (req: OpenTabMsg) => Promise<AttachedTabInfo>;
  /** D72: the node lets go of a tab it was handed by mistake; no answer. */
  onDetachTab?: (req: DetachTabMsg) => Promise<void>;
  /** D67: attaches the already-open tab whose address is asked for (no new tab); an extension without it answers E_BAD_REQUEST. */
  onAttachTab?: (req: AttachTabMsg) => Promise<AttachedTabInfo>;
  onLearnApiStart?: (req: LearnApiStartMsg) => Promise<void>;
  onLearnApiStop?: (req: LearnApiStopMsg) => Promise<ExtApiCaptureSummary>;
  onLearnRecStart?: (req: LearnRecStartMsg) => Promise<void>;
  onLearnRecStop?: (req: LearnRecStopMsg) => Promise<void>;
  onStatusChange?: (status: SessionStatus, detail?: string) => void;
  createWebSocket?: (url: string, protocols: string[]) => WebSocket;
  setTimer?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimer?: (id: ReturnType<typeof setTimeout>) => void;
}

const FATAL_CLOSE_CODES = new Set([1008, 4001, 4003]);
const BACKOFF_MS = [1000, 2000, 4000, 8000, 15000, 30000];

export class BrowserSessionClient {
  private opts: BrowserSessionClientOptions;
  private ws: WebSocket | null = null;
  private status: SessionStatus = "disconnected";
  private manualClose = false;
  private attempt = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(opts: BrowserSessionClientOptions) {
    this.opts = opts;
  }

  getStatus(): SessionStatus {
    return this.status;
  }

  private setStatus(status: SessionStatus, detail?: string): void {
    this.status = status;
    this.opts.onStatusChange?.(status, detail);
  }

  connect(): void {
    this.manualClose = false;
    this.clearReconnect();
    this.openSocket();
  }

  disconnect(): void {
    this.manualClose = true;
    this.clearReconnect();
    if (this.ws) {
      try {
        this.ws.close(1000, "user_disconnect");
      } catch {
        /* ignore */
      }
      this.ws = null;
    }
    this.setStatus("disconnected");
  }

  send(msg: ExtToNodeMsg | { type: "unpair" } | { type: "attach_tab_result"; req_id: string; ok: boolean; tab?: AttachedTabInfo; error?: { code: string; message: string } }): void {
    if (!this.ws || this.ws.readyState !== 1) return;
    this.ws.send(JSON.stringify(msg));
  }

  /**
   * D64: the owner unpairs: the node is told to forget this pairing (it keeps one for 7 days otherwise), then the socket closes
   * for good. With no connection it just disconnects; the node then forgets the pairing 7 days after the last connection.
   */
  unpair(): void {
    this.send({ type: "unpair" });
    this.disconnect();
  }

  private clearReconnect(): void {
    if (this.reconnectTimer !== null) {
      const clear = this.opts.clearTimer ?? clearTimeout;
      clear(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private openSocket(): void {
    const wsUrl = buildSessionWsUrl(this.opts.nodeOrigin);
    const protocol = `trellis-ext.${this.opts.sessionToken}`;
    const makeWs = this.opts.createWebSocket ?? ((u, p) => new WebSocket(u, p));

    this.setStatus("connecting");
    const ws = makeWs(wsUrl, [protocol]);
    this.ws = ws;

    ws.onopen = () => {
      if (this.ws !== ws) return;
      this.attempt = 0;
      this.setStatus("connected");
      const caps = [
        ...(this.opts.onShot ? ["shot"] : []),
        ...(this.opts.onLearnApiStart ? ["learn"] : []),
        ...(this.opts.onOpenTab ? ["open_tab"] : []),
        ...(this.opts.onAttachTab ? ["attach_tab"] : []),
      ];
      this.send({ type: "hello", ext_version: this.opts.extVersion, browser: "chrome", ...(caps.length ? { caps } : {}) });
      for (const tab of this.opts.getAttachedTabs()) {
        this.send({ type: "tab_attached", tab });
      }
      try {
        this.opts.onConnected?.();
      } catch {
        /* a failing hook never ends the session */
      }
    };

    ws.onmessage = (ev) => {
      if (this.ws !== ws) return;
      void this.handleMessage(String((ev as MessageEvent).data ?? ""));
    };

    ws.onerror = () => {
      if (this.ws !== ws) return;
      this.setStatus("error", "WebSocket error");
    };

    ws.onclose = (ev) => {
      if (this.ws !== ws) return;
      this.ws = null;
      const code = (ev as CloseEvent)?.code ?? 1006;
      if (this.manualClose) {
        this.setStatus("disconnected");
        return;
      }
      if (FATAL_CLOSE_CODES.has(code)) {
        this.setStatus("error", `Session rejected (${code})`);
        return;
      }
      const delay = BACKOFF_MS[Math.min(this.attempt, BACKOFF_MS.length - 1)];
      this.attempt += 1;
      this.setStatus("connecting", `Reconnecting in ${Math.round(delay / 1000)}s`);
      const set = this.opts.setTimer ?? setTimeout;
      this.reconnectTimer = set(() => {
        this.reconnectTimer = null;
        if (!this.manualClose) this.openSocket();
      }, delay);
    };
  }

  private async handleMessage(raw: string): Promise<void> {
    let msg: NodeToExtMsg | AttachTabMsg;
    try {
      msg = JSON.parse(raw) as NodeToExtMsg | AttachTabMsg;
    } catch {
      return;
    }
    if (!msg || typeof msg !== "object") return;

    if (msg.type === "snapshot") {
      try {
        const result = await this.opts.onSnapshot(msg);
        this.send({ type: "snapshot_result", req_id: msg.req_id, ok: true, result });
      } catch (err) {
        this.send({
          type: "snapshot_result",
          req_id: msg.req_id,
          ok: false,
          error: {
            code: (err as { code?: string })?.code ?? "E_INTERNAL",
            message: (err as Error)?.message ?? String(err),
          },
        });
      }
    } else if (msg.type === "shot") {
      try {
        if (!this.opts.onShot) throw new ExtError("E_BAD_REQUEST", "this extension cannot take a picture on request");
        const result = await this.opts.onShot(msg);
        this.send({ type: "shot_result", req_id: msg.req_id, ok: true, result });
      } catch (err) {
        this.send({
          type: "shot_result",
          req_id: msg.req_id,
          ok: false,
          error: {
            code: (err as { code?: string })?.code ?? "E_INTERNAL",
            message: (err as Error)?.message ?? String(err),
          },
        });
      }
    } else if (msg.type === "act") {
      try {
        const result = await this.opts.onAct(msg);
        this.send({ type: "act_result", req_id: msg.req_id, ok: true, result });
      } catch (err) {
        this.send({
          type: "act_result",
          req_id: msg.req_id,
          ok: false,
          error: {
            code: (err as { code?: string })?.code ?? "E_INTERNAL",
            message: (err as Error)?.message ?? String(err),
          },
        });
      }
    } else if (msg.type === "open_tab") {
      try {
        if (!this.opts.onOpenTab) throw new ExtError("E_BAD_REQUEST", "this extension cannot open a tab on request");
        const tab = await this.opts.onOpenTab(msg);
        this.send({ type: "open_tab_result", req_id: msg.req_id, ok: true, tab });
      } catch (err) {
        this.send({
          type: "open_tab_result",
          req_id: msg.req_id,
          ok: false,
          error: {
            code: (err as { code?: string })?.code ?? "E_INTERNAL",
            message: (err as Error)?.message ?? String(err),
          },
        });
      }
    } else if (msg.type === "detach_tab") {
      // D72: best effort; an extension without onDetachTab just ignores it (the node has already dropped the pane)
      try {
        await this.opts.onDetachTab?.(msg);
      } catch {
        /* nothing to answer */
      }
    } else if (msg.type === "attach_tab") {
      try {
        if (!this.opts.onAttachTab) throw new ExtError("E_BAD_REQUEST", "this extension cannot attach an open tab on request");
        const tab = await this.opts.onAttachTab(msg);
        this.send({ type: "attach_tab_result", req_id: msg.req_id, ok: true, tab });
      } catch (err) {
        this.send({
          type: "attach_tab_result",
          req_id: msg.req_id,
          ok: false,
          error: {
            code: (err as { code?: string })?.code ?? "E_INTERNAL",
            message: (err as Error)?.message ?? String(err),
          },
        });
      }
    } else if (msg.type === "learn_api_start") {
      try {
        if (!this.opts.onLearnApiStart) throw new ExtError("E_BAD_REQUEST", "Learn API is not supported");
        await this.opts.onLearnApiStart(msg);
        this.send({ type: "learn_api_start_result", req_id: msg.req_id, ok: true });
      } catch (err) {
        this.send({
          type: "learn_api_start_result",
          req_id: msg.req_id,
          ok: false,
          error: {
            code: (err as { code?: string })?.code ?? "E_INTERNAL",
            message: (err as Error)?.message ?? String(err),
          },
        });
      }
    } else if (msg.type === "learn_api_stop") {
      try {
        if (!this.opts.onLearnApiStop) throw new ExtError("E_BAD_REQUEST", "Learn API is not supported");
        const result = await this.opts.onLearnApiStop(msg);
        this.send({ type: "learn_api_stop_result", req_id: msg.req_id, ok: true, result });
      } catch (err) {
        this.send({
          type: "learn_api_stop_result",
          req_id: msg.req_id,
          ok: false,
          error: {
            code: (err as { code?: string })?.code ?? "E_INTERNAL",
            message: (err as Error)?.message ?? String(err),
          },
        });
      }
    } else if (msg.type === "learn_rec_start") {
      try {
        if (!this.opts.onLearnRecStart) throw new ExtError("E_BAD_REQUEST", "Watch me is not supported");
        await this.opts.onLearnRecStart(msg);
        this.send({ type: "learn_rec_start_result", req_id: msg.req_id, ok: true });
      } catch (err) {
        this.send({
          type: "learn_rec_start_result",
          req_id: msg.req_id,
          ok: false,
          error: {
            code: (err as { code?: string })?.code ?? "E_INTERNAL",
            message: (err as Error)?.message ?? String(err),
          },
        });
      }
    } else if (msg.type === "learn_rec_stop") {
      try {
        if (!this.opts.onLearnRecStop) throw new ExtError("E_BAD_REQUEST", "Watch me is not supported");
        await this.opts.onLearnRecStop(msg);
        this.send({ type: "learn_rec_stop_result", req_id: msg.req_id, ok: true });
      } catch (err) {
        this.send({
          type: "learn_rec_stop_result",
          req_id: msg.req_id,
          ok: false,
          error: {
            code: (err as { code?: string })?.code ?? "E_INTERNAL",
            message: (err as Error)?.message ?? String(err),
          },
        });
      }
    }
  }
}
