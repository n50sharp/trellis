// One session per tab. Each pane or attached tab records the ONE session that holds it: a mission, a chat session (an agent working
// for no mission) or an exploring run. Another live session asking to use it is refused (scope.ts) and opens its own tab of the
// same app. A hold ends when its session ends, stops or fails (releaseHolder), and on its own after a quiet stale time, so a session
// that died silently never blocks a tab forever. The owner's own Take over (the pane lease, lease.ts) is not a session: it is never
// refused here.

export type SessionKind = "mission" | "chat" | "explore";

/** The session holding a pane: what pane rows show as `session` (the canvas labels the tab with it). */
export interface PaneSession {
  kind: SessionKind;
  id: string;
  /** Plain words for a label: the mission's name, "chat with <agent>", "exploring". */
  label: string;
}

/** A session that is about to hold a pane (label optional: a known one is kept). */
export interface SessionRef {
  kind: SessionKind;
  id: string;
  label?: string;
}

/** A hold nobody touched (no action, no claim) for this long is free again unless its session says it is still live (10 minutes). */
export const HOLD_STALE_MS = 10 * 60_000;

export const sessionKey = (s: { kind: SessionKind; id: string }): string => `${s.kind}:${s.id}`;

/** The id of an agent's chat session: `<agent>#<chat session id>`, or `<agent>` when the call names no session. */
export const chatSessionKey = (agentId: string, chatSessionId?: string): string => (chatSessionId ? `${agentId}#${chatSessionId}` : agentId);

/** true when the holder is a chat session of this agent (any of its chats): a read that names no chat session is its own. */
export const isAgentsChat = (h: { kind: SessionKind; id: string }, agentId: string): boolean => h.kind === "chat" && (h.id === agentId || h.id.startsWith(`${agentId}#`));

const defaultLabel = (s: { kind: SessionKind; id: string }): string =>
  s.kind === "mission" ? `mission ${s.id}` : s.kind === "explore" ? `exploring (${s.id})` : `chat with ${s.id.split("#")[0]}`;

export interface TabHoldsOptions {
  now?: () => number;
  staleMs?: number;
}

/** Whether a session is still live: true = live (never stale), false = ended (its holds are free), undefined = unknown (stale time decides). */
export type SessionLiveness = (s: PaneSession) => boolean | undefined;

export class TabHolds {
  readonly #now: () => number;
  readonly #staleMs: number;
  readonly #holds = new Map<string, { s: PaneSession; seen: number }>(); // pane_id -> holder
  readonly #ownerHolds = new Map<string, { state: "human" | "paused"; holder: string; lease_id: string; since: string }>();
  readonly #pendingNotes = new Map<string, string>();
  readonly #labels = new Map<string, string>(); // session key -> label
  /** An agent's turns that belong to a session other than its mission or chat (an exploring run), while it runs. */
  readonly #agents = new Map<string, PaneSession>();
  #live: SessionLiveness | null = null;

  constructor(o: TabHoldsOptions = {}) {
    this.#now = o.now ?? Date.now;
    this.#staleMs = o.staleMs ?? HOLD_STALE_MS;
  }

  /** Late binding: the mission runner says whether a mission is still running here (wire_services.ts bindBrowserTabMission). */
  setLiveness(fn: SessionLiveness | null): void {
    this.#live = fn;
  }

  /** Names a session in plain words (a mission's name once a step of it starts). */
  setLabel(s: { kind: SessionKind; id: string }, label: string): void {
    if (!label.trim()) return;
    this.#labels.set(sessionKey(s), label.trim());
    for (const h of this.#holds.values()) if (sessionKey(h.s) === sessionKey(s)) h.s = { ...h.s, label: label.trim() };
  }

  #full(s: SessionRef): PaneSession {
    if (s.label?.trim()) this.#labels.set(sessionKey(s), s.label.trim());
    const label = s.label?.trim() || this.#labels.get(sessionKey(s)) || defaultLabel(s);
    return { kind: s.kind, id: s.id, label };
  }

  #isLive(h: { s: PaneSession; seen: number }): boolean {
    const bound = [...this.#agents.values()].some((a) => sessionKey(a) === sessionKey(h.s));
    if (bound) return true;
    let said: boolean | undefined;
    try {
      said = this.#live?.(h.s);
    } catch {
      said = undefined;
    }
    if (said !== undefined) return said;
    return this.#now() - h.seen < this.#staleMs;
  }

  /** The live session holding the pane, or undefined (a hold of an ended or stale session is dropped here). */
  holderOf(pane_id: string): PaneSession | undefined {
    const h = this.#holds.get(pane_id);
    if (!h) return undefined;
    if (!this.#isLive(h)) {
      this.#holds.delete(pane_id);
      return undefined;
    }
    return h.s;
  }

  /** True when `s` may use the pane: nobody else live holds it. */
  freeFor(pane_id: string, s: { kind: SessionKind; id: string }): boolean {
    const h = this.holderOf(pane_id);
    return !h || sessionKey(h) === sessionKey(s);
  }

  /** Takes (or refreshes) the pane for `s`; refused with the live holder when another session has it. */
  claim(pane_id: string, s: SessionRef): { ok: true } | { ok: false; holder: PaneSession } {
    const h = this.holderOf(pane_id);
    if (h && sessionKey(h) !== sessionKey(s)) return { ok: false, holder: h };
    this.#holds.set(pane_id, { s: this.#full(s), seen: this.#now() });
    return { ok: true };
  }

  /** Lets go of one pane (any holder, or only `s`'s hold). */
  release(pane_id: string, s?: { kind: SessionKind; id: string }): void {
    const h = this.#holds.get(pane_id);
    if (h && (!s || sessionKey(h.s) === sessionKey(s))) this.#holds.delete(pane_id);
  }

  /** The session ended, stopped or failed: every pane it held is free. Returns their ids. */
  releaseSession(s: { kind: SessionKind; id: string }): string[] {
    const freed: string[] = [];
    for (const [id, h] of this.#holds) if (sessionKey(h.s) === sessionKey(s)) (this.#holds.delete(id), freed.push(id));
    return freed;
  }

  /** The panes `s` holds now. */
  heldBy(s: { kind: SessionKind; id: string }): string[] {
    return [...this.#holds.keys()].filter((id) => this.holderOf(id) !== undefined && sessionKey(this.#holds.get(id)!.s) === sessionKey(s));
  }

  /** While the returned function is not called, the agent's pane actions belong to `s` (an exploring run); then its holds are freed. */
  bindAgent(agentId: string, s: SessionRef): () => void {
    const full = this.#full(s);
    this.#agents.set(agentId, full);
    return () => {
      if (this.#agents.get(agentId) === full) this.#agents.delete(agentId);
      this.releaseSession(full);
    };
  }

  /**
   * The session an agent's pane action belongs to: a bound one (exploring), else its mission's, else its chat session:
   * with the chat session id the pane tool sends (pane.act request.session_id), two chat sessions of one agent are two sessions
   * (chat:<agent>#<session>); without one (pane.snapshot carries none) it is the agent's chat (chat:<agent>).
   */
  sessionOfAgent(agentId: string, missionId: string | undefined, chatSessionId?: string): PaneSession {
    const bound = this.#agents.get(agentId);
    if (bound) return bound;
    if (missionId) return this.#full({ kind: "mission", id: missionId });
    return this.#full({ kind: "chat", id: chatSessionKey(agentId, chatSessionId) });
  }

  /** A pane row with its holder added as `session` and `session_name` (its label, what the canvas shows); a free pane's row is returned as it is. */
  decorate<T extends { pane_id: string }>(row: T): T & { session?: PaneSession; session_name?: string } {
    const h = this.holderOf(row.pane_id);
    return h ? { ...row, session: h, session_name: h.label } : row;
  }

  /** Sets the owner's hold (take_over -> human, pause -> paused) on an add-on tab. */
  setOwnerHold(pane_id: string, state: "human" | "paused", holder: string, lease_id: string): { state: "human" | "paused"; holder: string; lease_id: string; since: string } {
    const entry = { state, holder: holder || "owner", lease_id, since: new Date(this.#now()).toISOString() };
    this.#ownerHolds.set(pane_id, entry);
    return entry;
  }

  /** Releases the owner's hold (hand_back / resume_agent) and queues any hand-back note for the agent. */
  clearOwnerHold(pane_id: string, note?: string): void {
    this.#ownerHolds.delete(pane_id);
    const trimmed = note?.trim();
    if (trimmed) this.#pendingNotes.set(pane_id, trimmed);
  }

  /** Consumes and returns any queued hand-back note for `pane_id`. */
  consumeNote(pane_id: string): string | undefined {
    const note = this.#pendingNotes.get(pane_id);
    if (note !== undefined) this.#pendingNotes.delete(pane_id);
    return note;
  }

  /** True when the owner currently holds or paused the tab. */
  isOwnerHeld(pane_id: string): boolean {
    return this.#ownerHolds.has(pane_id);
  }

  /** Current lease view for an add-on tab. */
  leaseOf(pane_id: string): { state: "agent" | "human" | "paused"; holder: string; lease_id?: string } {
    const h = this.#ownerHolds.get(pane_id);
    return h ? { state: h.state, holder: h.holder, lease_id: h.lease_id } : { state: "agent", holder: "agent" };
  }
}

/** The node's holds (set by aux-node panes.ts with the add-on service's), for code that is not handed them (the explore chat). */
let nodeHoldsNow: TabHolds | null = null;
export function setNodeHolds(h: TabHolds | null): void {
  nodeHoldsNow = h;
}
export function nodeHolds(): TabHolds | null {
  return nodeHoldsNow;
}

/** The plain refusal a session gets for a tab another session holds, naming the tab it got instead when one was opened. */
export function heldElsewhereText(pane_id: string, holder: PaneSession, own?: { pane_id: string } | null, failed?: string): string {
  const head = `Pane ${pane_id} is in use by another session (${holder.label}); only one session works in a tab.`;
  if (own) return `${head} Your own tab of the same app is pane ${own.pane_id}. Use pane ${own.pane_id}.`;
  return `${head} ${failed ? `Your own tab could not be opened (${failed}); ` : ""}open your own with pane_open on the same address.`;
}
