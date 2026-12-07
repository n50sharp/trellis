// R112b review fix (CHANGELOG R112): feeds the planner's app card. missionPlan (parse.ts) takes an optional appAbilities callback; this builds
// it from an `ask` port: for each app of the mission and each online machine, the machine's learned skills (name, inputs, goal, test
// status) and feature list. Only working skills reach the planner (a skill that failed its test run or was never test-run is not offered:
// the planner must not build a plan on it). R140: each comes with how it works and an example per input, so the planner can pick the
// exact skill for every step. A machine that does not answer in time, or whose answer is empty, adds no card, so planning
// never waits on one machine and never stops. Nothing here names an app.

import { allowedApps, type AppAbilities, type AppCommand, type AppRecord, type MinionInfo } from "./parse.ts";

export interface AbilitySkill {
  name: string;
  inputs: string[];
  goal: string;
  /** The skill's test result (working / not_working / untested); absent: an older machine that does not say, taken as working. */
  status?: "working" | "not_working" | "untested";
  /** D109c: present when the skill is the app's own command. */
  command?: AppCommand;
  /** R140: how a run does it (the app's command, an address change, clicks). */
  way?: "command" | "address" | "clicks";
  /** R140: an example value per input. */
  examples?: Record<string, string>;
}

/** Asks one machine about one app (its origin or app id): its learned skills and feature list. May throw (machine offline). */
export type AskSkills = (node_id: string, app: string) => Promise<{ skills: AbilitySkill[]; features?: string[] }>;

export const ABILITY_ASK_TIMEOUT_MS = 4000;

const slow = <T>(p: Promise<T>, ms: number): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("no answer in time")), ms);
    t.unref?.();
    p.then(
      (v) => (clearTimeout(t), resolve(v)),
      (e) => (clearTimeout(t), reject(e)),
    );
  });

/** The command of a skill card, kept only when it is shaped right (it may come from another machine). */
function commandField(c: AppCommand | undefined): { command?: AppCommand } {
  const list = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string").slice(0, 30) : []);
  if (!c || typeof c.tool !== "string") return {};
  const answers = list(c.answers);
  const numbers = list(c.numbers);
  return { command: { tool: c.tool, inputs: list(c.inputs), reads_only: c.reads_only === true, ...(answers.length ? { answers } : {}), ...(numbers.length ? { numbers } : {}) } };
}

/** R140: the example values of a skill card, kept only when shaped right (text, short, at most 12). */
function examplesField(v: unknown): { examples?: Record<string, string> } {
  if (!v || typeof v !== "object" || Array.isArray(v)) return {};
  const out: Record<string, string> = {};
  for (const [k, x] of Object.entries(v as Record<string, unknown>).slice(0, 12)) if (typeof x === "string" && x.trim()) out[k] = x.trim().slice(0, 60);
  return Object.keys(out).length ? { examples: out } : {};
}

/** The `appAbilities` dep of missionPlan, built from an ask port. */
export function collectAppAbilities(
  ask: AskSkills,
  o: { timeoutMs?: number; onSilent?: (m: { node_id: string; name?: string; reason: string }) => void } = {},
): (p: { apps: AppRecord[]; minions: MinionInfo[]; mission_id?: string }) => Promise<AppAbilities[]> {
  const ms = o.timeoutMs ?? ABILITY_ASK_TIMEOUT_MS;
  return async ({ apps, minions }) => {
    const pairs: Array<{ app: string; node_id: string }> = [];
    // one name per app: a record's origin (web) or id (desktop), never both its origin and its id
    const names = new Set<string>();
    for (const a of apps) {
      if (typeof a === "string") for (const n of allowedApps([a])) names.add(n);
      else names.add(a.origin ?? a.app_id);
    }
    for (const app of names) for (const m of minions) pairs.push({ app, node_id: m.node_id });
    // one answer per machine and app in one planning run (a repeated pair is asked once)
    const memo = new Map<string, Promise<Awaited<ReturnType<AskSkills>>>>();
    const asked = (node: string, app: string): Promise<Awaited<ReturnType<AskSkills>>> => {
      const k = `${node}\0${app}`;
      let r = memo.get(k);
      if (!r) memo.set(k, (r = slow(ask(node, app), ms)));
      return r;
    };
    const settled = await Promise.allSettled(pairs.map((p) => asked(p.node_id, p.app)));
    const out: AppAbilities[] = [];
    // a machine that gave no answer to ANY of its apps is told to the owner once (plain words); one that answered at least once is not
    const answered = new Set<string>();
    settled.forEach((r, i) => { if (r.status === "fulfilled") answered.add(pairs[i]!.node_id); });
    const told = new Set<string>();
    settled.forEach((r, i) => {
      if (r.status !== "rejected") return;
      const id = pairs[i]!.node_id;
      if (answered.has(id) || told.has(id)) return;
      told.add(id);
      const m = minions.find((x) => x.node_id === id);
      o.onSilent?.({ node_id: id, ...(m?.name ? { name: m.name } : {}), reason: r.reason instanceof Error ? r.reason.message : String(r.reason) });
    });
    settled.forEach((r, i) => {
      if (r.status !== "fulfilled") return;
      const skills = (r.value.skills ?? [])
        .filter((s) => s.status === undefined || s.status === "working")
        .map((s) => ({
          name: s.name,
          inputs: [...s.inputs],
          goal: s.goal,
          ...commandField(s.command),
          ...(s.way === "command" || s.way === "address" || s.way === "clicks" ? { way: s.way } : {}),
          ...examplesField(s.examples),
        }));
      const features = (r.value.features ?? []).filter((f) => typeof f === "string" && f !== "");
      if (skills.length === 0 && features.length === 0) return;
      out.push({ app: pairs[i]!.app, node_id: pairs[i]!.node_id, skills, features });
    });
    return out;
  };
}
