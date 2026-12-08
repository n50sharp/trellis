// Mission scope of attached browser tabs (card t_88ec307b). A tab the owner attached belongs to the mission selected on
// the Operation page; a mission's agent lists, reads and drives the tabs of its own mission and none of another's.
// An agent that runs for no mission (the chat assistant, as before) still sees every tab.
// R180 (5): with `holds`, every pane (attached tab or Kheira pane) is held by ONE session: the agent's mission, its exploring run or
// its chat session. A session reading or acting in a pane another live session holds is refused with a plain note, and its own tab of
// the same app is opened (the agent's pane_open path: a new tab in the owner's browser through the add-on while it is paired, else a
// Kheira pane) and held for it. Its pane_list leaves out panes another session holds; every row carries `session` (its holder).
import { heldElsewhereText, sessionKey, type PaneSession, type TabHolds } from "./holds.ts";

type PaneLike = { pane_id: string; source?: unknown; mission_id?: unknown; url?: unknown; app?: unknown };
type Ctl = {
  list?: (agentId?: string) => unknown;
  snapshot?: (paneId: string, agentId: string, opts?: { full?: boolean }) => Promise<unknown>;
  act?: (paneId: string, agentId: string, request: Record<string, unknown>, opts?: { intent?: string; signal?: AbortSignal }) => Promise<unknown>;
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
  const sessionOf = (agentId: string): PaneSession | undefined => (holds ? holds.sessionOfAgent(agentId, o.missionOfAgent(agentId)) : undefined);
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
        if (holds && me && !holds.freeFor(p.pane_id, me)) return false; // R180: another live session's pane is not this agent's
        return mission === undefined || p.source !== "browser_ext" || p.mission_id === mission || heldBy(p.pane_id, me);
      });
      return decorate(rows);
    },
    async snapshot(paneId, agentId, opts) {
      await gate(paneId, agentId);
      return b.snapshot!(paneId, agentId, opts);
    },
    async act(paneId, agentId, request, opts) {
      // R180: a picture only (the vision tool, a finding's frame) changes nothing in the tab: it is neither refused nor a claim
      await gate(paneId, agentId, (request as { kind?: unknown } | undefined)?.kind === "screenshot");
      return b.act!(paneId, agentId, request, opts);
    },
  };
  /** R180: opens the session's own tab of the pane's app (the agent's pane_open path) and holds it for the session. */
  async function openOwn(p: PaneLike | undefined, agentId: string, me: PaneSession, all: PaneLike[]): Promise<{ pane: { pane_id: string } | null; failed?: string }> {
    const url = webUrl(p?.url) || webUrl(p?.app);
    if (!url) return { pane: null, failed: "the app's address is not known here" };
    // the session already has its own pane of this app (its mission's tab): that one, never a second copy
    const mine = all.find((x) => x.pane_id !== p?.pane_id && heldBy(x.pane_id, me) && originOf(webUrl(x.url) || webUrl(x.app)) === originOf(url));
    if (mine) return { pane: { pane_id: mine.pane_id } };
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
  async function gate(paneId: string, agentId: string, look = false): Promise<void> {
    if (!holds && !o.isExtId(paneId)) return;
    const who = sessionOf(agentId);
    const me = look ? undefined : who;
    const mission = o.missionOfAgent(agentId);
    if (!holds && mission === undefined) return;
    const all = (await Promise.resolve(b.list ? b.list(agentId) : [])) as PaneLike[];
    const p = Array.isArray(all) ? all.find((x) => x.pane_id === paneId) : undefined;
    if (holds && me) {
      const holder = holds.holderOf(paneId);
      if (holder && sessionKey(holder) !== sessionKey(me)) {
        const got = await openOwn(p, agentId, me, Array.isArray(all) ? all : []);
        throw Object.assign(new Error(heldElsewhereText(paneId, holder, got.pane, got.failed)), { code: "E_FORBIDDEN", held_by: holder, ...(got.pane ? { own_pane_id: got.pane.pane_id } : {}) });
      }
    }
    if (o.isExtId(paneId) && mission !== undefined && p && p.mission_id !== mission && !heldBy(paneId, who)) throw forbidden();
    // R180: the pane is free or already this session's: it is this session's now (one session per tab)
    if (holds && me && p) holds.claim(paneId, me);
  }
  return new Proxy(base as object, {
    get(t, p) {
      if (Object.prototype.hasOwnProperty.call(own, p)) return (own as Record<PropertyKey, unknown>)[p];
      const v = Reflect.get(t, p, t);
      return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(t) : v;
    },
  }) as T;
}
