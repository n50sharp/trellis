// Advisor correlation turn over the recent events of a mission's minions (spec 012 design decision 6, scenario 2; PRD E37-S02).
import { randomUUID } from "node:crypto";

export interface CorrelatorDeps {
  runTurn: (prompt: string) => Promise<string>;
  recent: (mission_id: string) => Promise<unknown[]> | unknown[];
  /** Mission objective and interests for the prompt (optional dep; wired by T164). */
  mission?: (mission_id: string) => Promise<{ objective?: string; interests?: string[] } | undefined> | { objective?: string; interests?: string[] } | undefined;
  modeOf: (mission_id: string, minion?: string) => string;
  append: (events: Array<{ kind: string; payload: Record<string, unknown> }>) => Promise<unknown>;
  now: () => Date;
  debounceMs?: number;
  log?: (msg: string) => void;
}
export interface CorrelatorEvent {
  kind: string;
  payload?: Record<string, unknown>;
}
export interface Correlator {
  onEvent(ev: CorrelatorEvent): void;
  onFinding(mission_id: string): Promise<void>;
  /** Resolves when no correlation turn is scheduled or running (tests). */
  idle(): Promise<void>;
}

const OBSERVE_EVERY = 10;
const MAX_RECS = 3;

interface Rec {
  minion: string;
  app_origin?: string;
  action: string;
  why?: string;
}

export function parseRecommendations(text: string): Rec[] | undefined {
  const s = text.indexOf("{");
  const e = text.lastIndexOf("}");
  if (s < 0 || e < s) return undefined;
  let v: unknown;
  try {
    v = JSON.parse(text.slice(s, e + 1));
  } catch {
    return undefined;
  }
  const list = (v as { recommendations?: unknown })?.recommendations;
  if (!Array.isArray(list)) return undefined;
  const out: Rec[] = [];
  for (const r of list) {
    const o = r as Record<string, unknown>;
    if (typeof o?.minion !== "string" || typeof o.action !== "string" || !o.minion || !o.action) continue;
    out.push({
      minion: o.minion,
      action: o.action,
      ...(typeof o.app_origin === "string" && o.app_origin ? { app_origin: o.app_origin } : {}),
      ...(typeof o.why === "string" ? { why: o.why } : {}),
    });
    if (out.length >= MAX_RECS) break;
  }
  return out;
}

export function createCorrelator(deps: CorrelatorDeps): Correlator {
  const wait = deps.debounceMs ?? 30_000;
  const log = deps.log ?? ((m: string) => console.error(`[correlate] ${m}`));
  const observed = new Map<string, number>();
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const running = new Map<string, Promise<void>>();
  const pending = new Set<string>();

  async function turn(mission_id: string): Promise<void> {
    const items = await deps.recent(mission_id);
    const m = deps.mission ? await deps.mission(mission_id) : undefined;
    const prompt = [
      `You are the overlord's advisor for mission ${mission_id}. Correlate what the minions' consoles report and recommend next actions.`,
      `Mission objective: ${m?.objective ?? "(unknown)"}`,
      `Mission interests: ${(m?.interests ?? []).join("; ") || "(none)"}`,
      "Recent findings, observations and task progress across ALL the mission's minions (newest last):",
      ...items.map((i) => JSON.stringify(i)),
      `Answer ONLY JSON: {"recommendations":[{"minion":"<minion id>","app_origin":"<origin, optional>","action":"<what to do>","why":"<reason>"}]} with at most ${MAX_RECS} entries.`,
    ].join("\n");
    const out = await deps.runTurn(prompt);
    const recs = parseRecommendations(out);
    if (!recs) {
      log(`bad JSON answer for mission ${mission_id}, dropped`);
      return;
    }
    const events = recs
      .filter((r) => deps.modeOf(mission_id, r.minion) === "advisor")
      .map((r) => ({
        kind: "mission_recommendation",
        payload: {
          rec_id: randomUUID(),
          mission_id,
          minion: r.minion,
          ...(r.app_origin ? { origin: r.app_origin } : {}),
          text: r.action,
          ...(r.why ? { why: r.why } : {}),
          source: "correlate",
        },
      }));
    if (events.length) await deps.append(events);
  }

  function fire(mission_id: string): void {
    timers.delete(mission_id);
    if (running.has(mission_id)) {
      pending.add(mission_id);
      return;
    }
    const p = turn(mission_id)
      .catch((err) => log(`turn failed for ${mission_id}: ${(err as Error).message}`))
      .finally(() => {
        running.delete(mission_id);
        if (pending.delete(mission_id)) schedule(mission_id);
      });
    running.set(mission_id, p);
  }

  function schedule(mission_id: string): void {
    if (timers.has(mission_id)) return;
    const t = setTimeout(() => fire(mission_id), wait);
    t.unref?.();
    timers.set(mission_id, t);
  }

  function trigger(mission_id: string): void {
    if (deps.modeOf(mission_id) !== "advisor") return;
    schedule(mission_id);
  }

  return {
    onEvent(ev) {
      const mission_id = ev.payload?.mission_id;
      if (typeof mission_id !== "string" || !mission_id) return;
      if (ev.kind === "mission_finding") trigger(mission_id);
      else if (ev.kind === "pane_observed") {
        const n = (observed.get(mission_id) ?? 0) + 1;
        observed.set(mission_id, n);
        if (n % OBSERVE_EVERY === 0) trigger(mission_id);
      }
    },
    async onFinding(mission_id) {
      trigger(mission_id);
    },
    async idle() {
      for (;;) {
        const t = [...timers.entries()];
        if (!t.length && !running.size) return;
        for (const [id, h] of t) {
          clearTimeout(h);
          fire(id);
        }
        await Promise.all([...running.values()]);
      }
    },
  };
}
