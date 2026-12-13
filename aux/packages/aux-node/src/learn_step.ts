// Step learning of the learn wiring (createLearnWiring in wire_learn.ts), split out by research/v1.2/03-thermo-nuclear.md item N16
// (card n16a). Specification: R122 (a live mission step becomes a skill), D97 (a skill a step could not finish goes to the repair).
// A mission step the agent works out live on a pane is followed (the same recording the agent's own Watch/Learn makes, without its
// owner approval card: the owner approved the plan) and, when the step is confirmed, saved as a skill for the app, with its test
// result kept as working. A skill a step ran keeps its result (working) or fails it and goes to the repair.
import type { BrowserExtService } from "../../mission/src/browserext/service.ts";
import { FeatureList } from "../../mission/src/learn/explore.ts";
import type { ApiLearnService, LearnPanePort, LearnService, SkillTest } from "../../mission/src/learn/index.ts";
import { originOf } from "./origin.ts";
import type { AgentWatch, LearnPaneController, LearnWiring } from "./wire_learn.ts";

export interface StepLearnDeps {
  ctl: Pick<LearnPaneController, "get">;
  ext: BrowserExtService | null;
  service: Pick<LearnService, "recordingOn" | "repairing" | "start" | "stop" | "status" | "markTest" | "find">;
  api: Pick<ApiLearnService, "status">;
  panes: Pick<LearnPanePort, "app">;
  /** the Watch/Learn and exploring sessions by pane (a pane they hold is not followed) */
  watches: ReadonlyMap<string, AgentWatch>;
  /** wraps the pane's act and snapshot for one session; the answer puts them back */
  hookActor: (paneId: string, w: () => AgentWatch | undefined) => () => void;
  nameTaken: (origin: string, name: string) => Promise<boolean>;
  /** the repair hooks (learn_repair.ts) */
  hookRepair: (paneId: string) => void;
  now: () => number;
}

export interface StepLearning {
  api: LearnWiring["stepLearn"];
  /** a step is being followed right now (new-skill test runs wait for it) */
  busy(): boolean;
  /** lets every pane still followed go: its own act is back, nothing is saved */
  dispose(): void;
}

interface StepRec {
  paneId: string;
  sessionId: string;
  restore: () => void;
  app: { name: string; origin: string };
  title: string;
}

export function createStepLearning({ ctl, ext, service, api, panes, watches, hookActor, nameTaken, hookRepair, now }: StepLearnDeps): StepLearning {
  const stepRecs = new Map<string, StepRec>();
  let stepSeq = 0;
  const proven = (reason: string, status: "working" | "not_working"): SkillTest => ({ status, reason: reason.slice(0, 300), at: new Date(now()).toISOString() });
  const stepLearn: LearnWiring["stepLearn"] = {
    async begin(paneId, title) {
      try {
        if (ext?.isExtId(paneId) || watches.has(paneId) || service.recordingOn(paneId) || service.repairing(paneId) || api.status(paneId).learning) return undefined;
        if ([...stepRecs.values()].some((r) => r.paneId === paneId)) return undefined;
        const found = panes.app(paneId);
        if (!found || !ctl.get(paneId)) return undefined;
        const app = { name: found.name, origin: originOf(found.origin) ?? found.origin };
        const session = await service.start({ name: title, pane_id: paneId });
        const live = { sessionId: session.id, explore: false, refused: 0, blocked: 0, features: new FeatureList(app.origin) } as unknown as AgentWatch;
        let restore: () => void;
        try {
          restore = hookActor(paneId, () => live);
        } catch (e) {
          await service.stop(session.id, false).catch(() => undefined);
          throw e;
        }
        const token = `steprec:${paneId}:${++stepSeq}`;
        stepRecs.set(token, { paneId, sessionId: session.id, restore, app, title });
        return token;
      } catch {
        return undefined; // nothing is followed: the step still runs, it just cannot become a skill
      }
    },
    async end(token, confirmed) {
      const rec = stepRecs.get(token);
      if (!rec) return undefined;
      stepRecs.delete(token);
      rec.restore();
      let steps = 0;
      try {
        steps = service.status(rec.sessionId).steps;
      } catch {
        // gone
      }
      // nothing was done, the step was not confirmed, or the app already has a skill by this name (the planner can use it): nothing is saved
      if (!confirmed || steps === 0 || (await nameTaken(rec.app.origin, rec.title))) {
        await service.stop(rec.sessionId, false).catch(() => undefined);
        return undefined;
      }
      try {
        const res = await service.stop(rec.sessionId, true, rec.title);
        if (!res.skill) return undefined;
        await service.markTest(res.skill.id, proven("it worked in a mission run and the step's done-when was confirmed", "working"), { via: "mission" });
        return { skill: res.skill.name };
      } catch {
        await service.stop(rec.sessionId, false).catch(() => undefined);
        return undefined;
      }
    },
    async used(paneId, name, confirmed, message) {
      try {
        const s = await service.find(name, paneId);
        // The proof writes the one run record of this mission run (with what the replay saw)
        if (confirmed) {
          await service.markTest(s.info.id, proven("it worked in a mission run and the step's done-when was confirmed", "working"), { via: "mission", pane_id: paneId });
        } else {
          await service.markTest(s.info.id, proven(`a mission run could not finish it: ${message}`, "not_working"), { via: "mission", pane_id: paneId });
          if (service.repairing(paneId)) hookRepair(paneId); // the agent's own finish of the step repairs it (D97)
        }
      } catch {
        // the skill is gone: nothing to keep
      }
    },
  };
  return {
    api: stepLearn,
    busy: () => stepRecs.size > 0,
    dispose() {
      for (const rec of stepRecs.values()) rec.restore();
      stepRecs.clear();
    },
  };
}
