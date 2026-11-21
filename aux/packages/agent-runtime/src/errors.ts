// Provider & core error classifier for @trellis/agent-runtime (E20-S01).
// Spec: docs/spec/05-design.md section 5.1 (E_PROVIDER class), schema/v1/errors.json, docs/spikes/X1-pi-socket.md section 4.
// T046 (spec 005 plan decisions 6 and 7; E20-S02, E20-S05): E_CAP_REACHED from the core budget gate is a budget stop
// (never retried), E_RATE_LIMITED or a 401/403 carrying the core's cooldown hint is a credential rotation (the core
// picks the next pooled credential, the runtime never sees a key), and an overloaded provider is marked for fallback.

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
      /** HTTP status of the failed call, when known. */
      status?: number;
      /** rotate_credential: the core answered with a credential cooldown hint, so one immediate retry rotates. */
      cooldown?: boolean;
      /** retry: the provider is overloaded; the runtime moves down the chain instead of waiting. */
      overloaded?: boolean;
    }
  | {
      kind: "budget_stop";
      code: "E_CAP_REACHED";
      period: string;
      budget?: Record<string, unknown>;
      message: string;
      hint: string;
    };

/** A core error body (`{"error": {code, message, details}}`) found in a provider error message. */
export interface CoreErrorBody {
  code: string;
  message: string;
  details?: Record<string, unknown>;
}

/** The user-facing line for a budget stop (spec 005 scenario 6). */
export function budgetStopLine(period: string): string {
  return `Budget reached for ${period}; ask the owner to raise the limit (trellis budget set)`;
}

/** Parses the first JSON object of a provider error message as a core error body. */
export function parseCoreErrorBody(errorMessage: string): CoreErrorBody | undefined {
  const idx = errorMessage.indexOf("{");
  if (idx < 0) return undefined;
  try {
    const parsed = JSON.parse(errorMessage.slice(idx)) as Record<string, unknown>;
    const e = (parsed.error && typeof parsed.error === "object" ? parsed.error : parsed) as Record<string, unknown>;
    if (typeof e.code !== "string" || !/^E_[A-Z_]+$/.test(e.code)) return undefined;
    const details = e.details && typeof e.details === "object" && !Array.isArray(e.details) ? (e.details as Record<string, unknown>) : undefined;
    return { code: e.code, message: typeof e.message === "string" ? e.message : errorMessage, ...(details ? { details } : {}) };
  } catch {
    return undefined;
  }
}

function budgetOf(details: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
  const b = details?.budget;
  return b && typeof b === "object" && !Array.isArray(b) ? (b as Record<string, unknown>) : undefined;
}

function periodOf(budget: Record<string, unknown> | undefined, message: string): string {
  if (typeof budget?.period === "string" && budget.period) return budget.period;
  const m = /\b(day|month)\b/i.exec(message);
  return m ? m[1]!.toLowerCase() : "day";
}

/** A budget warning carried in the core's answer details (`budget_state: "warning"`), if any. */
export function budgetWarningOf(msg: AssistantMessage): { period: string; budget?: Record<string, unknown> } | undefined {
  const body = parseCoreErrorBody(msg.errorMessage ?? "");
  const d = body?.details;
  if (!d) return undefined;
  const budget = budgetOf(d);
  const state = d.budget_state ?? budget?.state;
  if (state !== "warning") return undefined;
  return { period: periodOf(budget, body!.message), ...(budget ? { budget } : {}) };
}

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

  // 1b. Core budget stop (E_CAP_REACHED with details.budget): never retried, never falls back.
  const body = parseCoreErrorBody(rawMsg);
  if (body?.code === "E_CAP_REACHED" || (!body && /\bE_CAP_REACHED\b/.test(rawMsg))) {
    const budget = budgetOf(body?.details);
    const period = periodOf(budget, body?.message ?? rawMsg);
    return {
      kind: "budget_stop",
      code: "E_CAP_REACHED",
      period,
      ...(budget ? { budget } : {}),
      message: body?.message ?? rawMsg,
      hint: budgetStopLine(period),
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

  // 3. Core credential cooldown (E_RATE_LIMITED) or upstream 401 / 403 -> rotate_credential
  const cooldownHint =
    body !== undefined &&
    (body.details?.retry_after_s !== undefined || body.details?.cooldown !== undefined || body.details?.until !== undefined);
  if (body?.code === "E_RATE_LIMITED") {
    return {
      kind: "provider",
      code: "E_PROVIDER",
      class: "rotate_credential",
      cooldown: true,
      status,
      message: rawMsg,
      hint: "credential cooling down; the core rotates to the next pooled credential",
    };
  }
  if (status === 401 || status === 403) {
    return {
      kind: "provider",
      code: "E_PROVIDER",
      class: "rotate_credential",
      ...(cooldownHint ? { cooldown: true } : {}),
      status,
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
      status,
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
      status,
      ...(status === 529 || /overloaded/i.test(rawMsg) ? { overloaded: true } : {}),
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
