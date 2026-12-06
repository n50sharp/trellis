// @trellis/tools: tool registry, built-in tools, workspace containment and loop guard.
// Specification: docs/spec/05-design.md section 6.1 (`ToolSpec`), docs/spec/01-prd.md stories E04-S01, E04-S02,
// E04-S04; card T025 in specs/003-m1-agent-thinks/tasks.md.

import { Registry, type ToolSpec } from "./registry.ts";
import { fileTools } from "./files.ts";
import { terminalTools } from "./terminal.ts";
import { webTools } from "./web.ts";
import { planningTools } from "./planning.ts";
import { cleanupTools } from "./cleanup.ts";
import { missionRerunTools } from "./mission_rerun.ts";

export const PACKAGE = "@trellis/tools";

export * from "./registry.ts";
export { askOwnerToRun, OWNER_ASK_WAIT_MS, type OwnerAskDeps, type OwnerAskNotice, type OwnerAskState } from "./owner_ask.ts";
export { decideToolCall, fsPolicy, execPolicy, netPolicy, policyPath, POLICY_DENIAL_CODES, RISK, type ToolPolicy, type PolicyAnswer, type PolicyRequest } from "./policy.ts";
export { LoopGuard, canonicalJson, type GuardNotice, type GuardVerdict } from "./guard.ts";
export { resolveInWorkspace, mustResolve, forbiddenMessage, isInside, type Resolved, type ResolveOptions } from "./workspace.ts";
export { readFile, writeFile, editFile, listDir, searchFiles, fileTools, smallDiff, isBinary } from "./files.ts";
export { atomicWriteFile, atomicWriteFileSync, atomicWriteJson, atomicWriteJsonSync } from "./atomic_file.ts";
export { shell, processTool, terminalTools } from "./terminal.ts";
export { webFetch, webTools, htmlToText } from "./web.ts";
export { todo, clarify, planningTools, isClarifyResult, CLARIFY_KIND, type ClarifyData } from "./planning.ts";
export { missionTools, MISSION_TOOLSET } from "./mission.ts";
export { appOpTool, composeAppOpHosts, desktopTools, type DesktopToolHost, type DesktopWindowArg, type DesktopLocatorArg, type DesktopActVerbArg } from "./app_op.ts";
export { paneTools, isWaitCall, PANE_INTENT_MAX, type PaneToolHost, type PaneView, type PaneLeaseView, type PaneStepView, type PaneActView } from "./pane.ts";
export { PageViews, trimPageViews, PAGE_VIEW_CHARS, type PageRead, type PageViewKind } from "./page_view.ts";
export { appLearnTools, type AppLearnHost, type AppLearnSessionView, type AppLearnStopView } from "./app_learn.ts";
export { visionTools, classifySource, sniffImage, VISION_TOOLSET, VISION_MAX_IMAGE_BYTES, type VisionBackend, type VisionImage } from "./vision.ts";
export { createModelVisionBackend, pickVisionModel, acceptsImages, buildVisionRequest, parseVisionReply, type VisionModelEntry, type VisionFetch, type ModelVisionOptions } from "./vision_model.ts";
export { connectMcpServers, McpClient, mcpToolName, scrubSecrets, MCP_TOOLSET, MCP_LAZY_THRESHOLD, type McpServerConfig, type McpConnection, type McpConnectOptions, type McpFetch, type McpToolInfo } from "./mcp.ts";

/** All built-in tools in a stable order. */
export function builtinTools(): ToolSpec[] {
  return [...fileTools, ...terminalTools, ...webTools, ...planningTools];
}

/** A registry with every built-in registered. */
export function createDefaultRegistry(): Registry {
  const r = new Registry();
  for (const t of builtinTools()) r.register(t);
  // R111: `cleanup` is in the 'cleanup' toolset only (agents opt in), not a built-in; without a core service it answers E_UNAVAILABLE.
  for (const t of cleanupTools) r.register(t);
  // R122: `mission_rerun` is in the 'missions' toolset only (agents opt in); it asks the overlord through the ledger.
  for (const t of missionRerunTools) r.register(t);
  return r;
}
export { createExecuteCodeTool, executeCode, codeExecTools, CODE_EXEC_TOOLSET, CODE_EXEC_DEFAULT_MS, CODE_EXEC_MAX_MS, CODE_EXEC_MAX_TOOL_CALLS, type CodeExecDeps, type CodeExecToolResult, type CodeLanguage, type ExecuteCodeArgs } from "./code_exec.ts";
export { createDelegateTaskTool, delegateTask, delegateTools, DELEGATE_TOOLSET, DELEGATE_MAX_CHILDREN, DELEGATE_MAX_DEPTH, DELEGATE_TIMEOUT_MS, type DelegateChildResult, type DelegateDeps, type DelegateSubTask, type DelegateTaskArgs } from "./delegate.ts";
export { trellisRestart, restartTools, hasRestartCore, type RestartToolCore, type TrellisRestartArgs } from "./restart.ts";
export { cleanupTool, cleanupTools, CLEANUP_TOOLSET, type CleanupToolCore, type CleanupArgs, type LeftoverView, type LeftoversReportView, type CleanReportView } from "./cleanup.ts";
export { missionRerun, missionRerunTools, MISSION_RERUN_TOOLSET, MISSION_RERUN_EVENT, type MissionRerunArgs } from "./mission_rerun.ts";
