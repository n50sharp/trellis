// Bidirectional LF-framed JSON-RPC 2.0 peer for core.v1 bus relays and aux.v1 local API.
// Specification references:
// - docs/spec/05-design.md section 2.1 (LF-only framing, U+2028/U+2029 preserved)
// - docs/spec/05-design.md section 5.1 (Shared error enum in error.data.code)
// - schema/v1/aux-api.json (JSON-RPC 2.0, one JSON object per line, LF only, both directions)

import type { Duplex } from "node:stream";

import { CoreError, ERROR_SPECS } from "./errors.ts";
import { UuidV7Generator } from "./uuidv7.ts";

export const DEFAULT_MAX_LINE_BYTES = 4 * 1024 * 1024;

export const JsonRpcCodes = {
  PARSE_ERROR: -32700,
  INVALID_REQUEST: -32600,
  METHOD_NOT_FOUND: -32601,
  INVALID_PARAMS: -32602,
  INTERNAL_ERROR: -32603,
  SERVER_ERROR: -32000,
} as const;

export type JsonRpcId = string | number | null;

export interface JsonRpcRequestContext {
  /** Registers a callback to run immediately after the JSON-RPC response line has been written. */
  afterResponse(fn: () => void | Promise<void>): void;
}

export type JsonRpcRequestHandler = (
  params: unknown,
  ctx: JsonRpcRequestContext,
) => unknown | Promise<unknown>;

export type JsonRpcAnyRequestHandler = (
  method: string,
  params: unknown,
  ctx: JsonRpcRequestContext,
) => unknown | Promise<unknown>;

export type JsonRpcNotificationHandler = (params: unknown) => void | Promise<void>;
export type JsonRpcAnyNotificationHandler = (method: string, params: unknown) => void | Promise<void>;

export interface JsonRpcPeerOptions {
  /** Leftover bytes already read from the stream before handing it over to this peer. */
  initialBuffer?: Buffer;
  /** Maximum permitted line length in bytes (excluding LF). Defaults to 4 MiB. */
  maxLineBytes?: number;
  /** Default timeout in ms for outgoing call() requests; 0 disables default timeout. */
  defaultTimeoutMs?: number;
  /** Custom ID generator for outgoing requests. */
  uuidGenerator?: () => string;
}

export interface JsonRpcCallOptions {
  timeoutMs?: number;
  signal?: AbortSignal;
  id?: string;
}

interface PendingCall {
  readonly id: string | number;
  resolve: (value: unknown) => void;
  reject: (err: unknown) => void;
  cleanup: () => void;
}

interface WireMessage {
  jsonrpc?: unknown;
  id?: unknown;
  method?: unknown;
  params?: unknown;
  result?: unknown;
  error?: unknown;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function rpcCodeForError(err: CoreError): number {
  if (typeof err.rpcCode === "number") {
    return err.rpcCode;
  }
  switch (err.code) {
    case "E_BAD_REQUEST":
      return JsonRpcCodes.INVALID_PARAMS;
    case "E_INTERNAL":
      return JsonRpcCodes.INTERNAL_ERROR;
    default:
      return JsonRpcCodes.SERVER_ERROR;
  }
}

function formatWireError(err: unknown): {
  code: number;
  message: string;
  data: Record<string, unknown>;
} {
  if (err instanceof CoreError) {
    const data: Record<string, unknown> = {
      code: err.code,
      message: err.message,
      retryable: err.retryable,
    };
    if (err.details !== undefined) data.details = err.details;
    if (err.policy_ids !== undefined) data.policy_ids = err.policy_ids;
    if (err.request_id !== undefined) data.request_id = err.request_id;
    if (err.existing_id !== undefined) data.existing_id = err.existing_id;
    if (err.queued !== undefined) data.queued = err.queued;
    if (err.retry_after_s !== undefined) data.retry_after_s = err.retry_after_s;
    if (err.class !== undefined) data.class = err.class;
    return {
      code: rpcCodeForError(err),
      message: err.message,
      data,
    };
  }

  const msg = err instanceof Error ? err.message : String(err);
  return {
    code: JsonRpcCodes.INTERNAL_ERROR,
    message: msg || ERROR_SPECS.E_INTERNAL.meaning,
    data: {
      code: "E_INTERNAL",
      message: msg || ERROR_SPECS.E_INTERNAL.meaning,
      retryable: false,
    },
  };
}

/**
 * Bidirectional JSON-RPC 2.0 peer speaking LF-delimited JSON objects over a Node Duplex stream
 * (Unix socket, Windows named pipe, or in-memory Duplex). Never splits on U+2028 or U+2029.
 */
export class JsonRpcPeer {
  readonly stream: Duplex;
  private readonly maxLineBytes: number;
  private readonly defaultTimeoutMs: number;
  private readonly nextId: () => string;
  private readonly pending = new Map<string | number, PendingCall>();
  private readonly handlers = new Map<string, JsonRpcRequestHandler>();
  private readonly notificationHandlers = new Map<string, Set<JsonRpcNotificationHandler>>();
  private readonly closeListeners = new Set<() => void>();
  private fallbackRequestHandler: JsonRpcAnyRequestHandler | null = null;
  private anyNotificationHandler: JsonRpcAnyNotificationHandler | null = null;
  private rxBuffer: Buffer = Buffer.alloc(0);
  private closed = false;

  constructor(stream: Duplex, options?: JsonRpcPeerOptions) {
    this.stream = stream;
    this.maxLineBytes = options?.maxLineBytes ?? DEFAULT_MAX_LINE_BYTES;
    this.defaultTimeoutMs = options?.defaultTimeoutMs ?? 0;
    if (options?.uuidGenerator) {
      this.nextId = options.uuidGenerator;
    } else {
      const gen = new UuidV7Generator();
      this.nextId = () => gen.next();
    }

    stream.on("data", (chunk: Buffer | string) => {
      const buf = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
      this.handleData(buf);
    });

    stream.on("error", () => {
      this.handleDisconnect("JSON-RPC peer stream error");
    });

    stream.on("end", () => {
      this.handleDisconnect("JSON-RPC peer stream ended");
    });

    stream.on("close", () => {
      this.handleDisconnect("JSON-RPC peer stream closed");
    });

    if (options?.initialBuffer && options.initialBuffer.length > 0) {
      const initial = options.initialBuffer;
      queueMicrotask(() => {
        if (!this.closed) {
          this.handleData(initial);
        }
      });
    }
  }

  get isClosed(): boolean {
    return this.closed || this.stream.destroyed;
  }

  handle(method: string, handler: JsonRpcRequestHandler): void {
    this.handlers.set(method, handler);
  }

  onAnyRequest(handler: JsonRpcAnyRequestHandler | null): void {
    this.fallbackRequestHandler = handler;
  }

  onNotification(method: string, handler: JsonRpcNotificationHandler): () => void {
    let set = this.notificationHandlers.get(method);
    if (!set) {
      set = new Set();
      this.notificationHandlers.set(method, set);
    }
    set.add(handler);
    return () => {
      set?.delete(handler);
    };
  }

  onAnyNotification(handler: JsonRpcAnyNotificationHandler | null): void {
    this.anyNotificationHandler = handler;
  }

  onClose(listener: () => void): () => void {
    if (this.closed) {
      queueMicrotask(listener);
      return () => {};
    }
    this.closeListeners.add(listener);
    return () => {
      this.closeListeners.delete(listener);
    };
  }

  notify(method: string, params?: unknown): boolean {
    if (this.isClosed || !this.stream.writable) {
      return false;
    }
    const frame: Record<string, unknown> = {
      jsonrpc: "2.0",
      method,
    };
    if (params !== undefined) {
      frame.params = params;
    }
    return this.writeFrame(frame);
  }

  call<R = unknown>(
    method: string,
    params?: unknown,
    options?: JsonRpcCallOptions,
  ): Promise<R> {
    if (this.isClosed || !this.stream.writable) {
      return Promise.reject(
        new CoreError({
          code: "E_UNAVAILABLE",
          message: "JSON-RPC peer connection is closed",
          retryable: true,
        }),
      );
    }

    const id = options?.id ?? this.nextId();
    const timeoutMs = options?.timeoutMs ?? this.defaultTimeoutMs;
    const signal = this.composeSignal(options?.signal, timeoutMs);

    if (signal?.aborted) {
      return Promise.reject(CoreError.fromTimeout(id, signal.reason));
    }

    const frame: Record<string, unknown> = {
      jsonrpc: "2.0",
      id,
      method,
    };
    if (params !== undefined) {
      frame.params = params;
    }
    const line = JSON.stringify(frame) + "\n";

    return new Promise<R>((resolve, reject) => {
      let settled = false;

      const onAbort = (): void => {
        if (settled) return;
        settled = true;
        this.pending.delete(id);
        reject(CoreError.fromTimeout(id, signal?.reason));
      };

      const cleanup = (): void => {
        if (signal) {
          signal.removeEventListener("abort", onAbort);
        }
      };

      if (signal) {
        signal.addEventListener("abort", onAbort, { once: true });
      }

      this.pending.set(id, {
        id,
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

      this.stream.write(line, "utf8", (writeErr) => {
        if (writeErr && !settled) {
          settled = true;
          this.pending.delete(id);
          cleanup();
          reject(
            new CoreError({
              code: "E_UNAVAILABLE",
              message: `failed to write JSON-RPC request: ${writeErr.message}`,
              retryable: true,
              request_id: id,
              cause: writeErr,
            }),
          );
        }
      });
    });
  }

  close(): void {
    this.handleDisconnect("JSON-RPC peer closed locally");
    if (!this.stream.destroyed) {
      this.stream.destroy();
    }
  }

  private composeSignal(signal?: AbortSignal, timeoutMs?: number): AbortSignal | undefined {
    if (timeoutMs !== undefined && timeoutMs > 0) {
      const timeoutSignal = AbortSignal.timeout(timeoutMs);
      return signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
    }
    return signal;
  }

  private writeFrame(frame: unknown): boolean {
    if (this.isClosed || !this.stream.writable) {
      return false;
    }
    try {
      this.stream.write(JSON.stringify(frame) + "\n", "utf8");
      return true;
    } catch {
      return false;
    }
  }

  private handleData(chunk: Buffer): void {
    if (this.closed) return;
    this.rxBuffer = this.rxBuffer.length === 0 ? chunk : Buffer.concat([this.rxBuffer, chunk]);

    let nlIndex: number;
    // Frame strictly on LF (0x0a) only; U+2028 and U+2029 remain intact.
    while ((nlIndex = this.rxBuffer.indexOf(0x0a)) !== -1) {
      let lineBuf = this.rxBuffer.subarray(0, nlIndex);
      this.rxBuffer = this.rxBuffer.subarray(nlIndex + 1);

      if (lineBuf.length > 0 && lineBuf[lineBuf.length - 1] === 0x0d) {
        lineBuf = lineBuf.subarray(0, lineBuf.length - 1);
      }

      if (lineBuf.length > this.maxLineBytes) {
        this.writeFrame({
          jsonrpc: "2.0",
          id: null,
          error: {
            code: JsonRpcCodes.INVALID_REQUEST,
            message: `request line exceeds maximum length of ${this.maxLineBytes} bytes`,
            data: {
              code: "E_BAD_REQUEST",
              message: `request line exceeds maximum length of ${this.maxLineBytes} bytes`,
              retryable: false,
            },
          },
        });
        continue;
      }

      const line = lineBuf.toString("utf8");
      if (line.trim().length === 0) {
        continue;
      }

      this.handleLine(line);
      if (this.closed) return;
    }
  }

  private handleLine(line: string): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "invalid JSON";
      this.writeFrame({
        jsonrpc: "2.0",
        id: null,
        error: {
          code: JsonRpcCodes.PARSE_ERROR,
          message: `Parse error: ${msg}`,
          data: {
            code: "E_BAD_REQUEST",
            message: `Parse error: ${msg}`,
            retryable: false,
          },
        },
      });
      return;
    }

    if (!isPlainObject(parsed)) {
      this.writeFrame({
        jsonrpc: "2.0",
        id: null,
        error: {
          code: JsonRpcCodes.INVALID_REQUEST,
          message: "Invalid Request: frame must be a JSON object",
          data: {
            code: "E_BAD_REQUEST",
            message: "Invalid Request: frame must be a JSON object",
            retryable: false,
          },
        },
      });
      return;
    }

    const msg = parsed as WireMessage;
    const hasId = "id" in msg && msg.id !== undefined;
    const replyId: JsonRpcId =
      typeof msg.id === "string" || typeof msg.id === "number" || msg.id === null
        ? msg.id
        : null;

    if (msg.jsonrpc !== "2.0") {
      if (hasId || typeof msg.method === "string") {
        this.writeFrame({
          jsonrpc: "2.0",
          id: replyId,
          error: {
            code: JsonRpcCodes.INVALID_REQUEST,
            message: 'Invalid Request: jsonrpc must be "2.0"',
            data: {
              code: "E_BAD_REQUEST",
              message: 'Invalid Request: jsonrpc must be "2.0"',
              retryable: false,
            },
          },
        });
      }
      return;
    }

    if (typeof msg.method === "string") {
      if (msg.method.length === 0) {
        if (hasId) {
          this.writeFrame({
            jsonrpc: "2.0",
            id: replyId,
            error: {
              code: JsonRpcCodes.INVALID_REQUEST,
              message: "Invalid Request: method must not be empty",
              data: {
                code: "E_BAD_REQUEST",
                message: "Invalid Request: method must not be empty",
                retryable: false,
              },
            },
          });
        }
        return;
      }

      if (!hasId) {
        this.dispatchNotification(msg.method, msg.params);
      } else {
        void this.dispatchRequest(replyId, msg.method, msg.params);
      }
      return;
    }

    // Response frame (must have non-null id and result or error).
    if (hasId && (typeof msg.id === "string" || typeof msg.id === "number")) {
      const entry = this.pending.get(msg.id);
      if (!entry) {
        return;
      }
      this.pending.delete(msg.id);
      entry.cleanup();

      if (msg.error !== undefined && msg.error !== null) {
        entry.reject(CoreError.fromWire(msg.error, String(msg.id)));
      } else {
        entry.resolve(msg.result);
      }
      return;
    }

    this.writeFrame({
      jsonrpc: "2.0",
      id: replyId,
      error: {
        code: JsonRpcCodes.INVALID_REQUEST,
        message: "Invalid Request: missing method or response id",
        data: {
          code: "E_BAD_REQUEST",
          message: "Invalid Request: missing method or response id",
          retryable: false,
        },
      },
    });
  }

  private dispatchNotification(method: string, params: unknown): void {
    const specific = this.notificationHandlers.get(method);
    const anyHandler = this.anyNotificationHandler;
    if ((!specific || specific.size === 0) && !anyHandler) {
      return;
    }
    const specificList = specific ? Array.from(specific) : [];
    // Run on a microtask so notifications arriving in the same chunk after a response
    // execute after the awaited call() promise resolves, preserving wire order.
    queueMicrotask(() => {
      for (const fn of specificList) {
        try {
          void Promise.resolve(fn(params)).catch(() => {});
        } catch {
          // Notification handlers do not send responses.
        }
      }
      if (anyHandler) {
        try {
          void Promise.resolve(anyHandler(method, params)).catch(() => {});
        } catch {
          // Ignore synchronous errors from notification observers.
        }
      }
    });
  }

  private async dispatchRequest(id: JsonRpcId, method: string, params: unknown): Promise<void> {
    const postCallbacks: Array<() => void | Promise<void>> = [];
    const ctx: JsonRpcRequestContext = {
      afterResponse(fn) {
        postCallbacks.push(fn);
      },
    };

    const handler = this.handlers.get(method);
    try {
      let result: unknown;
      if (handler) {
        result = await handler(params, ctx);
      } else if (this.fallbackRequestHandler) {
        result = await this.fallbackRequestHandler(method, params, ctx);
      } else {
        this.writeFrame({
          jsonrpc: "2.0",
          id,
          error: {
            code: JsonRpcCodes.METHOD_NOT_FOUND,
            message: `method "${method}" not found`,
            data: {
              code: "E_NOT_FOUND",
              message: `method "${method}" not found`,
              retryable: false,
            },
          },
        });
        return;
      }

      this.writeFrame({
        jsonrpc: "2.0",
        id,
        result: result === undefined ? null : result,
      });

      for (const cb of postCallbacks) {
        await cb();
      }
    } catch (err: unknown) {
      this.writeFrame({
        jsonrpc: "2.0",
        id,
        error: formatWireError(err),
      });
    }
  }

  private handleDisconnect(reason: string): void {
    if (this.closed) return;
    this.closed = true;

    const entries = Array.from(this.pending.values());
    this.pending.clear();
    for (const entry of entries) {
      entry.cleanup();
      entry.reject(
        new CoreError({
          code: "E_UNAVAILABLE",
          message: reason,
          retryable: true,
          request_id: String(entry.id),
        }),
      );
    }

    for (const listener of Array.from(this.closeListeners)) {
      try {
        listener();
      } catch {
        // Ignore listener errors during disconnect cleanup.
      }
    }
    this.closeListeners.clear();
  }
}

export function createJsonRpcPeer(stream: Duplex, options?: JsonRpcPeerOptions): JsonRpcPeer {
  return new JsonRpcPeer(stream, options);
}
