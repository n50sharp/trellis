// Shared v1 error model and typed CoreError for @trellis/aux-sdk.
// Specification references:
// - docs/spec/05-design.md section 5.1 (Shared error enum: schema/v1/errors.json)
// - docs/spec/05-design.md section 5.2 (Error handling rules: unknown codes -> E_UNKNOWN)

import {
  ERROR_CODES,
  ERROR_SPECS,
  ErrorCodes,
} from "./errors.generated.ts";
import type {
  ErrorCode,
  ErrorSpec,
  ProviderErrorClass,
} from "./errors.generated.ts";

export { ERROR_CODES, ERROR_SPECS, ErrorCodes };
export type { ErrorCode, ErrorSpec, ProviderErrorClass };

const VALID_CODES_SET: ReadonlySet<string> = new Set<string>(ERROR_CODES);

const VALID_PROVIDER_CLASSES: ReadonlySet<string> = new Set<string>([
  "retry",
  "compress",
  "rotate_credential",
  "fallback",
  "abort",
]);

export function isValidErrorCode(code: unknown): code is ErrorCode {
  return typeof code === "string" && VALID_CODES_SET.has(code);
}

export interface CoreErrorDetail {
  readonly path: string;
  readonly reason: string;
}

export interface CoreErrorInit {
  code: string;
  message?: string;
  retryable?: boolean;
  details?: ReadonlyArray<CoreErrorDetail>;
  policy_ids?: ReadonlyArray<string>;
  policyIds?: ReadonlyArray<string>;
  request_id?: string;
  requestId?: string;
  existing_id?: string;
  existingId?: string;
  queued?: boolean;
  retry_after_s?: number;
  retryAfterS?: number;
  class?: ProviderErrorClass;
  providerClass?: ProviderErrorClass;
  rpcCode?: number;
  rawCode?: string;
  data?: unknown;
  cause?: unknown;
}

/**
 * Typed error thrown by CoreClient for all core.v1 RPC and transport failures.
 * Code is guaranteed to be a member of the ErrorCode union generated from schema/v1/errors.json.
 */
export class CoreError extends Error {
  readonly code: ErrorCode;
  readonly retryable: boolean;
  readonly details?: ReadonlyArray<CoreErrorDetail>;
  readonly policy_ids?: ReadonlyArray<string>;
  readonly policyIds?: ReadonlyArray<string>;
  readonly request_id?: string;
  readonly requestId?: string;
  readonly existing_id?: string;
  readonly existingId?: string;
  readonly queued?: boolean;
  readonly retry_after_s?: number;
  readonly retryAfterS?: number;
  readonly class?: ProviderErrorClass;
  readonly providerClass?: ProviderErrorClass;
  readonly rpcCode?: number;
  readonly rawCode?: string;
  readonly data?: unknown;

  constructor(init: CoreErrorInit) {
    const resolvedCode: ErrorCode = isValidErrorCode(init.code) ? init.code : "E_UNKNOWN";
    const known = resolvedCode === init.code;
    const spec = ERROR_SPECS[resolvedCode];
    const resolvedMessage =
      init.message !== undefined && init.message.length > 0 ? init.message : spec.meaning;

    super(resolvedMessage, init.cause !== undefined ? { cause: init.cause } : undefined);
    this.name = "CoreError";
    this.code = resolvedCode;
    this.retryable = typeof init.retryable === "boolean" ? init.retryable : spec.retryable;

    if (!known && init.code) {
      this.rawCode = init.rawCode ?? init.code;
    } else if (init.rawCode !== undefined) {
      this.rawCode = init.rawCode;
    }

    if (init.details !== undefined) {
      this.details = init.details;
    }

    const policyIds = init.policy_ids ?? init.policyIds;
    if (policyIds !== undefined) {
      this.policy_ids = policyIds;
      this.policyIds = policyIds;
    }

    const requestId = init.request_id ?? init.requestId;
    if (requestId !== undefined) {
      this.request_id = requestId;
      this.requestId = requestId;
    }

    const existingId = init.existing_id ?? init.existingId;
    if (existingId !== undefined) {
      this.existing_id = existingId;
      this.existingId = existingId;
    }

    if (typeof init.queued === "boolean") {
      this.queued = init.queued;
    }

    const retryAfterS = init.retry_after_s ?? init.retryAfterS;
    if (typeof retryAfterS === "number") {
      this.retry_after_s = retryAfterS;
      this.retryAfterS = retryAfterS;
    }

    const providerClass = init.class ?? init.providerClass;
    if (providerClass !== undefined) {
      this.class = providerClass;
      this.providerClass = providerClass;
    }

    if (typeof init.rpcCode === "number") {
      this.rpcCode = init.rpcCode;
    }

    if (init.data !== undefined) {
      this.data = init.data;
    }
  }

  static fromTimeout(requestId: string, cause?: unknown): CoreError {
    const causeMsg =
      cause instanceof Error && cause.message ? cause.message : ERROR_SPECS.E_TIMEOUT.meaning;
    return new CoreError({
      code: "E_TIMEOUT",
      message: causeMsg,
      retryable: true,
      request_id: requestId,
      cause,
    });
  }

  static fromWire(wireError: unknown, fallbackRequestId?: string): CoreError {
    if (!wireError || typeof wireError !== "object") {
      return new CoreError({
        code: "E_UNKNOWN",
        message: typeof wireError === "string" ? wireError : ERROR_SPECS.E_UNKNOWN.meaning,
        request_id: fallbackRequestId,
        data: wireError,
      });
    }

    const errObj = wireError as Record<string, unknown>;
    const dataObj =
      errObj.data !== null && typeof errObj.data === "object" && !Array.isArray(errObj.data)
        ? (errObj.data as Record<string, unknown>)
        : undefined;

    let rawCode: string | undefined;
    if (typeof dataObj?.code === "string") {
      rawCode = dataObj.code;
    } else if (typeof errObj.code === "string") {
      rawCode = errObj.code;
    } else if (typeof errObj.data === "string") {
      rawCode = errObj.data;
    } else if (typeof errObj.message === "string") {
      const prefixMatch = /^(E_[A-Z0-9_]+)(?::\s*(.*))?$/.exec(errObj.message);
      if (prefixMatch) {
        rawCode = prefixMatch[1];
      }
    }

    const codeStr = rawCode ?? "E_UNKNOWN";
    const rpcCode = typeof errObj.code === "number" ? errObj.code : undefined;

    const rawMessage =
      typeof dataObj?.message === "string" && dataObj.message.length > 0
        ? dataObj.message
        : typeof errObj.message === "string" && errObj.message.length > 0
          ? errObj.message
          : undefined;

    const retryable =
      typeof dataObj?.retryable === "boolean"
        ? dataObj.retryable
        : typeof errObj.retryable === "boolean"
          ? errObj.retryable
          : undefined;

    const rawDetails = dataObj?.details ?? errObj.details;
    const details = Array.isArray(rawDetails)
      ? rawDetails
          .filter(
            (d): d is { path: string; reason: string } =>
              Boolean(d) &&
              typeof d === "object" &&
              typeof (d as { path?: unknown }).path === "string" &&
              typeof (d as { reason?: unknown }).reason === "string",
          )
          .map((d) => ({ path: d.path, reason: d.reason }))
      : undefined;

    const rawPolicyIds = dataObj?.policy_ids ?? errObj.policy_ids;
    const policyIds = Array.isArray(rawPolicyIds)
      ? rawPolicyIds.filter((id): id is string => typeof id === "string")
      : undefined;

    const requestId =
      typeof dataObj?.request_id === "string"
        ? dataObj.request_id
        : typeof errObj.request_id === "string"
          ? errObj.request_id
          : fallbackRequestId;

    const existingId =
      typeof dataObj?.existing_id === "string"
        ? dataObj.existing_id
        : typeof errObj.existing_id === "string"
          ? errObj.existing_id
          : undefined;

    const queued =
      typeof dataObj?.queued === "boolean"
        ? dataObj.queued
        : typeof errObj.queued === "boolean"
          ? errObj.queued
          : undefined;

    const retryAfterS =
      typeof dataObj?.retry_after_s === "number"
        ? dataObj.retry_after_s
        : typeof errObj.retry_after_s === "number"
          ? errObj.retry_after_s
          : undefined;

    const rawClass = dataObj?.class ?? errObj.class;
    const providerClass =
      typeof rawClass === "string" && VALID_PROVIDER_CLASSES.has(rawClass)
        ? (rawClass as ProviderErrorClass)
        : undefined;

    return new CoreError({
      code: codeStr,
      rawCode: !isValidErrorCode(codeStr) ? rawCode : undefined,
      message: rawMessage,
      retryable,
      details,
      policy_ids: policyIds,
      request_id: requestId,
      existing_id: existingId,
      queued,
      retry_after_s: retryAfterS,
      class: providerClass,
      rpcCode,
      data: errObj.data,
    });
  }
}
