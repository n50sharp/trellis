// Provider & core error classifier for @trellis/agent-runtime (E20-S01).
// Spec: docs/spec/05-design.md section 5.1 (E_PROVIDER class), schema/v1/errors.json, docs/spikes/X1-pi-socket.md section 4.
// E_CAP_REACHED from the core budget gate is a budget stop
// (never retried), E_RATE_LIMITED or a 401/403 carrying the core's cooldown hint is a credential rotation (the core
// picks the next pooled credential, the runtime never sees a key), and an overloaded provider is marked for fallback.
// Ported from Hermes Agent v1.0 (MIT License, Copyright (c) Nous Research):
// - agent/error_classifier.py (_CONTEXT_OVERFLOW_ERROR_CODES, _is_byte_size_limit_message, _UPSTREAM_BLOCKED_PATTERNS,
//   403 reset-window rate limit, _NOUS_USAGE_WINDOW_402_CODE)
// - agent/retry_utils.py (reset_delay_from_message)

import os from "node:os";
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
  provider?: string;
  secretName: string;
  /** The catalog model id the call used (the name Claude sees, with any [1m] suffix). */
  modelId?: string;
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

const CONTEXT_OVERFLOW_ERROR_CODES = new Set([
  "context_length_exceeded",
  "context_window_exceeded",
  "max_tokens_exceeded",
]);

const BYTE_SIZE_SUBJECT_RE =
  /(?<!response )\b(?:(?:request ?size|(?:request )?(?:body|payload) size)(?: is)? (?:exceed|too large|too big)|request body(?: is)? too large|(?:request )?payload(?: is)? too large|\b(?:decoded|request) body exceeds \d+ bytes)/;
const BYTE_SIZE_OVERFLOW_RE = /exceed|too large|too big/;
const TOKEN_COUNT_RE = /\btokens?\b/;
const REQUEST_WORDS = new Set(["request", "requestsize", "byte", "bytes"]);

function isByteSizeLimitMessage(errorMsg: string): boolean {
  const msg = errorMsg.toLowerCase();
  if (!BYTE_SIZE_OVERFLOW_RE.test(msg) || TOKEN_COUNT_RE.test(msg)) return false;
  if (BYTE_SIZE_SUBJECT_RE.test(msg)) return true;
  const contentLength = msg.includes("content length") || msg.includes("content-length");
  if (!contentLength) return false;
  return msg.split(/[^a-z0-9_]+/).some((w) => REQUEST_WORDS.has(w));
}

const UPSTREAM_BLOCKED_PATTERNS = [
  "your request was blocked",
  "request blocked",
  "sorry, you have been blocked",
  "enable javascript and cookies to continue",
  "cdn-cgi/challenge-platform",
  "cf-browser-verification",
  "challenge-error-text",
  "__cf_chl",
  "cf-error-details",
  "attention required! | cloudflare",
  "unable to load site",
  "cloudflare ray id",
] as const;

function isCloudflareOrHtmlErrorPage(errorMsg: string): boolean {
  const lower = errorMsg.toLowerCase();
  if (UPSTREAM_BLOCKED_PATTERNS.some((p) => lower.includes(p))) return true;
  return /<!doctype\s+html\b|<html\b[^>]*>/i.test(lower);
}

const QUOTA_RESET_DELAY_RE = /quotaResetDelay[:\s"]+(\d+(?:\.\d+)?)(ms|s)/i;
const RETRY_AFTER_SECONDS_RE = /retry\s+(?:after\s+)?(\d+(?:\.\d+)?)\s*(?:sec|secs|seconds|s\b)/i;
const RESETS_IN_SECONDS_FIELD_RE = /resets_in_seconds\W{1,4}(\d+(?:\.\d+)?)/i;
const RESETS_IN_RE =
  /(?:resets?|try\s+again|retry|available(?:\s+again)?)\s+(?:in|after)\s+(?:(\d+(?:\.\d+)?)\s*(?:d|day|days)(?![a-z])\s*,?\s*)?(?:(\d+(?:\.\d+)?)\s*(?:h|hr|hrs|hour|hours)(?![a-z])\s*,?\s*)?(?:(\d+(?:\.\d+)?)\s*(?:m|min|mins|minute|minutes)(?![a-z])\s*,?\s*)?(?:(\d+(?:\.\d+)?)\s*(?:s|sec|secs|second|seconds)(?![a-z]))?(?:(\d+(?:\.\d+)?)\s*(?:ms|msec|milliseconds)(?![a-z]))?/i;
const RESETS_AT_RE =
  /(?:resets?|try\s+again|retry|available(?:\s+again)?)\s+(?:at|on)\s+(?:(\d{4}-\d{2}-\d{2}[t ]\d{1,2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:z|[+-]\d{2}:?\d{2})?)|(\d{1,2})(?::(\d{2}))?\s*(am|pm|a\.m\.|p\.m\.)?(?:\s*\(?(utc|gmt|z)\)?)?)(?![\d:])/i;

function resetDelayFromMessageMs(message: string): number | undefined {
  if (!message) return undefined;
  const qm = QUOTA_RESET_DELAY_RE.exec(message);
  if (qm) {
    const val = Number(qm[1]);
    if (Number.isFinite(val)) return Math.round(qm[2]!.toLowerCase() === "ms" ? val : val * 1000);
  }
  const rm = RETRY_AFTER_SECONDS_RE.exec(message);
  if (rm) {
    const val = Number(rm[1]);
    if (Number.isFinite(val)) return Math.round(val * 1000);
  }
  const fm = RESETS_IN_SECONDS_FIELD_RE.exec(message);
  if (fm) {
    const val = Number(fm[1]);
    if (Number.isFinite(val)) return Math.round(val * 1000);
  }
  const im = RESETS_IN_RE.exec(message);
  if (im && (im[1] || im[2] || im[3] || im[4] || im[5])) {
    const days = Number(im[1] ?? 0);
    const hours = Number(im[2] ?? 0);
    const mins = Number(im[3] ?? 0);
    const secs = Number(im[4] ?? 0);
    const ms = Number(im[5] ?? 0);
    const totalMs = Math.round(((days * 86400 + hours * 3600 + mins * 60 + secs) * 1000) + ms);
    if (totalMs > 0) return totalMs;
  }
  const am = RESETS_AT_RE.exec(message);
  if (am) {
    if (am[1]) {
      const target = Date.parse(am[1].replace(" ", "T"));
      if (Number.isFinite(target)) return Math.max(0, target - Date.now());
    } else if (am[2] && (am[3] || am[4])) {
      let hour = Number(am[2]);
      const minute = Number(am[3] ?? 0);
      const meridiem = am[4]?.toLowerCase();
      if (meridiem) {
        if (hour < 1 || hour > 12) return undefined;
        hour = (hour % 12) + (meridiem.startsWith("p") ? 12 : 0);
      }
      if (hour <= 23 && minute <= 59) {
        const now = new Date();
        const target = new Date(now);
        if (am[5]) {
          target.setUTCHours(hour, minute, 0, 0);
        } else {
          target.setHours(hour, minute, 0, 0);
        }
        if (target.getTime() <= now.getTime()) target.setDate(target.getDate() + 1);
        return Math.max(0, target.getTime() - now.getTime());
      }
    }
  }
  return undefined;
}

function parseProviderJson(errorMessage: string): Record<string, unknown> | undefined {
  const idx = errorMessage.indexOf("{");
  if (idx < 0) return undefined;
  try {
    const parsed = JSON.parse(errorMessage.slice(idx));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

function extractProviderErrorCode(parsed: Record<string, unknown> | undefined): string | undefined {
  if (!parsed) return undefined;
  const errObj = parsed.error && typeof parsed.error === "object" && !Array.isArray(parsed.error)
    ? (parsed.error as Record<string, unknown>)
    : undefined;
  const raw = errObj?.code ?? parsed.code;
  return typeof raw === "string" && raw ? raw.toLowerCase() : undefined;
}

const NOUS_ROUTE_NAMES = new Set(["nous", "provider.nous", "nous-portal", "nousresearch", "nous_subscription"]);
const NOUS_API_KEY_NAMES = new Set(["nous_api_key", "provider.nous_api_key"]);
const NOUS_PLAN_WINDOW_WORDS = [
  "usage_window",
  "usage window",
  "included usage",
  "plan limit",
  "plan window",
  "daily limit",
  "daily quota",
  "weekly limit",
  "weekly usage limit",
  "monthly limit",
  "tokens per day",
  "session usage limit",
] as const;

function providerHintOf(msg: AssistantMessage, opts: ClassifyOptions): string {
  const msgProv = (msg as { provider?: unknown }).provider;
  if (typeof msgProv === "string" && msgProv) return msgProv.toLowerCase();
  if (opts.provider) return opts.provider.toLowerCase();
  return "";
}

function isNousRoute(msg: AssistantMessage, opts: ClassifyOptions): boolean {
  const secret = opts.secretName.toLowerCase();
  if (NOUS_ROUTE_NAMES.has(secret) || NOUS_API_KEY_NAMES.has(secret)) return true;
  return NOUS_ROUTE_NAMES.has(providerHintOf(msg, opts));
}

function isNousSubscription(msg: AssistantMessage, opts: ClassifyOptions): boolean {
  const secret = opts.secretName.toLowerCase();
  if (NOUS_API_KEY_NAMES.has(secret)) return false;
  if (NOUS_ROUTE_NAMES.has(secret)) return true;
  return NOUS_ROUTE_NAMES.has(providerHintOf(msg, opts));
}

function extractNousResetTime(parsed: Record<string, unknown> | undefined, rawMsg: string): string | undefined {
  const errObj = parsed?.error && typeof parsed.error === "object" && !Array.isArray(parsed.error)
    ? (parsed.error as Record<string, unknown>)
    : undefined;
  const candidates = [errObj?.resets_at, parsed?.resets_at, errObj?.reset_at, parsed?.reset_at];
  for (const c of candidates) {
    if (typeof c === "string" && c.trim()) return c.trim();
    if (typeof c === "number" && Number.isFinite(c) && c > 0) {
      return new Date(c > 1e12 ? c : c * 1000).toISOString();
    }
  }
  const atMatch = /(?:resets?|try\s+again|available(?:\s+again)?)\s+at\s+([^"}\n,]+)/i.exec(rawMsg);
  if (atMatch?.[1]?.trim()) return atMatch[1].trim();
  const ms = resetDelayFromMessageMs(rawMsg);
  if (ms !== undefined && ms > 0) return new Date(Date.now() + ms).toISOString();
  return undefined;
}

/** Egress profile of the owner's own Claude plan: core answers it with Claude Code on the machine, no key, no cost. */
export const CLAUDE_PLAN_PROFILE = "claude";

/**
 * The stops of the owner's Claude plan (K54 card 5, harness docs/v1.3.0/k54-claude-subscription-provider.md section 4).
 * `message` is the sentence the owner reads: the page shows a turn error's message and drops its hint.
 */
function claudePlanStop(rawMsg: string, status: number | undefined, headers?: Headers, modelId?: string): { message: string; hint: string } | undefined {
  const reset = new Date(Number(headers?.get("anthropic-ratelimit-unified-reset")) * 1000);
  if (status === 429 && reset.getTime() > 0) {
    const utc = reset.toUTCString(); // "Wed, 16 Dec 2026 15:00:00 GMT"
    return {
      message: `Your Claude plan's usage limit is used up. It resets on ${utc.slice(0, 11)} at ${utc.slice(17, 22)} UTC; try again after that.`,
      hint: "Wait for the reset, or pick another model yourself.",
    };
  }
  if (status === 401) {
    // v1.3.2 cs1a: the owner signs Kheira in from Welcome (harness docs/v1.3.2/cs0-claude-signin.md Verdict). The machine is
    // this process's host: the agent and the bridge that called Claude run on the same machine (cs0 Evidence 8-10).
    return {
      message: `Claude is not signed in for Kheira on ${os.hostname()}, or the sign-in has expired. Open Welcome on that machine and press Sign in to Claude.`,
      hint: "Welcome > Claude > Sign in to Claude.",
    };
  }
  if (/third-party apps/i.test(rawMsg)) {
    // v1.4.0 cu19b: "Third-party apps now draw from your extra usage, not your plan limits": the plan is healthy (cu18 E4, E5)
    return {
      message:
        "Anthropic counts this request as a third-party app and bills it to extra usage, it is not a plan limit; " +
        "add extra usage credit at claude.ai/settings/usage or pick another model; Kheira stopped and did not switch",
      hint: "Add extra usage credit at claude.ai/settings/usage, or pick another model yourself.",
    };
  }
  if (status === 402 || /extra usage/i.test(rawMsg)) {
    // v1.3.6 k62p: Claude refused the [1m] model of the same account whose plain model answers (verified on Ryzen)
    if (modelId?.endsWith("[1m]")) {
      return {
        message: `Claude says the 1M-context variant (${modelId}) needs extra usage on this plan. Kheira stopped and did not switch to a paid provider.`,
        hint: "Pick the same model without [1m], or check your plan at claude.ai/settings/usage.",
      };
    }
    return {
      message: "Claude says this needs extra usage or a billing change on your plan. Kheira stopped and did not switch to a paid provider.",
      hint: "Check your plan at claude.ai/settings/usage, or pick another model yourself.",
    };
  }
  if (status === 503 && rawMsg.includes("Claude Code is not installed on this machine")) {
    return {
      message: "Claude Code is not installed on this machine. Install it from https://claude.com/claude-code, run claude auth login, then try again.",
      hint: "Install Claude Code on this machine, then run claude auth login.",
    };
  }
  return undefined;
}

const CLAUDE_LOG_RAW_MAX = 500;

/**
 * The agent process's stderr line (not trellis-aux.log; lands in logs/boot.log when trellis-boot runs with --log, see docs/v1.4.0/cu19b/README.md)
 * for a failed call on the owner's Claude plan (v1.3.6 k62p, v1.4.0 cu19b): the raw upstream status and text that
 * the owner sentence hides, cut to 500 characters, with tokens removed. One JSON line like the other aux warnings.
 */
export function claudeUpstreamLog(agent: string, modelId: string, status: number | undefined, rawMsg: string): string {
  const raw = rawMsg
    .replace(/sk-ant-[A-Za-z0-9_-]+/g, "[token]")
    .replace(/\b(bearer|x-api-key:?|authorization:?)\s+[A-Za-z0-9._~+/=-]+/gi, "$1 [token]")
    .slice(0, CLAUDE_LOG_RAW_MAX);
  return JSON.stringify({ level: "warn", msg: "claude upstream answer", agent, model: modelId, status: status ?? null, raw });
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

  const parsed = parseProviderJson(rawMsg);
  const errorCode = extractProviderErrorCode(parsed);
  const status = opts.status ?? parseStatusFromErrorMessage(rawMsg);

  // 2. Context overflow (text, error.code, or byte-cap 400) -> compress
  if (
    isContextOverflow(msg, opts.contextWindow) ||
    (errorCode !== undefined && CONTEXT_OVERFLOW_ERROR_CODES.has(errorCode))
  ) {
    return {
      kind: "provider",
      code: "E_PROVIDER",
      class: "compress",
      message: rawMsg,
      hint: "Context exceeded model window; compaction is required before retrying.",
    };
  }
  if ((status === 400 || status === undefined) && isByteSizeLimitMessage(rawMsg)) {
    return {
      kind: "provider",
      code: "E_PROVIDER",
      class: "compress",
      message: rawMsg,
      hint: "Request size exceeded provider byte limit; compaction is required before retrying.",
    };
  }

  // 2b. Cloudflare / HTML error pages (before 401/403 so WAF blocks never trigger credential rotation) -> retry
  if (isCloudflareOrHtmlErrorPage(rawMsg)) {
    return {
      kind: "provider",
      code: "E_PROVIDER",
      class: "retry",
      status,
      retryAfterMs: parseRetryAfterMs(opts.headers),
      message: rawMsg,
      hint: "Upstream proxy or Cloudflare error page; retrying with backoff.",
    };
  }

  // 2c. Nous 402 plan/usage-window limit (kept apart from prepaid credits) -> abort
  if (
    status === 402 &&
    (errorCode === "usage_window_and_credits_exhausted" ||
      (isNousRoute(msg, opts) && NOUS_PLAN_WINDOW_WORDS.some((w) => rawMsg.toLowerCase().includes(w))))
  ) {
    const resetTime = extractNousResetTime(parsed, rawMsg);
    return {
      kind: "provider",
      code: "E_PROVIDER",
      class: "abort",
      status: 402,
      message: rawMsg,
      hint: resetTime ? `Nous plan limit reached, resets at ${resetTime}` : "Nous plan limit reached",
    };
  }

  // 2d. The owner's Claude plan: window used up, signed out, billing, no Claude Code -> abort, never retried or moved
  const planStop = opts.secretName === CLAUDE_PLAN_PROFILE ? claudePlanStop(rawMsg, status, opts.headers, opts.modelId) : undefined;
  if (planStop) return { kind: "provider", code: "E_PROVIDER", class: "abort", status, ...planStop };

  // 3. Core credential cooldown (E_RATE_LIMITED), 403 reset-window rate limit, Nous 401, or upstream 401/403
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
  if (status === 403) {
    const resetMs = resetDelayFromMessageMs(rawMsg);
    if (resetMs !== undefined && resetMs > 0) {
      return {
        kind: "provider",
        code: "E_PROVIDER",
        class: "retry",
        status: 403,
        retryAfterMs: parseRetryAfterMs(opts.headers) ?? resetMs,
        message: rawMsg,
        hint: "Rate limited by upstream proxy; retrying after reset window.",
      };
    }
  }
  if (status === 401 && isNousSubscription(msg, opts)) {
    return {
      kind: "provider",
      code: "E_PROVIDER",
      class: "abort",
      status: 401,
      message: rawMsg,
      hint: "Nous sign-in expired: sign in again on the overlord Welcome page",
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
