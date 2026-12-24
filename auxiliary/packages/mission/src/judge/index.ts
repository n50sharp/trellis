// Goal judgement (spec 009 scenario 7): the overlord judgement turn and the owner's confirm / override.
export {
  allGoalsMet,
  finishByItself,
  judgeMission,
  judgingPrompt,
  judgementText,
  parseJudgementReply,
  VERDICTS,
  type JudgeFinding,
  type JudgeMissionsPort,
  type JudgeOutcome,
  type JudgeTurnDeps,
  type JudgementRow,
  type Verdict,
} from "./turn.ts";
export { cardProof, stepProof, type WorkProof } from "./work_proof.ts";
export {
  GoalJudge,
  JudgementBook,
  JUDGE_EVENT_KINDS,
  handleJudgeHttp,
  outcomeOf,
  type CurrentJudgement,
  type GoalJudgeOptions,
  type JudgeEvent,
  type JudgementView,
  type OverrideParams,
  type OwnerResult,
} from "./confirm.ts";
