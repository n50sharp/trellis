// Line-based JSON-RPC 2.0 peer and core-brokered bus.connect handshake for @trellis/agent-runtime.
// Spec: schema/v1/aux-api.json transport.agent_bus, specs/003-m1-agent-thinks/plan.md "Agent bus (changed 2026-11-21)".

import net from "node:net";
import { CoreError } from "@trellis/aux-sdk";

export type RequestHandler = (method: string, params: Record<string, unknown>) => unknown | Promise<unknown>;
export type NotificationHandler = (method: string, params: Record<string, unknown>) => void | Promise<void>;

interface WireMessage {
  jsonrpc?: string;
  id?: string | number | null;
  request_id?: string;
  method?: string;
  params?: Record<string, unknown>;
  result?: unknown;
  error?: unknown;
}

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (err: unknown) => void;
}

/** Bidirectional line-delimited (LF-only) JSON-RPC 2.0 peer over a node:net socket. */
export class JsonRpcPeer {
  private readonly socket: net.Socket;
  private rxBuf: Buffer;
  private nextId = 1;
  private readonly pending = new Map<string, PendingRequest>();
  private readonly pendingIncoming: Array<{ id: string | number; method: string; params: Record<string, unknown> }> = [];
  private requestHandler?: RequestHandler;
  private notificationHandler?: NotificationHandler;
  private isClosed = false;
  readonly closed: Promise<void>;

  constructor(socket: net.Socket, opts?: { initialBuffer?: Buffer }) {
    this.socket = socket;
    this.rxBuf = opts?.initialBuffer ? Buffer.from(opts.initialBuffer) : Buffer.alloc(0);

    let resolveClosed!: () => void;
    this.closed = new Promise<void>((resolve) => {
      resolveClosed = resolve;
    });

    const handleDisconnect = (reason: string) => {
      if (this.isClosed) return;
      this.isClosed = true;
      const entries = Array.from(this.pending.values());
      this.pending.clear();
      this.pendingIncoming.length = 0;
      const err = new Error(reason);
      for (const p of entries) p.reject(err);
      resolveClosed();
    };

    socket.on("data", (chunk: Buffer) => {
      this.rxBuf = this.rxBuf.length === 0 ? chunk : Buffer.concat([this.rxBuf, chunk]);
      this.drainLines();
    });
    socket.on("end", () => handleDisconnect("bus closed (EOF)"));
    socket.on("close", () => handleDisconnect("bus closed"));
    socket.on("error", (err) => handleDisconnect(`bus socket error: ${err.message}`));

    if (this.rxBuf.length > 0) {
      queueMicrotask(() => this.drainLines());
    }
  }

  onRequest(handler: RequestHandler): void {
    this.requestHandler = handler;
    if (this.pendingIncoming.length > 0) {
      const queued = this.pendingIncoming.splice(0);
      for (const req of queued) {
        void this.handleIncomingRequest(req.id, req.method, req.params);
      }
    }
    if (this.rxBuf.length > 0) this.drainLines();
  }

  onNotification(handler: NotificationHandler): void {
    this.notificationHandler = handler;
  }

  request<R = unknown>(method: string, params: unknown): Promise<R> {
    if (this.isClosed || this.socket.destroyed) {
      return Promise.reject(new Error(`cannot call ${method}: bus is closed`));
    }
    const id = `ag-${this.nextId++}`;
    return new Promise<R>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
      const line = JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n";
      this.socket.write(line, "utf8", (err) => {
        if (err) {
          this.pending.delete(id);
          reject(err);
        }
      });
    });
  }

  notify(method: string, params: unknown): void {
    if (this.isClosed || this.socket.destroyed) return;
    const line = JSON.stringify({ jsonrpc: "2.0", method, params }) + "\n";
    this.socket.write(line, "utf8");
  }

  close(): void {
    if (!this.socket.destroyed) {
      this.socket.destroy();
    }
  }

  private drainLines(): void {
    let nl: number;
    // Frame strictly on LF (0x0a) so U+2028/U+2029 survive untouched.
    while ((nl = this.rxBuf.indexOf(0x0a)) !== -1) {
      const lineBytes = this.rxBuf.subarray(0, nl);
      this.rxBuf = this.rxBuf.subarray(nl + 1);
      if (lineBytes.length === 0) continue;
      const line = lineBytes.toString("utf8");
      if (line.length === 0) continue;
      this.dispatchLine(line);
    }
  }

  private dispatchLine(line: string): void {
    let msg: WireMessage;
    try {
      msg = JSON.parse(line) as WireMessage;
    } catch {
      return;
    }

    if (typeof msg.method === "string") {
      const params = (msg.params && typeof msg.params === "object" ? msg.params : {}) as Record<string, unknown>;
      if (msg.id !== undefined && msg.id !== null) {
        void this.handleIncomingRequest(msg.id, msg.method, params);
      } else if (this.notificationHandler) {
        void Promise.resolve(this.notificationHandler(msg.method, params)).catch(() => {});
      }
      return;
    }

    const rawId = msg.id ?? msg.request_id;
    if (rawId === undefined || rawId === null) return;
    const key = String(rawId);
    const entry = this.pending.get(key);
    if (!entry) return;
    this.pending.delete(key);

    if (msg.error !== undefined && msg.error !== null) {
      entry.reject(CoreError.fromWire(msg.error));
    } else {
      entry.resolve(msg.result);
    }
  }

  private async handleIncomingRequest(id: string | number, method: string, params: Record<string, unknown>): Promise<void> {
    if (!this.requestHandler) {
      // Requests such as turn.run can arrive immediately after bus.hello resolves,
      // before AgentRuntime finishes constructing and registers onRequest().
      this.pendingIncoming.push({ id, method, params });
      return;
    }
    try {
      const result = await this.requestHandler(method, params);
      this.writeResponse(id, result);
    } catch (err) {
      if (err instanceof CoreError) {
        this.writeResponse(id, undefined, {
          code: err.rpcCode ?? -32000,
          message: err.message,
          data: { code: err.code, message: err.message, retryable: err.retryable },
        });
      } else {
        const message = err instanceof Error ? err.message : String(err);
        this.writeResponse(id, undefined, {
          code: -32000,
          message,
          data: { code: "E_INTERNAL", message, retryable: false },
        });
      }
    }
  }

  private writeResponse(id: string | number, result?: unknown, error?: unknown): void {
    if (this.isClosed || this.socket.destroyed) return;
    const payload =
      error !== undefined
        ? { jsonrpc: "2.0", id, error }
        : { jsonrpc: "2.0", id, result: result ?? null };
    this.socket.write(JSON.stringify(payload) + "\n", "utf8");
  }
}

/**
 * Opens a NEW connection to the core endpoint, sends `bus.connect {}`, validates `{ok: true}`,
 * and hands the raw relayed socket (with any buffered trailing bytes) to a JsonRpcPeer.
 */
export async function connectBus(coreEndpoint: string): Promise<JsonRpcPeer> {
  const socket = net.createConnection({ path: coreEndpoint });
  await new Promise<void>((resolve, reject) => {
    const onError = (err: Error) => {
      socket.removeListener("connect", onConnect);
      reject(err);
    };
    const onConnect = () => {
      socket.removeListener("error", onError);
      resolve();
    };
    socket.once("error", onError);
    socket.once("connect", onConnect);
  });

  const reqLine = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "bus.connect", params: {} }) + "\n";

  const leftover = await new Promise<Buffer>((resolve, reject) => {
    let buf = Buffer.alloc(0);
    const cleanup = () => {
      socket.removeListener("data", onData);
      socket.removeListener("error", onErr);
      socket.removeListener("close", onClose);
    };
    const onErr = (err: Error) => {
      cleanup();
      reject(err);
    };
    const onClose = () => {
      cleanup();
      reject(new Error("core socket closed during bus.connect"));
    };
    const onData = (chunk: Buffer) => {
      buf = buf.length === 0 ? chunk : Buffer.concat([buf, chunk]);
      const nl = buf.indexOf(0x0a);
      if (nl === -1) return;
      cleanup();
      const firstLine = buf.subarray(0, nl).toString("utf8");
      const trailing = buf.subarray(nl + 1);
      try {
        const resp = JSON.parse(firstLine) as { result?: { ok?: boolean }; error?: unknown };
        if (resp.error !== undefined && resp.error !== null) {
          reject(CoreError.fromWire(resp.error));
          return;
        }
        if (!resp.result?.ok) {
          reject(new Error(`bus.connect did not return {ok:true}: ${firstLine}`));
          return;
        }
        resolve(trailing);
      } catch (err) {
        reject(err);
      }
    };
    socket.on("data", onData);
    socket.once("error", onErr);
    socket.once("close", onClose);
    socket.write(reqLine, "utf8");
  });

  return new JsonRpcPeer(socket, { initialBuffer: leftover });
}
