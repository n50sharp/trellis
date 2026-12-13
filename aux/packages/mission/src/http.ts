// Shared HTTP request/response helpers for @trellis/mission route handlers.
// Specification references:
// - docs/spec/05-design.md section 5.1 (Shared error enum: schema/v1/errors.json)
// - docs/spec/05-design.md section 5.2 (Error handling rules: code -> status mapping)

import type http from "node:http";

export const ERROR_STATUS: Readonly<Record<string, number>> = {
  E_BAD_REQUEST: 400,
  E_UNAUTHENTICATED: 401,
  E_FORBIDDEN: 403,
  E_POLICY_FORBID: 403,
  E_NEEDS_APPRENTICE: 403,
  E_DENIED: 403,
  E_NOT_FOUND: 404,
  E_CONFLICT: 409,
  E_UNAVAILABLE: 503,
  E_TIMEOUT: 504,
};

export const JSON_HEADERS: Readonly<Record<string, string>> = {
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store",
};

export const NOSNIFF_HEADERS: Readonly<Record<string, string>> = {
  "X-Content-Type-Options": "nosniff",
};

export type HttpError = Error & { code: string; status?: number };

/** Create an Error carrying an error code and optional HTTP status override. */
export function fail(code: string, message: string, status?: number): HttpError {
  return Object.assign(new Error(message), {
    code,
    ...(status !== undefined ? { status } : {}),
  });
}

export interface ReadJsonOptions {
  /** Maximum body size in bytes; omit for no limit. */
  maxBytes?: number;
  /** How to handle invalid or non-object JSON: "throw" (default), "empty" ({}), or "null" (null). */
  badJson?: "throw" | "empty" | "null";
  /** Whether an empty body returns {} (default true) or throws E_BAD_REQUEST (false). */
  allowEmpty?: boolean;
  /** HTTP status attached to the over-cap error (default 400). */
  tooLargeStatus?: number;
}

export function readJsonObject(
  req: http.IncomingMessage,
  opts: ReadJsonOptions & { badJson: "null" },
): Promise<Record<string, unknown> | null>;
export function readJsonObject(
  req: http.IncomingMessage,
  opts?: ReadJsonOptions,
): Promise<Record<string, unknown>>;
/** Read an HTTP request body and parse it as a JSON object. */
export async function readJsonObject(
  req: http.IncomingMessage,
  opts: ReadJsonOptions = {},
): Promise<Record<string, unknown> | null> {
  const maxBytes = opts.maxBytes ?? Infinity;
  const badJson = opts.badJson ?? "throw";
  const allowEmpty = opts.allowEmpty ?? true;
  const chunks: Buffer[] = [];
  let total = 0;

  for await (const chunk of req as AsyncIterable<Buffer | string>) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) {
      if (badJson === "null") return null;
      throw fail("E_BAD_REQUEST", "request body too large", opts.tooLargeStatus ?? 400);
    }
    chunks.push(buf);
  }

  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (!raw) {
    if (allowEmpty) return {};
    throw fail("E_BAD_REQUEST", "empty JSON body", 400);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    if (badJson === "empty") return {};
    if (badJson === "null") return null;
    throw fail("E_BAD_REQUEST", "invalid JSON body", 400);
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    if (badJson === "empty") return {};
    if (badJson === "null") return null;
    throw fail("E_BAD_REQUEST", "JSON body must be an object", 400);
  }

  return parsed as Record<string, unknown>;
}

/** Write a JSON HTTP response with standard Content-Type and Cache-Control headers. */
export function sendJson(
  res: http.ServerResponse,
  status: number,
  body: unknown,
  headers?: Record<string, string>,
): void {
  res.writeHead(status, headers ? { ...JSON_HEADERS, ...headers } : JSON_HEADERS);
  res.end(JSON.stringify(body));
}

export interface SendErrorOptions {
  status?: number;
  statusMap?: Record<string, number>;
  headers?: Record<string, string>;
  retryable?: boolean | "auto";
  message?: string;
}

/** Map a thrown error or HttpError to its HTTP status and send a JSON error envelope. */
export function sendError(
  res: http.ServerResponse,
  err: unknown,
  opts: SendErrorOptions = {},
): void {
  const o = err && typeof err === "object" ? (err as Record<string, unknown>) : null;
  const code = o && typeof o.code === "string" && o.code ? o.code : "E_INTERNAL";
  const status =
    opts.status ??
    (o && typeof o.status === "number" ? o.status : undefined) ??
    opts.statusMap?.[code] ??
    ERROR_STATUS[code] ??
    500;
  const message =
    opts.message ??
    (err instanceof Error ? err.message : o && typeof o.message === "string" ? o.message : code);
  const retryable =
    opts.retryable === "auto"
      ? o && typeof o.retryable === "boolean"
        ? o.retryable
        : status >= 500
      : typeof opts.retryable === "boolean"
        ? opts.retryable
        : o && typeof o.retryable === "boolean"
          ? o.retryable
          : undefined;
  const paneId = o && typeof o.pane_id === "string" && o.pane_id ? o.pane_id : undefined;

  sendJson(
    res,
    status,
    {
      error: {
        code,
        message,
        ...(retryable !== undefined ? { retryable } : {}),
        ...(paneId !== undefined ? { pane_id: paneId } : {}),
      },
    },
    opts.headers,
  );
}
