// R76 (v0.11.2) fast skill router, WATCH ONLY (card jevroute; docs/fast-decisions.md). Owner's words (CHANGELOG R76): JEV "can
// help to select and execute it without much delay". This card only watches: it records what the fast path WOULD have picked and
// whether the big model agreed, so the owner can switch it on later from real numbers. Nothing the owner sees changes.
//
// Where it runs: on the machine that runs the turn, because that machine's learned skills live there (the overlord's own Agent Chat
// turn in wire_ui_overlord.ts, a minion's agent_turn in wire_ui_minion.ts). `wrap(run)` returns the same turn runner:
//   - it starts the router AFTER the turn has started, next to it, with its own 1.5 s limit; the turn is never awaited for it;
//   - it NEVER runs a skill or any tool (the router only guesses; the shadow only compares);
//   - it watches the turn's tool events (wire_turns.ts observeSessionEvents) for the big model's own run_skill / app_op calls;
//   - after the reply is on its way it records one `fast_decision` (use route, outcome shadow, agree true/false) and keeps the
//     per-jev-version count in <aux state dir>/fast-shadow.json.
// Settings: fast.json mode off = this file does nothing; shadow only watches.
//
// Mode ON (card jevact, CHANGELOG R76 "select and execute it without much delay"): a confident pick of a learned skill (its slots are
// all filled: a learned skill has none) is run through the SAME run_skill tool (tools/src/run_skill.ts) with this turn's agent id, so the
// trust mode, the gates and the owner's approvals apply unchanged; in Apprentice the run still waits for the owner's OK and the approval
// text ends "(picked by fast path, 0.3 s)". The reply is a template line, no big model. A run that fails part way hands the turn to the
// big model with one line about the failed step; a skill the router only considered is named to the big model in one line. "redo" right
// after a fast reply reruns the request on the big model and counts a miss; 2 misses turn the fast path off for that skill. A pick made
// by JEV acts only while fast-shadow.json shows 95% agreement over 50 cases for the jev model in use (mission/src/fast/api.ts).
import { atomicWriteJsonSync } from "@trellis/aux-sdk";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { classifyAction } from "../../pane/src/driver/safety.ts";
import { driversForApp } from "../../skills/src/driver.ts";
import { loadSkills } from "../../skills/src/loader.ts";
import { parseSkillText } from "../../mission/src/learn/skillfile.ts";
import { isHeld, type HoldRead } from "../../mission/src/learn/health_guard.ts";
import { skillHash } from "../../aux-sdk/src/fingerprint.ts";
import { agreementGate } from "../../mission/src/fast/api.ts";
import { createRouter, type RouteCandidate, type RoutePick, type RouteResult, type RouterDeps } from "../../mission/src/fast/router.ts";
import { runSkillTool } from "../../tools/src/run_skill.ts";
import type { PaneToolHost } from "../../tools/src/pane.ts";
import type { TurnEvent } from "./wire_turns.ts";

export const FAST_SHADOW_FILE = "fast-shadow.json";

// ----------------------------------------------------------------------------------------------------------- candidates

/** True when clicking something with this name would be irreversible (pay, delete, send, accept terms, an unknown form submit). */
export function irreversibleLabel(label: string): boolean {
  if (!label.trim()) return false;
  try {
    return classifyAction({ kind: "click", target: { role: "button", name: label, label } }).irreversibleClass !== "none";
  } catch {
    return true; // when in doubt the skill is not offered
  }
}

const idSafe = (s: string): string => s.replace(/[^A-Za-z0-9_.:/~+-]+/g, "_").slice(0, 120);
const oneLine = (s: string): string => s.replace(/\s+/g, " ").trim().slice(0, 200);

export interface CandidateSourceOptions {
  /** The node's shared skills folder (<aux state>/skills). */
  skillsDir: string;
  /** The apps open on this machine (origins or `desktop:<name>`): their read ops are candidates too. */
  openApps?: () => readonly string[] | Promise<readonly string[]>;
  /** Read again at most this often (ms). Default 3000, like the op lists. */
  ttlMs?: number;
  now?: () => number;
  /**
   * C14 (docs/78-v110-design.md 5.4 point 2): the hold read of skill_health (health_guard.ts holdReader). A learned skill that
   * failed the same way twice with nothing changed is not a candidate, so the fast path never picks it. Absent = none held.
   */
  hold?: HoldRead;
}

/** The learned skills and the R75 read ops of the open apps, as the router's candidates. Never throws: a bad folder is an empty list. */
export function createCandidateSource(o: CandidateSourceOptions): () => Promise<RouteCandidate[]> {
  const ttl = o.ttlMs ?? 3000;
  const now = o.now ?? Date.now;
  let at = Number.NEGATIVE_INFINITY;
  let cached: RouteCandidate[] = [];
  let inflight: Promise<RouteCandidate[]> | null = null;

  async function load(): Promise<RouteCandidate[]> {
    const out: RouteCandidate[] = [];
    let names: string[] = [];
    try {
      names = await fs.readdir(o.skillsDir);
    } catch {
      names = [];
    }
    for (const dir of names.sort()) {
      let text = "";
      try {
        text = await fs.readFile(path.join(o.skillsDir, dir, "SKILL.md"), "utf8");
      } catch {
        continue;
      }
      const parsed = parseSkillText({ id: dir, text });
      if (!parsed) continue;
      // C14: never offer a held skill (the same rule as an agent's run; a changed skill text lifts the hold)
      if (o.hold && isHeld(o.hold, dir, now(), { skill_hash: skillHash(text, "learned") })) continue;
      const labels: string[] = [];
      for (const s of parsed.data.steps) if ((s.kind === "click" || s.kind === "select") && s.target?.name) labels.push(s.target.name);
      const fm = /^description:\s*(.+)$/m.exec(/^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1] ?? "");
      out.push({ id: idSafe(dir), name: parsed.data.name, kind: "skill", description: oneLine(fm?.[1]?.replace(/^["']|["']$/g, "") || parsed.info.title), labels, ...(parsed.data.app?.origin ? { app: parsed.data.app.origin } : {}) });
    }
    let apps: readonly string[] = [];
    try {
      apps = (await o.openApps?.()) ?? [];
    } catch {
      apps = [];
    }
    if (apps.length > 0) {
      try {
        const { skills } = await loadSkills(o.skillsDir);
        const seen = new Set<string>();
        for (const app of apps) {
          for (const d of driversForApp(skills as unknown[], app)) {
            for (const op of d.read_ops) {
              const x = op as { name?: unknown; description?: unknown } | null;
              if (!x || typeof x.name !== "string" || !x.name) continue;
              const id = idSafe(`op:${app.replace(/^https?:\/\//, "")}/${x.name}`);
              if (seen.has(id)) continue;
              seen.add(id);
              out.push({ id, name: x.name, kind: "op", description: oneLine(typeof x.description === "string" ? x.description : `read ${x.name}`) });
            }
          }
        }
      } catch {
        /* no ops this time */
      }
    }
    return out;
  }

  return async () => {
    if (now() - at < ttl) return cached;
    inflight ??= load()
      .then((c) => ((cached = c), (at = now()), c))
      .catch(() => cached)
      .finally(() => {
        inflight = null;
      });
    return inflight;
  };
}

// ------------------------------------------------------------------------------------------------------------ the shadow

/** Which skills / ops the big model ran in this turn: its run_skill calls (args.name) and app_op calls (args.op). Names, lower-cased. */
export function ranByBigModel(events: readonly TurnEvent[]): string[] {
  const out: string[] = [];
  for (const ev of events) {
    if (ev.type !== "tool_execution_start") continue;
    const d = ev.data ?? {};
    const args = (d["args"] && typeof d["args"] === "object" ? d["args"] : {}) as Record<string, unknown>;
    if (d["tool"] === "run_skill" && typeof args["name"] === "string") out.push(args["name"].trim().toLowerCase());
    else if (d["tool"] === "app_op" && typeof args["op"] === "string") out.push(args["op"].trim().toLowerCase());
  }
  return out;
}

/** "Maps: show cloud layer" and "show cloud layer" name the same skill. */
function sameName(ran: string, name: string): boolean {
  const n = name.trim().toLowerCase();
  return ran === n || ran.endsWith(`: ${n}`);
}

export interface ShadowBucket {
  cases: number;
  agrees: number;
  /** Times the owner said "redo" right after a fast reply for this skill (card jevact). */
  misses?: number;
  /** True after 2 misses: the fast path no longer runs this skill. Only the owner's own settings page can undo it (card jevui). */
  off?: boolean;
}
export const FAST_MISSES_OFF = 2;
export interface ShadowCounts extends ShadowBucket {
  /** The jev model version these numbers belong to; a different version starts a new count. */
  version: string;
  since: string;
  skills: Record<string, ShadowBucket>;
  /** Picks that came from the exact-name rung (no JEV call): kept apart, they do not depend on a jev version. */
  exact: ShadowBucket;
}

export function readShadowCounts(file: string): ShadowCounts | null {
  try {
    const j = JSON.parse(readFileSync(file, "utf8")) as Partial<ShadowCounts>;
    if (typeof j.version !== "string" || typeof j.cases !== "number" || typeof j.agrees !== "number") return null;
    const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : 0);
    const skills: Record<string, ShadowBucket> = {};
    for (const [k, v] of Object.entries(j.skills ?? {})) skills[k] = { cases: num(v?.cases), agrees: num(v?.agrees), ...(num(v?.misses) > 0 ? { misses: num(v?.misses) } : {}), ...(v?.off === true ? { off: true } : {}) };
    return { version: j.version, since: typeof j.since === "string" ? j.since : "", cases: num(j.cases), agrees: num(j.agrees), skills, exact: { cases: num(j.exact?.cases), agrees: num(j.exact?.agrees) } };
  } catch {
    return null;
  }
}

function bump(b: ShadowBucket, agree: boolean): void {
  b.cases++;
  if (agree) b.agrees++;
}

/** Reasons that are about the line to JEV, not about a decision: they are not counted as the router being right or wrong. */
const NOT_A_DECISION = new Set(["timeout", "error", "off", "sensitive", "cap", "no_egress", "bad_request", "malformed", "rate_limited", "server_error", "no_key", "unknown_model", "empty"]);

/**
 * Reads fast-shadow.json, lets `change` edit it and writes it back. A new jev version starts a new count, but what the owner
 * told us per skill (misses, off) is kept. Never throws: the numbers are a convenience.
 */
export function updateShadow(stateDir: string, now: () => number, model: string, exact: boolean, change: (c: ShadowCounts) => void): void {
  try {
    const file = path.join(stateDir, FAST_SHADOW_FILE);
    const old = readShadowCounts(file);
    let c: ShadowCounts;
    if (old && (old.version === model || exact)) c = old;
    else {
      const skills: Record<string, ShadowBucket> = {};
      for (const [k, v] of Object.entries(old?.skills ?? {})) if (v.misses || v.off) skills[k] = { cases: 0, agrees: 0, ...(v.misses ? { misses: v.misses } : {}), ...(v.off ? { off: true } : {}) };
      c = { version: model, since: new Date(now()).toISOString(), cases: 0, agrees: 0, skills, exact: old?.exact ?? { cases: 0, agrees: 0 } };
    }
    change(c);
    atomicWriteJsonSync(file, c);
  } catch {
    /* the numbers are a convenience */
  }
}

/** The parts of this machine that mode "on" uses to run a skill. */
export interface FastActDeps {
  /** The agent id of this machine's turns ("overlord" on the main machine, the machine's agent on a minion). */
  agent: () => string | undefined | Promise<string | undefined>;
  /** The panes open on this machine (rows with pane_id, app, agent_id). */
  panes: () => ReadonlyArray<Record<string, unknown>>;
  /** The pane controller: the host the run_skill tool of the agent uses. */
  host: () => Pick<PaneToolHost, "act"> | null | undefined;
  /** How this machine is called in the reply. */
  machine?: () => string;
}

export interface FastRouteDeps {
  /** fast.json as read now. */
  settings: () => { mode: "off" | "shadow" | "on" };
  /** What mode "on" needs to act (card jevact). Without it mode "on" only watches, like "shadow". */
  act?: FastActDeps;
  router: { route(message: string): Promise<RouteResult>; routeDetailed?(message: string): Promise<RouteResult> };
  /** wire_turns.ts observeSessionEvents. */
  observe: (session_id: string, cb: (ev: TurnEvent) => void) => () => void;
  /** Audit (the core's `fast_decision` kind). Failures never reach the turn. */
  append: (kind: string, payload: Record<string, unknown>) => unknown | Promise<unknown>;
  /** The aux state dir: fast-shadow.json lives there. Without it only the audit event is written. */
  stateDir?: string;
  /** The jev model version that last answered (the router's choose wrapper keeps it). Default "jev-latest". */
  model?: () => string | undefined;
  now?: () => number;
}

export interface FastRoute {
  /** The same turn runner, watched. The reply, its text and its timing are the turn's own. */
  wrap<R extends { prompt: string; session_id: string }>(run: (req: R) => Promise<string>): (req: R) => Promise<string>;
  /** Resolves when every recording started so far is written (tests; the turn never waits for it). */
  idle(): Promise<void>;
}

export function createFastRoute(deps: FastRouteDeps): FastRoute {
  const pending = new Set<Promise<void>>();
  let unknownKind = false;

  async function record(req: { prompt: string }, events: readonly TurnEvent[], routed: Promise<RouteResult>, outcome: "shadow" | "fell_back" = "shadow"): Promise<void> {
    const r = await routed;
    const ran = ranByBigModel(events);
    let decided = "none";
    let agree: boolean;
    let exact = false;
    let confidence = 0;
    let margin = 0;
    let reason: string | undefined;
    if ("pick" in r) {
      decided = r.pick.id;
      agree = ran.some((x) => sameName(x, r.pick.name));
      exact = r.via === "exact";
      confidence = r.confidence;
      margin = r.margin;
    } else {
      if (NOT_A_DECISION.has(r.reason)) return;
      if (r.reason === "no_candidates" && ran.length === 0) return; // nothing to say about a chat that asks for no skill
      agree = ran.length === 0;
      reason = r.reason;
    }
    const model = deps.model?.() ?? "jev-latest";
    const skillName = "pick" in r ? r.pick.name : ran[0] ?? "";
    if (deps.stateDir) {
      updateShadow(deps.stateDir, deps.now ?? Date.now, model, exact, (c) => {
        if (exact) bump(c.exact, agree);
        else bump(c, agree);
        if (skillName) bump((c.skills[skillName] ??= { cases: 0, agrees: 0 }), agree);
      });
    }
    if (unknownKind) return;
    try {
      await deps.append("fast_decision", {
        use: "route",
        decided,
        confidence,
        margin,
        jev_model: exact ? "exact" : model,
        outcome,
        agree,
        ...(reason ? { fallback_reason: reason } : {}),
      });
    } catch (err) {
      if (/kind/i.test(String((err as Error)?.message ?? ""))) unknownKind = true; // an older core does not know the kind
    }
  }

  // ---------------------------------------------------------------------------------------------- mode on (card jevact)

  /** "redo" (the whole message) or "重做". */
  const isRedo = (text: string): boolean => /^\s*(redo|重做)\s*[.!。！]*\s*$/i.test(text);
  /** The last fast reply of each chat session: what "redo" reruns. */
  const lastFast = new Map<string, { prompt: string; skill: string }>();
  const modelNow = (): string => deps.model?.() ?? "jev-latest";
  const clock = (): number => (deps.now ?? Date.now)();
  const secs = (ms: number): string => (Math.max(0, ms) / 1000).toFixed(1);

  function recordMiss(skill: string): void {
    if (!deps.stateDir) return;
    updateShadow(deps.stateDir, clock, modelNow(), false, (c) => {
      const b = (c.skills[skill] ??= { cases: 0, agrees: 0 });
      b.misses = (b.misses ?? 0) + 1;
      if (b.misses >= FAST_MISSES_OFF) b.off = true;
    });
  }

  const audit = async (payload: Record<string, unknown>): Promise<void> => {
    if (unknownKind) return;
    try {
      await deps.append("fast_decision", { use: "route", ...payload });
    } catch (err) {
      if (/kind/i.test(String((err as Error)?.message ?? ""))) unknownKind = true;
    }
  };

  /** Why a pick may not be run by the fast path now (null = it may). */
  function refuse(pick: RoutePick, via: "exact" | "jev"): string | null {
    if (!deps.act || !deps.stateDir) return "no_act";
    if (pick.kind !== "skill") return "op_not_run"; // a read op has slots to fill: the big model does it
    const counts = readShadowCounts(path.join(deps.stateDir, FAST_SHADOW_FILE));
    if (counts?.skills[pick.name]?.off) return "skill_off";
    if (via === "jev" && !agreementGate(counts, modelNow()).ok) return "not_proven"; // the watched numbers no longer allow it
    return null;
  }

  async function paneFor(pick: RoutePick, agent: string): Promise<string | undefined> {
    if (!pick.app || !deps.act) return undefined;
    const rows = deps.act.panes().filter((r) => typeof r["pane_id"] === "string" && r["pane_id"] && r["app"] === pick.app);
    const own = rows.find((r) => r["agent_id"] === agent) ?? rows.find((r) => typeof r["agent_id"] !== "string" || !r["agent_id"]);
    return typeof own?.["pane_id"] === "string" ? own["pane_id"] : undefined;
  }

  /** Runs the picked skill through the run_skill tool. Resolves with the reply, or with the note the big model starts from. */
  async function act<R extends { prompt: string; session_id: string }>(req: R, pick: RoutePick, r: Extract<RouteResult, { pick: RoutePick }>, routeMs: number): Promise<{ reply: string } | { note: string } | { skip: true }> {
    const agent = await Promise.resolve(deps.act!.agent()).catch(() => undefined);
    const host = deps.act!.host();
    if (!agent || !host) return { skip: true };
    const pane_id = await paneFor(pick, agent);
    if (!pane_id) return { skip: true };
    const tool = runSkillTool(() => host as PaneToolHost, (e) => { throw e; }, { toolset: "pane", policy: () => null, parallelSafe: false });
    const intent = `skill: ${pick.name.slice(0, 70)} (picked by fast path, ${secs(routeMs)} s)`;
    const t0 = clock();
    let out: { text: string; isError?: boolean; details?: Record<string, unknown> };
    try {
      out = (await tool.run({ pane_id, name: pick.name, intent }, { agentId: agent, sessionId: req.session_id, workspace: "" } as never, new AbortController().signal)) as typeof out;
    } catch (err) {
      out = { text: String((err as Error)?.message ?? err), isError: true, details: { ok: false, error: { code: (err as { code?: string })?.code ?? "E_ACT", message: String((err as Error)?.message ?? err) } } };
    }
    const took = clock() - t0;
    const steps = [...out.text.matchAll(/^step (\d+) /gm)].length;
    if (!out.isError) {
      const machine = deps.act!.machine?.() || "this machine";
      void audit({ decided: pick.id, confidence: r.confidence, margin: r.margin, jev_model: r.via === "exact" ? "exact" : modelNow(), latency_ms: Math.round(routeMs), outcome: "acted" });
      lastFast.set(req.session_id, { prompt: req.prompt, skill: pick.name });
      return { reply: `${machine} agent: ran "${pick.name}" (${steps} steps, ${secs(took)} s). ⚡ fast path - say "redo" to have the full agent do it.` };
    }
    const err = (out.details?.["error"] ?? {}) as { code?: string; message?: string };
    const step = typeof out.details?.["step"] === "number" ? (out.details["step"] as number) : steps;
    void audit({ decided: pick.id, confidence: r.confidence, margin: r.margin, jev_model: r.via === "exact" ? "exact" : modelNow(), latency_ms: Math.round(routeMs), outcome: "fell_back", fallback_reason: "run_failed" });
    if (/^approval_(denied|expired|timeout)$/.test(err.code ?? "")) {
      // the owner said no (or did not answer): asking again through the big model would be asking twice
      const machine = deps.act!.machine?.() || "this machine";
      return { reply: `${machine} agent: stopped "${pick.name}" at step ${step}: ${err.code === "approval_denied" ? "you did not approve it" : "the approval was not answered in time"}.` };
    }
    return { note: `fast path ran "${pick.name}" and step ${step} failed: ${String(err.message ?? out.text).replace(/\s+/g, " ").slice(0, 200)}` };
  }

  async function onTurn<R extends { prompt: string; session_id: string }>(run: (req: R) => Promise<string>, req: R): Promise<string> {
    const t0 = clock();
    const r: RouteResult = await Promise.resolve()
      .then(() => (deps.router.routeDetailed ? deps.router.routeDetailed(req.prompt) : deps.router.route(req.prompt)))
      .catch((): RouteResult => ({ none: true, reason: "error" }));
    const routeMs = clock() - t0;
    let hint = "";
    if ("pick" in r) {
      const why = refuse(r.pick, r.via);
      if (!why) {
        const done = await act(req, r.pick, r, routeMs);
        if ("reply" in done) return done.reply;
        if ("note" in done) return run({ ...req, prompt: `${done.note}\n${req.prompt}` });
      } else if (why !== "not_proven" && why !== "no_act") hint = `fast path considered "${r.pick.name}" at ${r.confidence.toFixed(2)}`;
    } else if (r.considered) hint = `fast path considered "${r.considered.name}" at ${r.considered.confidence.toFixed(2)}`;
    // the big model's turn, as today (with one line so it does not search again); it is still compared with the pick
    const events: TurnEvent[] = [];
    let unwatch = (): void => {};
    try {
      unwatch = deps.observe(req.session_id, (ev) => void events.push(ev));
    } catch {
      /* no events */
    }
    let reply: string;
    try {
      reply = await run(hint ? { ...req, prompt: `${hint}\n${req.prompt}` } : req);
    } finally {
      unwatch();
    }
    const p: Promise<void> = record(req, events, Promise.resolve(r), "fell_back")
      .catch(() => undefined)
      .finally(() => void pending.delete(p));
    pending.add(p);
    return reply;
  }

  return {
    wrap(run) {
      return async (req) => {
        if (typeof req.prompt === "string" && isRedo(req.prompt)) {
          const last = lastFast.get(req.session_id);
          if (last) {
            // "redo": the full agent does the original request, and the skill gets a miss
            lastFast.delete(req.session_id);
            recordMiss(last.skill);
            void audit({ decided: last.skill, jev_model: modelNow(), outcome: "fell_back", fallback_reason: "redo", agree: false });
            return run({ ...req, prompt: last.prompt });
          }
        }
        lastFast.delete(req.session_id); // only the message right after a fast reply can be "redone"
        let mode: "off" | "shadow" | "on" = "off";
        try {
          mode = deps.settings().mode;
        } catch {
          /* off */
        }
        if (mode === "off" || typeof req.prompt !== "string" || !req.prompt.trim()) return run(req);
        if (mode === "on" && deps.act) return onTurn(run, req);
        const events: TurnEvent[] = [];
        let unwatch = (): void => {};
        try {
          unwatch = deps.observe(req.session_id, (ev) => void events.push(ev));
        } catch {
          /* no events: the shadow then sees no skill run */
        }
        const turn = run(req); // the turn starts first, untouched
        const routed: Promise<RouteResult> = Promise.resolve()
          .then(() => deps.router.route(req.prompt))
          .catch((): RouteResult => ({ none: true, reason: "error" }));
        let reply: string;
        try {
          reply = await turn;
        } catch (err) {
          unwatch();
          void routed;
          throw err;
        }
        unwatch();
        const p: Promise<void> = record(req, events, routed)
          .catch(() => undefined)
          .finally(() => void pending.delete(p));
        pending.add(p);
        return reply;
      };
    },
    async idle() {
      while (pending.size > 0) await Promise.all([...pending]);
    },
  };
}

// ----------------------------------------------------------------------------------------------------------- production

/** Builds the router on top of a JEV decider (fast.ts createFastDecider) and remembers the model version that answered. */
export function createRouteFast(o: {
  decider: { choose(q: never): Promise<unknown>; yesno(q: never): Promise<unknown> };
  candidates: RouterDeps["candidates"];
  limitMs?: number;
}): { router: { route(message: string): Promise<RouteResult>; routeDetailed?(message: string): Promise<RouteResult> }; model: () => string | undefined } {
  let model: string | undefined;
  const router = createRouter({
    candidates: o.candidates,
    irreversible: irreversibleLabel,
    ...(o.limitMs !== undefined ? { limitMs: o.limitMs } : {}),
    choose: async (q) => {
      const r = (await o.decider.choose(q as never)) as { pick?: string; confidence?: number; margin?: number; model?: string; fallback?: string };
      if (typeof r.model === "string") model = r.model;
      return typeof r.fallback === "string" ? { fallback: r.fallback } : { pick: r.pick as string, confidence: r.confidence as number, margin: r.margin as number, ...(r.model ? { model: r.model } : {}) };
    },
    yesno: async (q) => {
      const r = (await o.decider.yesno(q as never)) as { p?: number; model?: string; fallback?: string };
      if (typeof r.model === "string") model = r.model;
      return typeof r.fallback === "string" ? { fallback: r.fallback } : { p: r.p as number };
    },
  });
  return { router, model: () => model };
}
