// K20: Re-learn a saved skill from scratch on its pane from its saved start URL and objective,
// using the same explore path (exploreObjectives + Recorder + agentEvents + applySkillBlanks) a normal watch/explore uses.
// Reuse: learn/objective.ts exploreObjectives + sameObjective, learn/explore.ts FeatureList + agentEvents + sameControl,
// learn/near_copy.ts nearCopy + meaningWords + oppositeEnds, learn/recorder.ts Recorder.

import { FeatureList, agentEvents, sameControl, type ExploreView } from "./explore.ts";
import { isPopupDismiss } from "./appwide.ts";
import { meaningWords, nearCopy, oppositeEnds } from "./near_copy.ts";
import { exploreObjectives, pageReady, sameObjective, type ObjectiveSurface } from "./objective.ts";
import { Recorder } from "./recorder.ts";
import { replaySkill } from "./replay.ts";
import { normSpace } from "../util/text.ts";
import type {
  ExecAction,
  ExecNote,
  ExecResult,
  LearnedSkillData,
  LearnedSkillInfo,
  LearnPanePort,
  LearnStep,
  ObjectiveGoal,
  ReplayAs,
} from "./types.ts";

export interface RelearnBuildInput {
  rec: Recorder;
  cutAt: number;
  startUrl: string;
  stepsIn: LearnStep[];
  nameRaw: unknown;
  objective?: ObjectiveGoal;
}

export interface RelearnDeps {
  panes: LearnPanePort;
  now: () => Date;
  settleMs?: number;
  sleep?: (ms: number) => Promise<void>;
  buildCandidate: (input: RelearnBuildInput) => LearnedSkillData;
}

const DEFAULT_RELEARN_MS = 120_000;

function lastClickName(steps: readonly LearnStep[]): string | undefined {
  for (let i = steps.length - 1; i >= 0; i--) {
    const st = steps[i]!;
    if ((st.kind === "click" || st.kind === "select") && st.target.name) return st.target.name;
  }
  return undefined;
}

/** True when a newly explored candidate achieves the same objective or control as `cur`. */
export function matchesRelearnTarget(
  cur: { info: LearnedSkillInfo; data: LearnedSkillData },
  candName: string,
  goal: ObjectiveGoal | undefined,
  cand: LearnedSkillData,
): boolean {
  if (oppositeEnds(cand, cur.data)) return false;
  const curObj = {
    objective: cur.data.goal?.objective ?? cur.data.name,
    ...(cur.data.goal?.check ? { check: cur.data.goal.check } : {}),
  };
  const candObj = {
    objective: goal?.objective ?? candName,
    ...(goal?.check ? { check: goal.check } : {}),
  };
  if (sameObjective(candObj, curObj)) return true;
  if ((cur.data.aliases ?? []).some((a) => sameObjective({ objective: goal?.objective ?? candName }, { objective: a }))) {
    return true;
  }
  if (nearCopy({ info: { ...cur.info, id: "__relearn__" }, data: cand }, cur)) return true;
  const curCtl = lastClickName(cur.data.steps);
  const candCtl = lastClickName(cand.steps);
  if (curCtl && candCtl && sameControl(curCtl, candCtl)) return true;
  if (candCtl) {
    const cw = meaningWords(candCtl);
    const nw = meaningWords(cur.data.name);
    if (cw.size >= 2 && [...cw].every((w) => nw.has(w))) return true;
  }
  return false;
}

/** Resets `paneId` to `startUrl`, waits until ready, and dismisses any first-run popup. */
export async function loadStartPage(
  port: LearnPanePort,
  paneId: string,
  startUrl: string,
  deps: { now: () => Date; settleMs?: number; sleep?: (ms: number) => Promise<void> },
  note?: ExecNote,
): Promise<void> {
  const nap = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const r = await port.exec(paneId, { kind: "navigate", url: startUrl }, "agent", note);
  if (!r.ok) throw new Error(`could not open the start page: ${r.error}`);
  await nap(deps.settleMs ?? 250);
  const look = async (): Promise<ExploreView> => (await port.view(paneId, { refs: true })) as unknown as ExploreView;
  const ready = pageReady({
    surface: { look, act: async () => ({ ok: true }), save: async () => "" },
    now: () => deps.now().getTime(),
    ...(deps.sleep ? { sleep: deps.sleep } : {}),
    ...(deps.settleMs === 0 ? { readyGapMs: 0 } : {}),
  });
  const shown = await ready().catch(() => undefined);
  if (shown?.refs.some((x) => isPopupDismiss(x.name))) {
    await port.exec(paneId, { kind: "key", key: "Escape" }, "agent", note);
    await ready().catch(() => undefined);
  }
}

function resolveClickAction(req: Record<string, unknown>, view: ExploreView): ExecAction {
  if (req["kind"] === "click" && !req["ref"] && req["x"] === undefined && typeof req["text"] === "string") {
    const want = normSpace(req["text"]);
    const el =
      view.refs.find((r) => normSpace(r.name) === want) ??
      view.refs.find((r) => normSpace(r.name).includes(want));
    if (el) return { ...req, ref: el.ref } as ExecAction;
  }
  return req as unknown as ExecAction;
}

function applySavedGoal(cur: LearnedSkillData, cand: LearnedSkillData): LearnedSkillData {
  if (cur.goal?.check && !cand.goal?.end) {
    return {
      ...cand,
      goal: {
        ...(cand.goal ?? { text: cur.name }),
        check: cur.goal.check,
      },
    };
  }
  if (cur.goal?.end && !cand.goal?.end && !cand.goal?.check) {
    return {
      ...cand,
      goal: {
        ...(cand.goal ?? { text: cur.name }),
        end: cur.goal.end,
      },
    };
  }
  return cand;
}

/**
 * Re-learns `cur` from scratch on `paneId`, starting from `startUrl`, using the explore/watch path.
 * Returns the candidate `LearnedSkillData`, or `undefined` when no working path for this skill could be learned.
 */
export async function learnCandidateFromScratch(
  cur: { info: LearnedSkillInfo; data: LearnedSkillData },
  paneId: string,
  startUrl: string,
  deps: RelearnDeps,
  o: { limitMs?: number; signal?: AbortSignal } = {},
): Promise<LearnedSkillData | undefined> {
  const { panes } = deps;
  const look = async (): Promise<ExploreView> => (await panes.view(paneId, { refs: true })) as unknown as ExploreView;
  const startView = await look();
  const features = new FeatureList(cur.info.app.origin);
  features.add(startView);

  const rec = new Recorder(panes, paneId, () => deps.now().getTime(), deps.sleep);
  await rec.begin();
  let cutAt = 0;
  let found: LearnedSkillData | undefined;
  const limitMs = o.limitMs ?? DEFAULT_RELEARN_MS;
  const t0 = deps.now().getTime();

  const drop = async (): Promise<void> => {
    const all = await rec.finish();
    cutAt = all.length;
  };

  const surface: ObjectiveSurface = {
    look,
    act: async (req) => {
      if (found || o.signal?.aborted) return { ok: false, summary: "stopped" };
      const view = await look();
      const resolved = resolveClickAction(req, view);
      await rec.feed(agentEvents(resolved, view));
      const r = await panes.exec(paneId, resolved, "agent");
      return { ok: r.ok, ...(r.ok ? {} : { summary: r.error }) };
    },
    save: async (name, goal) => {
      const all = await rec.finish();
      const fresh = goal?.tool ? [] : all.slice(cutAt);
      const from = cutAt;
      cutAt = goal?.tool ? cutAt : all.length;
      if (fresh.length === 0 && !goal?.tool) throw new Error("nothing new was recorded");
      const cand = deps.buildCandidate({
        rec,
        cutAt: from,
        startUrl,
        stepsIn: fresh,
        nameRaw: name,
        ...(goal ? { objective: goal } : {}),
      });
      if (!found && matchesRelearnTarget(cur, name, goal, cand)) {
        found = applySavedGoal(cur.data, { ...cand, start_url: startUrl });
      }
      return { name, updated: false };
    },
    drop,
  };

  await exploreObjectives({
    features,
    surface,
    limitMs,
    now: () => (found || o.signal?.aborted ? t0 + limitMs + 1 : deps.now().getTime()),
    ...(deps.sleep ? { sleep: deps.sleep } : {}),
    ...(deps.settleMs === 0 ? { readyGapMs: 0 } : {}),
  });

  if (found || o.signal?.aborted) return found;

  // Explore's feature pass skips textboxes/searchboxes; for typed skills, reset and re-record via healed replay.
  if (cur.data.steps.some((st) => st.kind === "type")) {
    await loadStartPage(panes, paneId, startUrl, deps, {
      skill: cur.info.id,
      title: cur.info.title,
      step: -1,
      steps: cur.data.steps.length,
    });
    const rec2 = new Recorder(panes, paneId, () => deps.now().getTime(), deps.sleep);
    await rec2.begin();
    const recPort: LearnPanePort = {
      view: (pid, vo) => panes.view(pid, vo),
      app: (pid) => panes.app(pid),
      ...(panes.covering ? { covering: (pid, at) => panes.covering!(pid, at) } : {}),
      ...(panes.pageCover ? { pageCover: (pid) => panes.pageCover!(pid) } : {}),
      exec: async (pid: string, action: ExecAction, as: ReplayAs, note?: ExecNote): Promise<ExecResult> => {
        if (action.kind !== "navigate") {
          const v = (await panes.view(pid, { refs: true })) as unknown as ExploreView;
          await rec2.feed(agentEvents(action, v));
        }
        return panes.exec(pid, action, as, note);
      },
    };
    const inputs = cur.data.inputs?.length
      ? Object.fromEntries(cur.data.inputs.map((i) => [i.name, i.example]))
      : undefined;
    const rep = await replaySkill(recPort, paneId, { id: cur.info.id, title: cur.info.title, data: cur.data }, {
      as: "agent",
      ...(deps.settleMs !== undefined ? { settleMs: deps.settleMs } : {}),
      ...(deps.sleep ? { sleep: deps.sleep } : {}),
      ...(o.signal ? { signal: o.signal } : {}),
      ...(inputs ? { inputs } : {}),
    });
    if (rep.status === "done") {
      const steps2 = await rec2.finish();
      if (steps2.length > 0) {
        const cand = deps.buildCandidate({
          rec: rec2,
          cutAt: 0,
          startUrl,
          stepsIn: steps2,
          nameRaw: cur.data.name,
          objective: {
            start: startUrl,
            objective: cur.data.goal?.objective ?? cur.data.name,
            ...(cur.data.goal?.check ? { check: cur.data.goal.check } : {}),
            ...(cur.data.inputs ? { inputs: cur.data.inputs } : {}),
          },
        });
        return applySavedGoal(cur.data, cand);
      }
    }
  }

  return undefined;
}
