// The owner's decision made on this node itself (a minion's own Agent Chat page, 127.0.0.1), card t_340f7b05.
// The aux principal cannot call the core's approvals.decide (PermAdmin only: core/internal/api/api.go), and a minion
// has no /canvas/ route, so the page's Approve / Deny reaches the waiting action here: the pane controller (act.ts
// approve()) watches each approval it waits on and ends the wait the moment the owner decides. The overlord's page
// does not use this: it decides through the core canvas route as human:<login>.

export type LocalDecision = "approve" | "deny";

export class LocalDecisions {
  private readonly waiting = new Map<string, (d: LocalDecision) => void>();

  /** An action starts waiting on request id: done settles when the owner decides it here; stop() ends the watch. */
  watch(id: string): { done: Promise<LocalDecision>; stop(): void } {
    let resolve!: (d: LocalDecision) => void;
    const done = new Promise<LocalDecision>((r) => {
      resolve = r;
    });
    this.waiting.set(id, resolve);
    return {
      done,
      stop: () => {
        if (this.waiting.get(id) === resolve) this.waiting.delete(id);
      },
    };
  }

  /** The owner's decision; false when no action on this node waits on that id. */
  decide(id: string, decision: LocalDecision): boolean {
    const r = this.waiting.get(id);
    if (!r) return false;
    this.waiting.delete(id);
    r(decision);
    return true;
  }
}
