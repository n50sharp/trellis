// R141 (CHANGELOG R141, Cheng: "a lot of skills that I not sure it working ... build a new set that work without causing confusion to the
// agents"): a learned skill is offered to the planner and to agents only once its last test run on this machine worked (skills/src/loader.ts
// offeredToAgents, plan/abilities.ts). So every skill that was never tried (saved by exploring, use source code or Watch/Learn) gets its one
// test run RIGHT AWAY, one at a time, before it becomes usable:
//   - a skill that could change something is never run: it is only marked "untested: may change data (...)" (service.verify with no pane runs
//     nothing for such a skill: the D96 guard of every test run), so it stays out of the planner's list;
//   - a safe one is test-run on a Trellis pane where its app is open, with the app's saved state put back afterwards (`around`); read-only
//     ones first (an app command that only reads, then a skill that only opens an address, then clicks, fewest steps first);
//   - nothing runs while a mission step runs here, a recording / exploring pass / Learn API session is on (it waits, then goes on);
//   - a skill whose app is not open waits until a pane of it opens; one whose app did not answer is tried again when the open apps change;
//   - after a test run the near-copies of that app are merged into the one that works (LearnService.mergeNearCopies, near_copy.ts).
// Skills that arrived from another machine are tested by the arrival test (aux-node wire_learn.ts createSkillArrival); `skip` leaves them.
// The test run is the one of the skill check-up and of arrivals (service.verify, D96/D102/R134). Replaces R140's slow background loop.

import { unsafeReason } from "./skilltest.ts";
import { PANE_NO_ANSWER, type LearnService, type MergedCopy } from "./service.ts";
import type { LearnedSkillData, LearnedSkillInfo, SkillTest } from "./types.ts";

type Sk = { info: LearnedSkillInfo; data: LearnedSkillData };

/** How often the skill list is read again when nothing said a skill was saved (a skill saved straight into the store, e.g. use source code). */
export const NEW_SKILL_LOOK_MS = 30_000;
/** The test reason of a skill whose app did not answer its test run (tried again when the open apps change). */
export const TRIAL_NOT_ANSWERING = "the app did not answer, so I could not test it yet";

export interface SkillTrialsDeps {
  service: Pick<LearnService, "listWithData" | "verify" | "markTest" | "mergeNearCopies" | "recording">;
  /** Trellis's own panes a test run may use now (never a tab of the owner's browser), with the app's origin. */
  panes: () => Array<{ pane_id: string; origin: string }>;
  /** Runs a test with the app's saved state put back afterwards. */
  around?: <T>(paneId: string, origin: string, run: () => Promise<T>) => Promise<T>;
  /** True while something else uses this node's apps (a mission step runs here, a recording or a Learn API session is on): nothing runs. */
  busy?: () => boolean;
  /** True for a pane something else holds right now (a hand-over repair): it is not used. */
  paneBusy?: (paneId: string) => boolean;
  /** Skills another loop tests (those that arrived from another machine wait for the arrival test). */
  skip?: (s: Sk) => boolean;
  /** The list is read again after this long even when nothing said a skill was saved (ms, default 30 s). */
  lookMs?: number;
  /** How long one test run may take (ms, default 30 s). */
  limitMs?: number;
  /** false = no near-copy merge after a test run (default true). */
  merge?: boolean;
  now?: () => number;
  audit?: (kind: "learn_new_skill_test", payload: Record<string, unknown>) => unknown;
}

export interface TrialRound {
  /** Never-tried skills that could change something, marked "may change data" without a run. */
  marked: string[];
  /** The test runs of this round, one after the other. */
  tested: Array<{ skill: string; title: string; result: SkillTest }>;
  merged: MergedCopy[];
}

export interface SkillTrials {
  /** A skill was saved (or arrived): the next tick looks at once. */
  saved(): void;
  /** One round when something may be due and the node is free; undefined when nothing was done. */
  tick(): Promise<TrialRound | undefined>;
}

/** Has this skill never been tried (no test result, or "untested" for a reason other than "may change data")? */
export function neverTried(t: SkillTest | undefined): boolean {
  if (!t) return true;
  return t.status === "untested" && !/^may change data/.test(t.reason ?? "");
}

/** Read-only first: an app command that only reads (0), a skill that only opens an address (1), clicks (2); then fewer steps. */
export function trialOrder(d: LearnedSkillData): [number, number] {
  const reads = (d.tool?.steps.length ?? 0) > 0 && d.tool!.steps.every((s) => s.kind === "read");
  const addressOnly = d.steps.every((s) => s.kind === "navigate") && (d.steps.length > 0 || !!d.direct);
  return [reads ? 0 : addressOnly ? 1 : 2, d.steps.length];
}

export function createSkillTrials(d: SkillTrialsDeps): SkillTrials {
  const now = d.now ?? Date.now;
  const lookMs = d.lookMs ?? NEW_SKILL_LOOK_MS;
  /** Skills whose app did not answer: not tried again until the open apps change. */
  const down = new Set<string>();
  let dirty = true;
  let lastLook = -Infinity;
  let lastPanes = "";
  let running: Promise<TrialRound | undefined> | undefined;
  const around = <T>(paneId: string, origin: string, run: () => Promise<T>): Promise<T> => (d.around ? d.around(paneId, origin, run) : run());

  async function round(): Promise<TrialRound | undefined> {
    const paneKey = d.panes().map((p) => `${p.pane_id} ${p.origin}`).sort().join("\n");
    const opened = paneKey !== lastPanes;
    if (!dirty && !opened && now() - lastLook < lookMs) return undefined;
    if (d.busy?.() || d.service.recording()) return undefined; // looked at again at the next tick
    dirty = false;
    lastLook = now();
    lastPanes = paneKey;
    if (opened) down.clear();
    const out: TrialRound = { marked: [], tested: [], merged: [] };
    const todo = (await d.service.listWithData()).filter((s) => neverTried(s.data.test) && !d.skip?.(s) && !down.has(s.info.id));
    for (const s of todo) {
      if (!unsafeReason(s.data)) continue;
      await d.service.verify(s.info.id, "").catch(() => undefined); // marks "may change data" and runs nothing
      out.marked.push(s.info.title);
    }
    const safe = todo
      .filter((s) => !unsafeReason(s.data))
      .sort((a, b) => {
        const [ka, na] = trialOrder(a.data);
        const [kb, nb] = trialOrder(b.data);
        return ka - kb || na - nb || a.info.title.localeCompare(b.info.title);
      });
    const apps = new Set<string>();
    for (const s of safe) {
      if (d.busy?.() || d.service.recording()) {
        dirty = true; // something started meanwhile: the rest wait for the next tick
        break;
      }
      const pane = d.panes().find((p) => p.origin === s.info.app.origin && !d.paneBusy?.(p.pane_id));
      if (!pane) continue; // its app is not open here: it waits until a pane of it opens
      let result = await around(pane.pane_id, s.info.app.origin, () => d.service.verify(s.info.id, pane.pane_id, { limitMs: d.limitMs ?? 30_000 }));
      // an app that did not answer is not a skill that does not work (the arrival test's rule): it stays untested, tried when the apps change
      if (result.status === "not_working" && /could not open the start page/.test(result.reason ?? "")) {
        down.add(s.info.id);
        result = await d.service.markTest(s.info.id, { status: "untested", reason: TRIAL_NOT_ANSWERING });
      }
      // R151 (F4): a pane that never answered an act is not the skill's fault either: it is tried again when the open apps change
      if (result.status === "untested" && result.reason === PANE_NO_ANSWER) down.add(s.info.id);
      apps.add(s.info.app.origin);
      out.tested.push({ skill: s.info.id, title: s.info.title, result });
      await d.audit?.("learn_new_skill_test", { skill: s.info.id, status: result.status, ...(result.reason ? { reason: result.reason.slice(0, 200) } : {}) });
    }
    if (d.merge !== false) for (const app of apps) out.merged.push(...(await d.service.mergeNearCopies({ app }).catch(() => [])));
    return out.marked.length || out.tested.length || out.merged.length ? out : undefined;
  }

  return {
    saved: () => void (dirty = true),
    tick: () => (running ??= round().finally(() => (running = undefined))),
  };
}
