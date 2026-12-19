// The one gate the prototype keeps. An agent's terminal command (policy action
// exec.run) that the core answers `ask` waits for the owner: this raises a core approval-only escalation (op app.act,
// confirm) the Agent Chat shows with Approve / Deny, waits for the decision and returns it. The command runs only on
// approve; deny, timeout or expiry refuse it. Same wire as the pane's approval (pane/src/controller/act.ts approve()).
// sf2 (K64 fix 4): the Windows desktop and a Delete/Buy/Send/Save/Upload on a tab of the owner's own browser (add-on,
// mission/src/browserext/service.ts act) ask here too; the optional target fields name that pane instead of the terminal.

import { createHash } from "node:crypto";

export const OWNER_ASK_WAIT_MS = 120_000;
/**
 * How long the broker keeps an app.act ticket open: the core accepts exactly this ttl_s (broker/service.go appActTTL, 15 min) and
 * refuses any other with "app.act ttl_s is fixed at 15m0s". It is the ticket's life, not the wait the owner sees (waitMs).
 */
export const OWNER_ASK_TICKET_TTL_S = 900;

export type OwnerAskState = "pending" | "approved" | "denied" | "timeout" | "expired";

/** What the chat shows (structurally the pane controller's ApprovalNotice). */
export interface OwnerAskNotice {
  request_id: string;
  state: OwnerAskState;
  pane_id: string;
  step: number;
  kind: string;
  label: string;
  summary: string;
  wait_ms: number;
  deadline: number;
}

export interface OwnerAskDeps {
  /** Core broker calls (escalate, escalation.status, escalation.consume). */
  call<R>(method: string, params: Record<string, unknown>, timeoutMs: number): Promise<R>;
  /** Tells the chat about the request and each state change. */
  notice?(n: OwnerAskNotice): void;
  /** A decision made on this node (a minion page); ends the wait at once. */
  watch?(id: string): { done: Promise<"approve" | "deny">; stop(): void };
  waitMs?: number;
}

export interface OwnerAskRequest {
  command: string;
  agentId: string;
  sessionId?: string;
  workspace: string;
  signal?: AbortSignal;
  /**
   * What the ask is about when it is not a terminal command (sf2: an act on a tab of the owner's own browser). Each one goes in
   * the escalation's args and the chat notice; left out, it stays the terminal's, so a terminal ask is exactly what it was.
   */
  pane_id?: string;
  kind?: string;
  /** The act's irreversible class (pane safety.ts IrreversibleClass); default "none". */
  class?: string;
  origin?: string;
  /** What the chat says, in plain words (default "Run in the terminal: <command>"). */
  summary?: string;
}

export interface OwnerAskAnswer {
  approved: boolean;
  /** For the model when not approved. */
  message?: string;
}

let stepNo = 0;
const clip = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const clean = (s: string): string => s.replace(/[\u0000-\u001f\u007f]+/g, " ").trim();

export async function askOwnerToRun(deps: OwnerAskDeps, req: OwnerAskRequest): Promise<OwnerAskAnswer> {
  const waitMs = deps.waitMs ?? OWNER_ASK_WAIT_MS;
  const step = ++stepNo;
  const label = clip(clean(req.command), 120);
  const paneId = req.pane_id ?? "terminal";
  const said = req.summary === undefined ? `Run in the terminal: ${clean(req.command)}` : clean(req.summary);
  // what the model reads when it is not approved: a terminal command "was not run", a browser act "was not done"
  const thing = req.pane_id === undefined ? "command" : "action";
  const notDone = req.pane_id === undefined ? "was not run" : "was not done";
  const digest = createHash("sha256").update(JSON.stringify({ a: req.agentId, c: req.command, w: req.workspace, s: step })).digest("hex");
  const emit = (request_id: string, state: OwnerAskState, deadline: number): void => {
    try {
      deps.notice?.({ request_id, state, pane_id: paneId, step, kind: req.kind ?? "terminal", label, summary: clip(said, 160), wait_ms: waitMs, deadline });
    } catch {
      // the chat is a projection; it never fails the command check
    }
  };
  let t: { escalation_id: string; request_id?: string; state: string };
  try {
    t = await deps.call("escalate", {
      op: "app.act",
      args: { pane_id: paneId, step, digest, class: req.class ?? "none", label, origin: req.origin ?? "terminal", confirm: true },
      justification: clip(req.summary === undefined ? `${req.agentId} wants to run: ${clean(req.command)}` : `${req.agentId} wants to: ${said}`, 400),
      ttl_s: OWNER_ASK_TICKET_TTL_S,
      wait_ms: 0,
      ...(req.sessionId ? { session_id: req.sessionId } : {}),
    }, 15_000);
  } catch (err) {
    return { approved: false, message: `could not ask the owner (${err instanceof Error ? err.message : String(err)}); the ${thing} ${notDone}` };
  }
  const id = t.request_id || t.escalation_id;
  const deadline = Date.now() + waitMs;
  const watch = deps.watch?.(id);
  emit(id, "pending", deadline);
  let state = t.state;
  let local: "approve" | "deny" | undefined;
  try {
    while (state === "pending") {
      const left = deadline - Date.now();
      if (left <= 0) break;
      if (req.signal?.aborted) {
        emit(id, "denied", deadline);
        return { approved: false, message: `E_STOPPED aborted while waiting for the owner; the ${thing} ${notDone}` };
      }
      const status = deps.call<{ state: string }>("escalation.status", { escalation_id: t.escalation_id, wait_ms: Math.min(left, 30_000) }, Math.min(left, 30_000) + 5_000);
      status.catch(() => {});
      const aborted = req.signal ? new Promise<"abort">((r) => req.signal!.addEventListener("abort", () => r("abort"), { once: true })) : new Promise<never>(() => {});
      const first = await Promise.race([status.then((s) => ({ s })).catch(() => ({ s: { state: "pending" } })), ...(watch ? [watch.done.then((d) => ({ d }))] : []), aborted.then(() => ({ ab: true }))]);
      if ("ab" in first) continue;
      if ("d" in first) {
        local = first.d;
        state = first.d === "approve" ? "approved" : "denied";
        break;
      }
      state = first.s.state;
    }
  } finally {
    watch?.stop();
  }
  if (state === "pending") {
    emit(id, "timeout", deadline);
    return { approved: false, message: `no decision from the owner within ${Math.round(waitMs / 1000)} s; the ${thing} ${notDone}. Ask again only if it is still needed.` };
  }
  if (state === "expired") {
    emit(id, "expired", deadline);
    return { approved: false, message: `the owner's approval expired; the ${thing} ${notDone}` };
  }
  if (state !== "approved") {
    emit(id, "denied", deadline);
    return { approved: false, message: `the owner denied this ${thing}; it ${notDone}. Do not ask again for the same thing.` };
  }
  if (local !== "approve") {
    try {
      await deps.call("escalation.consume", { escalation_id: t.escalation_id, digest }, 15_000);
    } catch (err) {
      // The agent principal may not call escalation.consume (core: PermAux only), and an owner decision made
      // in the overlord chat reaches us only as state=approved. This escalation was raised here for this one command and
      // only this wait reads it, so an approved state is single-use already; a refused consume is not a refusal.
      const code = (err as { code?: string } | null)?.code;
      const forbidden = code === "E_FORBIDDEN" || /not allowed to call|E_FORBIDDEN/.test(err instanceof Error ? err.message : String(err));
      if (!forbidden) {
        emit(id, "denied", deadline);
        return { approved: false, message: `the approval could not be used (${err instanceof Error ? err.message : String(err)}); the ${thing} ${notDone}` };
      }
    }
  }
  emit(id, "approved", deadline);
  return { approved: true };
}
