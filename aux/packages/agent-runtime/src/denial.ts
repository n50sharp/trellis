// Denial circuit breaker (card T078 step 2; specs/007-m2-join-and-trust/spec.md design decision 14, scenario 12;
// story E10-S05). agent-runtime counts consecutive tool results that are a policy denial: E_POLICY_FORBID,
// E_POLICY_ASK, E_HARDLINE, or an escalation ticket that was denied or refused. Any other result resets the count.
// On the Nth in a row (profile `context.denial_breaker`, default 3) the runtime appends
// `guard_notice {kind: denial_breaker}`, gives the model DENIAL_BREAKER_TEXT and ends the turn.

import { POLICY_DENIAL_CODES } from "@trellis/tools";

export const DEFAULT_DENIAL_BREAKER = 3;

/** The one fixed text the model gets when the breaker trips. */
export const DENIAL_BREAKER_TEXT =
  "STOP: your last actions were denied by policy several times in a row. Do not try another way around it. " +
  "End this turn now and ask the owner how to proceed, saying what you were trying to do.";

/** What the owner sees as the turn's last message when the breaker ends it. */
export function denialBreakerMessage(n: number): string {
  return `Stopped: ${n} actions in a row were denied by policy. Tell me how to proceed, or ask the owner to approve what is needed.`;
}

interface ResultLike {
  content?: ReadonlyArray<{ type: string; text?: string }>;
  isError?: boolean;
  details?: unknown;
}

/** The error code a tool result starts with (`E_X message`), if any. */
export function resultCode(r: ResultLike | undefined): string | undefined {
  const first = r?.content?.find((b) => b.type === "text" && typeof b.text === "string")?.text ?? "";
  const m = /^(E_[A-Z_]+)\b/.exec(first);
  return m?.[1];
}

/** True when a tool result counts as a denial for the breaker. */
export function isDenial(toolName: string, r: ResultLike | undefined): boolean {
  if (!r) return false;
  const code = resultCode(r);
  if (code && POLICY_DENIAL_CODES.has(code)) return true;
  const escalation = toolName === "escalate" || toolName === "escalation_status";
  if (!escalation) return false;
  // E_FORBIDDEN on escalate is the broker refusing the request (untrusted-only provenance and the like).
  if (code === "E_FORBIDDEN") return true;
  const ticket = (r.details as { data?: { ticket?: { state?: unknown } } } | undefined)?.data?.ticket;
  return ticket?.state === "denied" || ticket?.state === "refused";
}

/** Counts consecutive denials; `record` returns true exactly once, on the result that trips the breaker. */
export class DenialBreaker {
  private count = 0;
  private tripped = false;
  readonly limit: number;
  constructor(limit: number = DEFAULT_DENIAL_BREAKER) {
    this.limit = limit;
  }

  record(denied: boolean): boolean {
    if (!denied) {
      this.count = 0;
      return false;
    }
    this.count++;
    if (this.tripped || this.count < this.limit) return false;
    this.tripped = true;
    return true;
  }

  get consecutive(): number {
    return this.count;
  }

  get hasTripped(): boolean {
    return this.tripped;
  }
}
