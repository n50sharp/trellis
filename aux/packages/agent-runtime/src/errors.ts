// Provider & core error classifier for @trellis/agent-runtime (E20-S01).
// Spec: docs/spec/05-design.md section 5.1 (E_PROVIDER class), schema/v1/errors.json, docs/spikes/X1-pi-socket.md section 4.

import { isContextOverflow, isRetryableAssistantError, type AssistantMessage } from "@earendil-works/pi-ai";
import { CoreError, type ErrorCode, type ProviderErrorClass } from "@trellis/aux-sdk";

export const DEFAULT_RETRY_BACKOFFS_MS = [1000, 2000, 4000] as const;
export const MAX_PROVIDER_RETRIES = 3;

const PASSTHROUGH_CORE_CODES = new Set<ErrorCode>(["E_POLICY_FORBID", "E_POLICY_ASK", "E_STOPPED"]);

export type ClassifiedOutcome =
  | {
      kind: "core_passthrough";
      code: "E_POLICY_FORBID" | "E_POLICY_ASK" | "E_STOPPED";
      message: string;
      hint: string;
    }
  | {
      kind: "provider";
      code: "E_PROVIDER";
      class: ProviderErrorClass;
      message: string;
      hint: string;
      retryAfterMs?: number;
      fallbackModelId?: string;
    };

export interface ClassifyOptions {
  contextWindow?: number;
  status?: number;
  headers?: Headers;
  secretName: string;
  fallbackChain: readonly string[];
  triedModels: ReadonlySet<string>;
}

const CORE_HINTS: Record<"E_POLICY_FORBID" | "E_POLICY_ASK" | "E_STOPPED", string> = {
  E_POLICY_FORBID: "Blocked by Cedar policy; review policy rules with the owner.",
  E_POLICY_ASK: "Action requires human approval before continuing.",
  E_STOPPED: "Emergency stop or pause is active; resume agent or clear stop.",
};

function parseStatusFromErrorMessage(errorMessage: string): number | undefined {
  const m = /^(\d{3})(?::|\s|$)/.exec(errorMessage.trim());
  return m ? Number(m[1]) : undefined;
}

function extractCoreErrorFromMessage(
  errorMessage: string,
): { code: "E_POLICY_FORBID" | "E_POLICY_ASK" | "E_STOPPED"; message: string } | undefined {
  const idx = errorMessage.indexOf("{");
  if (idx >= 0) {
    try {
      const parsed = JSON.parse(errorMessage.slice(idx)) as {
        code?: unknown;
        message?: unknown;
        error?: { code?: unknown; message?: unknown };
      };
      const code = parsed.error?.code ?? parsed.code;
      if (typeof code === "string" && PASSTHROUGH_CORE_CODES.has(code as ErrorCode)) {
        const msg =
          typeof parsed.error?.message === "string"
            ? parsed.error.message
            : typeof parsed.message === "string"
              ? parsed.message
              : errorMessage;
        return { code: code as "E_POLICY_FORBID" | "E_POLICY_ASK" | "E_STOPPED", message: msg };
      }
    } catch {
      // fall through to regex match
    }
  }
  for (const code of PASSTHROUGH_CORE_CODES) {
    if (errorMessage.includes(code)) {
      return { code: code as "E_POLICY_FORBID" | "E_POLICY_ASK" | "E_STOPPED", message: errorMessage };
    }
  }
  return undefined;
}

/** Parses `retry-after-ms` or `retry-after` (seconds or HTTP-date) into milliseconds. */
export function parseRetryAfterMs(headers?: Headers): number | undefined {
  if (!headers) return undefined;
  const msRaw = headers.get("retry-after-ms");
  if (msRaw !== null) {
    const ms = Number(msRaw);
    if (Number.isFinite(ms) && ms >= 0) return ms;
  }
  const raw = headers.get("retry-after");
  if (raw === null) return undefined;
  const trimmed = raw.trim();
  const secs = Number(trimmed);
  if (Number.isFinite(secs) && secs >= 0) {
    return Math.round(secs * 1000);
  }
  const dateMs = Date.parse(trimmed);
  if (Number.isFinite(dateMs)) {
    return Math.max(0, dateMs - Date.now());
  }
  return undefined;
}

/** Classifies a failed pi-ai AssistantMessage per E20-S01. */
export function classifyProviderError(msg: AssistantMessage, opts: ClassifyOptions): ClassifiedOutcome {
  const rawMsg = msg.errorMessage || "provider request failed";

  // 1. Core error pass-through (E_POLICY_FORBID / E_POLICY_ASK / E_STOPPED)
  const coreHit = extractCoreErrorFromMessage(rawMsg);
  if (coreHit) {
    return {
      kind: "core_passthrough",
      code: coreHit.code,
      message: coreHit.message,
      hint: CORE_HINTS[coreHit.code],
    };
  }

  // 2. Context overflow -> compress
  if (isContextOverflow(msg, opts.contextWindow)) {
    return {
      kind: "provider",
      code: "E_PROVIDER",
      class: "compress",
      message: rawMsg,
      hint: "Context exceeded model window; compaction is required before retrying.",
    };
  }

  const status = opts.status ?? parseStatusFromErrorMessage(rawMsg);

  // 3. Upstream 401 / 403 -> rotate_credential
  if (status === 401 || status === 403) {
    return {
      kind: "provider",
      code: "E_PROVIDER",
      class: "rotate_credential",
      message: rawMsg,
      hint: `key rejected: run trellisd ctl secret rotate ${opts.secretName}`,
    };
  }

  // 4. Model gone / 404 -> fallback
  if (status === 404 || /\b(?:model_not_found|not_found_error)\b/i.test(rawMsg)) {
    const nextFallback = opts.fallbackChain.find((id) => !opts.triedModels.has(id));
    return {
      kind: "provider",
      code: "E_PROVIDER",
      class: "fallback",
      fallbackModelId: nextFallback,
      message: rawMsg,
      hint: nextFallback
        ? `Model unavailable; falling back to ${nextFallback}.`
        : "Model unavailable and fallback chain exhausted.",
    };
  }

  // 5. Transient 429, 5xx, cut stream -> retry (unless non-retryable billing/quota limit)
  const isHttpTransient = status === 429 || (status !== undefined && status >= 500 && status <= 599);
  if ((isHttpTransient && !/insufficient_quota|quota exceeded|billing/i.test(rawMsg)) || isRetryableAssistantError(msg)) {
    return {
      kind: "provider",
      code: "E_PROVIDER",
      class: "retry",
      retryAfterMs: parseRetryAfterMs(opts.headers),
      message: rawMsg,
      hint: "Transient provider error; retrying with backoff.",
    };
  }

  // 6. Everything else -> abort
  return {
    kind: "provider",
    code: "E_PROVIDER",
    class: "abort",
    message: rawMsg,
    hint: "Provider request failed; inspect raw error details.",
  };
}

/** Converts an exception thrown outside pi-ai stream (e.g. CoreClient error) into a bus error payload. */
export function classifyThrownError(err: unknown): { code: string; class?: ProviderErrorClass; message: string; hint: string } {
  if (err instanceof CoreError) {
    if (PASSTHROUGH_CORE_CODES.has(err.code)) {
      const c = err.code as "E_POLICY_FORBID" | "E_POLICY_ASK" | "E_STOPPED";
      return { code: c, message: err.message, hint: CORE_HINTS[c] };
    }
    return {
      code: err.code,
      ...(err.class ? { class: err.class } : {}),
      message: err.message,
      hint: "Core RPC call failed.",
    };
  }
  const message = err instanceof Error ? err.message : String(err);
  return {
    code: "E_INTERNAL",
    message,
    hint: "Unexpected agent runtime error.",
  };
}
