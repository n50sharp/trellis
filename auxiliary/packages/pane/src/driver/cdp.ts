// CDP client over a NUL-delimited JSON duplex byte stream (the core `pane.cdp` relay stream).
// Implements docs/spec/05-design.md section 10, specs/008-app-control-slice/spec.md design decision 1,
// and specs/008-app-control-slice/spike-o8a.md (NUL-delimited JSON framing in both directions).

import type { Duplex, Readable, Writable } from "node:stream";

export type CdpParams = Record<string, unknown>;

export interface CdpCallOptions {
  sessionId?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface CdpWaitOptions {
  sessionId?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  predicate?: (params: CdpParams) => boolean;
}

export interface CdpEvent {
  method: string;
  params: CdpParams;
  sessionId?: string;
}

export type CdpEventHandler = (params: CdpParams, sessionId?: string) => void;
export type CdpAnyEventHandler = (event: CdpEvent) => void;
export type CdpCloseHandler = (reason?: Error) => void;
export type CdpErrorHandler = (error: Error) => void;

export type CdpStream = Duplex | { readable: Readable; writable: Writable };

export type CdpErrorCode = "timeout" | "pane_closed" | "aborted" | "protocol_error";

/** Error raised by CdpClient for timeouts, stream closure, aborts, or CDP protocol errors. */
export class CdpError extends Error {
  readonly code: CdpErrorCode;
  readonly method: string;
  readonly cdpCode?: number;
  readonly data?: unknown;

  constructor(
    code: CdpErrorCode,
    message: string,
    opts: { method?: string; cdpCode?: number; data?: unknown; cause?: unknown } = {},
  ) {
    super(message, opts.cause !== undefined ? { cause: opts.cause } : undefined);
    this.name = "CdpError";
    this.code = code;
    this.method = opts.method ?? "";
    if (opts.cdpCode !== undefined) this.cdpCode = opts.cdpCode;
    if (opts.data !== undefined) this.data = opts.data;
  }
}

export interface CdpSession {
  readonly sessionId: string;
  send<T = CdpParams>(method: string, params?: CdpParams, options?: Omit<CdpCallOptions, "sessionId">): Promise<T>;
  on(method: string, handler: (params: CdpParams) => void): () => void;
  off(method: string, handler: (params: CdpParams) => void): void;
  once(method: string, handler: (params: CdpParams) => void): () => void;
  waitForEvent(method: string, options?: Omit<CdpWaitOptions, "sessionId">): Promise<CdpParams>;
}

export interface CdpClientOptions {
  defaultTimeoutMs?: number;
}

interface PendingCall {
  method: string;
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout> | null;
  cleanupAbort?: () => void;
}

interface IncomingMessage {
  id?: unknown;
  result?: unknown;
  error?: { code?: unknown; message?: unknown; data?: unknown };
  method?: unknown;
  params?: unknown;
  sessionId?: unknown;
}

const DEFAULT_TIMEOUT_MS = 15_000;
const NUL_BYTE = 0x00;

function isDuplex(stream: CdpStream): stream is Duplex {
  return typeof (stream as Duplex).on === "function" && typeof (stream as Duplex).write === "function";
}

/**
 * Chrome DevTools Protocol client over a NUL-delimited JSON duplex byte stream (`pane.cdp`).
 * Supports target sessions (`sessionId`), event subscriptions, and per-call timeouts.
 */
export class CdpClient {
  private readonly readable: Readable;
  private readonly writable: Writable;
  private readonly defaultTimeoutMs: number;
  private nextId = 1;
  private closed = false;
  private closeError: Error | undefined;
  private chunks: Buffer[] = [];
  private totalChunkBytes = 0;

  private readonly pending = new Map<number, PendingCall>();
  private readonly eventListeners = new Map<string, Set<CdpEventHandler>>();
  private readonly anyListeners = new Set<CdpAnyEventHandler>();
  private readonly closeListeners = new Set<CdpCloseHandler>();
  private readonly errorListeners = new Set<CdpErrorHandler>();

  private readonly onDataBound: (chunk: Buffer | string) => void;
  private readonly onEndBound: () => void;
  private readonly onStreamErrorBound: (err: Error) => void;

  constructor(stream: CdpStream, options: CdpClientOptions = {}) {
    if (isDuplex(stream)) {
      this.readable = stream;
      this.writable = stream;
    } else {
      this.readable = stream.readable;
      this.writable = stream.writable;
    }
    this.defaultTimeoutMs = Math.max(1, Math.floor(options.defaultTimeoutMs ?? DEFAULT_TIMEOUT_MS));

    this.onDataBound = (chunk) => this.handleData(chunk);
    this.onEndBound = () => this.handleStreamClose();
    this.onStreamErrorBound = (err) => this.handleStreamClose(err);

    this.readable.on("data", this.onDataBound);
    this.readable.on("end", this.onEndBound);
    this.readable.on("close", this.onEndBound);
    this.readable.on("error", this.onStreamErrorBound);
    if (this.writable !== (this.readable as unknown)) {
      this.writable.on("error", this.onStreamErrorBound);
      this.writable.on("close", this.onEndBound);
    }
  }

  get isClosed(): boolean {
    return this.closed;
  }

  /** Sends a CDP command and resolves with its `result` or rejects with `CdpError`. */
  send<T = CdpParams>(method: string, params?: CdpParams, options: CdpCallOptions = {}): Promise<T> {
    if (this.closed) {
      return Promise.reject(
        new CdpError("pane_closed", "CDP stream is closed.", { method, cause: this.closeError }),
      );
    }
    if (options.signal?.aborted) {
      return Promise.reject(new CdpError("aborted", `CDP call ${method} aborted before send.`, { method }));
    }

    const id = this.nextId++;
    const timeoutMs = Math.max(1, Math.floor(options.timeoutMs ?? this.defaultTimeoutMs));
    const payload: Record<string, unknown> = { id, method };
    if (params !== undefined) payload.params = params;
    if (options.sessionId) payload.sessionId = options.sessionId;

    return new Promise<T>((resolve, reject) => {
      const entry: PendingCall = {
        method,
        resolve: resolve as (value: unknown) => void,
        reject,
        timer: null,
      };

      const cleanup = () => {
        if (entry.timer !== null) {
          clearTimeout(entry.timer);
          entry.timer = null;
        }
        entry.cleanupAbort?.();
        entry.cleanupAbort = undefined;
      };

      entry.timer = setTimeout(() => {
        if (!this.pending.delete(id)) return;
        cleanup();
        reject(new CdpError("timeout", `CDP call ${method} timed out after ${timeoutMs}ms (may still have run).`, { method }));
      }, timeoutMs);

      if (options.signal) {
        const onAbort = () => {
          if (!this.pending.delete(id)) return;
          cleanup();
          reject(new CdpError("aborted", `CDP call ${method} aborted.`, { method }));
        };
        options.signal.addEventListener("abort", onAbort, { once: true });
        entry.cleanupAbort = () => options.signal?.removeEventListener("abort", onAbort);
      }

      this.pending.set(id, entry);

      const frame = `${JSON.stringify(payload)}\0`;
      try {
        this.writable.write(frame, "utf8", (err) => {
          if (err && this.pending.delete(id)) {
            cleanup();
            reject(new CdpError("pane_closed", `CDP write failed for ${method}: ${err.message}`, { method, cause: err }));
          }
        });
      } catch (err) {
        if (this.pending.delete(id)) {
          cleanup();
          const msg = err instanceof Error ? err.message : String(err);
          reject(new CdpError("pane_closed", `CDP write threw for ${method}: ${msg}`, { method, cause: err }));
        }
      }
    });
  }

  /** Returns a session-scoped view sharing this connection. */
  session(sessionId: string): CdpSession {
    if (!sessionId) throw new TypeError("sessionId must be a non-empty string.");
    const wrapperMap = new Map<(params: CdpParams) => void, CdpEventHandler>();

    return {
      sessionId,
      send: <T = CdpParams>(
        method: string,
        params?: CdpParams,
        options: Omit<CdpCallOptions, "sessionId"> = {},
      ) => this.send<T>(method, params, { ...options, sessionId }),
      on: (method: string, handler: (params: CdpParams) => void) => {
        let wrapped = wrapperMap.get(handler);
        if (!wrapped) {
          wrapped = (params, evSessionId) => {
            if (evSessionId === sessionId) handler(params);
          };
          wrapperMap.set(handler, wrapped);
        }
        return this.on(method, wrapped);
      },
      off: (method: string, handler: (params: CdpParams) => void) => {
        const wrapped = wrapperMap.get(handler);
        if (wrapped) this.off(method, wrapped);
      },
      once: (method: string, handler: (params: CdpParams) => void) => {
        const unsub = this.on(method, (params, evSessionId) => {
          if (evSessionId !== sessionId) return;
          unsub();
          handler(params);
        });
        return unsub;
      },
      waitForEvent: (method: string, options: Omit<CdpWaitOptions, "sessionId"> = {}) =>
        this.waitForEvent(method, { ...options, sessionId }),
    };
  }

  on(method: string, handler: CdpEventHandler): () => void {
    let set = this.eventListeners.get(method);
    if (!set) {
      set = new Set();
      this.eventListeners.set(method, set);
    }
    set.add(handler);
    return () => this.off(method, handler);
  }

  off(method: string, handler: CdpEventHandler): void {
    const set = this.eventListeners.get(method);
    if (!set) return;
    set.delete(handler);
    if (set.size === 0) this.eventListeners.delete(method);
  }

  once(method: string, handler: CdpEventHandler): () => void {
    const unsub = this.on(method, (params, sessionId) => {
      unsub();
      handler(params, sessionId);
    });
    return unsub;
  }

  onAny(handler: CdpAnyEventHandler): () => void {
    this.anyListeners.add(handler);
    return () => this.anyListeners.delete(handler);
  }

  onClose(handler: CdpCloseHandler): () => void {
    if (this.closed) {
      handler(this.closeError);
      return () => {};
    }
    this.closeListeners.add(handler);
    return () => this.closeListeners.delete(handler);
  }

  onError(handler: CdpErrorHandler): () => void {
    this.errorListeners.add(handler);
    return () => this.errorListeners.delete(handler);
  }

  /** Waits for the next matching CDP event or rejects on timeout, abort, or stream closure. */
  waitForEvent(method: string, options: CdpWaitOptions = {}): Promise<CdpParams> {
    if (this.closed) {
      return Promise.reject(new CdpError("pane_closed", "CDP stream is closed.", { method, cause: this.closeError }));
    }
    if (options.signal?.aborted) {
      return Promise.reject(new CdpError("aborted", `Wait for ${method} aborted.`, { method }));
    }
    const timeoutMs = Math.max(1, Math.floor(options.timeoutMs ?? this.defaultTimeoutMs));

    return new Promise<CdpParams>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | null = null;
      let unsubEvent: (() => void) | null = null;
      let unsubClose: (() => void) | null = null;

      const cleanup = () => {
        if (timer !== null) {
          clearTimeout(timer);
          timer = null;
        }
        unsubEvent?.();
        unsubClose?.();
        options.signal?.removeEventListener("abort", onAbort);
      };

      const onAbort = () => {
        cleanup();
        reject(new CdpError("aborted", `Wait for ${method} aborted.`, { method }));
      };

      timer = setTimeout(() => {
        cleanup();
        reject(new CdpError("timeout", `Timed out after ${timeoutMs}ms waiting for CDP event ${method}.`, { method }));
      }, timeoutMs);

      options.signal?.addEventListener("abort", onAbort, { once: true });

      unsubClose = this.onClose((err) => {
        cleanup();
        reject(new CdpError("pane_closed", `CDP stream closed while waiting for ${method}.`, { method, cause: err }));
      });

      unsubEvent = this.on(method, (params, sessionId) => {
        if (options.sessionId !== undefined && sessionId !== options.sessionId) return;
        if (options.predicate && !options.predicate(params)) return;
        cleanup();
        resolve(params);
      });
    });
  }

  /** Closes the client, ends the writable stream, and rejects all in-flight calls. */
  close(): void {
    this.handleStreamClose();
    try {
      this.writable.end();
    } catch {
      // Ignore errors when ending an already closed stream.
    }
  }

  private handleData(chunk: Buffer | string): void {
    if (this.closed) return;
    const buf = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
    if (buf.length === 0) return;

    let offset = 0;
    while (offset < buf.length) {
      const nulIdx = buf.indexOf(NUL_BYTE, offset);
      if (nulIdx === -1) {
        const tail = buf.subarray(offset);
        this.chunks.push(tail);
        this.totalChunkBytes += tail.length;
        break;
      }
      const part = buf.subarray(offset, nulIdx);
      let frameBuf: Buffer;
      if (this.chunks.length === 0) {
        frameBuf = part;
      } else {
        this.chunks.push(part);
        frameBuf = Buffer.concat(this.chunks, this.totalChunkBytes + part.length);
        this.chunks = [];
        this.totalChunkBytes = 0;
      }
      if (frameBuf.length > 0) {
        this.dispatchFrame(frameBuf.toString("utf8"));
      }
      offset = nulIdx + 1;
    }
  }

  private dispatchFrame(raw: string): void {
    let msg: IncomingMessage;
    try {
      msg = JSON.parse(raw) as IncomingMessage;
    } catch (err) {
      const parseErr = new Error(`Invalid CDP JSON frame: ${err instanceof Error ? err.message : String(err)}`);
      for (const listener of this.errorListeners) listener(parseErr);
      return;
    }
    if (!msg || typeof msg !== "object") return;

    if (typeof msg.id === "number") {
      const entry = this.pending.get(msg.id);
      if (!entry) return;
      this.pending.delete(msg.id);
      if (entry.timer !== null) {
        clearTimeout(entry.timer);
        entry.timer = null;
      }
      entry.cleanupAbort?.();
      entry.cleanupAbort = undefined;

      if (msg.error) {
        const message = typeof msg.error.message === "string" ? msg.error.message : "CDP protocol error";
        const cdpCode = typeof msg.error.code === "number" ? msg.error.code : undefined;
        entry.reject(
          new CdpError("protocol_error", `${entry.method}: ${message}`, {
            method: entry.method,
            cdpCode,
            data: msg.error.data,
          }),
        );
      } else {
        entry.resolve(msg.result ?? {});
      }
      return;
    }

    if (typeof msg.method === "string") {
      const params =
        msg.params && typeof msg.params === "object" && !Array.isArray(msg.params)
          ? (msg.params as CdpParams)
          : {};
      const sessionId = typeof msg.sessionId === "string" && msg.sessionId ? msg.sessionId : undefined;
      const listeners = this.eventListeners.get(msg.method);
      if (listeners) {
        for (const handler of [...listeners]) handler(params, sessionId);
      }
      for (const handler of [...this.anyListeners]) handler({ method: msg.method, params, sessionId });
    }
  }

  private handleStreamClose(err?: Error): void {
    if (this.closed) return;
    this.closed = true;
    this.closeError = err;
    this.chunks = [];
    this.totalChunkBytes = 0;

    this.readable.off("data", this.onDataBound);
    this.readable.off("end", this.onEndBound);
    this.readable.off("close", this.onEndBound);
    this.readable.off("error", this.onStreamErrorBound);
    if (this.writable !== (this.readable as unknown)) {
      this.writable.off("error", this.onStreamErrorBound);
      this.writable.off("close", this.onEndBound);
    }

    for (const [, entry] of this.pending) {
      if (entry.timer !== null) clearTimeout(entry.timer);
      entry.cleanupAbort?.();
      entry.reject(new CdpError("pane_closed", `CDP stream closed during ${entry.method}.`, { method: entry.method, cause: err }));
    }
    this.pending.clear();

    for (const handler of [...this.closeListeners]) handler(err);
    this.closeListeners.clear();
  }
}
