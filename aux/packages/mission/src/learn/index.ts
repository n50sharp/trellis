// Learn by watching (R72). See docs/learn-mode.md.
export * from "./types.ts";
export { secretField, secretText } from "./redact.ts";
export { Recorder, elementAt, modNames, MAX_STEPS, type RecInputEvent, type RecorderState } from "./recorder.ts";
export { appDisplayName, looksLikeAddress, siteName } from "./app_name.ts";
export { EXPLORE_DEFAULT_MS, EXPLORE_MAX_MS, FeatureList, agentEvents, exploreCheck, exploreLimitMs, exploreViewFromText, noteAct, sweepFeatures, sweepMessage, type Feature, type SweepResult, type ExploreVerdict, type ExploreView } from "./explore.ts";
export { deriveGoal, switchLabels, switchPlan } from "./goal.ts";
export { applySkillBlanks, plannerSkillCard, resolveSkillInputs, substituteDirect, substituteText, substituteUrl, unblankName } from "./params.ts";
export { clearCover, clearCoverWith, isDismissControl, safeControls, type ClearResult } from "./blocker.ts";
export { findTarget, replaySkill, type Found, type ReplayOptions, type Via } from "./replay.ts";
export { outcomeOfReplay, testAdvice, testWords, unsafeReason } from "./skilltest.ts";
export { REPAIR_MAX_ACTS, REPAIR_WINDOW_MS, confirmsGoal, keptStepsPath, repairedSteps, repairedWords } from "./repair.ts";
export { buildSkillText, parseSkillText, aliasPatches, refilePatches, renamePatches, repairedText, skillId, slug, stepWords, titleOf, cleanName, LEARNED_PREFIX } from "./skillfile.ts";
export { checkupSkills, nameKey, stepsSimilar, type CheckupOptions, type CheckupPane, type CheckupResult } from "./checkup.ts";
export { better, meaningWords, nearCopy, nearCopyGroups } from "./near_copy.ts";
export { DELETE_ALL_CONFIRM, deleteAllLearned, type DeleteAllResult, type RealmForgetAll } from "./delete_all.ts";
export { createSkillTrials, neverTried, trialOrder, NEW_SKILL_LOOK_MS, TRIAL_NOT_ANSWERING, type SkillTrials, type SkillTrialsDeps, type TrialRound } from "./trials.ts";
export { aroundOnPane, inPaneTurn, withinBound, type AroundKeeper } from "./pane_turn.ts";
export { LearnService, PANE_NO_ANSWER, type LearnServiceDeps, type LearnSession, type MergedCopy, type MergeShare } from "./service.ts";
export { handleLearnHttp } from "./http.ts";
export {
  ApiLearnService,
  APPRENTICE_MODE,
  API_LEARN_CAP_MS,
  API_CAPTURE_KEEP_MS,
  NEEDS_APPRENTICE_MESSAGE,
  approvalText,
  CANNOT_START_HINT,
  type ApiCall,
  type ApiStoppedEvent,
  type ApiSynthesizer,
  type ApiCaptureHandle,
  type ApiCaptureSummary,
  type ApiEndpoint,
  type ApiLearnApproval,
  type ApiLearnDeps,
  type ApiLearnPorts,
  type ApiLearnResult,
  type ApiLearnSession,
  type ApiStepRef,
  type ApiStopReason,
} from "./apilearn.ts";
export {
  UiaRecorder,
  synthesizeUiaOp,
  MAX_UIA_STEPS,
  type UiaCandidate,
  type UiaCandidateResult,
  type UiaLearnStep,
  type UiaRecEvent,
  type UiaRecording,
  type UiaSlotHint,
  type UiaSynthOptions,
} from "./uia_record.ts";
export {
  UiaLearnService,
  uiaApprovalText,
  type UiaLearnApproval,
  type UiaLearnDeps,
  type UiaLearnPorts,
  type UiaLearnResult,
  type UiaLearnSession,
  type UiaStopOptions,
  type UiaStopReason,
  type UiaWinRef,
} from "./uia_learn.ts";
export { synthesizeOps, renameCandidate, isValueSegment, humanize, type OpCandidate, type SlotInfo, type SeenWrite, type RefusedCandidate, type SynthCall, type SynthStep, type SynthInput, type SynthResult } from "./ops_synth.ts";
export { verifyAll, exampleArgs, outcomeOf, type VerifyOutcome, type VerifyState, type PageSession } from "./ops_verify.ts";
export { LearnOpsService, reviewText, bumpPatch, type LearnOpsDeps, type LearnOpsPorts, type LearnReview, type LearnReviewMessage, type ReviewOp, type StoppedSession } from "./ops_review.ts";
export { bindLearnOps, synthSummary, type LearnOpsWireDeps, type LearnOpsWiring } from "./ops_wire.ts";
export { collectSeed, parseToolList, parseOpenApi, scanScript, seedText, seedPromptLine, seedFileStore, pickSeed, kindOfName, type SeedList, type SeedItem, type SeedKind, type SeedSource, type SeedProbe, type SeedTool, type SeedStore, type PageFacts, type SeedOptions } from "./seed.ts";
export { applyTestRunsToCoverage, classifyNotReached, formatCoverageReport, looksSelectionDependent, sortCoverageMostUsefulFirst, type CoverageStatus, type SeedCoverageItem } from "./coverage.ts";

export { checkWords, dataFields, deriveCheck, evaluateCheck, exploreObjectives, objectiveKey, pageReady, sameObjective, seedObjectiveName, vagueTitle, type KnownSkill, type ObjectiveOptions, type ObjectiveResult, type ObjectiveSurface } from "./objective.ts";
export type { DoneCheck, ObjectiveGoal } from "./types.ts";
export { guessToolArgs, guessValue, rememberValues, type ToolMemory, toolClient, tryTool, runToolWay, toolWords, toolStepWords, exampleToolArgs, wayFor, parseToolAnswer, type ToolClient, type ToolFetch, type ToolCallResult, type ToolApproval, type ToolRunResult, type ToolTried } from "./tool_way.ts";
export type { LearnToolsPort } from "./service.ts";
export type { ToolWay, ToolStep } from "./types.ts";
export { DIRECT_MAX_KEYS, applyDirect, directChange, directParams, directWords, isDriftingKey, isSecretOrUnstable, mergeDirectWays, packDirectWay } from "./direct.ts";
export { cleanControlMeaning, diffAddressChanges, extractAddedTokens, learnVocabFromChange, learnVocabFromSeed, mergeVocabEntries, pickVocab, vocabFileStore, vocabText, type AddressDiff, type VocabStore } from "./vocab.ts";
