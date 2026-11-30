// Pairing (POST /mission/api/browser/pair) and WebSocket session client with backoff reconnect.
// Implements docs/spec/01-prd.md E16-S18 shared contract.

import {
  type ActRequestMsg,
  type AttachedTabInfo,
  buildSessionWsUrl,
  ExtError,
  type ExtToNodeMsg,
  isLoopbackHost,
  normalizeNodeOrigin,
  type NodeToExtMsg,
  type PairResult,
  type ShotRequestMsg,
  type SnapshotRequestMsg,
} from "./protocol.ts";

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
  onSnapshot: (req: SnapshotRequestMsg) => Promise<unknown>;
  onAct: (req: ActRequestMsg) => Promise<unknown>;
  /** D36: a one-off picture at a given quality for the overlord; an extension without it answers E_BAD_REQUEST. */
  onShot?: (req: ShotRequestMsg) => Promise<{ jpeg_b64: string; w: number; h: number }>;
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

  send(msg: ExtToNodeMsg): void {
    if (!this.ws || this.ws.readyState !== 1) return;
    this.ws.send(JSON.stringify(msg));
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
      this.send({ type: "hello", ext_version: this.opts.extVersion, browser: "chrome", ...(this.opts.onShot ? { caps: ["shot"] } : {}) });
      for (const tab of this.opts.getAttachedTabs()) {
        this.send({ type: "tab_attached", tab });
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
    let msg: NodeToExtMsg;
    try {
      msg = JSON.parse(raw) as NodeToExtMsg;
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
    }
  }
}
