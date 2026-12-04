// R111 (Kheira v1.0.4): the leftovers finder and the clean-up service for one machine, and the overlord's view over all machines.
// Rules (CHANGELOG R111, R68): dead references (they point at nothing) are cleared by Kheira itself; a live app a finished mission
// left open is closed only on the owner's yes; an app the owner opened or a tab he attached only when he names it. No page button:
// the agent tool `cleanup` (tools/src/cleanup.ts) calls these through the routes in web/routes.ts.

import type {
  CleanReport,
  CleanRequest,
  CleanupRecord,
  ClearedItem,
  Leftover,
  LeftoverClearers,
  LeftoverKind,
  LeftoverSources,
  LeftoversReport,
  LeftoversService,
  LocalLeftovers,
  MachineLeftovers,
} from "./types.ts";

const HISTORY_MAX = 500;

function idOf(machine: string, kind: LeftoverKind, ref: string): string {
  return `${machine}:${kind}:${ref}`;
}

/** Finds every leftover on this machine from the node's own stores, as plain-words items. Pure over the sources. */
export async function findLeftovers(src: LeftoverSources, clearers: LeftoverClearers): Promise<Leftover[]> {
  const out: Leftover[] = [];
  const now = (src.now ?? Date.now)();
  const live = await src.livePanes();
  const add = (kind: LeftoverKind, ref: string, dead: boolean, text: string, extra: Partial<Leftover> = {}): void => {
    if (!clearers[kind]) return;
    out.push({ id: idOf(src.machine, kind, ref), kind, machine: src.machine, dead, opened_by: "mission", text, ref, ...extra });
  };

  for (const c of (await src.missionCards?.()) ?? []) {
    if (!c.pane_id || !c.finished || c.pane_live === null) continue;
    if (c.pane_live ?? live.has(c.pane_id)) continue;
    const name = c.mission_name ? `"${c.mission_name}"` : c.mission_id;
    add("card_pane", c.card_id, true, `Finished mission ${name} still lists a window that was closed long ago.`, { mission_id: c.mission_id });
  }
  for (const s of (await src.canvasSlots?.()) ?? []) {
    if (s.pane_live === null || (s.pane_live ?? live.has(s.pane_id))) continue;
    add("canvas_slot", s.slot_id ?? s.pane_id, true, `${s.label ?? "A canvas slot"} still points at a window that is gone (${s.pane_id}).`);
  }
  for (const r of (await src.paneRows?.()) ?? []) {
    if (r.pane_live === null || (r.pane_live ?? live.has(r.pane_id))) continue;
    add("minion_pane_row", r.row_id ?? r.pane_id, true, `${r.label ?? "This machine's window list"} still has a row for a window that is gone (${r.pane_id}).`);
  }
  for (const s of (await src.sessions?.()) ?? []) {
    const word = s.kind === "explore" ? "exploring" : "watching";
    const noPane = s.pane_id !== undefined && !live.has(s.pane_id);
    const late = now > s.started_ms + s.limit_ms;
    if (noPane) add(s.kind === "explore" ? "explore_session" : "watch_session", s.session_id, true, `A ${word} session is still listed but its window is gone.`);
    else if (late) add(s.kind === "explore" ? "explore_session" : "watch_session", s.session_id, true, `A ${word} session ran past its time limit and is still listed.`);
  }
  for (const a of (await src.approvals?.()) ?? []) {
    if (a.ended) add("approval", a.request_id, true, "An approval is still waiting for a request that already ended.");
  }
  for (const c of (await src.chats?.()) ?? []) {
    if (c.working && !c.running_turn) add("chat_working", c.chat_id, true, "A chat says it is working but nothing is running.");
  }
  for (const a of (await src.missionApps?.()) ?? []) {
    if (!live.has(a.pane_id)) continue; // a gone pane is a dead reference, handled above, never "closed"
    if (a.opened_by === "mission") {
      if (!a.finished) continue; // a running mission still uses its app
      add("mission_app", a.pane_id, false, `${a.label} is still open from a finished mission.`, { mission_id: a.mission_id });
    } else {
      const who = a.opened_by === "owner" ? "You opened" : "You attached";
      add("mission_app", a.pane_id, false, `${who} ${a.label}; it closes only if you name it.`, { opened_by: a.opened_by });
    }
  }
  return out;
}

export interface LocalLeftoversOptions {
  sources: LeftoverSources;
  clearers: LeftoverClearers;
  /** Persists each clear (the node appends it to the ledger). Called once per cleared item. */
  record?: (r: CleanupRecord) => void | Promise<void>;
  now?: () => number;
}

export function createLocalLeftovers(opts: LocalLeftoversOptions): LocalLeftovers {
  const machine = opts.sources.machine;
  const now = opts.now ?? Date.now;
  const history: CleanupRecord[] = [];

  async function remember(item: Leftover, by: string, auto: boolean): Promise<void> {
    const rec: CleanupRecord = { at: new Date(now()).toISOString(), by, machine, kind: item.kind, id: item.id, text: item.text, auto };
    history.push(rec);
    if (history.length > HISTORY_MAX) history.splice(0, history.length - HISTORY_MAX);
    try {
      await opts.record?.(rec);
    } catch {
      // the record sink failing must not undo a clear that already happened
    }
  }

  const list = (): Promise<Leftover[]> => findLeftovers(opts.sources, opts.clearers);
  const summary = (item: Leftover): ClearedItem => ({ id: item.id, machine, kind: item.kind, text: item.text });

  async function sweep(): Promise<ClearedItem[]> {
    const cleared: ClearedItem[] = [];
    for (const item of await list()) {
      if (!item.dead) continue; // R68: a live app is never closed automatically
      try {
        await opts.clearers[item.kind]!(item);
      } catch {
        continue; // tried again at the next sweep; not recorded
      }
      await remember(item, "kheira", true);
      cleared.push(summary(item));
    }
    return cleared;
  }

  async function clean(req: CleanRequest): Promise<CleanReport> {
    const fresh = new Map((await list()).map((i) => [i.id, i]));
    const named = new Set(req.named ?? []);
    const report: CleanReport = { cleared: [], skipped: [] };
    for (const id of [...new Set(req.ids)]) {
      const item = fresh.get(id);
      if (!item) {
        report.skipped.push({ id, reason: "not a leftover any more (already cleared, or the app is in use)" });
        continue;
      }
      if (!item.dead) {
        if (item.opened_by !== "mission" && !named.has(id)) {
          report.skipped.push({ id, reason: "you opened or attached this; it is closed only when you have named it" });
          continue;
        }
        if (req.approved !== true) {
          report.skipped.push({ id, reason: "a live app needs the owner's yes first" });
          continue;
        }
      }
      try {
        await opts.clearers[item.kind]!(item);
      } catch (err) {
        report.skipped.push({ id, reason: `could not clear it: ${err instanceof Error ? err.message : String(err)}` });
        continue;
      }
      await remember(item, req.by, false);
      report.cleared.push(summary(item));
    }
    return report;
  }

  return { machine, list, clean, sweep, history: () => history.slice() };
}

export interface LeftoversServiceOptions {
  local: LocalLeftovers;
  /** The other machines (overlord only): each answers for itself. */
  remotes?: () => MachineLeftovers[] | Promise<MachineLeftovers[]>;
  /** Persists clears done on other machines (this machine's own are recorded by `local`). */
  record?: (r: CleanupRecord) => void | Promise<void>;
  now?: () => number;
}

/** Overlord (or a lone minion): every machine's leftovers grouped by machine, and one clean that goes to the right machine. */
export function createLeftoversService(opts: LeftoversServiceOptions): LeftoversService {
  const now = opts.now ?? Date.now;
  const remoteHistory: CleanupRecord[] = [];
  const machines = async (): Promise<MachineLeftovers[]> => {
    let others: MachineLeftovers[] = [];
    try {
      others = (await opts.remotes?.()) ?? [];
    } catch {
      // the other machines cannot be listed right now; this machine still answers
    }
    return [opts.local, ...others];
  };

  async function list(): Promise<LeftoversReport> {
    const groups = await Promise.all(
      (await machines()).map(async (m) => {
        try {
          return { machine: m.machine, ok: true, items: await m.list() };
        } catch (err) {
          return { machine: m.machine, ok: false, error: err instanceof Error ? err.message : String(err), items: [] as Leftover[] };
        }
      }),
    );
    return { machines: groups };
  }

  async function clean(req: CleanRequest): Promise<CleanReport> {
    const out: CleanReport = { cleared: [], skipped: [] };
    const all = await machines();
    const byMachine = new Map<string, string[]>();
    for (const id of req.ids) {
      const m = all.find((x) => id.startsWith(`${x.machine}:`));
      if (!m) {
        out.skipped.push({ id, reason: "no such machine" });
        continue;
      }
      byMachine.set(m.machine, [...(byMachine.get(m.machine) ?? []), id]);
    }
    for (const m of all) {
      const ids = byMachine.get(m.machine);
      if (!ids) continue;
      try {
        const r = await m.clean({ ...req, ids, ...(req.named ? { named: req.named.filter((n) => ids.includes(n)) } : {}) });
        out.cleared.push(...r.cleared);
        out.skipped.push(...r.skipped);
        if (m !== opts.local) {
          for (const c of r.cleared) {
            const rec: CleanupRecord = { at: new Date(now()).toISOString(), by: req.by, machine: c.machine, kind: c.kind, id: c.id, text: c.text, auto: false };
            remoteHistory.push(rec);
            if (remoteHistory.length > HISTORY_MAX) remoteHistory.splice(0, remoteHistory.length - HISTORY_MAX);
            try { await opts.record?.(rec); } catch { /* the clear already happened */ }
          }
        }
      } catch (err) {
        const why = err instanceof Error ? err.message : String(err);
        for (const id of ids) out.skipped.push({ id, reason: `${m.machine} did not answer: ${why}` });
      }
    }
    return out;
  }

  return { list, clean, history: () => [...opts.local.history(), ...remoteHistory] };
}
