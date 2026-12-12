// Overlord trust-mode wiring (spec 012 design decisions 1, 2, 3, 6 and 7; tasks.md Contracts and HTTP shapes; T164).
// Builds the mode store (SOPs resolved from the overlord's skills dirs and fleet-memory skill items, mission.mode pushed to
// the mission's minions), recommendations, order grouping and the Advisor correlator; installs them as the chat trust
// projector; and sets the trust service (`mode`, `recommendations`, `audit`) on the mission web service, which
// mission/src/web/routes.ts reads through setService. Reached from missions.ts startMissions next to wireChangesOverlord.
import path from "node:path";

import { CoreError } from "@trellis/aux-sdk";

import { setTrustProjector } from "../../mission/src/chat/project.ts";
import { createCorrelator, type Correlator } from "../../mission/src/trust/correlate.ts";
import { onlineMinions } from "../../mission/src/plan/parse.ts";
import { createModes, type Modes, type ResolvedSop } from "../../mission/src/trust/modes.ts";
import { createOrderGrouping } from "../../mission/src/trust/orders.ts";
import { createRecommendations, type Recommendations } from "../../mission/src/trust/recommend.ts";
import type { SopInfo } from "../../mission/src/trust/api.ts";
import { loadSkills, parseSkillText, type Skill } from "../../skills/src/loader.ts";
import { parseSopSkill } from "../../skills/src/sop.ts";
import type { TrustConfig } from "./config.ts";
import type { FleetCorePort } from "./fleet.ts";
import { feedLocalMode, type Disposer } from "./wire_trust_minion.ts";

export interface TrustOverlordDeps {
  port: FleetCorePort;
  append: (events: Array<{ kind: string; payload: Record<string, unknown>; [k: string]: unknown }>) => Promise<unknown>;
  /** The mission web service (missions.web); the trust service is set on it as `trust`. */
  router: unknown;
  missions: unknown;
  tasks: unknown;
  chat: unknown;
  config: TrustConfig;
  onError: (err: unknown) => void;
  /** The overlord agents' skills directories (SOP skills live there). */
  skillsDirs?: string[];
  /** Fleet memory: approved skill items are SOP sources too. */
  memory?: { since(version: number, limit?: number): Array<{ kind: string; skill?: { name: string; files: Array<{ path: string; content: string }> } }> };
  /** The overlord turn port (the one the goal judge uses); without it there is no correlation turn. */
  runTurn?: (prompt: string) => Promise<string>;
  /** Ledger poll of the correlator in ms (default 1000). */
  pollMs?: number;
  correlateDebounceMs?: number;
}

export interface TrustOverlordHandle extends Disposer {
  /** D48: tells the machines that ran a mission's tasks that it ended (the mission.mode push with `ended: true`); once per mission. Returns the nodes told. */
  missionEnded(mission_id: string): Promise<string[]>;
  /** D48: on start, the same push for every mission that already ended, so panes left from earlier missions close too. */
  sweepEnded(): Promise<void>;
  modes: Modes;
  recommendations: Recommendations;
  correlator: Correlator | null;
}

type Ev = { seq: number; kind: string; ts?: string; node_id?: string; payload?: unknown; imported?: number; import_seq?: number };
type CorePort = FleetCorePort & {
  ledgerRead?: (from: number, limit: number) => Promise<Ev[]>;
  ledgerReadImported?: (from: number, limit: number) => Promise<Ev[]>;
};

const RECENT = 40;
const TRUST_CHAT_KINDS = new Set(["mission_recommendation", "mission_recommendation_done", "pane_action"]);
// A minion's broker writes approval_* with request_id only (audit.Approval has no mission or task), so MissionChat
// cannot place them; the order grouping joins them to the mission through the pane_action's approval_request_id.
const APPROVAL_KINDS = new Set(["approval_requested", "approval_decided", "approval_expired"]);

/** D48: the mission an overlord ledger event ends (it went done or failed, or was archived), else undefined. */
export function endedMissionOf(ev: { kind: string; payload?: unknown }): string | undefined {
  const p = (ev.payload && typeof ev.payload === "object" ? ev.payload : {}) as Record<string, unknown>;
  const id = typeof p.mission_id === "string" && p.mission_id ? p.mission_id : undefined;
  if (!id) return undefined;
  if (ev.kind === "mission_archived") return id;
  if (ev.kind === "mission_state_change" && (p.to === "done" || p.to === "failed")) return id;
  return undefined;
}

export interface EndPushDeps {
  /** The nodes that ran (or were given) the mission's tasks. */
  machines(mission_id: string): string[] | Promise<string[]>;
  /** The O2M mission.mode push to one node (the main machine goes straight to its own runner). */
  push(node: string, payload: Record<string, unknown>): Promise<unknown>;
  modeOf?(mission_id: string, node: string): string;
  onError(err: unknown): void;
  now?(): Date;
}

/** D48: the `ended` push of one mission, sent once to each machine that carried its tasks. */
export function createMissionEndPush(deps: EndPushDeps): { ended(mission_id: string): Promise<string[]> } {
  const sent = new Set<string>();
  return {
    async ended(mission_id) {
      if (sent.has(mission_id)) return [];
      sent.add(mission_id);
      const told: string[] = [];
      let nodes: string[] = [];
      try {
        nodes = [...new Set(await deps.machines(mission_id))];
      } catch (err) {
        deps.onError(err);
      }
      for (const node of nodes) {
        let mode = "operator";
        try {
          mode = deps.modeOf?.(mission_id, node) ?? mode;
        } catch {
          /* the mission may have no mode any more: the machine ignores it for an ended push */
        }
        try {
          // The mission.mode payload shape (core schema payloads/mission.mode.json) plus `ended`; the node reads only mission_id and ended.
          await deps.push(node, { mission_id, minion: node, mode, sop_names: [], sop_allow: [], set_by: "overlord", at: (deps.now?.() ?? new Date()).toISOString(), seq: 0, ended: true });
          told.push(node);
        } catch (err) {
          deps.onError(err);
        }
      }
      return told;
    },
  };
}

function asSkill(name: string, text: string): Skill {
  const p = parseSkillText(text);
  const v = p.frontmatter["version"];
  return { name: p.name || name, description: p.description, version: v === undefined ? null : String(v), pinned: false, path: "", files: [], frontmatter: p.frontmatter };
}

export function wireTrustOverlord(deps: TrustOverlordDeps): TrustOverlordHandle {
  const port = deps.port as CorePort;
  const missions = deps.missions as { store: never; record: never; get(p: { mission_id: string }): { mission: { objective?: string; interests?: string[] } } };
  const router = deps.router as { trust?: unknown };
  const onError = deps.onError;
  const append = deps.append as never;
  const now = () => new Date();

  // The overlord agents' skills dirs: <home>/skills of every live agent.created event (as passthrough.ts reads homes).
  const agentSkillsDirs = async (): Promise<string[]> => {
    const homes = new Map<string, string>();
    try {
      for (let from = 1; ; ) {
        const res = (await port.call("ledger.read", { from_seq: from, limit: 500, filter: { kinds: ["agent.created", "agent.removed"] } })) as { events?: Array<{ seq: number; kind: string; agent_id?: string; payload?: unknown }> };
        const page = Array.isArray(res?.events) ? res.events : [];
        for (const ev of page) {
          if (!ev.agent_id) continue;
          let p: Record<string, unknown> = {};
          try {
            p = (typeof ev.payload === "string" ? JSON.parse(ev.payload) : ev.payload ?? {}) as Record<string, unknown>;
          } catch {
            /* unreadable payload */
          }
          if (ev.kind === "agent.removed") homes.delete(ev.agent_id);
          else if (typeof p.home === "string" && p.home) homes.set(ev.agent_id, path.join(p.home, "skills"));
        }
        if (page.length < 500) break;
        from = page[page.length - 1]!.seq + 1;
      }
    } catch (e) {
      onError(e);
    }
    return [...homes.values()];
  };

  // SOPs: every skill with a sop_allow frontmatter, from the skills dirs and the fleet-memory skill items (memory wins).
  const loadAll = async (): Promise<Array<{ skill: Skill; err?: string }>> => {
    const out = new Map<string, { skill: Skill; err?: string }>();
    const put = (skill: Skill) => {
      try {
        if (parseSopSkill(skill)) out.set(skill.name, { skill });
      } catch (e) {
        out.set(skill.name, { skill, err: e instanceof Error ? e.message : String(e) });
      }
    };
    const dirs = new Set(deps.skillsDirs ?? []);
    for (const d of await agentSkillsDirs()) dirs.add(d);
    for (const dir of dirs) {
      try {
        for (const s of (await loadSkills(dir)).skills) put(s);
      } catch (e) {
        onError(e);
      }
    }
    for (const it of deps.memory?.since(0) ?? []) {
      const f = it.kind === "skill" ? it.skill?.files.find((x) => x.path === "SKILL.md" || x.path.endsWith("/SKILL.md")) : undefined;
      if (it.skill && f) put(asSkill(it.skill.name, f.content));
    }
    return [...out.values()];
  };
  const resolveSops = async (names: string[]): Promise<ResolvedSop[]> => {
    const all = await loadAll();
    return names.map((n) => {
      const hit = all.find((x) => x.skill.name === n && !x.err);
      if (!hit) throw new CoreError({ code: "E_BAD_REQUEST", message: `no SOP skill named ${n}` });
      const s = parseSopSkill(hit.skill)!;
      return { name: s.name, version: s.version, allow: s.allow };
    });
  };
  const listSops = async (): Promise<SopInfo[]> =>
    (await loadAll()).map(({ skill, err }) => {
      let entries = 0;
      try {
        entries = parseSopSkill(skill)?.allow.length ?? 0;
      } catch {
        /* reported through err */
      }
      return { name: skill.name, description: skill.description, version: skill.version ?? "", entries, valid: !err, ...(err ? { reason: err } : {}) };
    });

  // This node's id the way fleet.ts selfId finds it: fleet.status.node_id, else the core hello (the live core answers it there).
  const isSelf = async (node: string): Promise<boolean> => {
    const st = (await port.call("fleet.status", {}).catch(() => null)) as { node_id?: unknown } | null;
    const hello = typeof st?.node_id === "string" && st.node_id ? undefined : ((await port.hello?.().catch(() => undefined)) as { node_id?: unknown } | undefined);
    const id = typeof st?.node_id === "string" && st.node_id ? st.node_id : typeof hello?.node_id === "string" ? hello.node_id : "";
    return id !== "" && id === node;
  };

  const modes = createModes({
    append,
    missions: missions as never,
    resolveSops,
    // The main machine is no minion in the fleet: its mode goes straight to its own pane gate (wireTrustMinion local feed).
    push: async (minion, payload) => {
      if (await isSelf(minion)) return feedLocalMode("mission.mode", payload);
      return port.call("fleet.send", { kind: "mission.mode", to: minion, payload });
    },
    defaults: deps.config,
    now,
    canWork: async (minion) => (await isSelf(minion)) || onlineMinions(await port.call("fleet.status", {})).some((m) => m.node_id === minion),
  });

  // D48: a mission that ended (done, failed, archived): every machine that ran its tasks closes the mission's panes.
  const taskStore = (deps.tasks as { store?: { list(f: { mission_id: string }): Array<{ task_id: string; assignee: string }>; runs?(id: string): Array<{ claimed_by?: string }> } }).store;
  const endPush = createMissionEndPush({
    machines: (mission_id) => {
      const out = new Set<string>();
      for (const t of taskStore?.list({ mission_id }) ?? []) {
        if (t.assignee.startsWith("minion:")) out.add(t.assignee.slice("minion:".length));
        for (const r of taskStore?.runs?.(t.task_id) ?? []) if (r.claimed_by) out.add(r.claimed_by);
      }
      return [...out];
    },
    push: async (minion, payload) => {
      if (await isSelf(minion)) return feedLocalMode("mission.mode", payload);
      return port.call("fleet.send", { kind: "mission.mode", to: minion, payload });
    },
    modeOf: (id, minion) => modes.effective(id, minion),
    onError,
    now,
  });
  const sweepEnded = async (): Promise<void> => {
    const list = (deps.missions as { list?(o: { includeArchived: boolean }): { missions: Array<{ mission_id: string; state: string; archived?: unknown }> } }).list;
    if (!list) return;
    for (const m of list.call(deps.missions, { includeArchived: true }).missions) {
      if (m.state === "done" || m.state === "failed" || m.archived) await endPush.ended(m.mission_id).catch(onError);
    }
  };

  // Steer = the chat task.steer path: a task.steer to the node of the task's assignee.
  const steer = async (task_id: string, text: string) => {
    const t = (deps.tasks as { store?: { get(id: string): { assignee: string } | null } }).store?.get(task_id);
    if (!t?.assignee.startsWith("minion:")) return;
    await port.call("fleet.send", { kind: "task.steer", to: t.assignee.slice("minion:".length), payload: { task_id, text, by: "human:owner" } });
  };
  const recommendations = createRecommendations({ append, steer, now });
  const grouping = createOrderGrouping();
  setTrustProjector((ev, out, ctx, opts) => {
    recommendations.project(ev, out, ctx, opts);
    grouping.project(ev, out, ctx, opts);
  });

  // The order card's rows are decided by the browser through the core canvas route; the chat ApprovalsPort sees an
  // `order:` id only from the card itself, and must not send it to the overlord's admin-only approvals.decide.
  const ports = (deps.chat as { o?: { approvals?: { decide: (id: string, p: never) => Promise<unknown> } } } | undefined)?.o?.approvals;
  if (ports) {
    const orig = ports.decide.bind(ports);
    ports.decide = (id, p) => (id.startsWith("order:") ? Promise.resolve({ ok: true }) : orig(id, p));
  }

  // MissionChat keeps only its own kinds; the trust projector also reads recommendations and pane acts (order grouping),
  // so those events are kept on the chat's event list the same way (project.ts hands them to the trust projector).
  const c = deps.chat as { apply?: (ev: never) => Promise<boolean>; events?: unknown[]; seen?: Set<string>; o?: { publish?: (e: unknown) => void } } | undefined;
  if (c?.apply && c.events && c.seen) {
    const orig = c.apply.bind(c);
    c.apply = async (ev: never) => {
      const e = ev as { kind: string; event_id: string; payload?: Record<string, unknown> };
      if (TRUST_CHAT_KINDS.has(e.kind) && typeof e.payload?.mission_id === "string" && !c.seen!.has(e.event_id)) {
        c.seen!.add(e.event_id);
        c.events!.push(e);
        c.o?.publish?.({ event: "chat", mission_id: e.payload.mission_id });
        return true;
      }
      if (await orig(ev)) return true;
      if (APPROVAL_KINDS.has(e.kind) && typeof e.payload?.request_id === "string" && !c.seen!.has(e.event_id)) {
        c.seen!.add(e.event_id);
        c.events!.push(e);
        return true;
      }
      return false;
    };
  }

  // Ledger feed of the correlator and the recent-events window (own cursors, starting at the current end).
  const recent = new Map<string, unknown[]>();
  const pending = new Map<string, string>();
  const sopActs: Array<{ mid: string; t: number }> = [];
  let correlator: Correlator | null = null;
  const feed = (ev: Ev) => {
    const p = (ev.payload ?? {}) as Record<string, unknown>;
    const mid = typeof p.mission_id === "string" ? p.mission_id : undefined;
    if (mid) {
      const list = recent.get(mid) ?? [];
      list.push({ kind: ev.kind, ...(ev.node_id ? { node: ev.node_id } : {}), ...p });
      if (list.length > RECENT) list.shift();
      recent.set(mid, list);
    }
    if (mid) {
      const rid = typeof p.request_id === "string" ? p.request_id : typeof p.id === "string" ? p.id : undefined;
      if (ev.kind === "approval_requested" && rid) pending.set(rid, mid);
      else if ((ev.kind === "approval_decided" || ev.kind === "approval_expired") && rid) pending.delete(rid);
      const rule = typeof p.mode_rule === "string" ? p.mode_rule : "";
      if (ev.kind === "pane_action" && p.mode === "supervisor" && rule.startsWith("sop") && rule !== "sop_irreversible_unlisted") {
        const t = ev.ts ? Date.parse(ev.ts) : Date.now();
        sopActs.push({ mid, t: Number.isNaN(t) ? Date.now() : t });
        if (sopActs.length > 2000) sopActs.shift();
      }
    }
    correlator?.onEvent({ kind: ev.kind, payload: p });
  };
  if (deps.runTurn) {
    correlator = createCorrelator({
      runTurn: deps.runTurn,
      recent: (id) => recent.get(id) ?? [],
      mission: (id) => {
        try {
          return missions.get({ mission_id: id }).mission;
        } catch {
          return undefined;
        }
      },
      modeOf: (id, minion) => modes.effective(id, minion),
      append,
      now,
      ...(deps.correlateDebounceMs !== undefined ? { debounceMs: deps.correlateDebounceMs } : {}),
      log: (m) => onError(new Error(m)),
    });
  }
  // v1.2.0 M5a: core caps one ledger read at 500, so a single big read never found the head and the whole old ledger replayed at 500 a poll.
  // The head is one ledger.head call; without it (or for the replicated ledger, which has no head call) page forward once, feeding nothing.
  const pageToEnd = async (read: (from: number, limit: number) => Promise<Ev[]>, seqOf: (e: Ev) => number): Promise<number> => {
    let top = 0;
    for (;;) {
      const page = await read(top + 1, 500);
      const before = top;
      for (const e of page) top = Math.max(top, seqOf(e));
      if (page.length < 500 || top === before) return top;
    }
  };
  const ledgerHead = async (): Promise<number> => {
    try {
      const h = (await port.call("ledger.head", {})) as { seq?: unknown } | null;
      if (h && typeof h.seq === "number" && Number.isFinite(h.seq) && h.seq >= 0) return h.seq;
    } catch {
      /* no head call: page forward */
    }
    return pageToEnd((f, l) => port.ledgerRead!(f, l), (e) => e.seq);
  };
  let cursor = -1;
  let importCursor = -1;
  let busy: Promise<void> | null = null;
  const tick = async () => {
    if (cursor < 0 && port.ledgerRead) cursor = await ledgerHead();
    if (importCursor < 0 && port.ledgerReadImported) importCursor = await pageToEnd((f, l) => port.ledgerReadImported!(f, l), (e) => e.import_seq ?? 0);
    if (port.ledgerRead) for (const ev of await port.ledgerRead(cursor + 1, 500)) (cursor = Math.max(cursor, ev.seq), feed(ev));
    if (port.ledgerReadImported) for (const ev of await port.ledgerReadImported(importCursor + 1, 500)) (importCursor = Math.max(importCursor, ev.import_seq ?? 0), feed(ev));
  };
  const timer = setInterval(() => {
    busy ??= tick().catch(onError).finally(() => (busy = null));
  }, deps.pollMs ?? 1000);
  timer.unref?.();

  const call = (method: string) => (params?: Record<string, unknown>) => port.call(method, params ?? {});
  router.trust = {
    mode: {
      modes,
      listSops,
      counts: (id: string) => ({
        sop_acts_5m: sopActs.filter((a) => a.mid === id && a.t >= Date.now() - 300_000).length,
        pending_confirmations: [...pending.values()].filter((m) => m === id).length,
        open_recommendations: openRecs(id),
      }),
    },
    recommendations: { append, steer, now, recommendations },
    audit: { query: call("ledger.query"), verify: call("ledger.verify"), read: call("ledger.read"), head: call("ledger.head"),
      missions: {
        get: (id: string) => {
          try {
            return missions.get({ mission_id: id }).mission;
          } catch {
            return undefined;
          }
        },
      },
      tasks: { listIds: (id: string) => ((deps.tasks as { store?: { list(f: { mission_id: string }): Array<{ task_id: string }> } }).store?.list({ mission_id: id }) ?? []).map((t) => t.task_id) },
    },
  };
  const openRecs = (id: string): number => {
    const list = recent.get(id) ?? [];
    const done = new Set(list.filter((e) => (e as { kind: string }).kind === "mission_recommendation_done").map((e) => (e as { rec_id: string }).rec_id));
    return list.filter((e) => (e as { kind: string }).kind === "mission_recommendation" && !done.has((e as { rec_id: string }).rec_id)).length;
  };

  const handle = (async () => {
    if (timer) clearInterval(timer);
    await busy;
    setTrustProjector(null);
    delete router.trust;
  }) as TrustOverlordHandle;
  handle.missionEnded = (id) => endPush.ended(id);
  handle.sweepEnded = sweepEnded;
  handle.modes = modes;
  handle.recommendations = recommendations;
  handle.correlator = correlator;
  return handle;
}
