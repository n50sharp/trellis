// Mission scope of attached browser tabs (card t_88ec307b). A tab the owner attached belongs to the mission selected on
// the Operation page; a mission's agent lists, reads and drives the tabs of its own mission and none of another's.
// An agent that runs for no mission (the chat assistant, as before) still sees every tab.
type PaneLike = { pane_id: string; source?: unknown; mission_id?: unknown };
type Ctl = {
  list?: (agentId?: string) => unknown;
  snapshot?: (paneId: string, agentId: string, opts?: { full?: boolean }) => Promise<unknown>;
  act?: (paneId: string, agentId: string, request: Record<string, unknown>, opts?: { intent?: string; signal?: AbortSignal }) => Promise<unknown>;
};

export interface MissionScopeOptions {
  /** The mission the agent's running task belongs to; undefined when it runs for none. */
  missionOfAgent: (agentId: string) => string | undefined;
  /** Id shaped like an attached tab pane (x-<tab>-<session>). */
  isExtId: (paneId: string) => boolean;
}

const forbidden = (): Error => Object.assign(new Error("this browser tab belongs to another mission"), { code: "E_FORBIDDEN" });

/** Wraps a pane controller (already merged with the extension's tabs) so mission agents only meet their own mission's tabs. */
export function scopePanesToMission<T extends object>(base: T, o: MissionScopeOptions): T {
  const b = base as Ctl;
  const own: Ctl = {
    list(agentId) {
      const all = b.list ? b.list(agentId) : [];
      const mission = agentId === undefined ? undefined : o.missionOfAgent(agentId);
      if (mission === undefined || !Array.isArray(all)) return all;
      return (all as PaneLike[]).filter((p) => p.source !== "browser_ext" || p.mission_id === mission);
    },
    async snapshot(paneId, agentId, opts) {
      await gate(paneId, agentId);
      return b.snapshot!(paneId, agentId, opts);
    },
    async act(paneId, agentId, request, opts) {
      await gate(paneId, agentId);
      return b.act!(paneId, agentId, request, opts);
    },
  };
  async function gate(paneId: string, agentId: string): Promise<void> {
    if (!o.isExtId(paneId)) return;
    const mission = o.missionOfAgent(agentId);
    if (mission === undefined) return;
    const all = (await Promise.resolve(b.list ? b.list(agentId) : [])) as PaneLike[];
    const p = all.find((x) => x.pane_id === paneId);
    if (p && p.mission_id !== mission) throw forbidden();
  }
  return new Proxy(base as object, {
    get(t, p) {
      if (Object.prototype.hasOwnProperty.call(own, p)) return (own as Record<PropertyKey, unknown>)[p];
      const v = Reflect.get(t, p, t);
      return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(t) : v;
    },
  }) as T;
}
