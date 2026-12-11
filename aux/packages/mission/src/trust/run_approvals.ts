// Run approvals of Apprentice mode (R73, Cheng 30 Nov): "every run needs the owner's approval". A task of an Apprentice
// mission waits HERE, on the machine that will carry it out, until the owner decides:
// R80 (v0.11.1): a request is an Agent Chat message with Approve / Deny inside, on the minion page and on the overlord alike
// (assist/approvals.ts lists `list()` as chat messages and decides `run:<n>` ids; the minion page has no panel of its own).
// GET/POST /mission/api/minion/run-approvals stay as a plain list/decide API. Learn API and Watch me sessions use the same
// path (task ids `learn-api:` / `learn-rec:` make the message kind "learn_api").
// A request never times out (Cheng: never only a "Timed out" line): it ends when the owner decides or the task is
// cancelled. The Operator and Supervisor modes never create one (see modeRules in modes.ts).
// Prototype rule: open by default; this is the only approval step Apprentice adds, and it is the one Cheng asked for.
// R197 (v1.1.1 D16, Cheng 10 Dec): two kinds of ask, both per RUN (never cached per mission; runner/run.ts asks them):
//   - "start": Operator's one approval at the start of a run (and Apprentice's for a task with no planned steps): Approve / Deny.
//   - "step":  Apprentice's ask before EVERY planned step: Approve / Change / Skip / Stop. Change ("edit") carries the owner's new step
//              text (edited_text), which the runner runs instead and records as edited_by owner. Stop is "deny".

export type RunDecision = "approve" | "deny" | "edit" | "skip";
export type RunApprovalState = "pending" | "approved" | "denied" | "cancelled" | "changed" | "skipped";
export type RunAskKind = "start" | "step";
/** R197: the answers a step ask takes (Stop = deny); a start ask takes approve / deny only. */
export const STEP_CHOICES: readonly RunDecision[] = ["approve", "edit", "skip", "deny"];
export const START_CHOICES: readonly RunDecision[] = ["approve", "deny"];

export interface RunApproval {
  /** `run:<n>`: the id the chat approval message and the minion page use. */
  id: string;
  mission_id: string;
  task_id: string;
  /** The machine that carries the task out (node id, or "overlord"/"main machine" when unknown). */
  minion: string;
  /** The step in plain words. */
  what: string;
  /** R197: "step" (Apprentice, before one planned step) or "start" (once, before the run). Absent on rows of other askers (Learn API). */
  kind?: RunAskKind;
  /** R197: the answers this ask takes. */
  choices: RunDecision[];
  /** R197: the mode the ask was made under ("advisor" / "operator"). */
  mode?: string;
  /** R197 step ask: which step (1-based) of how many, and its text as planned. */
  step?: number;
  steps?: number;
  step_text?: string;
  /** R197: the owner's changed step text (state "changed"); the runner runs it and records it edited_by owner. */
  edited_text?: string;
  state: RunApprovalState;
  requested_at: string;
  decided_at?: string;
  decided_by?: string;
  /** R203-D: why a cancelled ask ended (from task.cancel / stopTask). */
  reason?: string;
}

export interface RunApprovalRequest {
  mission_id: string;
  task_id: string;
  minion: string;
  what: string;
  kind?: RunAskKind;
  mode?: string;
  step?: number;
  steps?: number;
  step_text?: string;
}

export interface RunApprovals {
  /** The task starts waiting; `decision` settles when the owner decides ("deny" also when the task is cancelled). */
  request(p: RunApprovalRequest): { approval: RunApproval; decision: Promise<RunDecision> };
  /**
   * The owner's decision; false when no pending request has that id, the ask does not take that answer (Change / Skip only on a step
   * ask), or a Change carries no text.
   */
  decide(id: string, decision: RunDecision, by?: string, text?: string): boolean;
  /** Ends the pending request of a task that is gone (cancelled, redirected). */
  cancelTask(task_id: string, reason?: string): void;
  pending(mission_id?: string): RunApproval[];
  /** Pending first, then the recently decided ones (newest last), kept to a short window. */
  list(mission_id?: string): RunApproval[];
  get(id: string): RunApproval | undefined;
  /** The mission's mode as this node last learnt it (wire_trust_minion): the runner's fallback for tasks that carry none. */
  setMissionMode(mission_id: string, mode: string): void;
  modeOf(mission_id: string): string | undefined;
  /** The mode of the newest mission this node knows (the minion page shows it; the overlord chooses it). */
  currentMode(): { mission_id: string; mode: string } | undefined;
  onChange(fn: () => void): () => void;
}

const KEEP_DECIDED = 50;

export function createRunApprovals(now: () => Date = () => new Date()): RunApprovals {
  const rows = new Map<string, RunApproval>();
  const waiters = new Map<string, (d: RunDecision) => void>();
  const modes = new Map<string, string>();
  const listeners = new Set<() => void>();
  let n = 0;
  let latest: string | undefined;

  const changed = (): void => {
    for (const fn of [...listeners]) {
      try {
        fn();
      } catch {
        /* a listener must not break a decision */
      }
    }
  };
  const trim = (): void => {
    const done = [...rows.values()].filter((r) => r.state !== "pending");
    for (const r of done.slice(0, Math.max(0, done.length - KEEP_DECIDED))) rows.delete(r.id);
  };
  const STATE: Record<RunDecision, RunApprovalState> = { approve: "approved", deny: "denied", edit: "changed", skip: "skipped" };
  const finish = (id: string, state: RunApprovalState, decision: RunDecision, by?: string, text?: string, reason?: string): boolean => {
    const row = rows.get(id);
    const w = waiters.get(id);
    if (!row || row.state !== "pending" || !w) return false;
    if (state !== "cancelled" && !row.choices.includes(decision)) return false;
    const edited = decision === "edit" ? (text ?? "").trim() : "";
    if (decision === "edit" && !edited) return false;
    if (edited) row.edited_text = edited;
    row.state = state;
    row.decided_at = now().toISOString();
    if (by) row.decided_by = by;
    if (reason) row.reason = reason;
    waiters.delete(id);
    w(decision);
    trim();
    changed();
    return true;
  };

  const self: RunApprovals = {
    request(p) {
      n += 1;
      const id = `run:${n}`;
      const approval: RunApproval = {
        id,
        mission_id: p.mission_id,
        task_id: p.task_id,
        minion: p.minion,
        what: p.what,
        ...(p.kind ? { kind: p.kind } : {}),
        choices: [...(p.kind === "step" ? STEP_CHOICES : START_CHOICES)],
        ...(p.mode ? { mode: p.mode } : {}),
        ...(p.step !== undefined ? { step: p.step } : {}),
        ...(p.steps !== undefined ? { steps: p.steps } : {}),
        ...(p.step_text !== undefined ? { step_text: p.step_text } : {}),
        state: "pending",
        requested_at: now().toISOString(),
      };
      rows.set(id, approval);
      const decision = new Promise<RunDecision>((resolve) => waiters.set(id, resolve));
      changed();
      return { approval, decision };
    },
    decide: (id, decision, by, text) => (STATE[decision] ? finish(id, STATE[decision], decision, by, text) : false),
    cancelTask(task_id, reason) {
      const r = typeof reason === "string" && reason.trim() ? reason.trim() : undefined;
      for (const row of [...rows.values()]) if (row.task_id === task_id && row.state === "pending") finish(row.id, "cancelled", "deny", undefined, undefined, r);
    },
    pending: (mission_id) => [...rows.values()].filter((r) => r.state === "pending" && (!mission_id || r.mission_id === mission_id)),
    list(mission_id) {
      const all = [...rows.values()].filter((r) => !mission_id || r.mission_id === mission_id);
      return [...all.filter((r) => r.state === "pending"), ...all.filter((r) => r.state !== "pending")];
    },
    get: (id) => rows.get(id),
    setMissionMode(mission_id, mode) {
      modes.set(mission_id, mode);
      latest = mission_id;
      changed();
    },
    modeOf: (mission_id) => modes.get(mission_id),
    currentMode() {
      const mode = latest ? modes.get(latest) : undefined;
      return latest && mode ? { mission_id: latest, mode } : undefined;
    },
    onChange(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
  return self;
}

/** The node's own run approvals: the runner, the wire and the pages of ONE node share it (like setTrustProjector). */
export const runApprovals: RunApprovals = createRunApprovals();
