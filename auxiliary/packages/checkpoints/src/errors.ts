// Package-local typed errors aligned with schema/v1/errors.json codes.

export type CheckpointErrorCode =
  | "E_FORBIDDEN"
  | "E_NOT_FOUND"
  | "E_BAD_REQUEST"
  | "E_CONFLICT"
  | "E_INTERNAL";

export class CheckpointError extends Error {
  readonly code: CheckpointErrorCode;
  readonly path?: string;

  constructor(
    code: CheckpointErrorCode,
    message: string,
    opts?: { path?: string; cause?: unknown },
  ) {
    super(message, opts?.cause !== undefined ? { cause: opts.cause } : undefined);
    this.name = "CheckpointError";
    this.code = code;
    if (opts?.path !== undefined) {
      this.path = opts.path;
    }
  }
}
