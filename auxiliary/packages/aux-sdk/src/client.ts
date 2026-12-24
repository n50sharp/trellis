// core.v1 JSON-RPC 2.0 line client over node:net (Unix socket or Windows named pipe).
// Specification references:
// - docs/spec/05-design.md section 2.1 (Transport and identity: Unix socket or \\.\pipe\..., LF-only framing, U+2028 survives)
// - docs/spec/05-design.md section 2.2 (Methods: core.hello, health.ping, ledger.append, ledger.read, ledger.head, ledger.verify, policy.decide, policy.status)
// - docs/spec/05-design.md section 5.1 & 5.2 (Shared error enum, retry once on connection reset with the same request_id)
// - docs/spec/05-design.md section 6.1 (CoreClient in @trellis/aux-sdk)

import net from "node:net";

import { CoreError } from "./errors.ts";
import type {
  HealthPingParams,
  HealthPingResult,
  HelloParams,
  HelloResult,
  LedgerAppendEventInput,
  LedgerAppendParams,
  LedgerAppendReceipt,
  LedgerEvent,
  LedgerHeadParams,
  LedgerHeadResult,
  LedgerReadParams,
  LedgerReadResult,
  LedgerVerifyParams,
  LedgerVerifyResult,
  PolicyDecideParams,
  PolicyDecideResult,
  PolicyStatusParams,
  PolicyStatusResult,
} from "./types.ts";
import { UuidV7Generator } from "./uuidv7.ts";

export const DEFAULT_CLIENT_VERSION = "0.0.0";

const WINDOWS_NAMED_PIPE_REGEX = /^\\\\[.?]\\pipe\\[^\\]+/;

export function isWindowsNamedPipePath(endpoint: string): boolean {
  return WINDOWS_NAMED_PIPE_REGEX.test(endpoint);
}

export interface CoreClientOptions {
  /** Unix socket path (/run/trellis/core/<principal>.sock) or Windows named pipe (\\.\pipe\trellis-core-<principal>). */
  endpoint?: string;
  /** Alias for endpoint. */
  socketPath?: string;
  /** Alias for endpoint. */
  path?: string;
  /** Default client_version sent in core.hello when not explicitly provided. */
  clientVersion?: string;
  /** Optional default per-call timeout in milliseconds. */
  defaultTimeoutMs?: number;
  /** Optional custom UUIDv7 generator function. */
  uuidGenerator?: () => string;
}

export interface CallOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
  requestId?: string;
}

export type CallOptionsOrSignal = CallOptions | AbortSignal;

interface JsonRpcWireResponse {
  jsonrpc?: string;
  id?: string | number | null;
  request_id?: string;
  result?: unknown;
  error?: unknown;
}

export interface CoreClientMethodStats {
  calls: number;
  rxBytes: number;
}

interface PendingCall {
  readonly requestId: string;
  readonly method: string;
  resolve: (value: unknown) => void;
  reject: (err: unknown) => void;
  cleanup: () => void;
}

class ConnectionResetError extends Error {
  constructor(message: string, cause?: unknown) {
    super(message, cause !== undefined ? { cause } : undefined);
    this.name = "ConnectionResetError";
  }
}

class LineSocketConnection {
  readonly socket: net.Socket;
  readonly pending = new Map<string, PendingCall>();
  private rxBuffer: Buffer = Buffer.alloc(0);
  private closed = false;
  private readonly onDisconnect: (conn: LineSocketConnection) => void;
  private readonly onRxBytes?: (method: string, bytes: number) => void;

  constructor(
    socket: net.Socket,
    onDisconnect: (conn: LineSocketConnection) => void,
    onRxBytes?: (method: string, bytes: number) => void,
  ) {
    this.socket = socket;
    this.onDisconnect = onDisconnect;
    this.onRxBytes = onRxBytes;

    socket.on("data", (chunk: Buffer) => {
      this.handleData(chunk);
    });

    socket.on("error", (err: Error) => {
      this.failAllPending(new ConnectionResetError(`core socket error: ${err.message}`, err));
    });

    socket.on("end", () => {
      this.failAllPending(new ConnectionResetError("core socket closed by peer (EOF)"));
    });

    socket.on("close", () => {
      this.failAllPending(new ConnectionResetError("core socket connection closed"));
    });
  }

  get isClosed(): boolean {
    return this.closed || this.socket.destroyed || !this.socket.writable;
  }

  updateRef(): void {
    if (this.socket.destroyed) return;
    if (this.pending.size > 0) {
      this.socket.ref();
    } else {
      this.socket.unref();
    }
  }

  private handleData(chunk: Buffer): void {
    this.rxBuffer = this.rxBuffer.length === 0 ? chunk : Buffer.concat([this.rxBuffer, chunk]);

    let nlIndex: number;
    // Frame strictly on LF (0x0a) only; U+2028 (0xe2 0x80 0xa8) and U+2029 survive intact.
    while ((nlIndex = this.rxBuffer.indexOf(0x0a)) !== -1) {
      const lineBytes = this.rxBuffer.subarray(0, nlIndex);
      this.rxBuffer = this.rxBuffer.subarray(nlIndex + 1);
      if (lineBytes.length === 0) continue;

      const line = lineBytes.toString("utf8");
      if (line.length === 0) continue;
      this.handleLine(line, lineBytes.length);
    }
  }

  private handleLine(line: string, rxBytes: number): void {
    let parsed: JsonRpcWireResponse;
    try {
      parsed = JSON.parse(line) as JsonRpcWireResponse;
    } catch (err) {
      this.failAllPending(
        new CoreError({
          code: "E_INTERNAL",
          message: `Malformed JSON-RPC line from core: ${(err as Error).message}`,
          cause: err,
        }),
      );
      this.destroy();
      return;
    }

    const rawId = parsed.id ?? parsed.request_id;
    if (rawId === undefined || rawId === null) {
      return;
    }
    const id = String(rawId);
    const entry = this.pending.get(id);
    if (!entry) {
      return;
    }

    this.pending.delete(id);
    entry.cleanup();
    this.updateRef();
    this.onRxBytes?.(entry.method, rxBytes);

    if (parsed.error !== undefined && parsed.error !== null) {
      entry.reject(CoreError.fromWire(parsed.error, entry.requestId));
    } else {
      entry.resolve(parsed.result);
    }
  }

  private failAllPending(reason: unknown): void {
    if (this.closed) return;
    this.closed = true;
    this.onDisconnect(this);

    const entries = Array.from(this.pending.values());
    this.pending.clear();
    for (const entry of entries) {
      entry.cleanup();
      entry.reject(reason);
    }
  }

  destroy(): void {
    this.closed = true;
    this.onDisconnect(this);
    if (!this.socket.destroyed) {
      this.socket.destroy();
    }
  }
}

export class CoreClient {
  readonly endpoint: string;
  private readonly clientVersion: string;
  private readonly defaultTimeoutMs?: number;
  private readonly nextUuid: () => string;
  private activeConnection: LineSocketConnection | null = null;
  private connectingPromise: Promise<LineSocketConnection> | null = null;
  private readonly methodStats = new Map<string, CoreClientMethodStats>();

  constructor(endpointOrOptions: string | CoreClientOptions) {
    if (typeof endpointOrOptions === "string") {
      this.endpoint = endpointOrOptions.trim();
      this.clientVersion = DEFAULT_CLIENT_VERSION;
      const gen = new UuidV7Generator();
      this.nextUuid = () => gen.next();
    } else {
      const ep =
        endpointOrOptions.endpoint ?? endpointOrOptions.socketPath ?? endpointOrOptions.path ?? "";
      this.endpoint = ep.trim();
      this.clientVersion = endpointOrOptions.clientVersion ?? DEFAULT_CLIENT_VERSION;
      this.defaultTimeoutMs = endpointOrOptions.defaultTimeoutMs;
      if (endpointOrOptions.uuidGenerator) {
        this.nextUuid = endpointOrOptions.uuidGenerator;
      } else {
        const gen = new UuidV7Generator();
        this.nextUuid = () => gen.next();
      }
    }

    if (!this.endpoint) {
      throw new Error(
        "CoreClient requires a non-empty Unix socket path or Windows named pipe endpoint",
      );
    }
  }

  /**
   * `core.hello`: Handshake with the core.v1 server (design 2.2, E15-S05).
   */
  async hello(params?: HelloParams, options?: CallOptionsOrSignal): Promise<HelloResult> {
    const { cleanParams, signal, timeoutMs, requestId } = this.normalizeCallArgs(params, options);
    const clientVersion =
      (typeof cleanParams.client_version === "string" ? cleanParams.client_version : undefined) ??
      (typeof cleanParams.clientVersion === "string" ? cleanParams.clientVersion : undefined) ??
      this.clientVersion;
    const api = Array.isArray(cleanParams.api) ? cleanParams.api : ["core.v1"];

    return this.invoke<HelloResult>(
      "core.hello",
      {
        ...cleanParams,
        client_version: clientVersion,
        api,
      },
      { signal, timeoutMs, requestId },
    );
  }

  /**
   * `health.ping`: Main-loop liveness heartbeat to the core supervisor (design 2.2, E07-S01).
   */
  async healthPing(
    params: HealthPingParams,
    options?: CallOptionsOrSignal,
  ): Promise<HealthPingResult> {
    const { cleanParams, signal, timeoutMs, requestId } = this.normalizeCallArgs(params, options);
    const res = await this.invoke<HealthPingResult | boolean>("health.ping", cleanParams, {
      signal,
      timeoutMs,
      requestId,
    });
    if (typeof res === "boolean") {
      return { ok: res };
    }
    return res;
  }

  /**
   * `ledger.append`: Appends a batch of events to the hash-chained ledger (design 2.2, E08-S01).
   */
  async ledgerAppend(
    params: LedgerAppendParams | ReadonlyArray<LedgerAppendEventInput>,
    options?: CallOptionsOrSignal,
  ): Promise<LedgerAppendReceipt[]> {
    const normalizedParams: LedgerAppendParams = Array.isArray(params)
      ? { events: params }
      : (params as LedgerAppendParams);
    const { cleanParams, signal, timeoutMs, requestId } = this.normalizeCallArgs(
      normalizedParams,
      options,
    );
    const res = await this.invoke<
      LedgerAppendReceipt[] | { receipts?: LedgerAppendReceipt[]; events?: LedgerAppendReceipt[] }
    >("ledger.append", cleanParams, { signal, timeoutMs, requestId });

    if (Array.isArray(res)) {
      return res;
    }
    if (res && typeof res === "object") {
      if (Array.isArray(res.receipts)) return res.receipts;
      if (Array.isArray(res.events)) return res.events;
    }
    return [];
  }

  /**
   * `ledger.read`: Reads ledger events starting at from_seq with optional filter (design 2.2, E08-S04).
   */
  async ledgerRead(
    params?: LedgerReadParams,
    options?: CallOptionsOrSignal,
  ): Promise<LedgerReadResult> {
    const { cleanParams, signal, timeoutMs, requestId } = this.normalizeCallArgs(params, options);
    const res = await this.invoke<LedgerReadResult | LedgerEvent[]>("ledger.read", cleanParams, {
      signal,
      timeoutMs,
      requestId,
    });
    if (Array.isArray(res)) {
      return { events: res };
    }
    return res;
  }

  /**
   * `ledger.head`: Returns the current highest sequence number and hash of the ledger (design 2.2, E22-S03).
   */
  async ledgerHead(
    params?: LedgerHeadParams | CallOptionsOrSignal,
    options?: CallOptionsOrSignal,
  ): Promise<LedgerHeadResult> {
    const { cleanParams, signal, timeoutMs, requestId } = this.normalizeOptionalArgs(
      params,
      options,
    );
    return this.invoke<LedgerHeadResult>("ledger.head", cleanParams, {
      signal,
      timeoutMs,
      requestId,
    });
  }

  /**
   * `ledger.verify`: Verifies hash-chain integrity from from_seq (design 2.2, E08-S01).
   */
  async ledgerVerify(
    params?: LedgerVerifyParams,
    options?: CallOptionsOrSignal,
  ): Promise<LedgerVerifyResult> {
    const { cleanParams, signal, timeoutMs, requestId } = this.normalizeCallArgs(params, options);
    return this.invoke<LedgerVerifyResult>("ledger.verify", cleanParams, {
      signal,
      timeoutMs,
      requestId,
    });
  }

  /**
   * `policy.decide`: Evaluates a Cedar policy check returning permit, forbid, or ask (design 2.2, E10-S01).
   */
  async policyDecide(
    params: PolicyDecideParams,
    options?: CallOptionsOrSignal,
  ): Promise<PolicyDecideResult> {
    const { cleanParams, signal, timeoutMs, requestId } = this.normalizeCallArgs(params, options);
    return this.invoke<PolicyDecideResult>("policy.decide", cleanParams, {
      signal,
      timeoutMs,
      requestId,
    });
  }

  /**
   * `policy.status`: Returns active policy bundle version, hash, source, and overrides (design 2.2, E10-S03).
   */
  async policyStatus(
    params?: PolicyStatusParams | CallOptionsOrSignal,
    options?: CallOptionsOrSignal,
  ): Promise<PolicyStatusResult> {
    const { cleanParams, signal, timeoutMs, requestId } = this.normalizeOptionalArgs(
      params,
      options,
    );
    return this.invoke<PolicyStatusResult>("policy.status", cleanParams, {
      signal,
      timeoutMs,
      requestId,
    });
  }

  /**
   * Closes the active socket connection if open.
   */
  async close(): Promise<void> {
    const conn = this.activeConnection;
    this.activeConnection = null;
    this.connectingPromise = null;
    if (conn) {
      conn.destroy();
    }
  }

  private normalizeOptionalArgs(
    paramsOrOptions?: unknown,
    options?: CallOptionsOrSignal,
  ): {
    cleanParams: Record<string, unknown>;
    signal?: AbortSignal;
    timeoutMs?: number;
    requestId?: string;
  } {
    if (paramsOrOptions instanceof AbortSignal) {
      return this.normalizeCallArgs(undefined, paramsOrOptions);
    }
    return this.normalizeCallArgs(
      paramsOrOptions as Record<string, unknown> | undefined,
      options,
    );
  }

  private normalizeCallArgs(
    params?: object,
    options?: CallOptionsOrSignal,
  ): {
    cleanParams: Record<string, unknown>;
    signal?: AbortSignal;
    timeoutMs?: number;
    requestId?: string;
  } {
    const cleanParams: Record<string, unknown> = {};
    let signalFromParams: AbortSignal | undefined;
    let timeoutFromParams: number | undefined;
    let requestIdFromParams: string | undefined;

    if (params && typeof params === "object") {
      for (const [key, value] of Object.entries(params as Record<string, unknown>)) {
        if (key === "signal" && value instanceof AbortSignal) {
          signalFromParams = value;
        } else if (key === "timeoutMs" && typeof value === "number") {
          timeoutFromParams = value;
        } else if (key === "requestId" && typeof value === "string") {
          requestIdFromParams = value;
        } else if (key === "clientVersion") {
          // Handled in hello()
          cleanParams[key] = value;
        } else if (value !== undefined) {
          cleanParams[key] = value;
        }
      }
    }

    let optSignal: AbortSignal | undefined;
    let optTimeoutMs: number | undefined;
    let optRequestId: string | undefined;

    if (options instanceof AbortSignal) {
      optSignal = options;
    } else if (options && typeof options === "object") {
      optSignal = options.signal;
      optTimeoutMs = options.timeoutMs;
      optRequestId = options.requestId;
    }

    const requestId =
      optRequestId ??
      requestIdFromParams ??
      (typeof cleanParams.request_id === "string" ? cleanParams.request_id : undefined);

    return {
      cleanParams,
      signal: optSignal ?? signalFromParams,
      timeoutMs: optTimeoutMs ?? timeoutFromParams ?? this.defaultTimeoutMs,
      requestId,
    };
  }

  private composeSignal(signal?: AbortSignal, timeoutMs?: number): AbortSignal | undefined {
    if (timeoutMs !== undefined && timeoutMs > 0) {
      const timeoutSignal = AbortSignal.timeout(timeoutMs);
      return signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
    }
    return signal;
  }

  stats(reset = false): Map<string, CoreClientMethodStats> {
    const snapshot = new Map<string, CoreClientMethodStats>();
    for (const [method, entry] of this.methodStats) {
      snapshot.set(method, { calls: entry.calls, rxBytes: entry.rxBytes });
    }
    if (reset) {
      this.methodStats.clear();
    }
    return snapshot;
  }

  private recordCall(method: string): void {
    const cur = this.methodStats.get(method);
    if (cur) {
      cur.calls += 1;
    } else {
      this.methodStats.set(method, { calls: 1, rxBytes: 0 });
    }
  }

  private recordRxBytes(method: string, bytes: number): void {
    const cur = this.methodStats.get(method);
    if (cur) {
      cur.rxBytes += bytes;
    } else {
      this.methodStats.set(method, { calls: 0, rxBytes: bytes });
    }
  }

  private async invoke<R>(
    method: string,
    params: Record<string, unknown>,
    callOpts: CallOptions,
  ): Promise<R> {
    const requestId = callOpts.requestId ?? this.nextUuid();
    const signal = this.composeSignal(callOpts.signal, callOpts.timeoutMs);
    this.recordCall(method);

    const wireParams: Record<string, unknown> = { ...params, request_id: requestId };
    delete wireParams.clientVersion;

    // Initial attempt (0) + at most 1 retry (1) on connection reset with the exact same request_id.
    for (let attempt = 0; attempt <= 1; attempt++) {
      if (signal?.aborted) {
        throw CoreError.fromTimeout(requestId, signal.reason);
      }
      try {
        return await this.sendSingleAttempt<R>(method, wireParams, requestId, signal);
      } catch (err) {
        if (signal?.aborted) {
          throw CoreError.fromTimeout(requestId, signal.reason);
        }
        if (err instanceof ConnectionResetError) {
          if (attempt === 0) {
            continue;
          }
          throw new CoreError({
            code: "E_UNAVAILABLE",
            message: err.message,
            retryable: true,
            request_id: requestId,
            cause: err.cause ?? err,
          });
        }
        if (err instanceof CoreError) {
          throw err;
        }
        throw new CoreError({
          code: "E_INTERNAL",
          message: err instanceof Error ? err.message : String(err),
          request_id: requestId,
          cause: err,
        });
      }
    }

    throw new CoreError({
      code: "E_UNAVAILABLE",
      request_id: requestId,
    });
  }

  private async getOrConnect(
    signal: AbortSignal | undefined,
    requestId: string,
  ): Promise<LineSocketConnection> {
    if (this.activeConnection && !this.activeConnection.isClosed) {
      return this.activeConnection;
    }

    if (!this.connectingPromise) {
      const connectTask = new Promise<LineSocketConnection>((resolve, reject) => {
        const socket = net.createConnection({ path: this.endpoint });

        const onConnectError = (err: Error): void => {
          socket.removeListener("connect", onConnect);
          reject(new ConnectionResetError(`failed to connect to ${this.endpoint}: ${err.message}`, err));
        };

        const onConnect = (): void => {
          socket.removeListener("error", onConnectError);
          const conn = new LineSocketConnection(
            socket,
            (closedConn) => {
              if (this.activeConnection === closedConn) {
                this.activeConnection = null;
              }
            },
            (method, bytes) => this.recordRxBytes(method, bytes),
          );
          this.activeConnection = conn;
          conn.updateRef();
          resolve(conn);
        };

        socket.once("error", onConnectError);
        socket.once("connect", onConnect);
      });

      // Clear the in-flight connect once it settles so a later call (for example the retry after a
      // connection reset) dials a fresh socket instead of reusing a settled, now-dead connection.
      const tracked: Promise<LineSocketConnection> = connectTask.finally(() => {
        if (this.connectingPromise === tracked) {
          this.connectingPromise = null;
        }
      });
      // Avoid an unhandled rejection on the tracking promise; callers observe the error via await.
      tracked.catch(() => {});
      this.connectingPromise = tracked;
    }

    const connecting = this.connectingPromise;

    if (!signal) {
      return connecting;
    }

    if (signal.aborted) {
      throw CoreError.fromTimeout(requestId, signal.reason);
    }

    return new Promise<LineSocketConnection>((resolve, reject) => {
      const onAbort = (): void => {
        reject(CoreError.fromTimeout(requestId, signal.reason));
      };
      signal.addEventListener("abort", onAbort, { once: true });

      connecting.then(
        (conn) => {
          signal.removeEventListener("abort", onAbort);
          resolve(conn);
        },
        (err) => {
          signal.removeEventListener("abort", onAbort);
          reject(err);
        },
      );
    });
  }

  private async sendSingleAttempt<R>(
    method: string,
    wireParams: Record<string, unknown>,
    requestId: string,
    signal: AbortSignal | undefined,
  ): Promise<R> {
    const conn = await this.getOrConnect(signal, requestId);
    if (conn.isClosed) {
      throw new ConnectionResetError("core socket closed before request could be written");
    }

    const requestEnvelope = {
      jsonrpc: "2.0",
      id: requestId,
      request_id: requestId,
      method,
      params: wireParams,
    };
    const serializedLine = JSON.stringify(requestEnvelope) + "\n";

    return new Promise<R>((resolve, reject) => {
      let settled = false;

      const onAbort = (): void => {
        if (settled) return;
        settled = true;
        conn.pending.delete(requestId);
        conn.updateRef();
        reject(CoreError.fromTimeout(requestId, signal?.reason));
      };

      const cleanup = (): void => {
        if (signal) {
          signal.removeEventListener("abort", onAbort);
        }
      };

      if (signal) {
        if (signal.aborted) {
          reject(CoreError.fromTimeout(requestId, signal.reason));
          return;
        }
        signal.addEventListener("abort", onAbort, { once: true });
      }

      conn.pending.set(requestId, {
        requestId,
        method,
        resolve: (val) => {
          if (settled) return;
          settled = true;
          resolve(val as R);
        },
        reject: (err) => {
          if (settled) return;
          settled = true;
          reject(err);
        },
        cleanup,
      });
      conn.updateRef();

      conn.socket.write(serializedLine, "utf8", (writeErr) => {
        if (writeErr && !settled) {
          settled = true;
          conn.pending.delete(requestId);
          cleanup();
          conn.destroy();
          reject(
            new ConnectionResetError(`failed to write to core socket: ${writeErr.message}`, writeErr),
          );
        }
      });
    });
  }
}

export function createCoreClient(endpointOrOptions: string | CoreClientOptions): CoreClient {
  return new CoreClient(endpointOrOptions);
}

export function stats(client: CoreClient, reset = false): Map<string, CoreClientMethodStats> {
  return client.stats(reset);
}
