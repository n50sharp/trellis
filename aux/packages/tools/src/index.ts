// @trellis/tools: tool registry, built-in tools, workspace containment and loop guard.
// Specification: docs/spec/05-design.md section 6.1 (`ToolSpec`), docs/spec/01-prd.md stories E04-S01, E04-S02,
// E04-S04; specs/003-m1-agent-thinks/tasks.md.

import { Registry, type ToolSpec } from "./registry.ts";
import { fileTools } from "./files.ts";
import { terminalTools } from "./terminal.ts";
import { webTools } from "./web.ts";
import { planningTools } from "./planning.ts";
import { cleanupTools } from "./cleanup.ts";
import { missionRerunTools } from "./mission_rerun.ts";
import { memoryManageTools } from "./memory_manage.ts";
import { skillHealthTools } from "./skill_health_tool.ts";
import { fleetWorkTools } from "./fleet_work.ts";

export const PACKAGE = "@trellis/tools";

export * from "./registry.ts";
export { askOwnerToRun, OWNER_ASK_WAIT_MS, type OwnerAskDeps, type OwnerAskNotice, type OwnerAskState } from "./owner_ask.ts";
export { decideToolCall, fsPolicy, execPolicy, netPolicy, policyPath, POLICY_DENIAL_CODES, RISK, type ToolPolicy, type PolicyAnswer, type PolicyRequest } from "./policy.ts";
export { LoopGuard, canonicalJson, type GuardNotice, type GuardVerdict } from "./guard.ts";
export { resolveInWorkspace, mustResolve, forbiddenMessage, isInside, type Resolved, type ResolveOptions } from "./workspace.ts";
export { readFile, writeFile, editFile, listDir, searchFiles, fileTools, smallDiff, isBinary } from "./files.ts";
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
  // `cleanup` is in the 'cleanup' toolset only (agents opt in), not a built-in; without a core service it answers E_UNAVAILABLE.
  for (const t of cleanupTools) r.register(t);
  // `mission_rerun` is in the 'missions' toolset only (agents opt in); it asks the overlord through the ledger.
  for (const t of missionRerunTools) r.register(t);
  // `memory_manage` and `skill_health` are in the 'memory' toolset (the chat agent's, next to recall / remember);
  // they reach aux-node through ToolCore.busRequest (set by agent-runtime loop.ts) and answer E_UNAVAILABLE without it. Registered here, like the two above, because
  // builtinTools() is the fixed list of the tool-only built-ins (index.test.ts).
  for (const t of [...memoryManageTools, ...skillHealthTools]) r.register(t);
  // `take_work` is in the 'fleet' toolset only (the overlord's chat agent).
  for (const t of fleetWorkTools) r.register(t);
  return r;
}
export { createExecuteCodeTool, executeCode, codeExecTools, CODE_EXEC_TOOLSET, CODE_EXEC_DEFAULT_MS, CODE_EXEC_MAX_MS, CODE_EXEC_MAX_TOOL_CALLS, type CodeExecDeps, type CodeExecToolResult, type CodeLanguage, type ExecuteCodeArgs } from "./code_exec.ts";
export { createDelegateTaskTool, delegateTask, delegateTools, DELEGATE_TOOLSET, DELEGATE_MAX_CHILDREN, DELEGATE_MAX_DEPTH, DELEGATE_TIMEOUT_MS, type DelegateChildResult, type DelegateDeps, type DelegateSubTask, type DelegateTaskArgs } from "./delegate.ts";
export { trellisRestart, restartTools, hasRestartCore, type RestartToolCore, type TrellisRestartArgs } from "./restart.ts";
export { cleanupTool, cleanupTools, CLEANUP_TOOLSET, type CleanupToolCore, type CleanupArgs, type LeftoverView, type LeftoversReportView, type CleanReportView } from "./cleanup.ts";
export { missionRerun, missionRerunTools, MISSION_RERUN_TOOLSET, MISSION_RERUN_EVENT, type MissionRerunArgs } from "./mission_rerun.ts";
export { memoryManage, memoryManageTools, busOf, busError, MEMORY_MANAGE_ACTIONS, type MemoryManageAction, type MemoryManageArgs } from "./memory_manage.ts";
export { takeWork, fleetWorkTools, FLEET_TOOLSET } from "./fleet_work.ts";
export { skillHealth, skillHealthTools, SKILL_HEALTH_ACTIONS, type SkillHealthAction, type SkillHealthArgs } from "./skill_health_tool.ts";
