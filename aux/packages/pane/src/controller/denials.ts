// Owner denials remembered per mission task (card t_e199a150). ONE Deny in Agent Chat is the owner's answer for that
// action; the agent used to ask again and again (10 cards in 150 s live). The scope is the task id, the stamp every pane of
// the task carries, including a pane the agent opened itself (pane.ts open inherits it).

export const OWNER_DENIED_EARLIER = "owner_denied_earlier";

/** What the agent reads in the tool result of a denied (or earlier-denied) action. */
export const OWNER_REFUSED_MESSAGE =
  "The owner refused this action. Do not retry it and do not work around it: no new pane, no other URL, no reading other panes to fake the result. End this step now and report it as blocked: reply with CAPABILITY_GAP: the owner refused <the action>.";

export interface OwnerDenial {
  /** The action the owner refused (label or summary), for the blocked detail. */
  action: string;
  at: number;
}

const MAX_TASKS = 200;

export class OwnerDenials {
  private readonly byTask = new Map<string, OwnerDenial>();

  /** The first denial of a task stays; later ones change nothing. */
  record(taskId: string, action: string): void {
    if (!taskId || this.byTask.has(taskId)) return;
    if (this.byTask.size >= MAX_TASKS) this.byTask.delete(this.byTask.keys().next().value as string);
    this.byTask.set(taskId, { action, at: Date.now() });
  }

  get(taskId: string | undefined): OwnerDenial | undefined {
    return taskId ? this.byTask.get(taskId) : undefined;
  }

  /** The task ended: a new run of the same task id asks again. */
  clear(taskId: string): void {
    this.byTask.delete(taskId);
  }
}
