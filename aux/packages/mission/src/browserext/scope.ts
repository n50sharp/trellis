// Mission scope of attached browser tabs (card t_88ec307b). A tab the owner attached belongs to the mission selected on
// the Operation page; a mission's agent lists, reads and drives the tabs of its own mission and none of another's.
// An agent that runs for no mission (the chat assistant, as before) still sees every tab.
// R180 (5): with `holds`, every pane (attached tab or Kheira pane) is held by ONE session: the agent's mission, its exploring run or
// its chat session. A session reading or acting in a pane another live session holds is refused with a plain note, and its own tab of
// the same app is opened (the agent's pane_open path: a new tab in the owner's browser through the add-on while it is paired, else a
// Kheira pane) and held for it. Its pane_list leaves out panes another session holds; every row carries `session` (its holder).
// R180 review (t_4275cac2): a read (pane_snapshot) never opens a tab and never claims one: of another session's tab it is refused,
// naming the session's own tab of the app when it already has one; its own tab opens only when it then acts (item 2). A chat session
// is the agent's chat session id when the act names one (request.session_id -> opts.sessionId), so two chats of one agent are two
// sessions (item 4).
import { heldElsewhereText, isAgentsChat, sessionKey, type PaneSession, type TabHolds } from "./holds.ts";

type PaneLike = { pane_id: string; source?: unknown; mission_id?: unknown; url?: unknown; app?: unknown };
type Ctl = {
  list?: (agentId?: string) => unknown;
  snapshot?: (paneId: string, agentId: string, opts?: { full?: boolean; sessionId?: string }) => Promise<unknown>;
  act?: (paneId: string, agentId: string, request: Record<string, unknown>, opts?: { intent?: string; signal?: AbortSignal; sessionId?: string }) => Promise<unknown>;
  open?: (p: Record<string, unknown>) => Promise<unknown>;
};

export interface MissionScopeOptions {
  /** The mission the agent's running task belongs to; undefined when it runs for none. */
  missionOfAgent: (agentId: string) => string | undefined;
  /** Id shaped like an attached tab pane (x-<tab>-<session>). */
  isExtId: (paneId: string) => boolean;
  /** R180: the node's pane holds (one session per tab); absent = no holds (as before). */
  holds?: TabHolds;
}

const forbidden = (): Error => Object.assign(new Error("this browser tab belongs to another mission"), { code: "E_FORBIDDEN" });

const webUrl = (v: unknown): string => (typeof v === "string" && /^https?:\/\//i.test(v) ? v : "");
const originOf = (u: string): string => {
  try {
    return new URL(u).origin;
  } catch {
    return "";
  }
};

/** Wraps a pane controller (already merged with the extension's tabs) so mission agents only meet their own mission's tabs. */
export function scopePanesToMission<T extends object>(base: T, o: MissionScopeOptions): T {
  const b = base as Ctl;
  const holds = o.holds;
  const sessionOf = (agentId: string, chatSessionId?: string): PaneSession | undefined => (holds ? holds.sessionOfAgent(agentId, o.missionOfAgent(agentId), chatSessionId) : undefined);
  /** The holder is `me`, or (a call naming no chat session: pane_list, pane_snapshot, an older tool path) one of this agent's own chat sessions. */
  const isMine = (holder: PaneSession, me: PaneSession, agentId: string, chatSessionId?: string): boolean =>
    sessionKey(holder) === sessionKey(me) || (!chatSessionId && me.kind === "chat" && isAgentsChat(holder, agentId));
  const heldBy = (paneId: string, me: PaneSession | undefined): boolean => {
    const h = holds && me ? holds.holderOf(paneId) : undefined;
    return !!h && sessionKey(h) === sessionKey(me!);
  };
  const decorate = (rows: unknown): unknown => (holds && Array.isArray(rows) ? (rows as PaneLike[]).map((r) => (r && typeof r.pane_id === "string" ? holds.decorate(r) : r)) : rows);
  const own: Ctl = {
    list(agentId) {
      const all = b.list ? b.list(agentId) : [];
      if (agentId === undefined || !Array.isArray(all)) return decorate(all); // the canvas / Operation page: every pane, with its holder
      const mission = o.missionOfAgent(agentId);
      const me = sessionOf(agentId);
      const rows = (all as PaneLike[]).filter((p) => {
        const holder = holds && me ? holds.holderOf(p.pane_id) : undefined;
        if (holder && !isMine(holder, me!, agentId)) return false; // R180: another live session's pane is not this agent's
        return mission === undefined || p.source !== "browser_ext" || p.mission_id === mission || heldBy(p.pane_id, me);
      });
      return decorate(rows);
    },
    async snapshot(paneId, agentId, opts) {
      // R180 review (2): a read changes nothing in the tab: another session's tab is refused, but no tab is opened for it and it claims none
      await gate(paneId, agentId, "read", opts?.sessionId);
      return b.snapshot!(paneId, agentId, opts);
    },
    async act(paneId, agentId, request, opts) {
      // R180: a picture only (the vision tool, a finding's frame) changes nothing in the tab: it is neither refused nor a claim
      await gate(paneId, agentId, (request as { kind?: unknown } | undefined)?.kind === "screenshot" ? "look" : "act", opts?.sessionId);
      return b.act!(paneId, agentId, request, opts);
    },
  };
  /** R180: the session's own pane of the same app (its mission's tab, the tab it got before), if it has one. */
  function ownOf(p: PaneLike | undefined, me: PaneSession, all: PaneLike[]): { pane_id: string } | null {
    const url = webUrl(p?.url) || webUrl(p?.app);
    if (!url) return null;
    const mine = all.find((x) => x.pane_id !== p?.pane_id && heldBy(x.pane_id, me) && originOf(webUrl(x.url) || webUrl(x.app)) === originOf(url));
    return mine ? { pane_id: mine.pane_id } : null;
  }
  /** R180: opens the session's own tab of the pane's app (the agent's pane_open path) and holds it for the session. */
  async function openOwn(p: PaneLike | undefined, agentId: string, me: PaneSession, all: PaneLike[]): Promise<{ pane: { pane_id: string } | null; failed?: string }> {
    const url = webUrl(p?.url) || webUrl(p?.app);
    if (!url) return { pane: null, failed: "the app's address is not known here" };
    // the session already has its own pane of this app (its mission's tab): that one, never a second copy
    const mine = ownOf(p, me, all);
    if (mine) return { pane: mine };
    if (!b.open) return { pane: null, failed: "this machine cannot open a tab" };
    try {
      const r = (await b.open({ agentId, url })) as { pane?: { pane_id?: unknown } } | undefined;
      const id = typeof r?.pane?.pane_id === "string" ? r.pane.pane_id : "";
      if (!id) return { pane: null, failed: "no tab came back" };
      holds!.claim(id, me);
      return { pane: { pane_id: id } };
    } catch (err) {
      return { pane: null, failed: err instanceof Error && err.message ? err.message : String(err) };
    }
  }
  /** mode act: an action (claims the pane, opens the own tab when refused); read: pane_snapshot (refused, opens nothing, claims nothing); look: a picture only. */
  async function gate(paneId: string, agentId: string, mode: "act" | "read" | "look", chatSessionId?: string): Promise<void> {
    if (!holds && !o.isExtId(paneId)) return;
    const who = sessionOf(agentId, chatSessionId);
    const mission = o.missionOfAgent(agentId);
    if (!holds && mission === undefined) return;
    const all = (await Promise.resolve(b.list ? b.list(agentId) : [])) as PaneLike[];
    const rows = Array.isArray(all) ? all : [];
    const p = rows.find((x) => x.pane_id === paneId);
    if (holds && who && mode !== "look") {
      const holder = holds.holderOf(paneId);
      if (holder && !isMine(holder, who, agentId, chatSessionId)) {
        // R180 review (2): a refused read opens no tab: it names the session's own tab when it has one; the own tab opens on its first act
        const got = mode === "act" ? await openOwn(p, agentId, who, rows) : { pane: ownOf(p, who, rows) };
        throw Object.assign(new Error(heldElsewhereText(paneId, holder, got.pane, "failed" in got ? got.failed : undefined)), { code: "E_FORBIDDEN", held_by: holder, ...(got.pane ? { own_pane_id: got.pane.pane_id } : {}) });
      }
    }
    if (o.isExtId(paneId) && mission !== undefined && p && p.mission_id !== mission && !heldBy(paneId, who)) throw forbidden();
    // R180: an action in a pane that is free or already this session's makes it this session's (one session per tab); a read claims nothing
    if (holds && who && p && mode === "act") holds.claim(paneId, who);
  }
  return new Proxy(base as object, {
    get(t, p) {
      if (Object.prototype.hasOwnProperty.call(own, p)) return (own as Record<PropertyKey, unknown>)[p];
      const v = Reflect.get(t, p, t);
      return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(t) : v;
    },
  }) as T;
}
