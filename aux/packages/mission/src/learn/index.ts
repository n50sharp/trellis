// Learn by watching (R72). See docs/learn-mode.md.
export * from "./types.ts";
export { secretField, secretText } from "./redact.ts";
export { Recorder, elementAt, modNames, MAX_STEPS, type RecInputEvent, type RecorderState } from "./recorder.ts";
export { findTarget, replaySkill, type Found, type ReplayOptions, type Via } from "./replay.ts";
export { buildSkillText, parseSkillText, renamePatches, skillId, slug, stepWords, titleOf, cleanName, LEARNED_PREFIX } from "./skillfile.ts";
export { LearnService, type LearnServiceDeps, type LearnSession } from "./service.ts";
export { handleLearnHttp } from "./http.ts";
export {
  ApiLearnService,
  APPRENTICE_MODE,
  API_LEARN_CAP_MS,
  API_CAPTURE_KEEP_MS,
  NEEDS_APPRENTICE_MESSAGE,
  approvalText,
  type ApiCall,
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
