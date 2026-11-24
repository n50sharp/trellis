// T108 findings: the minion `mission.finding` tool and the overlord consumer (specs/009-missions/spec.md decisions 1, 3).
export {
  FINDING_TOOL,
  FINDING_TOOL_SPEC,
  EVIDENCE_KINDS,
  missionFinding,
  findingToolHandlers,
  type EvidenceKind,
  type FindingContext,
  type FindingCore,
  type FindingPane,
  type FindingParams,
  type FindingResult,
  type FindingToolDeps,
} from "./tool.ts";
export {
  FindingsConsumer,
  FINDINGS_PROJECTION,
  FINDINGS_EVENT_KINDS,
  type ConsumeResult,
  type ConsumerOptions,
  type Finding,
  type TaskStateRow,
} from "./consume.ts";
