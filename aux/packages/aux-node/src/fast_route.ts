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
// Settings: fast.json mode off = this file does nothing; shadow and on both only watch here (card jevact makes "on" act).
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { classifyAction } from "../../pane/src/driver/safety.ts";
import { driversForApp } from "../../skills/src/driver.ts";
import { loadSkills } from "../../skills/src/loader.ts";
import { parseSkillText } from "../../mission/src/learn/skillfile.ts";
import { createRouter, type RouteCandidate, type RouteResult, type RouterDeps } from "../../mission/src/fast/router.ts";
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
      const labels: string[] = [];
      for (const s of parsed.data.steps) if ((s.kind === "click" || s.kind === "select") && s.target?.name) labels.push(s.target.name);
      const fm = /^description:\s*(.+)$/m.exec(/^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1] ?? "");
      out.push({ id: idSafe(dir), name: parsed.data.name, kind: "skill", description: oneLine(fm?.[1]?.replace(/^["']|["']$/g, "") || parsed.info.title), labels });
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
}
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
    for (const [k, v] of Object.entries(j.skills ?? {})) skills[k] = { cases: num(v?.cases), agrees: num(v?.agrees) };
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

export interface FastRouteDeps {
  /** fast.json as read now. */
  settings: () => { mode: "off" | "shadow" | "on" };
  router: { route(message: string): Promise<RouteResult> };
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

  async function record(req: { prompt: string }, events: readonly TurnEvent[], routed: Promise<RouteResult>): Promise<void> {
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
      try {
        const file = path.join(deps.stateDir, FAST_SHADOW_FILE);
        const old = readShadowCounts(file);
        const iso = new Date((deps.now ?? Date.now)()).toISOString();
        const c: ShadowCounts = old && (old.version === model || exact) ? old : { version: model, since: iso, cases: 0, agrees: 0, skills: {}, exact: old?.exact ?? { cases: 0, agrees: 0 } };
        if (exact) bump(c.exact, agree);
        else bump(c, agree);
        if (skillName) bump((c.skills[skillName] ??= { cases: 0, agrees: 0 }), agree);
        mkdirSync(deps.stateDir, { recursive: true });
        const tmp = `${file}.tmp`;
        writeFileSync(tmp, JSON.stringify(c));
        renameSync(tmp, file);
      } catch {
        /* the numbers are a convenience */
      }
    }
    if (unknownKind) return;
    try {
      await deps.append("fast_decision", {
        use: "route",
        decided,
        confidence,
        margin,
        jev_model: exact ? "exact" : model,
        outcome: "shadow",
        agree,
        ...(reason ? { fallback_reason: reason } : {}),
      });
    } catch (err) {
      if (/kind/i.test(String((err as Error)?.message ?? ""))) unknownKind = true; // an older core does not know the kind
    }
  }

  return {
    wrap(run) {
      return async (req) => {
        let mode: "off" | "shadow" | "on" = "off";
        try {
          mode = deps.settings().mode;
        } catch {
          /* off */
        }
        if (mode === "off" || typeof req.prompt !== "string" || !req.prompt.trim()) return run(req);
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
}): { router: { route(message: string): Promise<RouteResult> }; model: () => string | undefined } {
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
