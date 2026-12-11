// R205-D one session per tab: a pane belongs to one mission, and a second mission needing it waits (CHANGELOG R205; R180, Cheng 8 Dec:
// "Not more than 1 session should affect a single tab"). Design research/v1.1-memory-skills/07-r205-one-agent-per-minion.md section 2.3.
// Claim / owner / release shape after Kheira's browserext/holds.ts TabHolds. Two processes use this file:
//   - the mission runner (run.ts, in aux-node) keeps the table: the panes each mission opened or took here (the owner's attached tab
//     too, R127), and the desktop apps, which cannot be split;
//   - the agent's pane host (agent-runtime pane-host.ts, its own process) cannot read that table: it asks the node's pane list, whose
//     rows name the session holding each tab, and refuses with the same line (tabRefusal).
import { missionSessionId } from "@trellis/aux-sdk";

/** How often a waiting mission looks again whether the app is free (ms). */
export const APP_RECHECK_MS = 10_000;
/** How long it waits before the owner is asked (Apprentice, Operator) or the task stops with a report line (Supervisor) (ms). */
export const APP_ASK_AFTER_MS = 2 * 60_000;

export interface ClaimOwner {
  mission_id: string;
  /** The mission's name, for the lines the owner reads. */
  name: string;
}

/** True for the mission's own session on this machine (mission:<id>) and its later segments (mission:<id>:2). */
export function sessionIsOfMission(session_id: string, mission_id: string): boolean {
  const own = missionSessionId(mission_id);
  return session_id === own || session_id.startsWith(`${own}:`);
}

const belongsLine = (mission: string): string => `That tab belongs to mission ${mission}. Say it in that mission's chat.`;

/**
 * The refusal a session gets for a tab a mission holds, or undefined when it may use it. `holder` is a pane row's `session`
 * ({kind, id, label}); only a mission holder refuses here (chat and exploring tabs are the node's holds' business).
 */
export function tabRefusal(holder: unknown, session_id: string | undefined): string | undefined {
  const h = holder as { kind?: unknown; id?: unknown; label?: unknown } | null | undefined;
  if (!session_id || h?.kind !== "mission" || typeof h.id !== "string" || sessionIsOfMission(session_id, h.id)) return undefined;
  const label = typeof h.label === "string" ? h.label.trim() : "";
  // the holds' default label is already "mission <id>"
  return belongsLine(!label || label === `mission ${h.id}` ? h.id : label);
}

export function appWaitLine(app: string, mission: string): string {
  return `Waiting: ${app} is in use by mission ${mission}`;
}

/**
 * The key of an app only one mission can use at a time: a desktop app. A web app has no such key: a second mission opens its own tab
 * of it (R180, Cheng 8 Dec: "the other session need to open a new tab and attach to it").
 */
export function claimKeyOf(app: { app_id: string; command: string }): string {
  return `desktop:${app.app_id || app.command}`;
}

export class PaneClaims {
  readonly #panes = new Map<string, ClaimOwner>(); // pane_id -> owner
  readonly #apps = new Map<string, ClaimOwner & { pane_id?: string }>(); // claimKeyOf -> owner

  claimPane(pane_id: string, owner: ClaimOwner): void {
    this.#panes.set(pane_id, { ...owner });
  }

  /** The mission that owns the pane, with its session id. */
  paneOwner(pane_id: string): (ClaimOwner & { session_id: string }) | undefined {
    const o = this.#panes.get(pane_id);
    return o ? { ...o, session_id: missionSessionId(o.mission_id) } : undefined;
  }

  refusal(pane_id: string, session_id: string): string | undefined {
    const o = this.#panes.get(pane_id);
    return o ? tabRefusal({ kind: "mission", id: o.mission_id, label: o.name }, session_id) : undefined;
  }

  claimApp(key: string, owner: ClaimOwner, pane_id?: string): void {
    this.#apps.set(key, { ...owner, ...(pane_id ? { pane_id } : {}) });
  }

  appOwner(key: string): (ClaimOwner & { pane_id?: string }) | undefined {
    return this.#apps.get(key);
  }

  /** Lets go of one app, only when that mission owns it. */
  releaseApp(key: string, mission_id: string): void {
    if (this.#apps.get(key)?.mission_id === mission_id) this.#apps.delete(key);
  }

  /** The mission ended, was stopped or closed its apps: its panes and apps are free. */
  releaseMission(mission_id: string): void {
    for (const [id, o] of this.#panes) if (o.mission_id === mission_id) this.#panes.delete(id);
    for (const [key, o] of this.#apps) if (o.mission_id === mission_id) this.#apps.delete(key);
  }
}
