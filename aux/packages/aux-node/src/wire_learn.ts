// Learn by watching (R72, Apprentice mode): wires the learn service (mission/src/learn) to this node.
//   - panes: the A10 pane controller. view() is the pane driver's snapshot (roles, names, boxes); exec() runs a step either as
//     the owner (the owner's own hand: the same CDP input a take-over click makes, never held back by Apprentice mode) or as an
//     agent (PaneActor.act, the pane_act path: trust mode, approvals, ledger and domain checks all apply).
//   - store: the existing skills store (@trellis/skills SkillStore over <state>/skills, the node's shared skills folder), so a
//     learned skill is an app driver skill (app_origins) any agent already lists and views.
//   - D41: an agent runs a learned skill by name with ONE tool call (run_skill -> pane.act kind run_skill -> the pane actor ->
//     this file's skill runner); its steps go through the actor's own step path. The owner's replay is ledgered as pane_action
//     (actor human:<login>) like the owner's other actions, step by step, never the typed text.
// R75-2 Learn API (Apprentice only): the same wiring also holds the ApiLearnService. Its ports here: mode = the node's run-approvals
// mode (R73), the one approval card = a run approval decided on THIS machine, capture = pane/src/driver/netcapture.ts on the pane's
// existing CDP session, raw capture = the core blob store (blobPut) or, without one, <state>/learn-api/ (purged after 7 days),
// ledger events learn_api_* (counts and hashes, no bodies) appended to the core ledger.
// Routes: /mission/api/learn/* (mission/src/learn/http.ts), mounted next to the other mission routes by wire_services.ts.
// Design: docs/learn-mode.md. Specification: PRD E16-S07 (app drivers as skills), E16-S20 (learned ops).

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type http from "node:http";
import { parseSkillText, SkillStore, SKILL_FILE, SHARED_SKILLS_ENV, type AppOp } from "@trellis/skills";
// same module as @trellis/skills uses (one write-origin store); not re-exported by its index (agent-runtime review.ts imports it the same way)
import { withWriteOrigin } from "../../skills/src/provenance.ts";
import {
  ApiLearnService,
  API_CAPTURE_KEEP_MS,
  APPRENTICE_MODE,
  LearnError,
  LearnService,
  NEEDS_APPRENTICE_MESSAGE,
  CANNOT_START_HINT,
  agentEvents,
  appDisplayName,
  checkupSkills,
  createSkillTrials,
  deleteAllLearned,
  exploreCheck,
  exploreLimitMs,
  exploreViewFromText,
  handleLearnHttp,
  looksLikeAddress,
  testWords,
  unsafeReason,
  type ApiCall,
  type ApiCaptureHandle,
  type ApiLearnApproval,
  type ApiLearnPorts,
  type ExecAction,
  learnVocabFromSeed,
  pickVocab,
  vocabFileStore,
  vocabText,
  type AppAddressVocab,
  type ExecNote,
  type ExecResult,
  type ExploreView,
  type LearnedSkillData,
  type LearnedSkillInfo,
  type LearnPanePort,
  type LearnStorePort,
  type PaneRef,
  type PaneView,
  type ReplayResult,
  type ReplayAs,
  type SkillTest,
  type StoredSkill,
} from "../../mission/src/learn/index.ts";
import { clearCoverWith } from "../../mission/src/learn/blocker.ts";
import { applyTestRunsToCoverage } from "../../mission/src/learn/coverage.ts";
import type { SourceTarget } from "../../mission/src/assist/source_chat.ts";
import { collectSeed, fetchSeedProbe, pickSeed, seedFileStore, seedPromptLine, seedText, type SeedList } from "../../mission/src/learn/seed.ts";
import { cdpSeedProbe, cdpToolFetch, type SeedSession } from "../../pane/src/driver/seed_probe.ts";
import { toolClient, tryTool, type ToolClient, type ToolApproval, type ToolClientOptions, type ToolFetch, type ToolMemory, type ToolTried } from "../../mission/src/learn/tool_way.ts";
import { commandInputNames, createCommandWay, showCommandName, viewOnlyAddress, type CommandTool } from "../../mission/src/plan/command_step.ts";
import { parseStaleAfterS } from "../../mission/src/runner/fresh.ts";
import type { AbilitySkill } from "../../mission/src/plan/abilities.ts";
import { EXPLORE_DEFAULT_MS, FeatureList, noteAct, type SweepResult, type SweepSurface } from "../../mission/src/learn/explore.ts";
import { exploreObjectives, pageReady, SAVED_STATE_NOT_PUT_BACK, type KnownSkill, type ObjectiveSurface } from "../../mission/src/learn/objective.ts";
import { siteStateKeeper, type SiteStateKeeper, type SiteStatePage } from "../../mission/src/learn/site_state.ts";
import { aroundOnPane, inPaneTurn } from "../../mission/src/learn/pane_turn.ts";
import { mcpServerVersion } from "../../mission/src/learn/skill_run.ts";
import type { RunMeta } from "../../mission/src/learn/service.ts";
import type { SkillRunPayload } from "../../aux-sdk/src/types.ts";
import { stopExploring } from "../../mission/src/learn/explore_stop.ts";
import type { ExploreEnded, ExplorePaneRow, ExploreSessionPort, ExploreStarted, SkillTestRun } from "../../mission/src/assist/explore_chat.ts";
import { NetCapture, type NetSession } from "../../pane/src/driver/netcapture.ts";
import { callOp, type OpFetch, type OpLike } from "../../pane/src/driver/op_call.ts";
import { synthesizeOps, type SynthCall, type SynthStep } from "../../mission/src/learn/ops_synth.ts";
import { exampleArgs } from "../../mission/src/learn/ops_verify.ts";
import { LearnOpsService, type LearnOpsPorts } from "../../mission/src/learn/ops_review.ts";
import { learnedOpsFromSkills, setNodeCommandOps } from "./panes.ts";
import { commandOps } from "../../mission/src/plan/command_ops.ts";
import { coverProbe, pageCover } from "./cover_probe.ts";
import { denyDownloads, type DownloadGuard } from "../../pane/src/driver/downloads.ts";
import type { BrowserExtService } from "../../mission/src/browserext/service.ts";
import { runApprovals as nodeRunApprovals, type RunApprovals } from "../../mission/src/trust/run_approvals.ts";
import { limitRunApprovals, runApprovalRanOut } from "../../mission/src/assist/approvals.ts";
import { toCdp } from "../../pane/src/live/input.ts";
import { setSkillRunner, type SkillRunIO, type SkillRunResult } from "../../pane/src/controller/act.ts";
import { nodeLearnedOps } from "../../pane/src/controller/app_ops.ts";
import { makeCoreFetch } from "../../agent-runtime/src/fetch.ts";
import type { InputEvent } from "../../pane/src/index.ts";
import { validateAppUrl } from "../../mission/src/openapp/url.ts";
import { normRef } from "../../mission/src/browserext/service.ts";
import { edgeNotRunningText, extActWrapFor, nodeBrowserExt, wrapExtAct } from "./browser_ext.ts";
import { sharedSkillsDir, starterSkillsSource } from "./skills_home.ts";
// R134 SHARE-3: a skill that arrives from another machine (see "arrival" below)
import { unpackSkill, validatePackage, type SharePackage } from "../../mission/src/learn/share_pack.ts";
import { parseSkillText as parseLearnedText } from "../../mission/src/learn/skillfile.ts";
import { nodeSkillShare, nodeSkillSync, type SkillShare } from "../../mission/src/plan/skills_sync.ts";
import type { ShareAnswer, ShareEntry, ShareList } from "../../mission/src/plan/skills_remote.ts";
import { scanPackage, shouldAllowInstall } from "../../skills/src/scan.ts";
import { recordPatch, recordUse, usageFile } from "../../skills/src/usage.ts";
import { addHostMemory, createHostApprover, lookupAddresses, readHostMemory } from "./explore_hosts.ts";
import { EXPLORE_PREFIX, ExplorePlan, appBuild, continuedFrom, forgetCovered, itemKey, loadExplore, mergeRechecks, methodPromptText, saveRun, skillByName, startFresh, TIMEOUT_MAX_MS, type Continued, type ExploreSkillPort, type ItemTrail, type LoadedExplore, type RecheckRun } from "../../mission/src/learn/explore_skill.ts";
import { atomicWrite } from "../../skills/src/common.ts";
import { setCleanupStore } from "./cleanup_hook.ts";
import type { StepPort } from "../../mission/src/runner/steps.ts";
import type { MissionLedgerEvent, MissionsCorePort } from "./missions.ts";
import { createLogger, type Logger } from "../../aux-sdk/src/log.ts";

/** The slice of PaneController the learn wiring uses (structural, so tests pass a small fake). */
export interface LearnPaneController {
  /** All open panes, or (with an agent id) the panes that agent owns. */
  list(agentId?: string): Array<{ pane_id: string; title?: string; /** the app's own site */ app?: string; url?: string; /** the agent that holds the pane */ agent_id?: string; /** D73: owner_open_app = the owner's Open app */ source?: string; in_canvas?: string }>;
  /** D78: the agent's pane_open; an exploring session refuses it for the agent it guards (the learn wiring puts a check in front). */
  open?(params: Record<string, unknown>): Promise<unknown>;
  /** R142: closes a pane (the hidden pane a shared skill's test run opened). */
  close?(paneId: string, reason: string): Promise<void>;
  get(paneId: string):
    | {
        app: string;
        actor: {
          driver: { /** R154: the page node a ref is bound to */ backendNodeOf?(ref: string): number | undefined; snapshot(): Promise<{ url: string; title: string; viewport: { w: number; h: number }; /** R177: the page text (a map's position readout) */ text?: string; refs: Array<{ ref: string; role: string; name: string; sensitive?: boolean; /** a link's address (the pane driver's snapshot gives it for links) */ href?: string; box?: { x: number; y: number; w: number; h: number }; point?: { x: number; y: number } }> }> };
          act(request: unknown, opts?: { intent?: string }): Promise<{ ok: boolean; result?: string; summary: string; error?: { code: string; message: string } }>;
          /** D41: ledgers one step of the owner's replay as pane_action (PaneActor.recordOwnerStep). */
          recordOwnerStep?(rec: { actor: string; kind: string; summary: string; ok: boolean; label?: string; point?: { x: number; y: number }; chars?: number; extra?: Record<string, unknown> }): Promise<unknown>;
        };
        page: { send(method: string, params?: Record<string, unknown>): Promise<unknown>; on?(method: string, handler: (params: Record<string, unknown>) => void): () => void };
      }
    | undefined;
}

const KEY_CODES: Record<string, string> = { Enter: "Enter", Tab: "Tab", Escape: "Escape", Backspace: "Backspace", Delete: "Delete", ArrowUp: "ArrowUp", ArrowDown: "ArrowDown", ArrowLeft: "ArrowLeft", ArrowRight: "ArrowRight", Home: "Home", End: "End", PageUp: "PageUp", PageDown: "PageDown", " ": "Space" };

function modMask(mods: string[] | undefined): number {
  let m = 0;
  for (const n of mods ?? []) m |= n === "Alt" ? 1 : n === "Control" ? 2 : n === "Meta" ? 4 : n === "Shift" ? 8 : 0;
  return m;
}

/** The owner's own hand: CDP input, the same calls a take-over click and key press make (pane/live/input.ts toCdp). */
async function execAsOwner(page: { send(m: string, p?: Record<string, unknown>): Promise<unknown> }, a: ExecAction): Promise<ExecResult> {
  const send = async (events: InputEvent[]): Promise<void> => {
    for (const ev of events) for (const c of toCdp(ev)) await page.send(c.method, c.params);
  };
  const clickAt = async (x: number, y: number, clicks = 1, button: "left" | "middle" | "right" = "left"): Promise<void> => {
    await send([{ type: "move", x, y }, { type: "down", x, y, button, clicks }, { type: "up", x, y, button, clicks }]);
  };
  try {
    switch (a.kind) {
      case "click":
        if (a.x === undefined || a.y === undefined) return { ok: false, error: "no place to click" };
        await clickAt(a.x, a.y, a.clickCount ?? 1, a.button ?? "left");
        return { ok: true };
      case "type":
        if (a.x !== undefined && a.y !== undefined) await clickAt(a.x, a.y);
        await send([{ type: "text", text: a.text }]);
        return { ok: true };
      case "key":
        await send([
          { type: "key_down", key: a.key, code: KEY_CODES[a.key] ?? a.key, mods: modMask(a.modifiers) },
          { type: "key_up", key: a.key, code: KEY_CODES[a.key] ?? a.key, mods: modMask(a.modifiers) },
        ]);
        return { ok: true };
      case "scroll":
        await send([{ type: "wheel", x: a.x ?? 10, y: a.y ?? 10, dx: a.dx, dy: a.dy }]);
        return { ok: true };
      case "navigate":
        await page.send("Page.navigate", { url: a.url });
        return { ok: true };
    }
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

type RawSnapshot = { url: string; title: string; viewport: { w: number; h: number }; /** R177: the page text, readouts included */ text?: string; refs: Array<{ ref: string; role: string; name: string; sensitive?: boolean; /** D94: aria-checked / aria-pressed, when the page shows one */ checked?: boolean | "mixed"; pressed?: boolean; box?: { x: number; y: number; w: number; h: number }; point?: { x: number; y: number } }> };

function toView(s: RawSnapshot): PaneView {
  return { url: s.url, title: s.title, viewport: s.viewport, refs: s.refs.map((r) => ({ ref: r.ref, role: r.role, name: r.name, ...(r.sensitive ? { sensitive: true } : {}), ...(r.box ? { box: r.box } : {}), ...(r.point ? { point: r.point } : {}), ...(r.checked === true || r.checked === false ? { checked: r.checked } : {}), ...(typeof r.pressed === "boolean" ? { pressed: r.pressed } : {}) })), ...(typeof s.text === "string" && s.text ? { text: s.text } : {}) };
}

/** D94: the agent's run_skill knows done / failed / needs_input; a replay that needs the agent is a failed run whose message holds the hand-over (goal, failed step, what the page shows). */
/** R112b: inputs ride the pane act's skill name after this separator (tools/src/run_skill.ts). */
const SKILL_INPUTS_SEP = "\u001f";
/** C13: the run's turn, model and mission ride after this one (tools/src/run_skill.ts RUN_META_SEP). JSON never holds it raw. */
const RUN_META_SEP = "\u001e";
const META_KEYS = ["agent_id", "turn_id", "model", "mission_id", "task_id"] as const;

/**
 * R112b / C13: the skill name, its inputs and who ran it, from a pane act's run_skill name. An agent's run_skill call always carries
 * its turn (tools/src/run_skill.ts runMetaOf); the only call without one is the fast path (fast_route.ts runs the same tool with no
 * turn), so no meta part means via fast_route. A meta part that is not readable JSON is dropped; it never breaks the call.
 */
export function decodeSkillCall(rawName: string, rawInputs?: unknown): { name: string; inputs?: Record<string, string>; run: RunMeta } {
  let head = rawName;
  let run: RunMeta = { via: "fast_route" };
  const m = rawName.lastIndexOf(RUN_META_SEP);
  if (m >= 0) {
    head = rawName.slice(0, m);
    run = { via: "agent" };
    try {
      const j = JSON.parse(rawName.slice(m + 1)) as Record<string, unknown>;
      for (const k of META_KEYS) if (typeof j?.[k] === "string" && j[k] !== "") run[k] = (j[k] as string).slice(0, 200);
    } catch {
      // unreadable meta: the run is still an agent's
    }
  }
  const idx = head.indexOf(SKILL_INPUTS_SEP);
  const name = idx >= 0 ? head.slice(0, idx).trim() : head.trim();
  let inputs: Record<string, string> | undefined;
  const take = (obj: unknown): void => {
    if (!obj || typeof obj !== "object" || Array.isArray(obj)) return;
    inputs = {};
    for (const [k, v] of Object.entries(obj)) if (typeof v === "string") inputs[k] = v;
  };
  if (rawInputs !== undefined) take(rawInputs);
  else if (idx >= 0) {
    try {
      take(JSON.parse(head.slice(idx + 1)));
    } catch {
      // ignore malformed suffix
    }
  }
  return { name, ...(inputs && Object.keys(inputs).length > 0 ? { inputs } : {}), run };
}

/** C13: a tool fetch that keeps what an app's MCP server says its version is (serverInfo.version of the initialize answer). */
export function versionSniffer(f: ToolFetch, keep: (version: string) => void): ToolFetch {
  return async (url, init) => {
    const r = await f(url, init);
    try {
      if (r && r.status >= 200 && r.status < 300 && typeof init?.body === "string" && init.body.includes('"initialize"')) {
        const v = mcpServerVersion(r.text);
        if (v) keep(v);
      }
    } catch {
      // the version is only a note for the run record
    }
    return r;
  };
}

export function toSkillRunResult(res: ReplayResult): SkillRunResult {
  return { status: res.status === "needs_agent" ? "failed" : res.status, title: res.title, message: res.message, steps: res.steps };
}

/** What one agent step answered, as the learn service reads it. */
function agentResult(out: { ok: boolean; result?: string; summary: string; error?: { code: string; message: string } }): ExecResult {
  if (out.ok) return { ok: true };
  const drafted = out.result === "drafted" || out.result === "waiting";
  return { ok: false, error: out.error?.message || out.summary || `step ${out.result ?? "failed"}`, ...(drafted ? { drafted: true } : {}) };
}

function ownerWords(a: ExecAction): { kind: string; what: string; label?: string; chars?: number } {
  switch (a.kind) {
    case "click":
      return { kind: "click", what: `click${a.text ? ` ${a.text}` : ""}`, ...(a.text ? { label: a.text } : {}) };
    case "type":
      return { kind: "type", what: `type ${a.text.length} character${a.text.length === 1 ? "" : "s"}`, chars: a.text.length };
    case "key":
      return { kind: "key", what: `press ${a.key}` };
    case "scroll":
      return { kind: "scroll", what: "scroll" };
    case "navigate": {
      let where = a.url;
      try {
        const u = new URL(a.url);
        where = u.origin + u.pathname; // never a query string: it may carry a token
      } catch {
        // keep as given
      }
      return { kind: "navigate", what: `open ${where}` };
    }
  }
}

/**
 * D96: the named elements of an add-on tab, read from its snapshot text: each line under "Interactive elements:" is
 * `[e12] role "name" (flag, flag)`. Only that block is read (the later "Text:" part is page text, never elements).
 */
export function extPaneRefs(text: string): PaneRef[] {
  const out: PaneRef[] = [];
  let inList = false;
  for (const line of text.split("\n")) {
    if (!inList) {
      inList = /^Interactive elements:/.test(line);
      continue;
    }
    if (/^Text:/.test(line)) break;
    const m = /^\[@?(e\d+)\]\s+(\S+)(?:\s+"((?:[^"\\]|\\.)*)")?(?:\s+\(([^)]*)\))?\s*$/.exec(line);
    if (!m) continue;
    const flags = (m[4] ?? "").split(",").map((f) => f.trim());
    const name = (m[3] ?? "").replace(/\\(.)/g, "$1");
    out.push({
      ref: m[1]!,
      role: m[2]!,
      name,
      ...(name === "Sensitive field" ? { sensitive: true } : {}),
      ...(flags.includes("checked") ? { checked: true as const } : flags.includes("mixed") ? { checked: "mixed" as const } : {}),
    });
  }
  return out;
}

/** The pane controller as the learn service sees a pane. `login` names the owner in the ledger (human:<login>). */
export function learnPanePort(ctl: LearnPaneController, o: { login?: () => string } = {}): LearnPanePort {
  // D74/D78: the page's own title, kept from the last look at each pane, for an app whose pane title is only its address
  const pageTitles = new Map<string, string>();
  return {
    async view(paneId): Promise<PaneView> {
      const p = ctl.get(paneId);
      if (!p) throw new Error("pane is closed");
      const v = toView(await p.actor.driver.snapshot());
      if (v.title) pageTitles.set(paneId, v.title);
      return v;
    },
    app(paneId) {
      const p = ctl.get(paneId);
      if (!p) return null;
      const title = ctl.list().find((i) => i.pane_id === paneId)?.title ?? "";
      return { name: appDisplayName({ title, pageTitle: pageTitles.get(paneId), url: p.app }), origin: p.app };
    },
    // R154: what covers a click target (the page's hit test), so a replay closes a dialog or first-run screen instead of clicking under it
    async covering(paneId, at) {
      const p = ctl.get(paneId);
      // the target is found by its node (the ref's), never by its text; a ref that cannot be resolved means "no cover" (the safe direction)
      return p && at.ref ? coverProbe(p.page, at, p.actor.driver.backendNodeOf?.(at.ref)) : null;
    },
    async pageCover(paneId) {
      const p = ctl.get(paneId);
      return p ? pageCover(p.page) : null;
    },
    async exec(paneId, action, as: ReplayAs, note?: ExecNote): Promise<ExecResult> {
      const p = ctl.get(paneId);
      if (!p) return { ok: false, error: "pane is closed" };
      if (as === "owner") {
        const res = await execAsOwner(p.page, action);
        // D41: the owner's replay is audited like the owner's other actions (one pane_action per step; never the typed text)
        if (note && p.actor.recordOwnerStep) {
          const w = ownerWords(action);
          const point = "x" in action && action.x !== undefined && "y" in action && action.y !== undefined ? { x: action.x, y: action.y } : undefined;
          await p.actor
            .recordOwnerStep({
              actor: `human:${(o.login?.() || "owner").replace(/\s+/g, "_")}`,
              kind: w.kind,
              summary: `Replayed ${note.title}${note.step >= 0 ? ` (step ${note.step + 1} of ${note.steps})` : " (start page)"}: ${w.what}${res.ok ? "" : ` did not run (${res.error})`}`,
              ok: res.ok,
              ...(w.label ? { label: w.label } : {}),
              ...(point ? { point } : {}),
              ...(w.chars !== undefined ? { chars: w.chars } : {}),
              extra: { via: "learned_skill", skill: note.skill, skill_step: note.step + 1, skill_steps: note.steps },
            })
            .catch(() => undefined);
        }
        return res;
      }
      // an agent runs it through the pane_act path: refs and text name the target, x/y only when nothing else does
      const req = action.kind === "click" || action.kind === "type" ? agentRequest(action) : action;
      return agentResult(await p.actor.act(req, { intent: "run learned skill" }));
    },
  };
}

/** D41: the pane actor's own steps as a pane port, for run_skill (the actor is busy with the run_skill act itself, so it cannot be re-entered). */
export function actorPanePort(base: LearnPanePort, io: SkillRunIO): LearnPanePort {
  return {
    view: async (): Promise<PaneView> => toView((await io.view()) as unknown as RawSnapshot),
    app: (paneId) => base.app(paneId),
    ...(base.covering ? { covering: (paneId: string, at: { x: number; y: number; name: string; ref?: string }) => base.covering!(paneId, at) } : {}),
    exec: async (_paneId, action): Promise<ExecResult> => {
      const req = action.kind === "click" || action.kind === "type" ? agentRequest(action) : action;
      return agentResult(await io.step(req as Record<string, unknown>));
    },
  };
}

function agentRequest(a: Extract<ExecAction, { kind: "click" | "type" }>): unknown {
  const { x, y, text, ...rest } = a as typeof a & { text?: string };
  if (a.kind === "click") return a.ref ? { ...rest, ref: a.ref } : text ? { ...rest, text } : { ...rest, x, y };
  return a.ref ? { ...rest, text: a.text, ref: a.ref } : { ...rest, text: a.text, ...(x !== undefined ? { x, y } : {}) };
}

export interface LearnStoreOptions {
  /** The node's state dir: skills live in <stateDir>/skills, the shared skills folder agents mirror. */
  stateDir: string;
  /** Core ledger.append for the store's skill_write events. */
  append: (events: Array<{ kind: "skill_write" | "memory_write"; payload: Record<string, unknown>; sensitivity: "public" | "internal" | "secret" }>) => Promise<unknown>;
}

/** The existing skills store as the learn service's store. */
export function learnStorePort(o: LearnStoreOptions): LearnStorePort {
  const store = new SkillStore({ home: o.stateDir, append: async (e) => void (await o.append(e as never)) });
  return {
    async create(id, text) {
      // v1.1.0 C3b: everything created here is a learned or an exploring skill (Watch/Learn, explore, source). Said here, not
      // left to provenance.ts createOrigin, which reads learned / explore_method at the top of the text only; in the Agent
      // Skills form (the default since C3b) they sit under metadata.
      await withWriteOrigin("learn", () => store.manage({ action: "create", name: id, content: text }));
    },
    async list(): Promise<StoredSkill[]> {
      const out: StoredSkill[] = [];
      for (const s of await store.list()) {
        if (s.frontmatter["learned"] !== true) continue;
        try {
          const file = path.join(s.path, SKILL_FILE);
          const [text, st] = await Promise.all([fs.readFile(file, "utf8"), fs.stat(file)]);
          out.push({ id: s.name, text, updated_at: st.mtime.toISOString() });
        } catch {
          // a skill that cannot be read is not listed
        }
      }
      return out;
    },
    async patch(id, oldText, newText) {
      await store.manage({ action: "patch", name: id, old_string: oldText, new_string: newText });
    },
    async archive(id) {
      await store.manage({ action: "archive", name: id });
    },
    // D97: the steps a repair replaced are kept in the skill's own folder (references/)
    async writeFile(id, relPath, content) {
      await store.manage({ action: "write_file", name: id, file_path: relPath, content });
    },
  };
}

/** One app_learn call from an agent (pane.act request kind "app_learn", panes.ts). The core stamped agent_id. */
export interface AgentLearnCall {
  action: "start" | "stop" | "status";
  agent_id: string;
  /** start: the pane to learn. stop / status: optional; absent or "*" means the agent's own session(s). */
  pane_id?: string;
  app_name?: string;
  signal?: AbortSignal;
}

/** The explore-an-app skill text Kheira puts in the agent's first exploring prompt (the starter skill of this build, else the node's own copy), without its frontmatter. */
export function exploreSkillText(stateDir?: string): string | undefined {
  const files: string[] = [];
  const src = starterSkillsSource();
  if (src) files.push(path.join(src, "explore-an-app", SKILL_FILE));
  if (stateDir) files.push(path.join(sharedSkillsDir(stateDir), "explore-an-app", SKILL_FILE));
  for (const f of files) {
    try {
      const text = readFileSync(f, "utf8");
      return text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, "").trim() || undefined;
    } catch {
      // try the next place
    }
  }
  return undefined;
}

let agentLearnHandler: ((c: AgentLearnCall) => Promise<unknown>) | null = null;
let exploreSession: ExploreSessionPort | null = null;

/**
 * D73 (Kheira v1.0.2): the exploring session as Agent Chat starts it. KHEIRA starts it (one approval card, guard on) before the
 * agent's turn runs, ends it when the time is up or the agent stops, and saves what was recorded as a Learned skill named after
 * the app. Null when this node has no learn wiring.
 */
export function nodeExploreSession(): ExploreSessionPort | null {
  return exploreSession;
}

/**
 * R134 SRC-3: what "use source code <folder>" in Agent Chat needs from this node's learn wiring: the apps open here, the ONE approval
 * card (this node's run approvals, like exploring), and the live-app side (pane, address, the app's command list, its tool client, the
 * skills store). Null when this node has no learn wiring. Built next to the explore port in createLearnWiring.
 */
export interface SourceHost {
  panes(): ExplorePaneRow[];
  machine(): string;
  approve(what: string, o: { signal?: AbortSignal }): Promise<boolean>;
  target(pane: ExplorePaneRow, o: { signal?: AbortSignal }): Promise<SourceTarget>;
}
let sourceHost: SourceHost | null = null;
export function nodeSourceHost(): SourceHost | null {
  return sourceHost;
}
/** For tests that stand in for the learn wiring. */
export function setNodeSourceHost(h: SourceHost | null): void {
  sourceHost = h;
}
/**
 * R134 SRC-3: the review card of "use source code" is served on the same two routes as the Learn API card (assist/learn_review.ts).
 * The learn http handler (mounted before the ops one) asks this first; it answers true for a request that is its own, and may wrap a
 * GET so its messages join the list. aux-node/src/wire_source_chat.ts sets it.
 */
type SourceHttp = (req: http.IncomingMessage, res: http.ServerResponse) => Promise<boolean>;
let sourceHttp: SourceHttp | null = null;
export function setSourceHttp(fn: SourceHttp | null): void {
  sourceHttp = fn;
}

/** The node's agent entry for app_learn: panes.ts routes the agent's request here. E_UNAVAILABLE when this node has no learn wiring. */
export async function agentLearn(c: AgentLearnCall): Promise<unknown> {
  if (!agentLearnHandler) throw new LearnError("E_UNAVAILABLE", "this node cannot learn an app's API");
  return agentLearnHandler(c);
}

export interface LearnWiring {
  /** C17 (design 6.3): an exploring pass, a recording, a Watch/Learn or a Learn API session is on (closes the machine gate). */
  learningBusy?(): boolean;
  service: LearnService;
  /** R75-2: the Learn API session service (Apprentice only). */
  api: ApiLearnService;
  /** Mounted on the mission routes (mountMissionHttp ext handler). */
  http: { handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<boolean> };
  /** Stops a still-running poll and removes the node-stop hook; the sessions themselves end through api.stopAll. */
  /** D41: an agent's run_skill, as the node's skill runner runs it (a hand-over to the agent also starts following the agent's acts, D97) */
  runSkill(io: SkillRunIO): Promise<SkillRunResult>;
  /** R112b: learned skills formatted for the planner's app card (`AppAbilities.skills`), including inputs. */
  abilities(appOrigin?: string): Promise<Array<{ name: string; inputs: string[]; goal: string }>>;
  /** R112d: the same list with each skill's test status, for the overlord's planner (it is told only the working ones). */
  skillCard(appOrigin?: string): Promise<Array<AbilitySkill & { status: "working" | "not_working" | "untested" }>>;
  /** D109c: the command skill (the app's own tool) of the pane's app, by skill name or tool name; never another app's. */
  commandTool(paneId: string, name: string): Promise<CommandTool | undefined>;
  /** R165: the pane app's own show command (a learned read command whose name says it shows, flies to, zooms to ...), other than `not`; undefined when it has none. */
  showTool(paneId: string, not: string): Promise<CommandTool | undefined>;
  /** v1.0.11: opens one of the pane app's own addresses in the pane (a command answer's view link), as the agent; throws when it cannot. */
  showAddress(paneId: string, url: string): Promise<void>;
  /**
   * R154: before the agent works a page step: a dialog in the middle of the page is closed with a control that only closes it (never one that commits);
   * a dialog the step's own words name is left alone. `note` is for the agent when a dialog stays that could not be closed safely.
   */
  uncover(paneId: string, stepText: string): Promise<{ cleared: string[]; note?: string }>;
  /** R118: the address vocabulary stored for one app (or every app). */
  addressVocab(appOrigin?: string): AppAddressVocab[];
  /**
   * R122: what the mission runner needs to learn from a run. begin follows what the agent does on a pane while it works one step out live
   * (undefined when the pane is already followed, or not a pane this node can follow); end saves it as a skill for the app when the step was
   * confirmed (blanks from typed values) and keeps the skill's test result as working; used keeps or fails the test result of a skill a step ran.
   */
  stepLearn: {
    begin(paneId: string, title: string): Promise<string | undefined>;
    end(token: string, confirmed: boolean): Promise<{ skill?: string } | undefined>;
    used(paneId: string, name: string, confirmed: boolean, message: string): Promise<void>;
  };
  close(): void;
}

export interface LearnWiringOptions {
  /** The owner's login for the ledger (human:<login>); default "owner". */
  login?: () => string;
  controller: LearnPaneController | null | undefined;
  /** R79: optional browser extension service (defaults to nodeBrowserExt()?.service). */
  browserExt?: BrowserExtService | null;
  stateDir: string | undefined;
  append: LearnStoreOptions["append"];
  settleMs?: number;
  /** The node's mode id ("advisor" = Apprentice). Default: the newest mission mode this node knows (run approvals). */
  mode?: () => string | undefined;
  /** This machine's name for the approval card. */
  machine?: () => string;
  /** Where the one approval is decided. Default: this node's own run approvals (a minion approves on that minion). */
  approvals?: RunApprovals;
  /** The core blob store for the raw capture; without it the capture is a file under <stateDir>/learn-api. */
  blobPut?: (bytes: Uint8Array, contentType: string) => Promise<string>;
  /** Registers a callback for the node's / fleet's Stop (ends every Learn API session); returns the way to unregister. */
  onStop?: (fn: () => void) => () => void;
  now?: () => number;
  capMs?: number;
  /** v1.0.12: how long an attached browser tab may take to answer the check before any approval card (default 10 s). */
  probeMs?: number;
  /** v1.0.12: how long the check waits before the card goes up anyway (a later failure withdraws it; default 750 ms). */
  probeGraceMs?: number;
  /** How often the wiring looks whether the pane is still open (ms). */
  closePollMs?: number;
  /**
   * R150: the agent a hidden skill-test pane is opened for when no pane here is held by one (wire_services: fleet.ts nodePaneAgent, "overlord"
   * on the overlord node, the minion's own default agent on a minion). Absent or no answer: "overlord", as before.
   */
  defaultAgent?: () => Promise<string | undefined>;
  /** R134: how often an arrived skill is looked for (default 2 s; a look does nothing unless something changed). */
  arrivalEveryMs?: number;
  /**
   * R141: how often the test run of new skills looks whether one waits (mission/src/learn/trials.ts; a look does nothing unless a skill was
   * saved, the open apps changed or 30 s passed). Absent or 0 = off: the node (wire_services.ts) turns it on with 2 s, so a test of the
   * wiring decides itself whether background test runs happen.
   */
  newSkillTestMs?: number;
  /** R141: true while a mission step runs on this node (wire_services: the runner's current mission): no skill test run then. */
  busy?: () => boolean;
  /**
   * C17 (docs/78-v110-design.md 6.3): the machine gate (background_gate.ts runnersBusy): true while any agent's turn runs,
   * within 60 s after work, under machine load, or while a background job holds the slot. Skill trials and the arrival test wait.
   */
  backgroundBusy?: () => boolean;
  /** How long an exploring step waits for the browser to say a download was blocked (ms, default 150). */
  downloadWaitMs?: number;
  /**
   * D77: how long an app_learn start of an AGENT waits for the owner's answer before the approval card is withdrawn and the start fails
   * with E_TIMEOUT (default 170 s, just under the tool's own 180 s). A card nobody can answer must not stay open to be approved later.
   */
  agentApprovalWaitMs?: number;
  /** D93: where an error of the agent's app_learn call is written, with its cause (default: one JSON line on stderr, the aux log). */
  log?: (line: string) => void;
  /** R117: egress fetch for verifying and calling public (auth: "none") read ops. */
  egressFetch?: OpFetch;
  /** R117: optional T1 change-proposal port when wire_learn runs without bindLearnOps. */
  propose?: LearnOpsPorts["propose"];
  /** X5: structured logger for exploring try lines (defaults to aux-sdk createLogger). */
  logger?: Pick<Logger, "info">;
}

function safeOrigin(url: string): string {
  try {
    const o = new URL(url).origin;
    return o === "null" ? "" : o;
  } catch {
    return "";
  }
}

const sha256 = (b: Uint8Array | string): string => createHash("sha256").update(b).digest("hex");

function skillsRootDir(stateDir: string): string {
  return process.env[SHARED_SKILLS_ENV] || sharedSkillsDir(stateDir);
}

let cachedEnvEgress: { endpoint: string; fetch: OpFetch } | null = null;
function resolveEgressFetch(override?: OpFetch): OpFetch | undefined {
  if (override) return override;
  const fromNode = nodeLearnedOps()?.egressFetch;
  if (fromNode) return fromNode;
  const endpoint = process.env.TRELLIS_CORE_SOCKET?.trim();
  if (!endpoint) return undefined;
  if (!cachedEnvEgress || cachedEnvEgress.endpoint !== endpoint) {
    const f = makeCoreFetch(endpoint, "web", "tool");
    cachedEnvEgress = {
      endpoint,
      fetch: async (url, init) => {
        const r = await f(url, { method: init.method, ...(init.headers ? { headers: init.headers } : {}), ...(init.signal ? { signal: init.signal } : {}) } as never);
        return { status: r.status, headers: { get: (n: string) => r.headers.get(n) }, text: () => r.text() };
      },
    };
  }
  return cachedEnvEgress.fetch;
}

// ---- R117 (D108h): the reads seen while exploring are KEPT -------------------------------------------------------------------------------
export interface KeepReadsDeps {
  sessionId: string;
  paneId: string;
  app: Parameters<typeof synthesizeOps>[0]["app"];
  /** The data calls seen while exploring, and the steps they followed. */
  calls: SynthCall[];
  steps: SynthStep[];
  approvedOrigins?: string[];
  /** The page of this pane, in which each read is checked once. */
  page: ConstructorParameters<typeof LearnOpsService>[0]["ports"]["page"];
  /** Where the app's driver skill already lives, so new reads are merged into it. */
  skillsDir: string;
  /** Sends the new version of the driver skill to the change check. */
  propose: ConstructorParameters<typeof LearnOpsService>[0]["ports"]["propose"];
  audit?: ConstructorParameters<typeof LearnOpsService>[0]["ports"]["audit"];
  egressFetch?: OpFetch | undefined;
  now?: () => number;
  paceMs?: number;
}

/**
 * Turns the data calls seen while exploring into read operations, checks each once, and saves the ones that work as the app's driver skill
 * (SKILL.md with `read_ops`, one ops/*.json each) through the change check. One function for the end of the live explore session and for the
 * bench. Nothing here names an app.
 */
export async function keepExploredReads(d: KeepReadsDeps): Promise<NonNullable<ExploreEnded["ops"]>> {
  const ops = new LearnOpsService({
    paceMs: d.paceMs,
    ...(d.egressFetch ? { egressFetch: d.egressFetch } : {}),
    now: d.now ?? Date.now,
    ports: {
      page: d.page,
      existing: async (name) => {
        const dirPath = path.join(d.skillsDir, name);
        const files: Array<{ path: string; content: string }> = [];
        try {
          files.push({ path: SKILL_FILE, content: await fs.readFile(path.join(dirPath, SKILL_FILE), "utf8") });
        } catch {
          return null;
        }
        try {
          for (const f of (await fs.readdir(path.join(dirPath, "ops"))).sort()) {
            if (f.endsWith(".json")) files.push({ path: `ops/${f}`, content: await fs.readFile(path.join(dirPath, "ops", f), "utf8") });
          }
        } catch {
          // no ops yet
        }
        return { files };
      },
      propose: d.propose,
      audit: d.audit ?? (async () => undefined),
    },
  });
  const rev = await ops.begin({
    session_id: d.sessionId,
    pane_id: d.paneId,
    app: d.app,
    reason: "kheira",
    calls: d.calls,
    steps: d.steps,
    ...(d.approvedOrigins && d.approvedOrigins.length > 0 ? { approvedOrigins: d.approvedOrigins } : {}),
  });
  const working = rev.ops.filter((op) => op.verify.state === "works");
  let savedOk = false;
  let savedMessage: string | undefined;
  if (working.length > 0) {
    for (const op of working) ops.decide(rev.id, op.id, { action: "keep" });
    try {
      savedMessage = (await ops.save(rev.id)).saved?.message;
      savedOk = true;
    } catch {
      savedOk = false;
    }
  }
  return {
    kept: savedOk ? working.map((op) => ({ name: op.id, title: op.title, ...(op.control ? { control: op.control } : {}) })) : [],
    review_id: rev.id,
    total: rev.ops.length,
    ...(savedMessage ? { savedMessage } : {}),
    ...(working.length > 0 && !savedOk ? { saveFailed: true } : {}),
  };
}

// ---- R116 / R117 (D108h): what exploring reaches the app with, besides clicks --------------------------------------------------------
export interface ExploreReachDeps {
  app: Parameters<typeof synthesizeOps>[0]["app"];
  sessionId: string;
  /** The app's own tool client (R116); none = no tool is tried. */
  toolClient: () => ToolClient | undefined;
  /** The seed list: every READ tool of it is tried once up front, the ones that need no value first, so what the app answers fills the inputs of the next (D108h). */
  seed?: () => SeedList | undefined;
  /** The most time the up-front tool tests may take (default 2 minutes). */
  toolBudgetMs?: number;
  /** The page, for the app's own reads (R117); none = no read is tried. */
  page: { send: (method: string, params?: Record<string, unknown>) => Promise<unknown> } | undefined;
  /** The data calls seen so far while exploring, and the steps they followed. */
  live: () => { calls: SynthCall[]; steps: SynthStep[] } | undefined;
  approvedOrigins?: () => string[];
  /** Read operations kept from earlier sessions (a folder of skills). */
  skillsDir?: string;
  egressFetch?: OpFetch | undefined;
}

/**
 * Sets `tool` (a read tool of the app is called once; a change tool never) and `read` (a kept or just-seen read operation, or the app's own
 * safe GET from the seed evidence) on an exploring surface. One function for the live explore session (the sweep) and for the bench, so the
 * bench measures what the product does. Nothing here names an app.
 */
export function wireExploreReach(objectives: ObjectiveSurface, d: ExploreReachDeps): void {
  // D108j: with the pane's own page the pass copies the site's saved state and puts it back (the live session sets its own, taken at the start)
  const page = d.page;
  if (page && !objectives.savedState) objectives.savedState = siteStateKeeper(() => page, d.app.origin);
  // D108h: the app's read tools are tried once each, up front: what one answers (an id, a callsign) fills the same-named input of the next
  const mem: ToolMemory = new Map();
  const tried = new Map<string, ToolTried>();
  let primed: Promise<void> | undefined;
  const prime = (): Promise<void> =>
    (primed ??= (async () => {
      const client = d.toolClient();
      const items = (d.seed?.()?.items ?? []).filter((i) => i.tool && i.kind === "read");
      if (!client || items.length === 0) return;
      const stop = Date.now() + (d.toolBudgetMs ?? 120_000);
      const at = new Map<string, number>();
      for (let round = 0; round < 3; round++) {
        let any = false;
        for (const it of items) {
          if (Date.now() > stop) return;
          const was = tried.get(it.name);
          if (was && (was.way || !was.retry)) continue;
          if (at.get(it.name) === mem.size) continue;
          at.set(it.name, mem.size);
          tried.set(it.name, await tryTool(client, it, mem).catch((e): ToolTried => ({ why: (e as Error)?.message ?? "the call failed" })));
          any = true;
        }
        if (!any) break;
      }
    })());
  objectives.tool = async (item) => {
    const client = d.toolClient();
    if (!client) return undefined;
    if (item.kind === "read") {
      await prime();
      const done = tried.get(item.name);
      if (done) return done;
    }
    return tryTool(client, item, mem);
  };
  const opsLoader = d.skillsDir ? learnedOpsFromSkills({ skillsDir: d.skillsDir, ...(d.egressFetch ? { egressFetch: d.egressFetch } : {}), ttlMs: 0 }) : undefined;
  objectives.read = async (item) => {
    const page = d.page;
    if (!page) return undefined;
    const paneUrl = `${new URL(d.app.origin).origin}/`;
    await opsLoader?.refresh();
    const storedOps = opsLoader?.ops(d.app.origin) ?? [];
    const snap = d.live();
    const liveOps = snap && snap.calls.length > 0
      ? synthesizeOps({ app: d.app, session_id: d.sessionId, calls: snap.calls, steps: snap.steps, approvedOrigins: d.approvedOrigins?.() ?? [] }).candidates.map((c) => c.op as unknown as OpLike)
      : [];
    const allOps = [...storedOps, ...liveOps];
    const needle = `${item.name} ${item.detail ?? ""} ${item.evidence ?? ""}`.toLowerCase();
    const tokens = needle.split(/[^a-z0-9]+/).filter((t) => t.length >= 3);
    const matched = allOps.find((op) => {
      const hay = `${op.name} ${op.description ?? ""} ${op.request?.url ?? ""}`.toLowerCase();
      return tokens.some((tok) => hay.includes(tok));
    });
    if (matched) {
      const r = await callOp({ send: page.send as never, paneUrl, ...(d.egressFetch ? { egressFetch: d.egressFetch } : {}) }, matched, exampleArgs(matched as unknown as AppOp));
      if (r.ok && r.data !== undefined) return { data: r.data };
    }
    // App's own safe read from seed evidence (same-origin GET path, no {{slots}})
    const ev = item.evidence ?? "";
    const m = /(?:GET\s+)?(\/[A-Za-z0-9_./-]+(?:\?[A-Za-z0-9_=&.-]+)?)/.exec(ev);
    if (m?.[1] && !m[1].includes("{{")) {
      const tempOp: OpLike = {
        kind: "http",
        name: item.name.replace(/[^a-z0-9_-]+/gi, "_").toLowerCase(),
        description: item.detail ?? item.name,
        auth: "pane-profile",
        params: {},
        request: { method: "GET", url: m[1] },
        response: { format: "json" },
        checks: [{ status: 200 }],
      };
      const r = await callOp({ send: page.send as never, paneUrl }, tempOp, {});
      if (r.ok && r.data !== undefined) return { data: r.data };
    }
    return undefined;
  };
}

/** R113k: what the agent is told when nobody answered an approval in 15 minutes (plain words; it is not a "no" from the owner). */
export const RAN_OUT_MESSAGE = "the approval ran out of time (the owner did not answer within 15 minutes), so nothing was recorded. This is not a no: ask the owner again when they are at the screen.";

/** The one approval of a Learn API session: a run approval on THIS machine (Agent Chat on the overlord, the page on a minion). */
export function apiLearnApprove(approvals: RunApprovals, o: { minion: string; mission: () => string | undefined }): ApiLearnPorts["approve"] {
  let n = 0;
  limitRunApprovals(approvals); // R113k: this approval runs out after 15 minutes
  return async (req: ApiLearnApproval) => {
    const task = `learn-api:${req.pane_id}:${++n}`;
    const { decision, approval } = approvals.request({ mission_id: o.mission() ?? "learn-api", task_id: task, minion: o.minion, what: req.what });
    const aborted = new Promise<"abort">((resolve) => {
      if (req.signal?.aborted) resolve("abort");
      else req.signal?.addEventListener("abort", () => resolve("abort"), { once: true });
    });
    const d = await Promise.race([decision, aborted]);
    if (d === "abort") {
      approvals.cancelTask(task);
      return { approved: false, message: "stopped waiting for the owner's approval; nothing was recorded" };
    }
    if (d !== "approve" && runApprovalRanOut(approval)) return { approved: false, message: RAN_OUT_MESSAGE };
    return d === "approve" ? { approved: true } : { approved: false, message: "the owner did not approve learning this app's API; nothing was recorded. Do not ask again for the same thing." };
  };
}

/** R106: The one approval card when Watch/Learn starts both steps recording and data-call capture. */
export function watchLearnApprovalText(app: string, machine: string, minutes: number): string {
  return `Watch your steps and record this app's data calls on ${app}, ${machine}, for up to ${minutes} minutes. Password fields are never recorded; data calls keep addresses, shape, and sample answers with secrets removed. Stop any time.`;
}

/**
 * R108: the agent's full Watch/Learn (and explore) rides the existing app_learn request of the pane socket (panes.ts passes only
 * action, pane_id and app_name through), so what the tool adds travels in app_name as "wl1:" + JSON. A plain app name never starts
 * with it. Fields: explore (safe actions only), minutes, skill (the name to save under), keep (save and go on).
 */
export const LEARN_HINT_PREFIX = "wl1:";
export interface LearnHint {
  explore?: boolean;
  minutes?: number;
  skill?: string;
  keep?: boolean;
  save?: boolean;
  app?: string;
  /** D102: the agent's skill check-up (app = which app, merge:false = do not merge duplicates) */
  checkup?: boolean;
  merge?: boolean;
  /** R114: the agent shows the owner the feature seed list (app = which app); reads nothing new, changes nothing */
  seed_list?: boolean;
  /** R118: the agent shows the app's learned address vocabulary (app = which app); reads nothing new, changes nothing */
  address_vocab?: boolean;
  /** R141: the owner asked in Agent Chat to delete every learned skill (scope "all" = every machine, "here" = this one); asks the owner first */
  delete_all?: boolean;
  scope?: "all" | "here";
}

export function decodeLearnHint(appName: string | undefined): { hint?: LearnHint; app_name?: string } {
  if (typeof appName !== "string" || !appName.startsWith(LEARN_HINT_PREFIX)) return appName ? { app_name: appName } : {};
  let o: unknown;
  try {
    o = JSON.parse(appName.slice(LEARN_HINT_PREFIX.length));
  } catch {
    throw new LearnError("E_BAD_REQUEST", "app_learn: the request could not be read");
  }
  if (!o || typeof o !== "object" || Array.isArray(o)) throw new LearnError("E_BAD_REQUEST", "app_learn: the request could not be read");
  const r = o as Record<string, unknown>;
  const hint: LearnHint = {
    ...(r["explore"] === true ? { explore: true } : {}),
    ...(typeof r["minutes"] === "number" ? { minutes: r["minutes"] } : {}),
    ...(typeof r["skill"] === "string" && r["skill"].trim() ? { skill: r["skill"] } : {}),
    ...(r["keep"] === true ? { keep: true } : {}),
    ...(r["save"] === false ? { save: false } : {}),
    ...(r["checkup"] === true ? { checkup: true } : {}),
    ...(r["merge"] === false ? { merge: false } : {}),
    ...(r["seed_list"] === true ? { seed_list: true } : {}),
    ...(r["address_vocab"] === true ? { address_vocab: true } : {}),
    ...(r["delete_all"] === true ? { delete_all: true } : {}),
    ...(r["scope"] === "all" || r["scope"] === "here" ? { scope: r["scope"] } : {}),
  };
  return { hint, ...(typeof r["app"] === "string" && r["app"].trim() ? { app_name: r["app"] } : {}) };
}

/** R108: the one approval card when the agent explores an app on its own. */
export function exploreApprovalText(app: string, machine: string, minutes: number): string {
  return `Explore ${app} on ${machine} by itself for up to ${minutes} minutes. It only looks around (menus, links, search) and never saves, sends, buys or deletes anything. It reads the public data the app itself loads from other sites, without asking again for each site. It records its steps and this app's data calls, with secrets removed, into skills you can keep or delete. Password fields are never recorded or typed. Stop any time.`;
}

/** Raw capture store: <stateDir>/learn-api/<session>.json (0600), purged after 7 days. */
async function purgeCaptures(dir: string, now: number): Promise<void> {
  let names: string[] = [];
  try {
    names = await fs.readdir(dir);
  } catch {
    return;
  }
  for (const n of names) {
    if (!n.endsWith(".json")) continue;
    const f = path.join(dir, n);
    try {
      const st = await fs.stat(f);
      if (now - st.mtimeMs > API_CAPTURE_KEEP_MS) await fs.rm(f, { force: true });
    } catch {
      // gone already
    }
  }
}

/** R113g (F10): most add-on page titles / ended-session notes kept; older ones go first. A day of work never gets near them. */
export const EXT_TITLES_CAP = 200;
export const ENDED_CAP = 100;

/** Sets `key` as the newest entry of `map` and drops the oldest entries past `cap`. */
export function setCapped<V>(map: Map<string, V>, key: string, value: V, cap: number): void {
  map.delete(key);
  map.set(key, value);
  while (map.size > cap) {
    const oldest = map.keys().next();
    if (oldest.done) break;
    map.delete(oldest.value);
  }
}

/** Forgets the page titles of add-on tabs that are no longer open (their ids change with every add-on session). */
export function forgetClosedTitles(titles: Map<string, string>, open: ReadonlyArray<{ pane_id: string }>): void {
  if (titles.size === 0) return;
  const live = new Set(open.map((t) => t.pane_id));
  for (const id of [...titles.keys()]) if (!live.has(id)) titles.delete(id);
}

// ---- arrival: a skill from another machine (R134 SHARE-3) --------------------------------------------------------------
// docs/design/2026-12-06-r134-use-source-code.md 1.4-1.6, card 3 of section 7. SHARE-2 (plan/skills_sync.ts) copies and
// installs; here this machine decides whether it takes a version and tries what it took, once, so "works here" is its own.
// The seam is this node's share object (nodeSkillShare): its install / list / remove are wrapped, so the overlord's own
// copy and a minion's get the same rules.
//
// Ported from Hermes Agent (MIT, Nous Research), translated:
//   tools/skills_hub_install.py install_from_quarantine: scan and try the arriving copy while it is only staged (here in
//     memory), then one move through the one install path; a refused or failed copy leaves nothing behind.
//   tools/skills_guard.py should_allow_install (skills/src/scan.ts): the refusal reason is the findings'.
//   tools/skill_lock.py is_locked_skill: a pinned local skill is never replaced by a shared one.
//   tools/skills_sync_bundled_ops.py diff_bundled_skill: "kept local version" says what differs.
//   tools/skill_usage.py record_installed: an arrival counts as used today, so it is not flagged as long unused.

/** The test reason of a skill that arrived while its app was not open (or not answering): tried again at the next pane open. */
export const APP_NOT_OPEN = "untested here: app not open";
/** R142: the agent id the hidden pane of an arrival test run is opened for (never an exploring agent's, so the explore guard lets it open). */
export const SKILL_TEST_AGENT = "kheira-skill-test";
const ARRIVAL_SWEEP_MS = 60_000;

/** True while a skill that arrived from another machine still waits for this machine's own test run. */
export function awaitsArrivalTest(test: SkillTest | undefined): boolean {
  return test?.status === "untested" && !test.at && /^(it arrived from another machine|untested here)/.test(test.reason ?? "");
}

/**
 * R142: a skill that only calls the app's own command to read, with no clicks to fall back on. Its test run may go through the owner's
 * attached tab: the command is sent from this machine (no click, no page load), so the page the owner sees is not changed.
 */
export function readsOnlyCommand(data: LearnedSkillData): boolean {
  const way = data.tool;
  return Boolean(way && way.steps.length > 0 && way.steps.every((x) => x.kind === "read") && data.steps.length === 0);
}

function sameOrigin(url: string, origin: string): boolean {
  try {
    return new URL(url).origin === new URL(origin).origin;
  } catch {
    return false;
  }
}

/** R142: the pane port of a test run through the owner's tab: it never looks at or acts on the page (a command-only run needs neither). */
const OWNER_TAB_PORT: LearnPanePort = {
  view: async () => {
    throw new Error("a test run does not look at the owner's tab");
  },
  app: () => null,
  exec: async () => ({ ok: false, error: "a test run does not act on the owner's tab" }),
};

/** What this machine remembers about an arriving skill, for the sharing list and the skills page. */
interface ArrivalNote {
  /** Plain words shown with the skill. */
  text?: string;
  title?: string;
  made_on?: string;
  made_by?: string;
  /** Versions this machine did not take: "remove from every machine" has to cover them too. */
  shas: string[];
}
interface ArrivalState {
  /** Newer versions of a skill that works here, held until they pass their own test here. */
  held: Record<string, { skill: string; package: SharePackage; history: string[] }>;
  notes: Record<string, ArrivalNote>;
}

export interface SkillArrivalDeps {
  share: () => SkillShare | null;
  service: Pick<LearnService, "get" | "listWithData" | "verify" | "markTest">;
  /** A learn service over a staged copy held in memory only (nothing on disk). */
  stage: (id: string, text: string) => Pick<LearnService, "verify">;
  /** The panes a test run may use now, with the app's origin. `tab`: the owner's attached browser tab (only a read-only command is tested through it). */
  panes: () => Array<{ pane_id: string; origin: string; tab?: boolean }>;
  /**
   * R142: opens a hidden Kheira pane of the app for one test run (not on the canvas; closed right after). Used for a skill that needs clicks
   * while the app is open here only as the owner's tab. Undefined (or an answer of undefined) when this machine cannot open one.
   */
  openPane?: (origin: string, url: string) => Promise<{ pane_id: string; close(): Promise<void> } | undefined>;
  /** Runs a test with the app's saved state put back afterwards. */
  around?: <T>(paneId: string, origin: string, run: () => Promise<T>) => Promise<T>;
  writeFile: (skill: string, relPath: string, content: string) => Promise<void>;
  /** Where the skill's folder is, and whether the owner pinned it. */
  local: (skill: string) => Promise<{ pinned: boolean; root: string } | undefined>;
  stateFile: string;
  machine: string;
  audit?: (kind: "skill_share_test" | "skill_share_refused", payload: Record<string, unknown>) => unknown;
  limitMs?: number;
  now?: () => number;
}

export interface SkillArrival {
  /** Wraps the node's share object, once it exists. */
  hook(): void;
  /** Tries what waits for a test, when an app was opened or closed, something arrived, or a minute passed. */
  tick(): Promise<void>;
  close(): void;
}

/** What differs between the copy here and the one that arrived, in plain words (Hermes diff_bundled_skill). */
function skillDifference(here: LearnedSkillData, theirs: LearnedSkillData): string {
  const parts: Array<[keyof LearnedSkillData, string]> = [["tool", "the app command it calls"], ["direct", "its address settings"], ["steps", "its steps"], ["start_url", "its start page"], ["goal", "what counts as done"], ["inputs", "its blanks"], ["name", "its name"]];
  const differ = parts.filter(([k]) => JSON.stringify(here[k] ?? null) !== JSON.stringify(theirs[k] ?? null)).map(([, words]) => words);
  return differ.length ? `it differs in ${differ.join(", ")}` : "";
}

export function createSkillArrival(d: SkillArrivalDeps): SkillArrival {
  type Inner = Pick<SkillShare, "list" | "install" | "remove">;
  let hooked: { share: SkillShare; inner: Inner; own: Inner } | undefined;
  let tail: Promise<unknown> = Promise.resolve();
  const queue = <T>(run: () => Promise<T>): Promise<T> => {
    const next = tail.then(run, run);
    tail = next.catch(() => undefined);
    return next;
  };
  const load = async (): Promise<ArrivalState> => {
    try {
      return { held: {}, notes: {}, ...(JSON.parse(await fs.readFile(d.stateFile, "utf8")) as Partial<ArrivalState>) };
    } catch {
      return { held: {}, notes: {} };
    }
  };
  /** One change of the record at a time. */
  const change = (f: (s: ArrivalState) => void): Promise<void> =>
    queue(async () => {
      const s = await load();
      const before = JSON.stringify(s);
      f(s);
      if (JSON.stringify(s) !== before) await atomicWrite(d.stateFile, `${JSON.stringify(s, null, 1)}\n`);
    });
  const noteOf = (s: ArrivalState, uid: string): ArrivalNote => (s.notes[uid] ??= { shas: [] });
  const say = (uid: string, text: string, sha?: string): Promise<void> =>
    change((s) => {
      const n = noteOf(s, uid);
      n.text = text.slice(0, 400);
      if (sha && !n.shas.includes(sha)) n.shas.push(sha);
    });
  const drop = (uid: string, o: { keepShas?: boolean } = {}): Promise<void> =>
    change((s) => {
      delete s.held[uid];
      const n = s.notes[uid];
      if (o.keepShas && n?.shas.length) delete n.text;
      else delete s.notes[uid];
    });

  let dirty = true;
  let lastPanes = "";
  let lastSweep = 0;
  let running: Promise<void> | undefined;
  /** Skills whose app did not answer: not tried again until the open apps change. */
  const down = new Set<string>();
  /** R142: the hidden panes opened for a test run: never counted as an app the owner opened (that would wake the sweep again). */
  const ours = new Set<string>();

  function wrap(share: SkillShare): Inner {
    const inner: Inner = { list: share.list.bind(share), install: share.install.bind(share), remove: share.remove.bind(share) };

    async function install(raw: SharePackage, history: string[]): Promise<ShareAnswer> {
      let pkg: SharePackage;
      try {
        pkg = await validatePackage(raw);
      } catch {
        return inner.install(raw, history); // it refuses and records why
      }
      const verdict = shouldAllowInstall(scanPackage(pkg.files, "trusted", { name: pkg.skill, source: pkg.made_on ?? "" }));
      if (verdict.allowed !== true) {
        await d.audit?.("skill_share_refused", { action: "refused", skill: pkg.skill, source: pkg.made_on ?? "", trust_level: "realm", verdict: "refused", content_hash: pkg.content_sha, extra: verdict.reason.slice(0, 300) });
        return { state: "refused", reason: verdict.reason };
      }
      const md = pkg.files.find((f) => f.path === "SKILL.md")!.content;
      const theirs = pkg.kind === "learned" ? parseLearnedText({ id: pkg.skill, text: md })?.data : undefined;
      const about = { title: theirs ? `${pkg.app_name}: ${theirs.name}` : pkg.app_name, ...(pkg.made_on ? { made_on: pkg.made_on } : {}), ...(pkg.made_by ? { made_by: pkg.made_by } : {}) };

      const here = await inner.list();
      const have = here.skills.find((x) => x.uid === pkg.uid && x.state === "present");
      const deletedHere = here.deleted.some((g) => g.uid === pkg.uid && g.shas.includes(pkg.content_sha));
      // a newer version of a skill that works here has to work here too before it replaces it
      if (have && !deletedHere && theirs && have.content_sha !== pkg.content_sha && history.includes(have.content_sha)) {
        const mine = await d.service.get(have.skill).catch(() => undefined);
        if (mine?.data.test?.status === "working" && !(await d.local(have.skill))?.pinned) {
          const text = "kept local version while the shared one is tested here";
          await change((s) => {
            s.held[pkg.uid] = { skill: have.skill, package: pkg, history };
            Object.assign(noteOf(s, pkg.uid), about);
          });
          await say(pkg.uid, text, pkg.content_sha);
          dirty = true;
          return { state: "kept", skill: have.skill, reason: text };
        }
      }
      await drop(pkg.uid, { keepShas: true });
      const answer = await inner.install(pkg, history);
      await notTaken(pkg, answer);
      if (answer.state === "installed" && answer.skill) {
        await installed(answer.skill);
        if (verdict.reason) await say(pkg.uid, verdict.reason);
      } else if (answer.state === "waiting") {
        await change((s) => void Object.assign(noteOf(s, pkg.uid), about));
      }
      return answer;
    }

    async function list(): Promise<ShareList> {
      const out = await inner.list();
      const s = await load();
      return {
        ...out,
        skills: out.skills.map((x): ShareEntry => {
          const n = s.notes[x.uid];
          if (!n) return x;
          // a skill still waiting for its app: its plain name, and who made it
          if (x.state === "waiting") return { ...x, ...(n.title ? { title: n.title } : {}), ...(n.made_on ? { made_on: n.made_on } : {}), ...(n.made_by ? { made_by: n.made_by } : {}) };
          return n.text ? { ...x, reason: n.text } : x;
        }),
        deleted: out.deleted.map((g) => (s.notes[g.uid]?.shas.length ? { ...g, shas: [...new Set([...g.shas, ...s.notes[g.uid]!.shas])] } : g)),
      };
    }

    const own: Inner = {
      list,
      install,
      async remove(uid, o) {
        await drop(uid);
        return inner.remove(uid, o);
      },
    };
    Object.assign(share, own);
    hooked = { share, inner, own };
    return own;
  }

  function unhook(): void {
    // only what is still ours is put back
    if (hooked && hooked.share.install === hooked.own.install) Object.assign(hooked.share, hooked.inner);
    hooked = undefined;
  }

  function hook(): void {
    const share = d.share();
    if (!share || hooked?.share === share) return;
    unhook();
    wrap(share);
    dirty = true;
  }

  /** A version this machine did not take (pinned, changed here): remembered, so "remove from every machine" covers it. */
  async function notTaken(pkg: SharePackage, answer: ShareAnswer): Promise<void> {
    if (answer.state === "kept") await say(pkg.uid, `kept local version: ${answer.reason ?? "the shared one was not installed"}`, pkg.content_sha);
  }

  async function installed(skill: string): Promise<void> {
    dirty = true;
    const at = await d.local(skill);
    if (at) await recordUse(usageFile(at.root), skill, new Date(d.now?.() ?? Date.now()), 0);
  }

  const around = <T>(paneId: string, origin: string, run: () => Promise<T>): Promise<T> => (d.around ? d.around(paneId, origin, run) : run());

  /** Where a test run of this skill goes: "pane" (a Kheira pane already open), "tab" (the owner's tab), "hidden pane" (opened for it). */
  type TestPane = { pane_id: string; where: "pane" | "tab" | "hidden pane"; close?: () => Promise<void> };
  /**
   * R142: a Kheira pane of the app when one is open. Else, while the app is open as the owner's attached tab: a read-only command runs
   * through that tab (nothing on the page is touched), and a skill that needs clicks gets a hidden Kheira pane opened for its run.
   * `opening` says a hidden pane was wanted (no pane then means it did not open). Nothing open here at all: it waits.
   */
  async function testPane(origin: string, data: LearnedSkillData): Promise<{ pane?: TestPane; opening?: boolean }> {
    const open = d.panes().filter((p) => p.origin === origin && !ours.has(p.pane_id));
    const own = open.find((p) => !p.tab);
    if (own) return { pane: { pane_id: own.pane_id, where: "pane" } };
    const tab = open.find((p) => p.tab);
    if (!tab) return {};
    if (readsOnlyCommand(data)) return { pane: { pane_id: tab.pane_id, where: "tab" } };
    if (!d.openPane) return {};
    const start = data.start_url && sameOrigin(data.start_url, origin) ? data.start_url : origin;
    const opened = await d.openPane(origin, start).catch(() => undefined);
    if (!opened) return { opening: true };
    ours.add(opened.pane_id);
    return { pane: { pane_id: opened.pane_id, where: "hidden pane", close: () => opened.close().catch(() => undefined) }, opening: true };
  }
  /** One test run on that pane, with the app's state put back; a hidden pane is closed after. The owner's tab is never navigated. */
  const runOn = async (pane: TestPane, origin: string, run: (paneId: string, o: { port?: LearnPanePort; stay?: boolean }) => Promise<SkillTest>): Promise<SkillTest> => {
    try {
      return await around(pane.pane_id, origin, () => run(pane.pane_id, pane.where === "tab" ? { port: OWNER_TAB_PORT, stay: true } : {}));
    } finally {
      await pane.close?.();
    }
  };
  const notAnswering = (r: SkillTest): boolean => r.status === "not_working" && /could not open the start page/.test(r.reason ?? "");

  /** What this machine's test run did, without any value the app answered (field names only). */
  async function evidence(skill: string, data: LearnedSkillData, result: SkillTest, ms: number, where?: TestPane["where"]): Promise<void> {
    const machine = d.machine.replace(/[^A-Za-z0-9_.-]+/g, "-").slice(0, 60) || "machine";
    const doc = {
      at: result.at,
      machine: d.machine,
      way: data.tool ? "command" : data.direct ? "address" : "clicks",
      ...(data.tool ? { tool: data.tool.steps.map((x) => x.tool), args: data.tool.steps.map((x) => Object.keys(x.args ?? {})), fields: data.tool.fields ?? [] } : {}),
      ms,
      ...(where ? { where } : {}),
      status: result.status,
      ...(result.reason ? { reason: result.reason } : {}),
    };
    await d.writeFile(skill, `references/test-${machine}.json`, `${JSON.stringify(doc, null, 1)}\n`).catch(() => undefined);
    await d.audit?.("skill_share_test", { skill, machine: d.machine, status: result.status, way: doc.way, ms });
  }

  /** Newer versions held back: tried while staged, installed only when they work here. */
  async function tryHeld(inner: Inner): Promise<void> {
    for (const [uid, h] of Object.entries((await load()).held)) {
      const now = await inner.list();
      const have = now.skills.find((x) => x.uid === uid && x.state === "present");
      const mine = have ? await d.service.get(have.skill).catch(() => undefined) : undefined;
      if (!have || !mine) {
        await drop(uid, { keepShas: true }); // deleted here meanwhile: it does not come back
        continue;
      }
      const origin = mine.info.app.origin;
      const staged = await unpackSkill(h.package, { origin }).catch(() => undefined);
      const text = staged?.files.find((f) => f.path === "SKILL.md")?.content;
      const theirs = text ? parseLearnedText({ id: have.skill, text })?.data : undefined;
      if (!text || !theirs) {
        await drop(uid, { keepShas: true });
        continue;
      }
      const keep = async (why: string): Promise<void> => {
        const differs = skillDifference(mine.data, theirs);
        await change((s) => void delete s.held[uid]);
        await say(uid, `kept local version, ${why}${differs ? ` (${differs})` : ""}`);
      };
      // a command that changes something is never run without the owner: it cannot prove itself here
      if (unsafeReason(theirs)) {
        await keep("the shared one changes something in the app, so it was not run here");
        continue;
      }
      const { pane } = await testPane(origin, theirs);
      if (!pane) {
        await say(uid, "kept local version; the shared one is not tested here yet: app not open");
        continue;
      }
      const started = d.now?.() ?? Date.now();
      const result = await runOn(pane, origin, (paneId, o) => d.stage(have.skill, text).verify(have.skill, paneId, { limitMs: d.limitMs ?? 30_000, via: "share_test", ...o }));
      if (notAnswering(result) || result.status === "untested") {
        await say(uid, `kept local version; the shared one is not tested here yet: ${notAnswering(result) ? "app not open" : result.reason}`);
        continue;
      }
      if (result.status !== "working") {
        await keep(`the shared one failed here: ${result.reason ?? "no reason kept"}`);
        await d.audit?.("skill_share_test", { skill: have.skill, machine: d.machine, status: result.status, kept_local: true });
        continue;
      }
      // deleted here while its test ran: it does not come back
      if (!(await inner.list()).skills.some((x) => x.uid === uid && x.state === "present")) {
        await drop(uid, { keepShas: true });
        continue;
      }
      await drop(uid, { keepShas: true });
      const answer = await inner.install(h.package, h.history);
      await notTaken(h.package, answer);
      if (answer.state !== "installed" || !answer.skill) continue;
      await installed(answer.skill);
      await d.service.markTest(answer.skill, result);
      await evidence(answer.skill, theirs, result, (d.now?.() ?? Date.now()) - started, pane.where);
    }
  }

  /** The one test run of what arrived (D96): reads, address and click skills run; a change command never does. */
  async function tryArrived(): Promise<void> {
    for (const s of await d.service.listWithData()) {
      if (!awaitsArrivalTest(s.data.test) || down.has(s.info.id)) continue;
      const started = d.now?.() ?? Date.now();
      let result: SkillTest;
      let where: TestPane["where"] | undefined;
      if (unsafeReason(s.data)) {
        result = await d.service.verify(s.info.id, ""); // says "may change data" and runs nothing
      } else {
        const origin = s.info.app.origin;
        const closed: SkillTest = { status: "untested", reason: APP_NOT_OPEN };
        const { pane, opening } = await testPane(origin, s.data);
        if (!pane) {
          if (opening) down.add(s.info.id); // the hidden pane did not open: not tried again until the open apps change
          if (s.data.test!.reason !== APP_NOT_OPEN) await d.service.markTest(s.info.id, closed);
          continue;
        }
        where = pane.where;
        result = await runOn(pane, origin, (paneId, o) => d.service.verify(s.info.id, paneId, { limitMs: d.limitMs ?? 30_000, via: "share_test", ...o }));
        if (notAnswering(result)) {
          down.add(s.info.id);
          await d.service.markTest(s.info.id, closed);
          continue;
        }
      }
      await evidence(s.info.id, s.data, result, (d.now?.() ?? Date.now()) - started, where);
    }
  }

  async function sweep(): Promise<void> {
    hook();
    if (!hooked) return; // a node that shares nothing has nothing arriving
    // R142: the owner's tabs count (a tab attached later wakes what waited for its app); the hidden test panes do not
    const panes = d
      .panes()
      .filter((p) => !ours.has(p.pane_id))
      .map((p) => `${p.pane_id} ${p.origin}`)
      .sort()
      .join("\n");
    const opened = panes !== lastPanes;
    const now = d.now?.() ?? Date.now();
    if (!dirty && !opened && now - lastSweep < ARRIVAL_SWEEP_MS) return;
    dirty = false;
    lastPanes = panes;
    lastSweep = now;
    if (opened) down.clear();
    // listing wakes the packages that waited for their app to be opened here (SHARE-2)
    await hooked.inner.list();
    await tryHeld(hooked.inner);
    await tryArrived();
  }

  return {
    hook,
    tick: () => (running ??= sweep().finally(() => (running = undefined))),
    close: unhook,
  };
}

/** The learn service's store over one staged SKILL.md held in memory (Hermes' quarantine, without a folder to clean up). */
export function stagedSkillStore(id: string, text: string): LearnStorePort {
  let current = text;
  return {
    create: async () => undefined,
    list: async () => [{ id, text: current, updated_at: new Date(0).toISOString() }],
    patch: async (_id, from, to) => void (current = current.replace(from, () => to)),
    archive: async () => undefined,
  };
}

/**
 * R141: the backup "delete all learned skills" writes first: every learned skill's whole folder (SKILL.md, ops, references) and this
 * machine's sharing records, under <state>/learned-skills-backup/<time>/, with a manifest. Throws (and nothing is deleted) when a skill
 * cannot be copied.
 */
export async function backupLearnedSkills(stateDir: string, ids: string[], at: Date): Promise<string> {
  const dir = path.join(stateDir, "learned-skills-backup", at.toISOString().replace(/[:.]/g, "-"));
  await fs.mkdir(dir, { recursive: true });
  const where = new Map((await new SkillStore({ home: stateDir }).list()).map((s) => [s.name, s.path] as const));
  for (const id of ids) {
    const src = where.get(id);
    if (!src) throw new LearnError("E_NOT_FOUND", `the skill ${id} could not be found to back it up, so nothing was deleted`);
    await fs.cp(src, path.join(dir, "skills", id), { recursive: true });
  }
  for (const f of ["skills-share.json", "skills-arrival.json"]) await fs.copyFile(path.join(stateDir, f), path.join(dir, f)).catch(() => undefined);
  await fs.writeFile(path.join(dir, "manifest.json"), `${JSON.stringify({ at: at.toISOString(), skills: ids }, null, 1)}\n`);
  return dir;
}

/** Null when this node has no pane controller (or browser extension) or no state dir (nothing to watch, nowhere to save). */
export function createLearnWiring(o: LearnWiringOptions): LearnWiring | null {
  const auxLog = o.logger ?? createLogger();
  const ext = o.browserExt !== undefined ? o.browserExt : (nodeBrowserExt()?.service ?? null);
  if ((!o.controller && !ext) || !o.stateDir) return null;
  const ctl: LearnPaneController = o.controller ?? { list: () => [], get: () => undefined };
  const stateDir = o.stateDir;
  const basePanes = learnPanePort(ctl, { ...(o.login ? { login: o.login } : {}) });
  /**
   * R179: the address the pane's page is on NOW (the app moves its own hash as the map moves: \"&alt=54545&l=f&lo=..\"; the pane list keeps the
   * last address Kheira opened). A desktop pane is asked (location.href, at most 1.5 s), else the pane list's or the add-on tab's address.
   */
  const liveAddress = async (paneId: string): Promise<string | undefined> => {
    const p = ctl.get(paneId);
    if (p) {
      let timer: NodeJS.Timeout | undefined;
      try {
        const r = (await Promise.race([
          p.page.send("Runtime.evaluate", { expression: "location.href", returnByValue: true }),
          new Promise<undefined>((done) => (timer = setTimeout(() => done(undefined), 1500))),
        ])) as { result?: { value?: unknown } } | undefined;
        if (typeof r?.result?.value === "string" && r.result.value) return r.result.value;
      } catch {
        // the pane list's address below
      } finally {
        clearTimeout(timer);
      }
      return ctl.list().find((x) => x.pane_id === paneId)?.url;
    }
    return ext?.list().find((t) => t.pane_id === paneId)?.url;
  };
  // D104: the page's real title of an add-on tab, kept from the last look (the tab list may still hold the address it had when attached)
  const extPageTitles = new Map<string, string>();
  const panes: LearnPanePort = ext
    ? {
        ...basePanes,
        async view(paneId, vo) {
          if (!ext.isExtId(paneId)) return basePanes.view(paneId, vo);
          const tab = ext.list().find((t) => t.pane_id === paneId);
          if (!tab) throw new Error("pane is closed");
          // D96: the add-on's page text lists the named elements ("[e1] button "Compose""); a replay and the test run of a saved skill
          // find their targets in it (an empty list made every skill saved on a tab "not found")
          // Only a replay asks for them ({ refs: true }): recording does not wait on a page read it does not need.
          const wantRefs = vo?.refs === true;
          let title = tab.title;
          const needTitle = !title || looksLikeAddress(title);
          const snap = wantRefs || needTitle
            ? await Promise.resolve()
                .then(() => ext.snapshot(paneId))
                .catch(() => undefined)
            : undefined;
          const text = typeof snap?.text === "string" ? snap.text : "";
          // D78b: a tab titled by its address ("127.0.0.1:42003") has the app's real name in the page title of the add-on snapshot ("Page:" line)
          if (needTitle) {
            const m = /^Page:[ \t]*(.*)$/m.exec(text);
            const page = m?.[1]?.trim();
            if (page && page !== "(untitled)") {
              title = page;
              if (!looksLikeAddress(page)) {
                forgetClosedTitles(extPageTitles, ext.list());
                setCapped(extPageTitles, paneId, page, EXT_TITLES_CAP);
              }
            }
          }
          const vp = /Viewport: (\d+)x(\d+) CSS px/.exec(text);
          const url = typeof snap?.url === "string" && snap.url ? snap.url : tab.url;
          return { url, title, viewport: vp ? { w: Number(vp[1]), h: Number(vp[2]) } : { w: 1280, h: 800 }, refs: wantRefs ? extPaneRefs(text) : [], ...(wantRefs && text ? { text } : {}) };
        },
        app(paneId) {
          const local = basePanes.app(paneId);
          if (local) return local;
          const tab = ext.list().find((t) => t.pane_id === paneId);
          // D104 (B8/B5): the page's real title when it is known (it may arrive after the tab was attached), else the site's name in words, never an address
          return tab ? { name: appDisplayName({ title: tab.title, pageTitle: extPageTitles.get(paneId), url: tab.url, friendly: true }), origin: tab.url } : null;
        },
        async exec(paneId, action, as, note) {
          if (!ext.isExtId(paneId)) return basePanes.exec(paneId, action, as, note);
          const req = action.kind === "click" || action.kind === "type" ? agentRequest(action) : action;
          const out = await ext.act(paneId, as === "owner" ? "owner" : "agent", req as Record<string, unknown>, { intent: "run learned skill" });
          return agentResult(out);
        },
      }
    : basePanes;
  const vocabStore = vocabFileStore(path.join(stateDir, "learn-vocab"));
  const trialsRef: { saved?: () => void } = {};
  // C13 (design 5.1 'Hooks', 6.9): one skill_run per run of a learned skill, appended after the run and never awaited by it
  const appendRun = (p: SkillRunPayload): Promise<unknown> => o.append([{ kind: "skill_run", payload: p, sensitivity: "internal" } as never]);
  const machineName = (): string => o.machine?.() ?? os.hostname();
  // C13: what each app's MCP server said its version is (serverInfo.version), per origin: the run record's app_version
  const mcpVersions = new Map<string, string>();
  const service = new LearnService({
    panes,
    store: learnStorePort({ stateDir, append: o.append }),
    run: appendRun,
    machine: machineName,
    vocab: vocabStore,
    // R140: a near-copy merged away is removed on every machine and never installed here again (skills_sync.ts merged)
    share: nodeSkillShare,
    // R141: a saved skill is test-run right away (trials below); "delete all" writes a backup of the folders first
    onSaved: () => trialsRef.saved?.(),
    backup: (ids) => backupLearnedSkills(stateDir, ids, new Date(now())),
    // R152: what exploring remembers as covered by the deleted skills goes too (its method is kept); the plan also checks it at use time
    afterDeleteAll: (apps) => forgetCoveredBy(apps),
    ...(o.settleMs !== undefined ? { settleMs: o.settleMs } : {}),
  });

  const approvals = o.approvals ?? nodeRunApprovals;
  limitRunApprovals(approvals); // R113k: every explore / Watch / Learn / skill approval of this node runs out after 15 minutes
  const now = o.now ?? Date.now;
  // R116: the app's own tools. The fetcher sends NO sign-in: a node fetch has no cookies (and does not follow a redirect to another site), the
  // pane's own fetch is told credentials "omit". A change step asks the owner on this machine's run approvals, like the one learning approval.
  const nodeToolFetch = (): ToolFetch => async (url, init) => {
    const r = await fetch(url, { method: init?.method ?? "GET", ...(init?.body !== undefined ? { body: init.body } : {}), ...(init?.headers ? { headers: init.headers } : {}), credentials: "omit", redirect: "manual", signal: AbortSignal.timeout(TIMEOUT_MAX_MS) });
    const text = (await r.text()).slice(0, 100_000);
    const sid = r.headers.get("mcp-session-id");
    return { status: r.status, text, ...(sid ? { headers: { "mcp-session-id": sid } } : {}) };
  };
  const toolClientFor = (origin: string, paneId: string, opts?: ToolClientOptions): ToolClient | undefined => {
    const keep = (v: string): void => void mcpVersions.set(origin, v);
    if (ext?.isExtId(paneId)) return toolClient(origin, versionSniffer(nodeToolFetch(), keep), opts);
    const pane = ctl.get(paneId);
    // D110a: the fetch itself may wait as long as the longest learned timeout; the client's own limit (6 s, or the command's learned one) decides
    return pane ? toolClient(origin, versionSniffer(cdpToolFetch(pane.page as SeedSession, origin, { timeoutMs: TIMEOUT_MAX_MS }), keep), opts) : undefined;
  };
  // D110a: how long each command may take (learned by the app's exploring skill: twice the time it took while exploring, 6..30 s), per app origin;
  // and the times seen while exploring now, which the run's review turns into the next ones
  const toolLimits = new Map<string, Record<string, number>>();
  const toolSeen = new Map<string, Record<string, number>>();
  const toolOpts = (origin: string, observe: boolean): ToolClientOptions => ({
    timeoutFor: (step) => toolLimits.get(origin)?.[step.tool],
    ...(observe
      ? {
          onTime: (step, ms, ok) => {
            if (!ok) return;
            const m = toolSeen.get(origin) ?? {};
            m[step.tool] = Math.max(m[step.tool] ?? 0, ms);
            toolSeen.set(origin, m);
          },
        }
      : {}),
  });
  let toolAsk = 0;
  const toolsPort = {
    client: (origin: string, paneId: string) => toolClientFor(origin, paneId, toolOpts(origin, false)),
    appVersion: (origin: string): string | undefined => mcpVersions.get(origin),
    async approve(ask: ToolApproval & { skill: string; title: string; app: string }): Promise<boolean> {
      const task = `learn-tool:${ask.skill}:${++toolAsk}`;
      const what = `Run the skill "${ask.title}" in ${ask.app}: ${ask.words}. This changes something in the app, so it needs your approval every time.`;
      const { decision } = approvals.request({ mission_id: approvals.currentMode()?.mission_id ?? "learn-tool", task_id: task, minion: (o.machine ?? (() => "this machine"))(), what });
      const d = await Promise.race([decision, new Promise<"timeout">((resolve) => setTimeout(() => resolve("timeout"), o.agentApprovalWaitMs ?? 170_000).unref?.())]);
      if (d === "timeout") approvals.cancelTask(task);
      return d === "approve";
    },
  };
  service.setTools(toolsPort);
  const dir = path.join(stateDir, "learn-api");
  const polls = new Set<ReturnType<typeof setInterval>>();
  void purgeCaptures(dir, now());

  const preapprovedApi = new Set<string>();
  const approvedOriginsByPane = new Map<string, Set<string>>();
  let hostAsk = 0;
  // R152: the one explore card covers the public data the app itself loads (aux-node/src/explore_hosts.ts): a read of another site is allowed
  // without a card, its host is remembered for the app (<state>/learn-hosts) and its origin joins the run's allowed origins; a card is asked
  // only for a host that is not a public address, or for anything that would send or change data.
  const hostsDir = path.join(stateDir, "learn-hosts");
  const approveHostFor = (paneId: string, appOrigin: string, onApproved?: (origin: string) => void) => {
    let origins = approvedOriginsByPane.get(paneId);
    if (!origins) approvedOriginsByPane.set(paneId, (origins = new Set()));
    return createHostApprover({
      appName: panes.app(paneId)?.name ?? appOrigin,
      remembered: (host) => readHostMemory(hostsDir, appOrigin).has(host),
      remember: (host) => addHostMemory(hostsDir, appOrigin, host),
      resolve: lookupAddresses,
      onAllowed: (origin) => {
        origins!.add(origin);
        onApproved?.(origin);
      },
      ask: async (what) => {
        const task = `learn-host:${paneId}:${++hostAsk}`;
        const { decision } = approvals.request({ mission_id: approvals.currentMode()?.mission_id ?? "learn-api", task_id: task, minion: (o.machine ?? (() => "this machine"))(), what });
        const d = await Promise.race([decision, new Promise<"timeout">((resolve) => setTimeout(() => resolve("timeout"), o.agentApprovalWaitMs ?? 170_000).unref?.())]);
        if (d === "timeout") approvals.cancelTask(task);
        return d === "approve";
      },
    });
  };
  const edgeGoneError = (app?: string): LearnError =>
    new LearnError("E_UNAVAILABLE", edgeNotRunningText((o.machine ?? (() => os.hostname()))(), app));
  const addonDisconnected = (paneId?: string): boolean => {
    if (!ext || typeof ext.status !== "function" || ext.status().connected) return false;
    if (paneId && ext.isExtId(paneId)) return true;
    return typeof ext.isPaired === "function" && ext.isPaired();
  };

  const baseApiApprove = apiLearnApprove(approvals, { minion: (o.machine ?? (() => "this machine"))(), mission: () => approvals.currentMode()?.mission_id });
  const ports: ApiLearnPorts = {
    mode: o.mode ?? (() => approvals.currentMode()?.mode),
    machine: o.machine ?? (() => "this machine"),
    app: (paneId) => panes.app(paneId),
    approve: async (req) => {
      if (preapprovedApi.delete(req.pane_id)) return { approved: true };
      return baseApiApprove(req);
    },
    // v1.0.12 (item 3): an add-on tab is asked before the card; the capture opens after the owner's yes (askTab)
    probe: async (p) => {
      const r = await askTab(p.pane_id);
      return r.late ? { late: r.late } : undefined;
    },
    async openCapture(p): Promise<ApiCaptureHandle> {
      if (ext?.isExtId(p.pane_id)) {
        const startedAt = now();
        let seen = 0;
        const calls: ApiCall[] = [];
        try {
          await ext.startNetCapture(
            p.pane_id,
            p.origin,
            (c) => {
              seen++;
              const call = c as unknown as ApiCall;
              calls.push(call);
              p.onCall(call);
            },
            p.onClosed,
          );
        } catch (e) {
          // v1.1.2 X2: a start that timed out can still finish in the add-on, and with no handle nothing else stops it, so an old
          // add-on refused every later run on that tab until a reload. Send the stop now, not awaited: the reply is not held up.
          void ext.stopNetCapture(p.pane_id).catch(() => {});
          if (addonDisconnected(p.pane_id)) throw edgeGoneError(panes.app(p.pane_id)?.name);
          throw e;
        }
        return {
          async stop() {
            const res = await ext.stopNetCapture(p.pane_id);
            return {
              origin: p.origin,
              started_at: startedAt,
              stopped_at: now(),
              seen: typeof res?.seen === "number" ? res.seen : seen,
              dropped: (res?.dropped as Record<string, number>) ?? {},
              calls: Array.isArray(res?.calls) ? (res.calls as ApiCall[]) : calls,
            };
          },
          counts: () => ({ seen, kept: calls.length, dropped: {}, writes: calls.filter((c) => c.write).length }),
        };
      }
      const pane = ctl.get(p.pane_id);
      if (!pane) throw new Error("pane is closed");
      if (typeof pane.page.on !== "function") throw new Error("this pane cannot be listened to");
      const approveHost = p.anyMode === true ? approveHostFor(p.pane_id, p.origin, p.onApprovedOrigin) : undefined;
      const cap = new NetCapture(pane.page as NetSession, { origin: p.origin, now, ...(approveHost ? { approveHost } : {}), onCall: (c) => p.onCall(c as unknown as ApiCall) });
      await cap.start();
      // the pane controller has no close event for a pane: look now and then, so a closed app ends the session
      const poll = setInterval(() => {
        if (!ctl.get(p.pane_id)) p.onClosed();
      }, o.closePollMs ?? 5_000);
      poll.unref?.();
      polls.add(poll);
      return {
        async stop() {
          clearInterval(poll);
          polls.delete(poll);
          return (await cap.stop()) as never;
        },
        counts: () => cap.counts(),
      };
    },
    async saveCapture(id, doc) {
      const stamp = now();
      const expires = new Date(stamp + API_CAPTURE_KEEP_MS).toISOString();
      const bytes = Buffer.from(JSON.stringify({ ...(doc as Record<string, unknown>), expires_at: expires }), "utf8");
      const hash = sha256(bytes);
      if (o.blobPut) {
        try {
          const ref = await o.blobPut(bytes, "application/json");
          return { ref: ref.startsWith("sha256:") ? ref : `sha256:${ref}`, sha256: hash, bytes: bytes.length, expires_at: expires };
        } catch {
          // the blob store refused (too big, core down): keep it on this machine instead of losing the capture
        }
      }
      await fs.mkdir(dir, { recursive: true, mode: 0o700 });
      const file = path.join(dir, `${id.replace(/[^A-Za-z0-9._-]/g, "_")}.json`);
      await fs.writeFile(file, bytes, { mode: 0o600 });
      await purgeCaptures(dir, stamp);
      return { ref: `file:learn-api/${path.basename(file)}`, sha256: hash, bytes: bytes.length, expires_at: expires };
    },
    async audit(kind, payload) {
      // counts and hashes only (apilearn.ts): the core ledger knows the learn_api_* kinds (core/internal/events)
      await o.append([{ kind, payload, sensitivity: "internal" } as never]);
    },
    steps: (paneId) => service.stepTimeline(paneId),
  };
  const api = new ApiLearnService({ ports, now, capMs: o.capMs ?? EXPLORE_DEFAULT_MS });
  // The agent's tool (app_learn): the same service, but an agent only reaches its own panes and sessions.
  const mine = (agent: string): Set<string> =>
    new Set([...ctl.list(agent).map((p) => p.pane_id), ...(ext ? ext.listFor(ext.missionOfAgent(agent)).map((p) => p.pane_id) : []), ...[...watches.values()].filter((w) => w.agents.has(agent)).map((w) => w.paneId)]);
  // R108: the agent's own Watch/Learn (and explore) sessions. One per pane. While one runs, the pane actor's act is wrapped: an exploring
  // session refuses what is not looking around (explore.ts), and every action that worked is fed to the recorder as the same steps the
  // owner's hands make. The pane's own act is put back when the session ends.
  interface AgentWatch {
    paneId: string;
    agent: string;
    sessionId: string;
    explore: boolean;
    /** D104: the owner gave the app's name, so it stays; otherwise the name follows the page's title (a late title renames the app) */
    nameFixed: boolean;
    /** D77/D78: Kheira started it for an Agent Chat (the agent never starts one itself) */
    kheira: boolean;
    /** every agent this session guards: the pane's own agent and the chat's agent (their pane_open is refused while it runs) */
    agents: Set<string>;
    endsAt: string;
    timer: ReturnType<typeof setTimeout>;
    restore: () => void;
    refused: number;
    /** downloads the browser refused during this session (exploring only) */
    blocked: number;
    app: { name: string; origin: string };
    /** skills the agent saved with app_learn save while it ran (the last one comes with the end) */
    kept: LearnedSkillInfo[];
    /** R110b: the clickable features of every screen the session saw (the agent's own looks and the sweep's); the sweep works down it */
    features: FeatureList;
    /** R110b: the agent said stop (as its prompt tells it): Kheira keeps the session open for the feature sweep and ends it itself */
    wrapUp: boolean;
  }
  const watches = new Map<string, AgentWatch>();
  const finished = new Map<string, Record<string, unknown>>();
  /** D73: how each Watch/Learn session ended, by session id: every skill it saved (the agent's own saves and the last one), for the chat's closing message */
  const ended = new Map<string, ExploreEnded>();
  /** D96: the pane each ended session ran on (its saved skills get their one test run there) */
  const endedPane = new Map<string, string>();
  /** D108j: per explore session, the copy of the site's saved state taken before anything was pressed */
  const keptState = new Map<string, SiteStateKeeper>();
  /** D108j: sessions whose owner was already told the saved state is not back (a repeat in a later pass would count as progress) */
  const toldState = new Set<string>();
  /** D96: the most one skill's test run may take when the owner or the agent stops a Watch/Learn (ms) */
  const TEST_RUN_MS = 30_000;
  const watchApprovalsAgent = approvals;
  let watchSeq = 0;
  const norm = (v: string): string => v.replace(/\s+/g, " ").trim().toLowerCase();
  const watchView = (w: AgentWatch): Record<string, unknown> => {
    let steps = 0;
    try {
      steps = service.status(w.sessionId).steps;
    } catch {
      // ended
    }
    return { id: w.sessionId, explore: w.explore, ends_at: w.endsAt, steps, refused: w.refused };
  };
  const nameTaken = async (origin: string, name: string): Promise<boolean> => (await service.list()).some((x) => x.app.origin === origin && norm(x.name) === norm(name));
  const uniqueName = async (origin: string, base: string): Promise<string> => {
    if (!(await nameTaken(origin, base))) return base;
    const stamp = new Date(now()).toISOString().slice(11, 16);
    for (let i = 0; i < 20; i++) {
      const n = `${base} ${stamp}${i ? ` ${i + 1}` : ""}`;
      if (!(await nameTaken(origin, n))) return n;
    }
    return `${base} ${now()}`;
  };
  const originOfUrl = (u: string): string => {
    try {
      return new URL(u).origin;
    } catch {
      return "";
    }
  };

  const hookActor = (paneId: string, w: () => AgentWatch | undefined): (() => void) => {
    const p = ctl.get(paneId);
    if (!p) throw new LearnError("E_NOT_FOUND", "that pane is not open here");
    const actor = p.actor;
    const had = Object.prototype.hasOwnProperty.call(actor, "act");
    const prev = actor.act;
    const orig = ((request, opts) => prev.call(actor, request, opts)) as typeof actor.act;
    // R110b: every look at the page while exploring (the agent's own pane_snapshot, the one before an act, the page a navigate landed on) feeds the feature list
    const driver = actor.driver as { snapshot: (...a: unknown[]) => Promise<unknown> };
    const hadSnap = Object.prototype.hasOwnProperty.call(driver, "snapshot");
    const prevSnap = driver.snapshot;
    const wrappedSnap = async function (this: unknown, ...a: unknown[]): Promise<unknown> {
      const v = await prevSnap.apply(driver, a);
      const live = w();
      if (live?.explore && v && typeof v === "object") {
        try {
          live.features.add(v as ExploreView);
        } catch {
          // a page the list cannot read is not a feature
        }
      }
      return v;
    };
    driver.snapshot = wrappedSnap;
    const wrapped: typeof actor.act = async (request, opts) => {
      const live = w();
      if (!live) return orig(request, opts);
      let view: ExploreView | undefined;
      try {
        view = (await actor.driver.snapshot()) as ExploreView;
      } catch {
        view = undefined;
      }
      if (live.explore && view) live.features.add(view);
      if (live.explore) {
        // safe actions only: with no way to look at the page the agent cannot be checked, so it waits
        const verdict = view ? exploreCheck(request, { view, appOrigin: p.app }) : ({ ok: false, reason: "I cannot look at the page right now, so I do not act" } as const);
        if (!verdict.ok) {
          live.refused++;
          return { ok: false, result: "refused", summary: verdict.reason, error: { code: "E_EXPLORE_REFUSED", message: `${verdict.reason}. This is exploring: it only looks around the app.` } };
        }
      }
      const blockedBefore = live.blocked;
      const actAt = now();
      // D108: what the next look shows that was not there is credited to this press (the presses that reveal a control from the page's start view)
      if (live.explore && view) noteAct(live.features, request, view);
      // D110a: every explore start takes the copy of the app's saved settings (not only Kheira's chat start): a copy that was not possible at the
      // start (the pane was not on the app yet) is tried again right before the first act, then no more copies are taken
      const keeper = live.explore ? keptState.get(live.sessionId) : undefined;
      if (keeper) await keeper.keep().catch(() => false);
      const out = await orig(request, opts);
      keeper?.seal();
      if (live.explore && !out.ok) live.features.loaded();
      if (live.explore && live.blocked === blockedBefore) await new Promise((r) => setTimeout(r, o.downloadWaitMs ?? 150)); // the browser says a blocked download a moment late
      if (live.explore && live.blocked > blockedBefore) {
        // the browser itself refused a file download (explore-an-app): the step did not do what it meant, so it is not recorded
        live.refused++;
        const reason = "that started a file download, and exploring does not download files, so the browser blocked it";
        return { ok: false, result: "refused", summary: reason, error: { code: "E_EXPLORE_REFUSED", message: `${reason}. This is exploring: it only looks around the app.` } };
      }
      if (!out.ok || !view) return out;
      if (live.explore) {
        // whatever the click or key press was, if the page is now on another site: go back, and do not keep that step
        const after = await actor.driver.snapshot().catch(() => undefined);
        if (after && originOfUrl(after.url) && originOfUrl(after.url) !== originOfUrl(p.app)) {
          live.refused++;
          const back = originOfUrl(view.url) === originOfUrl(p.app) ? view.url : p.app;
          await orig({ kind: "navigate", url: back }, opts).catch(() => undefined);
          const reason = "that led off the app's site, so I went back; exploring stays inside the app";
          return { ok: false, result: "refused", summary: reason, error: { code: "E_EXPLORE_REFUSED", message: reason } };
        }
      }
      const events = agentEvents(request, view);
      if (events.length > 0) await service.events(live.sessionId, events, actAt).catch(() => undefined);
      return out;
    };
    actor.act = wrapped;
    return () => {
      if (driver.snapshot === wrappedSnap) {
        if (hadSnap) driver.snapshot = prevSnap;
        else delete (driver as { snapshot?: unknown }).snapshot;
      }
      if (actor.act !== wrapped) return;
      if (had) actor.act = prev;
      else delete (actor as { act?: unknown }).act; // the pane's own (prototype) act again
    };
  };

  /** Ends one agent session: the data calls first (they link to the steps), then the steps, saved as a skill under `skill`. */
  // D108d: the watch is out of `watches` as soon as its end begins, but what it saved is only in `ended` when the save is done: finish() waits for it
  const endingNow = new Map<string, Promise<unknown>>();
  const endWatch = (w: AgentWatch, eo: { skill?: string; save: boolean; reason: "owner" | "time_limit" | "node_stop" | "kheira" }): Promise<Record<string, unknown>> => {
    const p = endWatchNow(w, eo);
    endingNow.set(w.sessionId, p);
    const clear = (): void => void (endingNow.get(w.sessionId) === p && endingNow.delete(w.sessionId));
    p.then(clear, clear);
    return p;
  };
  const endWatchNow = async (w: AgentWatch, eo: { skill?: string; save: boolean; reason: "owner" | "time_limit" | "node_stop" | "kheira" }): Promise<Record<string, unknown>> => {
    let skill = eo.skill?.trim() || undefined;
    if (eo.save && eo.reason === "owner" && skill && (await nameTaken(w.app.origin, skill))) {
      throw new LearnError("E_CONFLICT", `"${skill}" already exists in this app: pick another name`);
    }
    clearTimeout(w.timer);
    // v1.0.12 (card t_13f3b8df item 4): the owner's Watch/Learn Stop on a session Kheira's chat explores ends the WHOLE exploring session
    // (the chat's loop stops: no more turns, feature pass, test runs, review or saves). Kheira's own finish comes as reason "kheira".
    if (w.kheira && w.explore && eo.reason === "owner") {
      stopExploring(w.sessionId);
      stopExploring(w.paneId);
    }
    w.restore();
    watches.delete(w.paneId);
    ownSessions.delete(w.sessionId);
    let apiRes: Record<string, unknown>;
    const liveSnap = w.explore && eo.save && eo.reason !== "node_stop" ? api.snapshot(w.paneId) : null;
    const approvedOrigins = [...(approvedOriginsByPane.get(w.paneId) ?? [])];
    try {
      apiRes = (await api.stop(w.paneId, eo.reason === "owner" || eo.reason === "kheira" ? "owner" : eo.reason === "node_stop" ? "node_stop" : "cap")) as unknown as Record<string, unknown>;
    } catch {
      apiRes = { session: { id: "", pane_id: w.paneId, app: w.app, state: "stopped", started_at: "", ends_at: w.endsAt, seen: 0, calls: 0, writes: 0, dropped: {} }, reason: "cap", duration_ms: 0, endpoints: [], linked: 0, capture: null, message: `Stopped watching ${w.app.name}.` };
    } finally {
      approvedOriginsByPane.delete(w.paneId);
    }
    const saved: LearnedSkillInfo[] = [];
    let steps = 0;
    let stateNotBack = false;
    try {
      steps = service.status(w.sessionId).steps;
      if (eo.reason !== "owner" && skill) skill = await uniqueName(w.app.origin, skill);
      // v1.0.12 (card t_13f3b8df item 6): the steps left over when Kheira's exploring ends (her finish, the time limit) have no goal: saved,
      // they became skills named only after the app ("God's Eye View: God's Eye View") that tested "working" whatever the page did. They
      // are not saved; the agent's own named saves and the feature pass's skills were already kept (w.kept). The owner's Stop still saves.
      const goalless = w.kheira && w.explore && eo.reason !== "owner";
      const res = await service.stop(w.sessionId, eo.save && !goalless && steps > 0, skill);
      if (res.skill) saved.push(res.skill);
    } catch (e) {
      await service.stop(w.sessionId, false).catch(() => undefined);
      if (!(e instanceof LearnError && e.code === "E_BAD_REQUEST")) throw e;
    } finally {
      // D108j: however exploring ends, the site's saved state goes back to the copy (nothing is recorded any more here)
      // (a session with no copy is told by the sweep instead)
      const keeper = keptState.get(w.sessionId);
      if (keeper && (await keeper.keep())) stateNotBack = !(await keeper.putBack());
      // the chat keeps its copy for the test runs (explorePort.verify drops it); an agent-started session has no later user of it
      if (!w.kheira) keptState.delete(w.sessionId);
    }
    setCapped(endedPane, w.sessionId, w.paneId, ENDED_CAP);
    // D96: a Watch/Learn that is not exploring (the agent's own) tests what it saved now; an exploring session is tested by the chat
    // after its sweep, in the time that is left (explorePort.verify)
    if (!w.explore && eo.save && eo.reason !== "node_stop") {
      for (const sk of [...w.kept, ...saved]) {
        const t = await service.verify(sk.id, w.paneId, { limitMs: TEST_RUN_MS }).catch(() => undefined);
        if (t) Object.assign(sk, { test: t, test_words: testWords(t) });
      }
    }
    // R117: tested read ops captured while exploring become kept read ops via LearnOpsService (change/review save path + merge + version bump).
    // When bindLearnOps is active (wire_services.ts), api.stop already ran it and returned `kept` / `review_id` / `opsTotal`.
    let keptOps: ExploreEnded["ops"] | undefined;
    if (w.explore && eo.save && eo.reason !== "node_stop") {
      if (Array.isArray(apiRes["kept"])) {
        keptOps = {
          kept: apiRes["kept"] as Array<{ name: string; title: string; control?: string }>,
          ...(typeof apiRes["review_id"] === "string" ? { review_id: apiRes["review_id"] } : {}),
          ...(typeof apiRes["opsTotal"] === "number" ? { total: apiRes["opsTotal"] } : {}),
          ...(typeof apiRes["savedMessage"] === "string" ? { savedMessage: apiRes["savedMessage"] } : {}),
          ...(apiRes["saveFailed"] === true ? { saveFailed: true } : {}),
        };
      } else if (liveSnap && liveSnap.calls.length > 0) {
        keptOps = await keepExploredReads({
          sessionId: w.sessionId,
          paneId: w.paneId,
          app: w.app,
          calls: liveSnap.calls as unknown as SynthCall[],
          steps: liveSnap.steps.map((x): SynthStep => ({ index: x.index, kind: x.kind, at: x.at, ...(x.text !== undefined ? { text: x.text } : {}), ...(x.words !== undefined ? { words: x.words } : {}) })),
          approvedOrigins,
          page: (id) => (ctl.get(id)?.page as never) ?? null,
          skillsDir: skillsRootDir(stateDir),
          propose: o.propose ?? (async () => ({ ok: false, message: "this machine has no change check to send it to", via: "change_proposal" })),
          audit: async (kind, payload) => {
            await o.append([{ kind, payload, sensitivity: "internal" } as never]);
          },
          egressFetch: resolveEgressFetch(o.egressFetch),
          now,
          ...(o.settleMs === 0 ? { paceMs: 0 } : {}),
        });
      }
    }
    const watch = { saved, steps, explore: w.explore, refused: w.refused };
    const notBack = stateNotBack ? ` In ${w.app.name}, ${SAVED_STATE_NOT_PUT_BACK.why}.` : "";
    setCapped(ended, w.sessionId, { saved: [...w.kept, ...saved].map((x) => ({ id: x.id, title: x.title, name: x.name, steps: x.steps })), steps: w.kept.reduce((n, x) => n + x.steps, 0) + steps, refused: w.refused, ...(keptOps ? { ops: keptOps } : {}) }, ENDED_CAP);
    const said = saved.length ? ` Saved ${saved.length === 1 ? "one skill" : `${saved.length} skills`}: ${saved.map((x) => `${x.title}${x.test_words ? ` (${x.test_words})` : ""}`).join("; ")}.` : " No steps were saved.";
    return { ...apiRes, message: `${String(apiRes["message"] ?? "")}${said}${notBack}`.trim(), watch };
  };

  // D78: exploring on a tab of the owner's browser (the add-on). The add-on gives the page as text (no link addresses, no boxes) and
  // cannot refuse a download, so the guard judges by the page text (links named like files are refused) and the same after-action
  // check as a Kheira pane (a tab that ended up on another site goes back). Every act and every step is wrapped in browser_ext.ts.
  const refusedExtAct = (request: Record<string, unknown>, reason: string): Record<string, unknown> => ({
    ok: false,
    step: 0,
    kind: typeof request["kind"] === "string" ? request["kind"] : "act",
    summary: reason,
    result: "refused",
    error: { code: "E_EXPLORE_REFUSED", message: `${reason}. This is exploring: it only looks around the app.` },
  });
  const normRequestRefs = (req: Record<string, unknown>): Record<string, unknown> => {
    const out: Record<string, unknown> = { ...req };
    if (typeof out["ref"] === "string") out["ref"] = normRef(out["ref"]);
    if (Array.isArray(out["actions"])) out["actions"] = (out["actions"] as unknown[]).map((a) => (a && typeof a === "object" && !Array.isArray(a) ? normRequestRefs(a as Record<string, unknown>) : a));
    return out;
  };
  const hookExtPane = (paneId: string, w: () => AgentWatch | undefined): (() => void) => {
    const tab = () => ext!.list().find((t) => t.pane_id === paneId);
    let last: ExploreView | undefined; // the page as the agent last saw it (its refs belong to it)
    const remember = (text: string, url?: string): void => {
      const t = tab();
      last = exploreViewFromText(text, { url: url || t?.url || "", title: t?.title ?? "" });
      const live = w();
      if (live?.explore) live.features.add(last); // R110b: what the agent only read, and the page an act or navigate landed on, join the list too
    };
    return wrapExtAct(
      paneId,
      async ({ request: raw, run }) => {
        const live = w();
        if (!live) return run();
        const request = normRequestRefs(raw);
        let view = last;
        if (!view) {
          try {
            const snap = await ext!.snapshot(paneId);
            remember(snap.text, snap.url);
            view = last;
          } catch {
            view = undefined;
          }
        }
        if (live.explore && view) live.features.add(view);
        if (live.explore) {
          const verdict = view ? exploreCheck(request, { view, appOrigin: live.app.origin }) : ({ ok: false, reason: "I cannot look at the page right now, so I do not act" } as const);
          if (!verdict.ok) {
            live.refused++;
            return refusedExtAct(request, verdict.reason);
          }
        }
        last = undefined; // the page changes with the act: look again before the next one unless the answer brings the new page
        if (live.explore && view) noteAct(live.features, request, view); // D108: what shows next that was not there is credited to this press
        const out = (await run(request)) as { ok?: boolean; snapshot?: { text?: string } };
        if (live.explore && !out?.ok) live.features.loaded();
        if (typeof out?.snapshot?.text === "string") remember(out.snapshot.text);
        if (!out?.ok || !view) return out;
        if (live.explore) {
          const now = tab()?.url ?? "";
          if (originOfUrl(now) && originOfUrl(now) !== originOfUrl(live.app.origin)) {
            live.refused++;
            const back = originOfUrl(view.url) === originOfUrl(live.app.origin) ? view.url : live.app.origin;
            await run({ kind: "navigate", url: back }).catch(() => undefined);
            last = undefined;
            return refusedExtAct(request, "that led off the app's site, so I went back; exploring stays inside the app");
          }
        }
        const events = agentEvents(request, view);
        if (events.length > 0) await service.events(live.sessionId, events).catch(() => undefined);
        return out;
      },
      (text, url) => remember(text, url),
    );
  };

  /** D77: starts that wait for the owner's answer, by pane: a second start on the same pane joins the first, so the owner sees ONE card. */
  const pendingStarts = new Map<string, Promise<unknown>>();
  /** D77: panes Kheira is starting an Agent Chat exploring on, and which agents they guard (known before the owner answers). */
  const kheiraStarts = new Map<string, Set<string>>();
  /** Learn sessions this wiring started for a watch: one that outlives its watch (a start that died half way) is swept before the next start. */
  const ownSessions = new Map<string, string>();

  interface StartOpts {
    /** Kheira starts it for an Agent Chat (one approval; the agent's own app_learn start then joins it) */
    kheira?: boolean;
    /** other agents this session guards (the chat's agent) */
    agents?: readonly string[];
    /** a wait limit for the owner's answer: past it the card is withdrawn and the start fails (E_TIMEOUT) */
    waitMs?: number;
  }

  /**
   * v1.0.12 (card t_13f3b8df item 3): an attached browser tab that does not answer (Ryzen: "read EPIPE", "the browser did not answer in
   * 30 s") is found BEFORE any approval card, and said plainly. Before, the card came first, the start failed after the owner's yes with
   * nothing in Agent Chat, and every retry asked a new card. Only add-on tabs are asked here: Kheira's own pane is on this machine's pipe.
   * The add-on's own page read answers only when the tab's pipe is alive (panes.view keeps a dead tab's listed title). A read that fails
   * within the grace time (default 750 ms) throws: no card. One that has not answered by then lets the card go up; `late` resolves to its
   * error if it fails later (the card is then withdrawn), else to undefined. An add-on without a page read is not asked.
   */
  const askTab = async (paneId: string): Promise<{ title?: string; late?: Promise<Error | undefined> }> => {
    const read = (ext as { snapshot?: (id: string) => Promise<{ title?: unknown }> } | undefined)?.snapshot;
    if (ext?.isExtId(paneId) !== true || typeof read !== "function") return {};
    const ms = o.probeMs ?? 10_000;
    const graceMs = Math.min(ms, o.probeGraceMs ?? 750);
    let limit: ReturnType<typeof setTimeout> | undefined;
    let grace: ReturnType<typeof setTimeout> | undefined;
    const outcome = new Promise<{ snap?: { title?: unknown }; err?: Error }>((resolve) => {
      limit = setTimeout(() => resolve({ err: new Error(`it did not answer in ${Math.max(1, Math.round(ms / 1000))} s`) }), ms);
      limit.unref?.();
      Promise.resolve()
        .then(() => read.call(ext, paneId))
        .then(
          (snap) => resolve({ snap: snap ?? {} }),
          (e: unknown) => resolve({ err: e instanceof Error ? e : new Error(String(e)) }),
        );
    }).finally(() => clearTimeout(limit));
    const first = await Promise.race([
      outcome,
      new Promise<undefined>((resolve) => {
        grace = setTimeout(() => resolve(undefined), graceMs);
        grace.unref?.();
      }),
    ]).finally(() => clearTimeout(grace));
    if (!first) return { late: outcome.then((r) => r.err) };
    if (first.err) throw first.err;
    const t = first.snap?.title;
    const title = typeof t === "string" && t.trim() ? t.trim() : (await panes.view(paneId).catch(() => undefined))?.title;
    return title ? { title } : {};
  };
  const notAnswering = (label: string, e: unknown): LearnError => {
    if (ext && typeof ext.status === "function" && !ext.status().connected) return edgeGoneError(label);
    const why = ((e as Error)?.message ?? String(e)).replace(/[.\s]+$/, "");
    return new LearnError("E_UNAVAILABLE", `your browser tab with ${label} is not answering (${why}). ${CANNOT_START_HINT}`);
  };
  /** The tab's look for Watch/Learn and exploring: the plain refusal, or the page title and a racer that resolves only to a late failure. */
  const probeTab = async (paneId: string, label: string): Promise<{ title?: string; lateFail?: Promise<LearnError> }> => {
    let r: Awaited<ReturnType<typeof askTab>>;
    try {
      r = await askTab(paneId);
    } catch (e) {
      throw notAnswering(label, e);
    }
    if (!r.late) return r.title ? { title: r.title } : {};
    const lateFail = r.late.then((e) => (e ? notAnswering(label, e) : new Promise<never>(() => {})));
    return { lateFail };
  };

  const startWatch = (agent: string, paneId: string, hint: LearnHint, appNameIn: string | undefined, signal: AbortSignal | undefined, so: StartOpts = {}): Promise<unknown> => {
    const prior = pendingStarts.get(paneId);
    if (prior) return prior; // one card for one pane, whoever asks
    const p = startWatchOnce(agent, paneId, hint, appNameIn, signal, so).finally(() => {
      if (pendingStarts.get(paneId) === p) pendingStarts.delete(paneId);
      kheiraStarts.delete(paneId);
    });
    pendingStarts.set(paneId, p);
    if (so.kheira) kheiraStarts.set(paneId, new Set([agent, ...(so.agents ?? [])]));
    p.catch(() => undefined);
    return p;
  };

  const runningView = (w: AgentWatch): Record<string, unknown> => {
    const sess = api.status(w.paneId).sessions[0] as unknown as Record<string, unknown> | undefined;
    return { ...(sess ?? { id: w.sessionId, pane_id: w.paneId, app: w.app, state: "learning", started_at: "", seen: 0, calls: 0, writes: 0 }), pane_id: w.paneId, app: w.app, ends_at: w.endsAt, watch: watchView(w), already_running: true };
  };

  /** D104 (B8): a title that arrived after the watch began names the app now (never when the owner gave the name). */
  const refreshAppName = (w: AgentWatch): void => {
    if (w.nameFixed) return;
    const now = panes.app(w.paneId);
    if (now?.name && originOfUrl(now.origin) === w.app.origin) w.app = { ...w.app, name: now.name };
  };
  const startWatchOnce = async (agent: string, paneId: string, hint: LearnHint, appNameIn: string | undefined, signal: AbortSignal | undefined, so: StartOpts): Promise<unknown> => {
    const isExt = ext?.isExtId(paneId) === true;
    // D73: exploring works in every mode (the owner asked for it and approves it, and the guard allows only looking around); Watch/Learn and Learn API keep Apprentice only
    const anyMode = hint.explore === true;
    if (!anyMode && ports.mode() !== APPRENTICE_MODE) throw new LearnError("E_NEEDS_APPRENTICE", NEEDS_APPRENTICE_MESSAGE);
    // D77: a start that died half way leaves nothing behind: its recording is stopped before this one begins
    for (const [sid, pid] of [...ownSessions]) {
      if (pid !== paneId || watches.has(paneId)) continue;
      ownSessions.delete(sid);
      await service.stop(sid, false).catch(() => undefined);
      await api.stop(paneId, "owner").catch(() => undefined);
    }
    const running = watches.get(paneId);
    if (running) {
      // an agent that asks again for what is already running gets the running session (no second card, no conflict); Kheira's own second ask is told
      if (!so.kheira && running.explore === (hint.explore === true)) return runningView(running);
      throw new LearnError("E_CONFLICT", running.explore ? "already exploring this app; stop that one first" : "already watching this app; stop that one first");
    }
    if (service.stepTimeline(paneId).length > 0 || api.status(paneId).learning) throw new LearnError("E_CONFLICT", "already watching this app; stop that one first");
    const found = panes.app(paneId);
    if (!found) {
      if (addonDisconnected(paneId)) throw edgeGoneError(appNameIn);
      throw new LearnError("E_NOT_FOUND", `no open pane ${paneId}`);
    }
    // D74/D78: the app's real name: the name given at Open app, else the page title (never just its address), else the host
    const looked = isExt ? await probeTab(paneId, appNameIn?.trim() || found.name || "the app") : undefined;
    const pageTitle = isExt ? looked?.title : await panes.view(paneId).then((v) => v.title, () => undefined);
    const app = { name: appDisplayName({ given: appNameIn, ...(ext?.isExtId(paneId) ? { title: pageTitle, pageTitle: found.name } : { title: found.name, pageTitle }), url: found.origin, friendly: ext?.isExtId(paneId) === true }), origin: originOfUrl(found.origin) || found.origin };
    const skillName = hint.skill?.trim() || (so.kheira ? app.name : hint.explore ? "Look around" : "Watched steps");
    // R110b: 15 minutes unless the minutes are asked for, 30 at most, on every path (explore or watch)
    const limit = o.capMs ?? exploreLimitMs(hint.minutes);
    const minutes = Math.max(1, Math.round(limit / 60_000));
    const machine = (o.machine ?? (() => "this machine"))();
    const task = `learn-rec:${paneId}:${++watchSeq}`;
    const { decision, approval } = watchApprovalsAgent.request({
      mission_id: approvals.currentMode()?.mission_id ?? "learn-rec",
      task_id: task,
      minion: machine,
      what: hint.explore ? exploreApprovalText(app.name, machine, minutes) : watchLearnApprovalText(app.name, machine, minutes),
    });
    // whatever happens before the owner approves (no answer in time, the chat stopped, an error), the card is withdrawn: it can never be approved later
    let decided = false;
    let waitTimer: ReturnType<typeof setTimeout> | undefined;
    let onAbort: (() => void) | undefined;
    try {
      const aborted = new Promise<"abort">((resolve) => {
        onAbort = () => resolve("abort");
        if (signal?.aborted) resolve("abort");
        else signal?.addEventListener("abort", onAbort, { once: true });
      });
      const late = so.waitMs
        ? new Promise<"timeout">((resolve) => {
            waitTimer = setTimeout(() => resolve("timeout"), so.waitMs);
            waitTimer.unref?.();
          })
        : undefined;
      // v1.0.12 (item 3): a tab whose look fails while the card is open withdraws the card and says why
      const d = await Promise.race([decision, aborted, ...(late ? [late] : []), ...(looked?.lateFail ? [looked.lateFail] : [])]);
      if (d instanceof LearnError) throw d;
      if (d === "abort") throw new LearnError("E_DENIED", "stopped waiting for the owner's approval; nothing was recorded");
      if (d === "timeout") throw new LearnError("E_TIMEOUT", "the owner did not answer in time, so I withdrew the approval request and nothing was recorded. Ask the owner again when they are at the screen");
      if (d !== "approve") {
        decided = true;
        if (runApprovalRanOut(approval)) throw new LearnError("E_TIMEOUT", RAN_OUT_MESSAGE);
        throw new LearnError("E_DENIED", "the owner did not approve learning this app; nothing was recorded. Do not ask again for the same thing.");
      }
      decided = true;
    } finally {
      if (waitTimer) clearTimeout(waitTimer);
      if (onAbort) signal?.removeEventListener("abort", onAbort);
      if (!decided) approvals.cancelTask(task);
    }
    if (!anyMode && ports.mode() !== APPRENTICE_MODE) throw new LearnError("E_NEEDS_APPRENTICE", NEEDS_APPRENTICE_MESSAGE);
    // exploring: the browser itself refuses file downloads on this pane for the whole session (put back when it ends); when it cannot, nothing starts.
    // A tab of the owner's browser cannot be told that: its guard refuses links named like files instead (exploreCheck).
    let entry: AgentWatch | undefined;
    let dl: DownloadGuard | undefined;
    if (hint.explore && !isExt) {
      const pane = ctl.get(paneId);
      if (!pane) throw new LearnError("E_NOT_FOUND", `no open pane ${paneId}`);
      try {
        dl = await denyDownloads(pane.page, () => {
          if (entry) entry.blocked++;
        });
      } catch {
        throw new LearnError("E_UNAVAILABLE", "this app's browser would not let me block file downloads, so I will not explore it on my own");
      }
    }
    // D104: only a name the owner gave is fixed; otherwise the app is named after the page's title as it is when each skill is saved
    const session = await service.start({ name: skillName, pane_id: paneId, ...(appNameIn && !looksLikeAddress(appNameIn) ? { app_name: appNameIn } : {}) }).catch(async (e) => {
      await dl?.restore();
      throw e;
    });
    ownSessions.set(session.id, paneId);
    let apiSession;
    preapprovedApi.add(paneId);
    try {
      apiSession = await api.start({ pane_id: paneId, ...(appNameIn && !looksLikeAddress(appNameIn) ? { app_name: appNameIn } : {}), ...(anyMode ? { anyMode: true } : {}) });
    } catch (e) {
      await service.stop(session.id, false).catch(() => undefined);
      ownSessions.delete(session.id);
      await dl?.restore();
      throw e;
    } finally {
      preapprovedApi.delete(paneId);
    }
    try {
      const restoreActor = isExt ? hookExtPane(paneId, () => entry) : hookActor(paneId, () => entry);
      const restore = (): void => {
        restoreActor();
        void dl?.restore();
      };
      const endsAt = new Date(now() + limit).toISOString();
      const timer = setTimeout(() => {
        const w = watches.get(paneId);
        if (!w || w !== entry) return;
        void (async () => {
          let steps = 0;
          try {
            steps = service.status(w.sessionId).steps;
          } catch {
            // gone
          }
          const res = await endWatch(w, { save: steps > 0, reason: "time_limit", skill: skillName }).catch((e) => ({ error: (e as Error).message, watch: { saved: [], steps, explore: w.explore, refused: w.refused } }));
          finished.set(agent, { reason: "time_limit", pane_id: paneId, app: w.app, ...(res["watch"] as object), message: `The ${minutes}-minute limit was reached, so exploring stopped and saved what it found.` });
        })();
      }, limit);
      timer.unref?.();
      // D110a / D108j review note: EVERY explore start takes the copy of the app's saved settings before anything is pressed, whoever started it
      // (the chat's explorePort.start, or the agent's own app_learn start with an explore hint); endWatchNow puts it back
      if (hint.explore && !isExt) {
        for (const sid of keptState.keys()) if (endedPane.get(sid) === paneId) keptState.delete(sid);
        const keeper = siteStateKeeper(() => ctl.get(paneId)?.page as SiteStatePage | undefined, app.origin);
        keptState.set(session.id, keeper);
        await keeper.keep().catch(() => false);
      }
      entry = { paneId, agent, sessionId: session.id, explore: hint.explore === true, nameFixed: !!appNameIn && !looksLikeAddress(appNameIn), kheira: so.kheira === true, agents: new Set([agent, ...(so.agents ?? [])]), endsAt, timer, restore, refused: 0, blocked: 0, app, kept: [], features: new FeatureList(app.origin), wrapUp: false };
      watches.set(paneId, entry);
    } catch (e) {
      await api.stop(paneId, "owner").catch(() => undefined);
      await service.stop(session.id, false).catch(() => undefined);
      ownSessions.delete(session.id);
      await dl?.restore();
      throw e;
    }
    finished.delete(agent);
    return { ...apiSession, ends_at: entry.endsAt, watch: watchView(entry) };
  };

  // D93: an app_learn call that fails is written to the aux log with its cause (it used to reach the agent as a bare "internal error" and nothing else)
  const logLine = o.log ?? ((line: string): void => void process.stderr.write(`${line}\n`));
  const handler = async (c: AgentLearnCall): Promise<unknown> => {
    try {
      return await handlerRun(c);
    } catch (e) {
      const err = e as { code?: unknown; message?: unknown; stack?: unknown } | null;
      const cause = typeof err?.message === "string" ? err.message : String(e);
      try {
        logLine(JSON.stringify({ ts: new Date().toISOString(), level: "warn", msg: `app_learn ${c.action} failed: ${cause}`, component: "learn", action: c.action, agent: c.agent_id, ...(c.pane_id ? { pane_id: c.pane_id } : {}), ...(typeof err?.code === "string" ? { code: err.code } : {}), ...(typeof err?.stack === "string" ? { stack: err.stack.split("\n").slice(0, 6).join(" | ") } : {}) }));
      } catch {
        // logging never changes the answer
      }
      throw e;
    }
  };
  // D102: the agent's skill check-up (app_learn checkup): refile, test-run the safe old skills, merge duplicates, one plain summary.
  // It runs through the agent's own panes (the service's pane port, as the agent), so a pane that is being recorded is left alone.
  const CHECKUP_TOTAL_MS = 150_000; // just under the tool's own 180 s: skills it did not reach are listed, and the owner asks again
  const runCheckup = async (c: AgentLearnCall, app: string | undefined, merge: boolean): Promise<unknown> => {
    if ([...watches.values()].some((w) => w.agents.has(c.agent_id))) throw new LearnError("E_CONFLICT", "you are exploring or watching an app right now: stop that first (app_learn stop), then ask for the skill check-up");
    const open = [...mine(c.agent_id)].filter((id) => !service.recordingOn(id) && !extRec.has(id) && ![...watches.values()].some((w) => w.paneId === id));
    const rows = open.flatMap((id) => {
      const a = panes.app(id);
      return a ? [{ pane_id: id, origin: a.origin, name: a.name }] : [];
    });
    const r = await checkupSkills(service, { panes: rows, ...(app ? { app } : {}), ...(merge ? {} : { merge: false }), limitMs: TEST_RUN_MS, totalMs: CHECKUP_TOTAL_MS, ...(c.signal ? { signal: c.signal } : {}) });
    // D97: a test run that stopped on a changed page is handed to the agent: its acts on that pane (or add-on tab) are followed from now on
    for (const h of r.handOver) if (service.repairing(h.pane_id)) hookRepair(h.pane_id);
    return { checkup: true, ...r };
  };
  // R141: "delete all learned skills" from Agent Chat: the owner approves it on a card first (the words say a backup is written), then the
  // backup, the archive of every learned skill and (scope all) every machine through sharing (mission/src/learn/delete_all.ts)
  let deleteAsk = 0;
  const runDeleteAll = async (scope: "all" | "here"): Promise<unknown> => {
    const count = (await service.list()).length;
    if (count === 0) return { delete_all: true, deleted: [], message: "There are no learned skills to delete." };
    const task = `learn-delete-all:${++deleteAsk}`;
    const where = scope === "all" ? "on every machine" : "on this machine";
    const { decision } = approvals.request({
      mission_id: approvals.currentMode()?.mission_id ?? "learn-skills",
      task_id: task,
      minion: (o.machine ?? (() => "this machine"))(),
      what: `Delete all ${count} learned skill${count === 1 ? "" : "s"} ${where}? A backup of every one is written first; new skills are then built and test-run again.`,
    });
    const d = await Promise.race([decision, new Promise<"timeout">((resolve) => setTimeout(() => resolve("timeout"), o.agentApprovalWaitMs ?? 170_000).unref?.())]);
    if (d === "timeout") approvals.cancelTask(task);
    if (d !== "approve") return { delete_all: true, deleted: [], message: d === "timeout" ? "The owner did not answer the card in time, so no skill was deleted." : "The owner said no, so no skill was deleted." };
    return { delete_all: true, ...(await deleteAllLearned(service, { scope, realm: nodeSkillSync() })) };
  };
  const handlerRun = async (c: AgentLearnCall): Promise<unknown> => {
    if (c.action === "start" && typeof c.app_name === "string" && c.app_name.startsWith(LEARN_HINT_PREFIX)) {
      const d = decodeLearnHint(c.app_name);
      if (d.hint?.checkup) return runCheckup(c, d.app_name, d.hint.merge !== false);
      if (d.hint?.delete_all) return runDeleteAll(d.hint.scope ?? "all");
      // R114: "show me the feature list" is the agent's tool call (any chat path): what was read in the app's own files, stored with the app
      if (d.hint?.seed_list) return { seed_list: true, text: seedAnswer(d.app_name ?? "") };
      if (d.hint?.address_vocab) return { address_vocab: true, text: vocabAnswer(d.app_name ?? "") };
    }
    const own = mine(c.agent_id);
    const want = c.pane_id && c.pane_id !== "*" ? c.pane_id : undefined;
    if (c.action === "start") {
      // D77: Kheira starts exploring for an Agent Chat (one approval). The agent that still calls start gets that session back: no second card, no conflict.
      const kheira = [...watches.values()].find((w) => w.kheira && w.agents.has(c.agent_id));
      if (kheira) return runningView(kheira);
      const starting = [...kheiraStarts].find(([, agents]) => agents.has(c.agent_id));
      if (starting) {
        await pendingStarts.get(starting[0]); // waits for the owner's answer to THAT card; a refusal comes back as it is
        const w = watches.get(starting[0]);
        if (w) return runningView(w);
      }
    }
    if (want && !own.has(want)) {
      if (addonDisconnected(want)) throw edgeGoneError();
      throw new LearnError("E_NOT_FOUND", `no open pane ${want}`);
    }
    const { hint, app_name } = decodeLearnHint(c.app_name);
    if (c.action === "start") {
      if (!want) throw new LearnError("E_BAD_REQUEST", "pane_id is required to start: call pane_list and pass the app's pane_id");
      if (hint) return startWatch(c.agent_id, want, hint, app_name, c.signal, { waitMs: o.agentApprovalWaitMs ?? 170_000 });
      return api.start({ pane_id: want, ...(app_name ? { app_name } : {}), ...(c.signal ? { signal: c.signal } : {}) });
    }
    const mineWatches = [...watches.values()].filter((w) => w.agents.has(c.agent_id) && (!want || w.paneId === want));
    const sessions = api.status().sessions.filter((s) => own.has(s.pane_id) && (!want || s.pane_id === want));
    if (c.action === "status") {
      const list: Array<Record<string, unknown>> = sessions.map((s) => {
        const w = watches.get(s.pane_id);
        return w ? { ...s, watch: watchView(w) } : { ...s };
      });
      for (const w of mineWatches) {
        if (list.some((s) => s["pane_id"] === w.paneId)) continue;
        // the data-call side ended (its own limit) while the steps go on
        list.push({ id: w.sessionId, pane_id: w.paneId, app: w.app, state: "learning", started_at: "", ends_at: w.endsAt, seen: 0, calls: 0, writes: 0, watch: watchView(w) });
      }
      const fin = finished.get(c.agent_id);
      return { learning: list.length > 0, sessions: list, ...(fin ? { finished: fin } : {}) };
    }
    if (mineWatches.length > 1) throw new LearnError("E_BAD_REQUEST", "several apps are being learned: pass the pane_id to stop");
    const w = mineWatches[0];
    if (w) {
      if (hint?.keep) {
        const skill = hint.skill?.trim();
        if (!skill) throw new LearnError("E_BAD_REQUEST", "give the skill a plain name, for example: Find an order by number");
        if (await nameTaken(w.app.origin, skill)) throw new LearnError("E_CONFLICT", `"${skill}" already exists in this app: pick another name`);
        const r = await service.cut(w.sessionId, skill);
        w.kept.push(r.skill);
        return { saved: r.skill, steps: r.session.steps, ends_at: w.endsAt, watch: { saved: [r.skill], steps: r.session.steps, running: true, explore: w.explore, ends_at: w.endsAt }, message: `Saved "${r.skill.title}" (${r.skill.steps} step${r.skill.steps === 1 ? "" : "s"}); still exploring until ${w.endsAt}.` };
      }
      if (w.kheira && w.explore) {
        // R110b: the agent says it has mapped the app. Kheira's chat is still to go through the clickable features it saw (one skill each) on
        // this same session, so it is NOT ended here: it is marked done for the agent and Kheira ends it after the sweep.
        w.wrapUp = true;
        // the steps since its last save are kept under the name it gave (else under the app's name by the sweep)
        const own: LearnedSkillInfo[] = [];
        const name = hint?.skill?.trim();
        if (name && hint?.save !== false) {
          const r = await service.cut(w.sessionId, await uniqueName(w.app.origin, name)).catch(() => undefined);
          if (r) {
            w.kept.push(r.skill);
            own.push(r.skill);
          }
        }
        // D93: the answer has the SAME shape as an ended session (session, reason, endpoints, ...): the app_learn tool reads r.endpoints.slice and
        // r.session, so the short answer used to make the agent's stop fail with an internal error while the session itself was fine.
        const sess = (api.status(w.paneId).sessions[0] as unknown as Record<string, unknown> | undefined) ?? { id: w.sessionId, pane_id: w.paneId, app: w.app, state: "learning", started_at: "", ends_at: w.endsAt, seen: 0, calls: 0, writes: 0, dropped: {} };
        return { session: sess, reason: "owner", duration_ms: 0, endpoints: [], linked: 0, capture: null, stopped: true, saved: own[0] ?? 0, ends_at: w.endsAt, watch: { saved: own, steps: own.reduce((n, x) => n + x.steps, 0), running: true, explore: w.explore, refused: w.refused, ends_at: w.endsAt }, message: `Thank you. Kheira now goes through every clickable feature you found, one skill each, and then ends and saves ${w.app.name}. Do not touch the app any more; there is nothing left for you to do.` };
      }
      return endWatch(w, { ...(hint?.skill ? { skill: hint.skill } : {}), save: hint?.save !== false, reason: "owner" });
    }
    if (hint?.keep) throw new LearnError("E_NOT_FOUND", "not watching any app right now: start first");
    if (sessions.length === 0) throw new LearnError("E_NOT_FOUND", "not learning any app's API on your panes");
    if (sessions.length > 1) throw new LearnError("E_BAD_REQUEST", "several apps are being learned: pass the pane_id to stop");
    return api.stop(sessions[0]!.id, "owner");
  };
  agentLearnHandler = handler;
  // R114: before exploring, the app's own files are read into a seed list (mission/src/learn/seed.ts). Read-only, same site only, bounded; a
  // page that cannot be read never stops exploring. Kept in memory for this run (even when empty, so the owner is told) and stored with the app.
  const seedStore = seedFileStore(path.join(stateDir, "learn-seeds"));
  const seedsNow = new Map<string, SeedList>();
  const sessionOrigin = new Map<string, string>();
  const saveSeedCoverage = (origin: string, coverage: NonNullable<SeedList["coverage"]>): void => {
    const cur = seedsNow.get(origin) ?? seedStore.load(origin);
    if (!cur) return;
    const next: SeedList = { ...cur, coverage };
    seedsNow.set(origin, next);
    try {
      seedStore.save(next);
    } catch {
      // best effort
    }
  };
  const readShippedApp = async (paneId: string, isExt: boolean, origin: string, pageUrl: string): Promise<SeedList | undefined> => {
    try {
      const pane = isExt ? undefined : ctl.get(paneId);
      const probe = isExt ? fetchSeedProbe(origin, pageUrl, (u, i) => fetch(u, i as RequestInit)) : pane ? cdpSeedProbe(pane.page as SeedSession, origin) : undefined;
      if (!probe) return undefined;
      const list = await collectSeed(probe, { now });
      seedsNow.set(origin, list);
      if (list.items.length > 0) {
        try {
          seedStore.save(list);
          const vEntries = learnVocabFromSeed(list);
          if (vEntries.length > 0) vocabStore.merge(origin, list.app, vEntries);
        } catch {
          // the list is still used for this session
        }
      }
      return list;
    } catch {
      return undefined;
    }
  };
  const vocabAnswer = (ask: string): string => {
    const vocabs = vocabStore.all();
    const pick = pickVocab(vocabs, ask);
    if (pick) return vocabText(pick);
    if (vocabs.length === 0) return "I have not learned any address settings yet. Explore or teach me an app first.";
    // R118 review: the ask names an app I have no settings for; say so and name the apps I do know, never another app's keys
    const known = vocabs.map((v) => v.app || v.origin).join(", ");
    return `I have not learned the address settings of that app yet. I know them for: ${known}. Explore that app and I will learn its settings.`;
  };
  const seedAnswer = (ask: string): string => {
    const lists = [...seedsNow.values(), ...seedStore.all().filter((l) => !seedsNow.has(l.origin))].sort((a, b) => String(b.taken_at).localeCompare(String(a.taken_at)));
    const pick = pickSeed(lists, ask);
    return pick ? seedText(pick) : "I have not read any app's own files yet. Ask me to explore an app and I will read its scripts, address keys and tool list first, then show you what I found.";
  };
  /**
   * D108d: the address an approved explore starts on: the address the app was opened on when it is on the app's own site (its hash dropped,
   * so the load is a real one), else the app's home.
   */
  const startAddress = (origin: string, openedOn?: string): string => {
    try {
      const home = `${new URL(origin).origin}/`;
      if (!openedOn) return home;
      const u = new URL(openedOn);
      if (u.origin !== new URL(origin).origin) return home;
      u.hash = "";
      return u.toString();
    } catch {
      return origin;
    }
  };
  const loadStartView = async (w: AgentWatch, openedOn?: string): Promise<void> => {
    const req = { kind: "navigate", url: startAddress(w.app.origin, openedOn) };
    const opts = { intent: "start from the app's start view" };
    if (ext?.isExtId(w.paneId)) await ext.act(w.paneId, w.agent, req, opts);
    else await ctl.get(w.paneId)?.actor.act(req, opts);
    // what the overlay showed (looked at while the session started) is not on the start view: the list begins again from it
    w.features = new FeatureList(w.app.origin);
  };
  // D110a: the app's exploring skill (explore-<app>, in the same skills folder): read before a run, patched after it. One run's state per session.
  const exploreStore = learnStorePort({ stateDir, append: o.append });
  const exploreFiles: ExploreSkillPort = {
    read: (id, file = SKILL_FILE) => fs.readFile(path.join(skillsRootDir(stateDir), id, ...file.split("/")), "utf8").catch(() => undefined),
    create: (id, text) => exploreStore.create(id, text),
    patch: (id, oldText, newText) => exploreStore.patch(id, oldText, newText),
    writeFile: (id, relPath, content) => exploreStore.writeFile(id, relPath, content),
    used: (id) => recordUse(usageFile(skillsRootDir(stateDir)), id, new Date(now())),
    patched: (id) => recordPatch(usageFile(skillsRootDir(stateDir)), id, new Date(now())),
  };
  /**
   * R152: "delete all learned skills" removed the skills of these apps, so what exploring remembers as covered by them is dropped: the covered
   * items of each app's explore-<app> journal (found by the app's origin in the skill, so a renamed app is found too; its method stays) and the
   * covered rows of the last coverage report. Best effort: the exploring plan also checks "covered" against the skills saved now.
   */
  const forgetCoveredBy = async (apps: ReadonlyArray<{ name: string; origin: string }>): Promise<void> => {
    const origins = new Set(apps.map((a) => a.origin));
    const nowIso = new Date(now()).toISOString();
    const dirs = await fs.readdir(skillsRootDir(stateDir)).catch(() => [] as string[]);
    for (const id of dirs.filter((d) => d.startsWith(EXPLORE_PREFIX))) {
      try {
        const text = (await exploreFiles.read(id)) ?? "";
        const origin = [...origins].find((x) => text.includes(JSON.stringify(x)));
        // v1.1.0 C3b: app_name at the top (old form) or under metadata (Agent Skills form), read by the skills loader
        const name = origin ? parseSkillText(text).frontmatter["app_name"] : undefined;
        if (origin && typeof name === "string" && name !== "") await forgetCovered(exploreFiles, { name, origin }, nowIso);
      } catch {
        // one app's journal that cannot be read or written does not stop the others
      }
    }
    for (const origin of origins) {
      try {
        const cur = seedsNow.get(origin) ?? seedStore.load(origin);
        if (!cur?.coverage?.some((c) => c.status === "covered")) continue;
        const next: SeedList = { ...cur, coverage: cur.coverage.filter((c) => c.status !== "covered") };
        seedsNow.set(origin, next);
        seedStore.save(next);
      } catch {
        // best effort
      }
    }
  };
  interface ExploreRun {
    app: { name: string; origin: string };
    loaded: LoadedExplore;
    build?: string;
    plan?: ExplorePlan;
    trail: ItemTrail[];
    /** v1.1.2 X4: the items a saved working skill covers (from the passes), re-checked by recheck() after the pass and the new skills' tests. */
    rechecks?: Array<{ name: string; kind: "ability" | "feature"; skill: string }>;
    /** v1.1.2 X4: the app's saved skills by item key of their name -> skill id (the re-check finds its skill by the name the journal gives). */
    skillIds?: Map<string, string>;
    /** v1.1.2 X4: the copy of the site's saved state (verify drops it from keptState; the re-checks start from it too). */
    keeper?: SiteStateKeeper;
    /** v1.1.2 X4: how the re-checks went (review merges them into the trail). */
    rechecked?: RecheckRun[];
  }
  const exploreRuns = new Map<string, ExploreRun>();
  const explorePort: ExploreSessionPort = {
    seedList: seedAnswer,
    panes() {
      const rows = ctl.list().map(
        (p): ExplorePaneRow => ({
          pane_id: p.pane_id,
          app: p.app ?? "",
          ...(p.title ? { title: p.title } : {}),
          ...(p.url ? { url: p.url } : {}),
          owner_opened: p.source === "owner_open_app",
          in_canvas: p.in_canvas !== undefined && p.in_canvas !== "none",
        }),
      );
      // D78: the tabs the owner attached in the browser add-on are apps the owner sees too
      const tabs = ext
        ? ext.list().map((t): ExplorePaneRow => ({ pane_id: t.pane_id, app: t.app, ...(t.title ? { title: t.title } : {}), url: t.url, owner_opened: true, in_canvas: t.in_canvas !== "none", via_addon: true }))
        : [];
      // D108d: the pane list can already hold an add-on tab (ctl.list()); each tab is listed once, as the add-on row
      const tabIds = new Set(tabs.map((t) => t.pane_id));
      return [...rows.filter((r) => !tabIds.has(r.pane_id)), ...tabs];
    },
    /**
     * D93: "explore <url>": the address is opened in a NEW pane the way the owner's Open app does it (the owner stamp, Trellis's own browser),
     * and that pane is what gets explored and named on the approval card, never the tab the owner attached.
     */
    async open(url, agent): Promise<ExplorePaneRow> {
      const v = validateAppUrl(url);
      if (!v.ok) throw new LearnError("E_BAD_REQUEST", v.message);
      if (typeof ctl.open !== "function") throw addonDisconnected() ? edgeGoneError() : new LearnError("E_UNAVAILABLE", "this machine cannot open an app pane right now");
      const agentId = agent?.trim() || "overlord";
      // opened_by matches OWNER_STAMP in wire_ui_minion.ts so the pane picker shows it as the owner's (D93 review)
      const opened = (await ctl.open({ agentId, url: v.value.url, stamp: { source: "owner_open_app", url: v.value.url, title: v.value.host, opened_by: "minion-page-owner" }, trellisOnly: true })) as { pane?: { pane_id?: string; title?: string } } | undefined;
      const paneId = opened?.pane?.pane_id;
      if (!paneId) throw new LearnError("E_UNAVAILABLE", `${v.value.url} did not open`);
      const row = ctl.list().find((p) => p.pane_id === paneId);
      const title = (opened?.pane?.title ?? row?.title ?? "").trim();
      return { pane_id: paneId, app: row?.app ?? v.value.origin, title: title || v.value.host, url: row?.url ?? v.value.url, owner_opened: true, in_canvas: false };
    },
    async start({ pane_id, minutes, signal, agent, from_scratch }): Promise<ExploreStarted> {
      // D108d: an add-on tab is an add-on tab even when the pane list also holds a row for it
      const tab = ext?.list().find((t) => t.pane_id === pane_id);
      const ctlRow = ctl.list().find((p) => p.pane_id === pane_id);
      const row = tab ? undefined : ctlRow;
      if (!row && !tab) {
        if (addonDisconnected(pane_id)) throw edgeGoneError();
        throw new LearnError("E_NOT_FOUND", `no open pane ${pane_id}`);
      }
      const who = agent?.trim() || ctlRow?.agent_id || "overlord";
      // the skill is named after the app's real name (the name given at Open app, else the page title, else the host), resolved by startWatch
      const r = (await startWatch(who, pane_id, { explore: true, minutes }, undefined, signal, { kheira: true, agents: [...(agent ? [agent] : []), ...(ctlRow?.agent_id ? [ctlRow.agent_id] : [])] })) as { watch: { id: string; ends_at: string } };
      const w = [...watches.values()].find((x) => x.sessionId === r.watch.id);
      // D108j: the copy of what the site has saved was taken by startWatchOnce, before anything was pressed (and is tried again before the first
      // act, the load of the start view below, when the pane was not on the app yet). An add-on tab cannot be read (the sweep says so).
      // D108d: the agent and Kheira's pass start from the same view: the app's start address is loaded fresh (a tab left on an overlay or a
      // panel is not where exploring starts). Through the guarded act, so it is the first step of the recording too.
      if (w) await loadStartView(w, row?.url ?? tab?.url).catch(() => undefined);
      // R114: read the shipped app first (the session's own guard is already on; this only reads)
      const seed = w ? await readShippedApp(pane_id, !row, w.app.origin, row?.url ?? tab?.url ?? w.app.origin) : undefined;
      const seedLine = seed ? seedPromptLine(seed) : "";
      // D110a: the app's exploring skill is read before anything else is done with it ("explore again from scratch" clears its journal first)
      let method: string | undefined;
      if (w) {
        try {
          const iso = new Date(now()).toISOString();
          if (from_scratch) await startFresh(exploreFiles, w.app, iso);
          const loaded = await loadExplore(exploreFiles, w.app, iso);
          toolLimits.set(w.app.origin, loaded.method.timeouts);
          const build = appBuild(seed);
          setCapped(exploreRuns, w.sessionId, { app: w.app, loaded, ...(build ? { build } : {}), trail: [] }, ENDED_CAP);
          method = methodPromptText(loaded);
        } catch {
          // no exploring skill this time: exploring goes on as it always did
        }
      }
      return { session_id: r.watch.id, pane_id, app: w?.app.name ?? appDisplayName({ title: row?.title ?? tab?.title, url: row?.app ?? tab?.url }), ends_at: r.watch.ends_at, minutes, ...(seedLine ? { seed: seedLine } : {}), ...(method ? { method } : {}) };
    },
    /**
     * R110b: the feature sweep of a running explore session. The agent's own steps are saved first (under the app's name), then each
     * clickable feature of the list gets its own skill: it is pressed through the same guarded and recorded act the agent uses, the
     * new screen's features join the list, and the steps are cut as one skill. Until the list is done or `limitMs` is used up.
     */
    async sweep(sessionId, limitMs, pass = 1): Promise<SweepResult> {
      const w = [...watches.values()].find((x) => x.sessionId === sessionId && x.explore);
      if (!w) return { saved: [], skipped: [], timeUp: false, notRun: "the exploring had already ended, so there was no session left to press them in", message: "" };
      const isExt = ext?.isExtId(w.paneId) === true;
      const surface: SweepSurface = {
        look: async () => {
          if (isExt) {
            const snap = await ext!.snapshot(w.paneId);
            return exploreViewFromText(snap.text, { url: snap.url });
          }
          const pane = ctl.get(w.paneId);
          if (!pane) throw new Error("the app is closed");
          return (await pane.actor.driver.snapshot()) as ExploreView;
        },
        act: async (req) => {
          const pane = isExt ? undefined : ctl.get(w.paneId);
          if (!isExt && !pane) return { ok: false, summary: "the app is closed" };
          const r = (isExt ? await ext!.act(w.paneId, w.agent, req, { intent: "explore every feature" }) : await pane!.actor.act(req, { intent: "explore every feature" })) as { ok?: boolean; summary?: string; error?: { message?: string } };
          return { ok: r?.ok === true, ...(r?.summary || r?.error?.message ? { summary: String(r.summary ?? r.error?.message) } : {}) };
        },
        save: async (name) => {
          const skill = await uniqueName(w.app.origin, name);
          const r = await service.cut(w.sessionId, skill);
          w.kept.push(r.skill);
          return skill;
        },
      };
      // what the agent did itself so far must not start the first feature. v1.0.12 (card t_13f3b8df item 6): it is dropped, not saved: it
      // has no goal, and saved it became a skill named only after the app ("Shop: Shop") that tested "working" whatever the page did
      refreshAppName(w);
      await service.drop(w.sessionId).catch(() => undefined);
      await surface.look().then((v) => w.features.add(v), () => 0);
      // R115: the sweep works down the seed list (R114) and then the visible features: one objective + done-check per skill. A skill of an
      // objective the app already has is updated (service.cut with the objective), never added twice.
      const objectives: ObjectiveSurface = {
        look: surface.look,
        act: surface.act,
        save: async (name, goal) => {
          if (!goal) return surface.save(name);
          const r = await service.cut(w.sessionId, name, goal);
          if (!w.kept.some((k) => k.id === r.skill.id)) w.kept.push(r.skill);
          return { name: r.skill.name, updated: r.updated === true };
        },
        drop: () => service.drop(w.sessionId),
      };
      const keeper = keptState.get(w.sessionId);
      if (keeper) objectives.savedState = keeper;
      // R116 / R117: the app's own tools and kept reads, the same wiring the bench uses (wireExploreReach)
      wireExploreReach(objectives, {
        app: w.app,
        sessionId: w.sessionId,
        toolClient: () => toolClientFor(w.app.origin, w.paneId, toolOpts(w.app.origin, true)),
        seed: () => seed,
        page: isExt ? undefined : (ctl.get(w.paneId)?.page as { send: (m: string, p?: Record<string, unknown>) => Promise<unknown> } | undefined),
        live: () => {
          const snap = api.snapshot(w.paneId);
          return snap ? { calls: snap.calls as unknown as SynthCall[], steps: snap.steps.map((x): SynthStep => ({ index: x.index, kind: x.kind, at: x.at, ...(x.text !== undefined ? { text: x.text } : {}), ...(x.words !== undefined ? { words: x.words } : {}) })) } : undefined;
        },
        approvedOrigins: () => [...(approvedOriginsByPane.get(w.paneId) ?? [])],
        skillsDir: skillsRootDir(stateDir),
        egressFetch: resolveEgressFetch(o.egressFetch),
      });
      objectives.onVocab = (entries) => {
        try {
          vocabStore.merge(w.app.origin, w.app.name, entries);
        } catch {
          // best effort
        }
      };
      sessionOrigin.set(sessionId, w.app.origin);
      // D108d: a later pass of the same session works only on what is new (the abilities of the list were tried in the first pass)
      const seed = pass > 1 ? undefined : seedsNow.get(w.app.origin) ?? seedStore.load(w.app.origin);
      // D108: the skills this app already has and how their test went: an ability or feature a WORKING one covers is skipped, the rest comes first
      const mine = (await service.listWithData().catch(() => [])).filter((x) => x.info.app.origin === w.app.origin && !w.kept.some((k) => k.id === x.info.id));
      const known: KnownSkill[] = mine
        .map((x) => ({
          name: x.data.name,
          ...(x.data.goal?.objective ? { objective: x.data.goal.objective } : {}),
          status: x.data.test?.status ?? ("untested" as const),
          controls: x.data.steps.flatMap((st) => ((st.kind === "click" || st.kind === "select") && st.target.name ? [st.target.name] : [])),
        }));
      const readyGap = o.settleMs === 0 ? { readyGapMs: 0 } : {};
      // D108: an agent that stopped at once never looked at the page: the pass waits for the page to be ready, then reads its controls itself
      await pageReady({ surface: objectives, now, ...readyGap })().then((v) => w.features.add(v), () => 0);
      // D110a: what the app's exploring skill says to do with each item (not-reached first, failed ones by another way, covered ones left alone)
      const run = exploreRuns.get(sessionId);
      if (run) run.plan ??= new ExplorePlan(run.loaded.journal, run.loaded.method, { ...(run.build ? { build: run.build } : {}), now: now(), known: new Map(known.map((k) => [itemKey(k.name), k.status])) });
      const res = await exploreObjectives({
        seed,
        features: w.features,
        surface: objectives,
        limitMs,
        now,
        known,
        ...readyGap,
        ...(run?.plan ? { plan: run.plan } : {}),
        onTry: (t) => {
          auxLog.info("explore try", {
            origin: safeOrigin(w.app.origin),
            item: t.item,
            ...(t.way ? { way: t.way } : {}),
            outcome: t.outcome,
            presses: t.presses,
            seconds: Number((Math.max(0, t.ms) / 1000).toFixed(1)),
          });
        },
      });
      if (run) {
        run.trail.push(...res.trail);
        // v1.1.2 X4: what a working skill covers is re-checked after the pass (recheck); the skills are found by name, the keeper is kept for them
        run.skillIds ??= new Map();
        for (const x of mine) run.skillIds.set(itemKey(x.data.name), x.info.id);
        run.rechecks ??= [];
        for (const r of res.rechecks ?? []) if (!run.rechecks.some((x) => x.kind === r.kind && itemKey(x.name) === itemKey(r.name))) run.rechecks.push(r);
        run.keeper ??= keptState.get(w.sessionId);
      }
      if (pass <= 1 && res.coverage && res.coverage.length > 0) saveSeedCoverage(w.app.origin, res.coverage);
      if (toldState.has(sessionId)) res.skipped = res.skipped.filter((x) => x.name !== SAVED_STATE_NOT_PUT_BACK.name);
      else if (res.skipped.some((x) => x.name === SAVED_STATE_NOT_PUT_BACK.name)) toldState.add(sessionId);
      if (pass <= 1 && isExt) res.skipped.push({ name: "your tab's saved settings", why: "through the browser add-on I cannot read or write what the site saved, so panels or layers may stay as I left them; please check them" });
      return res;
    },
    resume(sessionId) {
      const w = [...watches.values()].find((x) => x.sessionId === sessionId);
      if (w) w.wrapUp = false;
    },
    /**
     * D110a: after the test runs: the run goes into the app's explore-<app> skill (journal), the run is reviewed and the method is patched (version up,
     * ledger entry, one step back), and the closing line says what was continued. Never throws.
     */
    async review(sessionId, tests): Promise<Continued | undefined> {
      const run = exploreRuns.get(sessionId);
      if (!run) return undefined;
      exploreRuns.delete(sessionId);
      try {
        const observed = toolSeen.get(run.app.origin);
        toolSeen.delete(run.app.origin);
        // v1.1.2 X4: each re-check that ran is a try of way "recheck" in the journal; one that did not run leaves its item as it was
        const trail = run.rechecked && run.rechecked.length > 0 ? mergeRechecks(run.trail, run.rechecked) : run.trail;
        const saved = await saveRun(exploreFiles, run.app, run.loaded, { trail, tests, ...(run.build ? { build: run.build } : {}), nowIso: new Date(now()).toISOString(), ...(observed ? { observed } : {}) });
        toolLimits.set(run.app.origin, saved.method.timeouts);
        return continuedFrom(run.plan ?? new ExplorePlan(run.loaded.journal, run.loaded.method, { now: now() }), trail, saved);
      } catch {
        return undefined;
      }
    },
    status(sessionId) {
      const w = [...watches.values()].find((x) => x.sessionId === sessionId);
      if (!w) return { active: false, steps: ended.get(sessionId)?.steps ?? 0 };
      try {
        return { active: !w.wrapUp, steps: service.status(sessionId).steps };
      } catch {
        return { active: false, steps: 0 };
      }
    },
    async finish(sessionId, fo) {
      const w = [...watches.values()].find((x) => x.sessionId === sessionId);
      if (w) {
        refreshAppName(w);
        // v1.0.12 (item 4): { save: false } is the owner's Stop: the session ends and nothing more is saved
        await endWatch(w, { skill: w.app.name, save: fo?.save !== false, reason: "kheira" });
      }
      await endingNow.get(sessionId)?.catch(() => undefined);
      return ended.get(sessionId) ?? { saved: [], steps: 0, refused: 0 };
    },
    /**
     * D96: the one test run of every skill the explore session saved, in the same pane, from the skill's start. The session has ended, so
     * the pane's own act is back (nothing is guarded or recorded now). A skill that could change data is never run. When the time is
     * used up the skills not reached stay untested.
     */
    async verify(sessionId, limitMs): Promise<SkillTestRun[]> {
      const saved = ended.get(sessionId)?.saved ?? [];
      const paneId = endedPane.get(sessionId);
      const t0 = now();
      const out: SkillTestRun[] = [];
      const keeper = keptState.get(sessionId);
      let ran = false;
      for (const sk of saved) {
        const left = limitMs - (now() - t0);
        const row = (t: SkillTest): SkillTestRun => ({ title: sk.title, status: t.status, words: testWords(t) });
        if (!sk.id || !paneId) {
          out.push(row({ status: "untested", reason: "I could not find it again to test" }));
          continue;
        }
        let data: LearnedSkillData | undefined;
        try {
          data = (await service.get(sk.id)).data;
        } catch {
          // gone (the owner deleted it already)
        }
        if (!data) continue;
        // an unsafe skill is never run, and says so even when the time is up
        if (left <= 0 && !unsafeReason(data)) {
          out.push(row({ status: "untested", reason: "the time was up" }));
          continue;
        }
        // D108j: each test run starts from the owner's saved state, not from what exploring or the run before left
        // R151: put back -> test run -> put back is one turn on the pane, so another test run's keep / put back never lands in the middle
        const safe = !unsafeReason(data);
        if (safe) ran = true;
        const t = await inPaneTurn(paneId, async () => {
          if (safe) await keeper?.putBack();
          try {
            return await service.verify(sk.id, paneId, { limitMs: Math.max(1, left) });
          } finally {
            if (safe) await keeper?.putBack().catch(() => false);
          }
        }).catch((e: unknown) => ({ status: "untested" as const, reason: `the test run could not start (${(e as Error)?.message ?? String(e)})` }));
        out.push(row(t));
      }
      // D108j: the test runs press things too, so the saved state is put back once more after the last one
      const last = out[out.length - 1];
      if (ran && keeper && !(await inPaneTurn(paneId ?? "", () => keeper.putBack())) && last) last.words = `${last.words}. After the test runs I could not put the app's saved settings back as they were; please check the app`;
      keptState.delete(sessionId);
      const origin = sessionOrigin.get(sessionId);
      if (origin) {
        const cur = seedsNow.get(origin) ?? seedStore.load(origin);
        if (cur?.coverage && cur.coverage.length > 0) {
          saveSeedCoverage(origin, applyTestRunsToCoverage(cur.coverage, out, saved));
        }
      }
      return out;
    },
    /**
     * v1.1.2 X4 (explore-causes.md fix 3): re-checks the saved skills that cover this run's items (the pass listed them, ExploreRun.rechecks), after
     * the new skills' tests, in the time left of the same run and under the same one approval. Each runs its own saved test through the same path
     * as verify (service.verify in the same pane, from the owner's saved state, put back after): no second runner and no model call. A pass keeps
     * the item covered; a fail is written by service.verify as a failed test (the skill is "not working", as any test run does). A skill whose
     * test would change the app's data is never re-run. Each re-check that ran writes one X5 'explore try' line (way recheck). Never throws.
     */
    async recheck(sessionId, limitMs): Promise<RecheckRun[]> {
      const run = exploreRuns.get(sessionId);
      if (!run || !run.rechecks || run.rechecks.length === 0) return [];
      const paneId = endedPane.get(sessionId);
      const t0 = now();
      const keeper = run.keeper;
      const bySkill = new Map<string, { result: RecheckRun["result"]; why?: string }>();
      const out: RecheckRun[] = [];
      let ran = false;
      for (const item of run.rechecks) {
        const s0 = now();
        const put = (r: { result: RecheckRun["result"]; why?: string }): void => {
          out.push({ ...item, result: r.result, ...(r.why ? { why: r.why } : {}) });
          if (r.result !== "works" && r.result !== "failed") return;
          auxLog.info("explore try", { origin: safeOrigin(run.app.origin), item: item.name, way: "recheck", outcome: r.result === "works" ? "covered" : "failed", presses: 0, seconds: Number((Math.max(0, now() - s0) / 1000).toFixed(1)) });
        };
        const id = skillByName(run.skillIds, item.skill);
        if (!id || !paneId) {
          put({ result: "not_reached", why: "I could not find the skill again to test it" });
          continue;
        }
        const had = bySkill.get(id);
        if (had) {
          put(had);
          continue;
        }
        let data: LearnedSkillData | undefined;
        try {
          data = (await service.get(id)).data;
        } catch {
          // gone (deleted since the pass)
        }
        if (!data) {
          put({ result: "not_reached", why: "the skill is no longer saved" });
          continue;
        }
        // a re-check never changes the app's data: an unsafe skill is never re-run (said even when the time is up)
        const unsafe = unsafeReason(data);
        if (unsafe) {
          const r = { result: "unsafe" as const, why: `its test would change the app's data (${unsafe})` };
          bySkill.set(id, r);
          put(r);
          continue;
        }
        const left = limitMs - (now() - t0);
        if (left <= 0) {
          put({ result: "not_reached", why: "the time was up" });
          continue;
        }
        ran = true;
        const t = await inPaneTurn(paneId, async () => {
          await keeper?.putBack();
          try {
            return await service.verify(id, paneId, { limitMs: Math.max(1, left) });
          } finally {
            await keeper?.putBack().catch(() => false);
          }
        }).catch((e: unknown): SkillTest => ({ status: "untested", reason: `the test run could not start (${(e as Error)?.message ?? String(e)})` }));
        const r: { result: RecheckRun["result"]; why?: string } =
          t.status === "working" ? { result: "works" } : t.status === "not_working" ? { result: "failed", why: t.reason ?? "its test run did not reach its goal" } : { result: "not_reached", why: t.reason ?? "it could not be run" };
        bySkill.set(id, r);
        put(r);
      }
      // the test runs press things too, so the saved state is put back once more after the last one
      if (ran && keeper && paneId) await inPaneTurn(paneId, () => keeper.putBack()).catch(() => false);
      run.rechecked = out;
      return out;
    },
  };
  // D78 / D78b: while exploring runs for an agent, THAT AGENT's pane_open is refused (it could open a hidden copy of the app and explore
  // there out of the owner's sight). The owner's Open app and an overlord open_app open on the same agent id (the node's default one), so the
  // id cannot tell them apart; the request's stamp does: they carry source "owner_open_app", the agent's pane tool never sends a stamp.
  // The guard sits on ctl.open only (not on browser_ext's global setPaneOpenGuard, which sees an agent id and nothing else).
  const openRefusal = (agentId: string): string | undefined => {
    const w = [...watches.values()].find((x) => x.explore && x.agents.has(agentId));
    return w ? `I am exploring ${w.app.name} for the owner right now, so I do not open another app pane. Work on the one being explored (pane ${w.paneId}); a second copy would be out of the owner's sight.` : undefined;
  };
  const isOwnerOpen = (params: Record<string, unknown> | undefined): boolean => {
    const stamp = params?.["stamp"];
    return typeof stamp === "object" && stamp !== null && (stamp as Record<string, unknown>)["source"] === "owner_open_app";
  };
  const rawOpen = ctl.open;
  const ownOpen = typeof rawOpen === "function" ? Object.prototype.hasOwnProperty.call(ctl, "open") : false;
  if (typeof rawOpen === "function") {
    ctl.open = async function guardedOpen(this: unknown, params: Record<string, unknown>): Promise<unknown> {
      const a = params?.["agentId"] ?? params?.["agent_id"];
      const why = typeof a === "string" && !isOwnerOpen(params) ? openRefusal(a) : undefined;
      if (why) throw Object.assign(new Error(why), { code: "E_FORBIDDEN" });
      return rawOpen.call(ctl, params);
    };
  }
  // R134 SRC-3: the live-app side of "use source code <folder>" (assist/source_chat.ts). One approval card, then the pane's own address,
  // command list and tool client; the skills are written through the same store, vocabulary and pane port exploring uses.
  const sourceHostImpl: SourceHost = {
    panes: () => explorePort.panes() as ExplorePaneRow[],
    machine: () => (o.machine ?? (() => "this machine"))(),
    async approve(what, { signal }) {
      const task = `learn-src:${++watchSeq}`;
      const { decision } = watchApprovalsAgent.request({ mission_id: approvals.currentMode()?.mission_id ?? "learn-rec", task_id: task, minion: (o.machine ?? (() => "this machine"))(), what });
      let decided = false;
      let onAbort: (() => void) | undefined;
      try {
        const aborted = new Promise<"abort">((resolve) => {
          onAbort = () => resolve("abort");
          if (signal?.aborted) resolve("abort");
          else signal?.addEventListener("abort", onAbort, { once: true });
        });
        const d = await Promise.race([decision, aborted]);
        decided = d !== "abort";
        return d === "approve";
      } finally {
        if (onAbort) signal?.removeEventListener("abort", onAbort);
        if (!decided) approvals.cancelTask(task);
      }
    },
    async target(pane, { signal }) {
      const isExt = ext?.isExtId(pane.pane_id) === true;
      const found = panes.app(pane.pane_id);
      if (!found) throw new LearnError("E_NOT_FOUND", `no open pane ${pane.pane_id}`);
      const origin = originOfUrl(found.origin);
      if (!origin) throw new LearnError("E_BAD_REQUEST", "this app has no address I can test against");
      const pageTitle = await panes.view(pane.pane_id).then((v) => v.title, () => undefined);
      const app = { name: appDisplayName({ title: found.name, pageTitle, url: found.origin, friendly: isExt }), origin };
      const seed = await readShippedApp(pane.pane_id, isExt, origin, pane.url ?? found.origin);
      const client = toolClientFor(origin, pane.pane_id);
      const liveTools = (seed?.items ?? []).flatMap((i) => (i.tool?.via === "mcp" ? [i.tool.name] : []));
      return {
        app,
        startUrl: startAddress(origin, pane.url),
        ...(seed ? { seed } : {}),
        liveTools,
        make: {
          store: learnStorePort({ stateDir, append: o.append }),
          paneId: pane.pane_id,
          sessionId: `source-${Date.now().toString(36)}`,
          ...(client ? { client } : {}),
          panes,
          vocab: vocabStore,
          now,
          ...(o.settleMs !== undefined ? { settleMs: o.settleMs } : {}),
          ...(signal ? { signal } : {}),
        },
      };
    },
  };
  sourceHost = sourceHostImpl;
  exploreSession = explorePort;
  const unStop = o.onStop?.(() => {
    // the node's Stop: nothing is saved, the agent's pane acts normally again (R108)
    for (const w of [...watches.values()]) void endWatch(w, { save: false, reason: "node_stop" }).catch(() => {});
    void api.stopAll("node_stop").catch(() => {});
    for (const release of [...repairHooks.values()]) release(); // D97: no skill is repaired after the node's Stop
  });

  // R79: Watch me + Learn API from the browser extension side panel, with Apprentice approval and the 15-min cap (R110b).
  const extRec = new Map<string, { sessionId: string; endsAt: string; timer: ReturnType<typeof setTimeout> }>();
  let recApprovalSeq = 0;
  const stopExtRec = async (paneId: string, save = true): Promise<Record<string, unknown>> => {
    const live = extRec.get(paneId);
    if (!live) throw new LearnError("E_NOT_FOUND", "no Watch me session is running on this tab");
    extRec.delete(paneId);
    clearTimeout(live.timer);
    if (ext) await ext.stopWatchMe(paneId).catch(() => {});
    const res = await service.stop(live.sessionId, save);
    // D96: the saved skill gets its one test run on the same tab
    if (res.skill) {
      // D97 (D96 review): the data-call capture of this tab does not keep the test run's own calls
      const release = api.hold(paneId);
      const t = await service.verify(res.skill.id, paneId, { limitMs: TEST_RUN_MS }).catch(() => undefined).finally(release);
      if (t) return { ...res, skill: { ...res.skill, test: t, test_words: testWords(t) } } as unknown as Record<string, unknown>;
    }
    return res as unknown as Record<string, unknown>;
  };

  if (ext) {
    const capMs = o.capMs ?? EXPLORE_DEFAULT_MS;
    const machineName = (o.machine ?? (() => "this machine"))();
    type PendingWatchApproval = { promise: Promise<"approve" | "deny">; apiJoined: boolean };
    const watchApprovals = new Map<string, PendingWatchApproval>();
    ext.setLearnHandler({
      status(paneId) {
        const apiSessions = api.status(paneId).sessions;
        const recLive = extRec.get(paneId);
        let recSession: unknown = null;
        if (recLive) {
          try {
            recSession = service.status(recLive.sessionId);
          } catch {
            extRec.delete(paneId);
          }
        }
        const pendingApprovals = approvals
          .pending()
          .filter(
            (a) =>
              a.task_id.startsWith(`learn-api:${paneId}:`) ||
              a.task_id.startsWith(`learn-rec:${paneId}:`),
          );
        return {
          attached: true,
          pane_id: paneId,
          mode: ports.mode() ?? null,
          cap_ms: capMs,
          api: { learning: apiSessions.length > 0, session: apiSessions[0] ?? null },
          rec: { recording: recSession !== null, session: recSession, ...(recLive ? { ends_at: recLive.endsAt } : {}) },
          approvals: pendingApprovals,
        };
      },
      async startApi(paneId, appName) {
        const pending = watchApprovals.get(paneId);
        if (pending && !pending.apiJoined) {
          pending.apiJoined = true;
          const d = await pending.promise;
          if (d !== "approve") {
            throw new LearnError("E_DENIED", "the owner did not approve watching and learning this tab; nothing was recorded");
          }
          preapprovedApi.add(paneId);
          try {
            const session = await api.start({ pane_id: paneId, ...(appName ? { app_name: appName } : {}) });
            return { session };
          } finally {
            preapprovedApi.delete(paneId);
          }
        }
        const session = await api.start({ pane_id: paneId, ...(appName ? { app_name: appName } : {}) });
        return { session };
      },
      async stopApi(paneId) {
        return (await api.stop(paneId, "owner")) as unknown as Record<string, unknown>;
      },
      async startRec(paneId, name, appName) {
        if (ports.mode() !== APPRENTICE_MODE) throw new LearnError("E_NEEDS_APPRENTICE", NEEDS_APPRENTICE_MESSAGE);
        if (extRec.has(paneId)) throw new LearnError("E_CONFLICT", "already watching you on this tab; stop that one first");
        const found = panes.app(paneId);
        if (!found) throw new LearnError("E_NOT_FOUND", "that tab is not attached");
        const appLabel = ((appName && !looksLikeAddress(appName) ? appName.trim() : "") || found.name || found.origin).slice(0, 60);
        const minutes = Math.max(1, Math.round(capMs / 60_000));
        // the one approval the data-call start joins (R106) is registered BEFORE the tab is looked at: a "Record this app's data calls"
        // asked at the same moment must wait for this card, never ask its own (v1.0.12: the look made the two race, and the second card hung)
        let settle!: (d: "approve" | "deny" | LearnError) => void;
        const promise = new Promise<"approve" | "deny" | LearnError>((resolve) => (settle = resolve)).then((d): "approve" | "deny" => {
          if (d instanceof LearnError) throw d;
          return d;
        });
        promise.catch(() => undefined);
        const entry: PendingWatchApproval = { promise, apiJoined: false };
        watchApprovals.set(paneId, entry);
        const clear = (): void => {
          if (watchApprovals.get(paneId) === entry) watchApprovals.delete(paneId);
        };
        let looked: Awaited<ReturnType<typeof probeTab>>;
        try {
          looked = await probeTab(paneId, appLabel); // v1.0.12: a dead tab is said plainly and costs no card
        } catch (e) {
          settle(e instanceof LearnError ? e : notAnswering(appLabel, e));
          clear();
          throw e;
        }
        const task = `learn-rec:${paneId}:${++recApprovalSeq}`;
        const { decision, approval } = approvals.request({
          mission_id: approvals.currentMode()?.mission_id ?? "learn-rec",
          task_id: task,
          minion: machineName,
          what: watchLearnApprovalText(appLabel, machineName, minutes),
        });
        // v1.0.12 (item 3): a tab that had not answered when the card went up and then fails withdraws the card and says why
        const d = await Promise.race([decision.then((x): "approve" | "deny" => (x === "approve" ? "approve" : "deny")), ...(looked.lateFail ? [looked.lateFail] : [])]).finally(clear);
        settle(d);
        if (d instanceof LearnError) {
          approvals.cancelTask(task);
          throw d;
        }
        if (d !== "approve") {
          if (runApprovalRanOut(approval)) throw new LearnError("E_TIMEOUT", RAN_OUT_MESSAGE);
          throw new LearnError("E_DENIED", "the owner did not approve watching and learning this tab; nothing was recorded");
        }
        if (ports.mode() !== APPRENTICE_MODE) throw new LearnError("E_NEEDS_APPRENTICE", NEEDS_APPRENTICE_MESSAGE);
        const session = await service.start({ name, pane_id: paneId, ...(appName ? { app_name: appName } : {}) });
        try {
          await ext.startWatchMe(
            paneId,
            (ev) => {
              void service.events(session.id, [ev]).catch(() => {});
            },
            () => {
              void stopExtRec(paneId, false).catch(() => {});
            },
          );
        } catch (err) {
          await service.stop(session.id, false).catch(() => {});
          throw err;
        }
        const endsAt = new Date(now() + capMs).toISOString();
        const timer = setTimeout(() => {
          const st = (() => {
            try {
              return service.status(session.id).steps;
            } catch {
              return 0;
            }
          })();
          void stopExtRec(paneId, st > 0).catch(() => {});
        }, capMs);
        timer.unref?.();
        extRec.set(paneId, { sessionId: session.id, endsAt, timer });
        return { session: service.status(session.id), ends_at: endsAt };
      },
      async stopRec(paneId, save = true) {
        return stopExtRec(paneId, save);
      },
      decideApproval(id, decision) {
        return approvals.decide(id, decision, "owner");
      },
    });
  }

  // R111b: exploring / watching sessions the clean-up finder may judge (cleanup_hook.ts): each with its window and the time its limit ran out.
  const unSessions = setCleanupStore("sessions", {
    sessions: () => [
      ...[...watches.values()].map((w) => ({ session_id: w.sessionId, kind: w.explore ? ("explore" as const) : ("watch" as const), pane_id: w.paneId, ends_ms: Date.parse(w.endsAt) })),
      ...[...extRec].map(([pane_id, r]) => ({ session_id: r.sessionId, kind: "watch" as const, pane_id, ends_ms: Date.parse(r.endsAt) })),
    ].filter((x) => Number.isFinite(x.ends_ms)),
    async end(session_id) {
      const w = [...watches.values()].find((x) => x.sessionId === session_id);
      if (w) {
        await endWatch(w, { save: false, reason: "node_stop" });
        return;
      }
      const rec = [...extRec].find(([, r]) => r.sessionId === session_id);
      if (rec) await stopExtRec(rec[0], false);
    },
  });

  // D97: after a run_skill that handed the goal over to the agent (needs_agent), the pane's own act is wrapped for as long as the service
  // follows the hand-over: every act that worked goes to service.repairAct, and when the goal is confirmed the skill is repaired and the
  // owner's one plain line is added to that act's summary. The pane's own act is put back when the hand-over is over.
  const repairHooks = new Map<string, () => void>();
  // D97 (review fix): a skill on an add-on tab (the owner's own browser, x-* panes) is followed the same way through the add-on act path
  // (wrapExtAct): the agent's acts on that tab are recorded and judged by service.repairAct under the same rules. A wrap that is already
  // on the tab (an exploring session) stays: it records and guards the tab itself.
  const hookExtRepair = (paneId: string): void => {
    if (!ext || extActWrapFor(paneId)) return;
    const tab = () => ext.list().find((t) => t.pane_id === paneId);
    let last: ExploreView | undefined; // the page as the agent last saw it (its refs belong to it)
    const remember = (text: string, url?: string): void => {
      last = exploreViewFromText(text, { url: url || tab()?.url || "", title: tab()?.title ?? "" });
    };
    let dispose: () => void = () => undefined;
    const release = (): void => {
      repairHooks.delete(paneId);
      service.stopRepair(paneId);
      dispose();
    };
    dispose = wrapExtAct(
      paneId,
      async ({ request: raw, run }) => {
        if (!service.repairing(paneId)) {
          release();
          return run();
        }
        const request = normRequestRefs(raw);
        let view = last;
        if (!view) {
          try {
            const snap = await ext.snapshot(paneId);
            remember(snap.text, snap.url);
            view = last;
          } catch {
            view = undefined;
          }
        }
        last = undefined; // the page changes with the act: look again before the next one unless the answer brings the new page
        const out = (await run(request)) as { ok?: boolean; summary?: string; snapshot?: { text?: string } };
        if (typeof out?.snapshot?.text === "string") remember(out.snapshot.text);
        if (!out?.ok || !view) return out;
        const events = agentEvents(request, view);
        if (events.length === 0) return out;
        const said = await service.repairAct(paneId, events);
        if (!said) return out;
        release();
        return { ...out, summary: `${out.summary ?? ""} ${said}`.trim() };
      },
      (text, url) => remember(text, url),
    );
    repairHooks.set(paneId, release);
  };
  const hookRepair = (paneId: string): void => {
    if (repairHooks.has(paneId)) return;
    if (ext?.isExtId(paneId)) return hookExtRepair(paneId);
    const p = ctl.get(paneId);
    if (!p) return;
    const actor = p.actor;
    const had = Object.prototype.hasOwnProperty.call(actor, "act");
    const prev = actor.act;
    const orig = ((request, opts) => prev.call(actor, request, opts)) as typeof actor.act;
    let off = false;
    const release = (): void => {
      off = true;
      repairHooks.delete(paneId);
      service.stopRepair(paneId);
      if (actor.act !== wrapped) return; // another wrapper sits on top: this one only passes through now
      if (had) actor.act = prev;
      else delete (actor as { act?: unknown }).act;
    };
    const wrapped: typeof actor.act = async (request, opts) => {
      if (off || !service.repairing(paneId)) {
        release();
        return orig(request, opts);
      }
      let view: ExploreView | undefined;
      try {
        view = (await actor.driver.snapshot()) as ExploreView;
      } catch {
        view = undefined;
      }
      const out = await orig(request, opts);
      if (!out.ok || !view) return out;
      const events = agentEvents(request, view);
      if (events.length === 0) return out;
      const said = await service.repairAct(paneId, events);
      if (!said) return out;
      release();
      return { ...out, summary: `${out.summary} ${said}` };
    };
    actor.act = wrapped;
    repairHooks.set(paneId, release);
  };
  const runSkill = async (io: SkillRunIO): Promise<SkillRunResult> => {
    // C13: the agent's turn and model (or the fast path) go into the run's record
    const { name, inputs, run } = decodeSkillCall(io.name, (io as { inputs?: unknown }).inputs);
    const res = await service.replay(name, io.pane_id, "agent", io.signal, actorPanePort(panes, io), inputs, { run });
    if (service.repairing(io.pane_id)) hookRepair(io.pane_id);
    return toSkillRunResult(res);
  };

  // R122: a mission step the agent works out live on a pane is followed (the same recording the agent's own Watch/Learn makes, without its
  // owner approval card: the owner approved the plan, R112c) and, when the step is confirmed, saved as a skill for the app, with its test
  // result kept as working. A skill a step ran keeps its result (working) or fails it and goes to the repair of D97.
  interface StepRec {
    paneId: string;
    sessionId: string;
    restore: () => void;
    app: { name: string; origin: string };
    title: string;
  }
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
        const app = { name: found.name, origin: originOfUrl(found.origin) || found.origin };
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
        // C13: the proof writes the one run record of this mission run (with what the replay saw)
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

  // R134 SHARE-3: a skill from another machine is checked on arrival and tried once on this one, on Trellis's own panes, not one that is
  // being watched, explored or listened to. R142: while the app is open here only as the owner's attached tab, a read-only command is tried
  // through that tab (sent from this machine; the page is not touched) and a skill that needs clicks gets a hidden Kheira pane for its run.
  const originOnly = (u: string): string => {
    try {
      return new URL(u).origin;
    } catch {
      return "";
    }
  };
  const skillStore = new SkillStore({ home: o.stateDir, append: async (e) => void (await o.append([e as never])) });
  const free = (id: string): boolean => !extRec.has(id) && ![...watches.values()].some((w) => w.paneId === id);
  /** Trellis's own panes a test run may use (not one being watched, explored or listened to), and the owner's attached tabs marked `tab`. */
  const testPanes = (): Array<{ pane_id: string; origin: string; tab?: boolean }> => [
    ...ctl
      .list()
      .filter((p) => !ext?.isExtId(p.pane_id) && free(p.pane_id))
      .map((p) => ({ pane_id: p.pane_id, origin: originOnly(panes.app(p.pane_id)?.origin ?? "") }))
      .filter((p) => p.origin),
    ...(ext?.list() ?? []).filter((t) => free(t.pane_id)).map((t) => ({ pane_id: t.pane_id, origin: originOnly(t.url ?? ""), tab: true })).filter((p) => p.origin),
  ];
  /** R142: a hidden Kheira pane for one arrival test run (Trellis's own browser, not put on a canvas), closed by the caller right after. */
  const openTestPane = async (_origin: string, url: string): Promise<{ pane_id: string; close(): Promise<void> } | undefined> => {
    const close = ctl.close?.bind(ctl);
    if (typeof ctl.open !== "function" || !close) return undefined;
    let paneId: string | undefined;
    try {
      // v1.0.12 (card t_13f3b8df item 7): core opens a pane only for an agent account that exists (proc validatePane -> findAgent answers
      // E_NOT_FOUND for "kheira-skill-test", so click skills waited forever). The pane goes to an agent already holding a pane here, else
      // (R150) this node's own default agent: a minion has no "overlord" account (only e.g. "coder"), so a hard-coded "overlord" never opened
      // and every shared click skill stayed 'untested here: app not open'. "overlord" is the last resort. The test identity stays in the stamp.
      const held = ctl.list().map((p) => p.agent_id?.trim() ?? "").find((x) => x !== "" && x !== SKILL_TEST_AGENT);
      const agentId = held ?? (await o.defaultAgent?.().catch(() => undefined)) ?? "overlord";
      const opened = (await ctl.open({ agentId, url, stamp: { source: "skill_test", url, title: "skill test", opened_by: SKILL_TEST_AGENT }, trellisOnly: true })) as { pane?: { pane_id?: string } } | undefined;
      paneId = opened?.pane?.pane_id;
    } catch (e) {
      // an address that does not answer keeps its pane open (E_UNREACHABLE carries the id): it is closed here too
      const kept = (e as { paneId?: unknown }).paneId;
      if (typeof kept === "string") await close(kept, "skill_test").catch(() => undefined);
      return undefined;
    }
    if (!paneId) return undefined;
    const id = paneId;
    return { pane_id: id, close: () => close(id, "skill_test") };
  };
  /** A test run with the app's saved state put back afterwards, and the Learn API capture of the pane held meanwhile. */
  // R151: keep -> run -> put back is ONE turn on the pane (pane_turn.ts): two test runs on one pane never keep or put back around each other's run
  const testAround = <T>(paneId: string, origin: string, run: () => Promise<T>): Promise<T> =>
    aroundOnPane(paneId, siteStateKeeper(() => ctl.get(paneId)?.page as SiteStatePage | undefined, origin), () => api.hold(paneId), run);

  const arrival = createSkillArrival({
    share: nodeSkillShare,
    service,
    stage: (id, text) => {
      const staged = new LearnService({ panes, store: stagedSkillStore(id, text), vocab: vocabStore, run: appendRun, machine: machineName, ...(o.settleMs !== undefined ? { settleMs: o.settleMs } : {}) });
      staged.setTools(toolsPort);
      return staged;
    },
    panes: testPanes,
    openPane: openTestPane,
    around: testAround,
    writeFile: async (skill, relPath, content) => void (await skillStore.manage({ action: "write_file", name: skill, file_path: relPath, content })),
    local: async (skill) => {
      const found = (await skillStore.list()).find((x) => x.name === skill);
      return found ? { pinned: found.pinned, root: path.dirname(found.path) } : undefined;
    },
    stateFile: path.join(o.stateDir, "skills-arrival.json"),
    machine: o.machine?.() ?? os.hostname(),
    audit: async (kind, payload) => void (await o.append([{ kind, payload, sensitivity: "internal" } as never]).catch(() => undefined)),
    limitMs: TEST_RUN_MS,
  });
  arrival.hook();
  const arrivalTimer = setInterval(() => void (o.backgroundBusy?.() ? Promise.resolve() : arrival.tick()).catch(() => undefined), o.arrivalEveryMs ?? 2_000);
  arrivalTimer.unref?.();

  // R141: a learned skill is offered to the planner and agents only once its test run here worked, so every new skill (exploring, use source
  // code, Watch/Learn) is test-run RIGHT AWAY, one at a time; one that could change something is only marked, never run. Nothing runs while
  // a mission step, a recording, an exploring pass, a Learn API session or a mission step's recording is on (it goes on after); a skill whose
  // app is not open waits for a pane of it. Skills that arrived from another machine get the arrival test instead. Near-copies of a tested
  // app are merged into the working one afterwards.
  const trials = createSkillTrials({
    service,
    panes: () => testPanes().filter((p) => !p.tab), // Trellis's own panes only: the owner's tabs are left to the arrival test (R142)
    around: testAround,
    busy: () => Boolean(o.busy?.()) || Boolean(o.backgroundBusy?.()) || api.status().learning || stepRecs.size > 0 || watches.size > 0,
    paneBusy: (paneId) => service.repairing(paneId) !== undefined,
    skip: (s) => awaitsArrivalTest(s.data.test),
    limitMs: TEST_RUN_MS,
    now,
    audit: async (kind, payload) => void (await o.append([{ kind, payload, sensitivity: "internal" } as never]).catch(() => undefined)),
  });
  trialsRef.saved = () => trials.saved();
  const trialTimer = o.newSkillTestMs ? setInterval(() => void trials.tick().catch(() => undefined), o.newSkillTestMs) : null;
  trialTimer?.unref?.();

  const wiring: LearnWiring = {
    learningBusy: () => api.status().learning || stepRecs.size > 0 || watches.size > 0,
    service,
    api,
    runSkill,
    abilities: (appOrigin?: string) => service.abilities(appOrigin),
    // D109c: a command skill says what it takes and answers; a read the app answered while it was explored counts as working
    async skillCard(appOrigin?: string) {
      const card = await service.skillCard(appOrigin);
      const all = (await service.listWithData()).filter((s) => !appOrigin || s.info.app.origin === appOrigin);
      return card.map((c) => {
        const way = all.find((s) => s.info.name === c.name)?.data.tool;
        const step = way?.steps.length === 1 ? way.steps[0]! : undefined;
        if (!way || !step) return c;
        const reads = step.kind === "read";
        // R141: only this machine's own test run makes a skill "working" (a read the app answered while exploring is not one): the new skill
        // test run (trials) runs it right away
        // v1.0.12: which arguments the tool took as numbers (the plan check refuses text for those only; "321" learned as text stays text)
        const numbers = Object.entries(step.args).filter(([, v]) => typeof v === "number").map(([k]) => k);
        return { ...c, command: { tool: step.tool, inputs: commandInputNames(step.args), reads_only: reads, ...(way.fields ? { answers: way.fields.slice(0, 30) } : {}), ...(numbers.length ? { numbers } : {}) } };
      });
    },
    async commandTool(paneId, name) {
      const app = panes.app(paneId);
      if (!app) return undefined;
      const here = (await service.listWithData()).filter((s) => s.data.tool && s.info.app.origin === new URL(app.origin).origin);
      const want = name.trim().toLowerCase();
      const s = here.find((x) => [x.info.name, x.info.title, x.info.id].some((n) => n.toLowerCase() === want)) ?? here.find((x) => x.data.tool!.steps[0]?.tool.toLowerCase() === want);
      // a track answers many points: a short cut would keep the oldest half, so a command's answer is kept whole
      const client = s ? toolClientFor(s.info.app.origin, paneId, { maxChars: 90_000 }) : undefined;
      if (!s || !client) return undefined;
      const { id: skill, title } = s.info;
      return { title: s.info.name, way: s.data.tool!, client, approve: (ask) => toolsPort.approve({ ...ask, skill, title, app: s.info.app.name }) };
    },
    async showTool(paneId, not) {
      const app = panes.app(paneId);
      if (!app) return undefined;
      const origin = new URL(app.origin).origin;
      const here = (await service.listWithData()).filter((s) => s.data.tool && s.info.app.origin === origin && s.data.tool.steps.length === 1 && s.data.tool.steps[0]!.kind === "read");
      const s = here.find((x) => x.info.name.toLowerCase() !== not.trim().toLowerCase() && showCommandName(x.info.name));
      const client = s ? toolClientFor(s.info.app.origin, paneId, { maxChars: 20_000 }) : undefined;
      if (!s || !client) return undefined;
      const { id: skill, title } = s.info;
      return { title: s.info.name, way: s.data.tool!, client, approve: (ask) => toolsPort.approve({ ...ask, skill, title, app: s.info.app.name }) };
    },
    async showAddress(paneId, url) {
      const app = panes.app(paneId);
      if (!app) throw new Error("the pane is closed");
      // only the app's own address: an answer never sends the owner's tab to another site
      if (new URL(url).origin !== new URL(app.origin).origin) throw new Error("that address is not this app's");
      // R179: only the view changes: on the page already open, the link's view settings are laid over the address the pane is on (its layers
      // and other settings kept) and only the hash moves, a same-document change; the app is never reloaded and no layer is switched off
      const r = await panes.exec(paneId, { kind: "navigate", url: viewOnlyAddress(await liveAddress(paneId), url) }, "agent");
      if (!r.ok) throw new Error(r.error);
    },
    async uncover(paneId, stepText) {
      if (!panes.pageCover) return { cleared: [] };
      const squash = (t: string): string => t.replace(/\s+/g, " ").trim().toLowerCase();
      const said = squash(stepText);
      const r = await clearCoverWith(() => panes.pageCover!(paneId), panes, paneId, {
        as: "agent",
        sleep: (ms) => new Promise<void>((done) => setTimeout(done, ms)),
        settle: 250,
        mine: (c) => squash(c.words).length >= 3 && said.includes(squash(c.words)),
      });
      const note = r.stuck
        ? `A dialog ("${r.stuck.cover.words.slice(0, 60) || "no name"}") is open over the page and I did not close it: ${r.stuck.why}. If it is in your way, deal with it the way the app allows; never press anything in it that saves, confirms, deletes or discards unless this step asks for it.`
        : undefined;
      return { cleared: r.did, ...(note ? { note } : {}) };
    },
    addressVocab: (appOrigin?: string) => service.addressVocab(appOrigin),
    stepLearn,
    http: { handle: async (req, res) => (sourceHttp ? await sourceHttp(req, res) : false) || handleLearnHttp(service, req, res, api) },
    close() {
      clearInterval(arrivalTimer);
      if (trialTimer) clearInterval(trialTimer);
      arrival.close();
      if (agentLearnHandler === handler) agentLearnHandler = null;
      if (exploreSession === explorePort) exploreSession = null;
      if (sourceHost === sourceHostImpl) sourceHost = null;
      if (typeof rawOpen === "function") {
        if (ownOpen) ctl.open = rawOpen;
        else delete (ctl as { open?: unknown }).open;
      }
      if (nodeWiring === wiring) {
        nodeWiring = null;
        setNodeCommandOps(null);
      }
      unSessions();
      ext?.setLearnHandler(null);
      for (const live of extRec.values()) clearTimeout(live.timer);
      extRec.clear();
      for (const w of watches.values()) {
        clearTimeout(w.timer);
        w.restore();
      }
      watches.clear();
      for (const release of [...repairHooks.values()]) release();
      unStop?.();
      for (const p of polls) clearInterval(p);
      polls.clear();
    },
  };
  // D41: an agent's run_skill (pane.act kind run_skill) is run here, through the pane actor that holds the lease
  setSkillRunner(runSkill);
  // R176: the agent's app_op and pane_act kind read see the app's learned commands too (Ryzen v1.0.16: "has no learned ops" while the runner ran
  // them). Same skills and same client as commandTool above; a call goes from the agent's pane on the app, else any pane or attached tab of it.
  const originOnlyOf = (u: string): string => {
    try {
      return new URL(u).origin;
    } catch {
      return "";
    }
  };
  const commandPane = (origin: string, agentId: string, paneId?: string): string | undefined => {
    const onApp = (id: string): boolean => originOnlyOf(panes.app(id)?.origin ?? "") === origin;
    if (paneId) return onApp(paneId) ? paneId : undefined;
    const own = ctl.list().filter((p) => onApp(p.pane_id));
    return (own.find((p) => p.agent_id === agentId) ?? own[0])?.pane_id ?? (ext?.list() ?? []).find((t) => originOnlyOf(t.url ?? "") === origin)?.pane_id;
  };
  const staleEnv = parseStaleAfterS(process.env["KHEIRA_STALE_AFTER_S"]);
  const commandHost = commandOps({
    commands: async () =>
      (await service.listWithData())
        .filter((s) => s.data.tool)
        .map((s) => ({ name: s.info.name, title: s.info.title, ...(s.info.aliases ? { aliases: s.info.aliases } : {}), goal: s.data.goal?.objective ?? s.data.goal?.text ?? "", app: s.info.app, way: s.data.tool! })),
    client: (origin, agentId, paneId) => {
      const id = commandPane(origin, agentId, paneId);
      return id ? toolClientFor(origin, id, { maxChars: 90_000 }) : undefined;
    },
    approve: (ask) => toolsPort.approve({ tool: ask.tool, args: ask.args, words: ask.words, skill: ask.skill.name, title: ask.skill.name, app: ask.skill.app.name }),
    // R178: the agent's show command opens its view link in the same pane the call ran from, like the runner's R165 direct way (showAddress)
    show: async ({ origin, agentId, paneId, url }) => {
      const id = commandPane(origin, agentId, paneId);
      if (!id) return undefined;
      await wiring.showAddress(id, url);
      return id;
    },
    ...(staleEnv !== undefined ? { staleAfterS: staleEnv } : {}),
  });
  setNodeCommandOps(commandHost);
  nodeWiring = wiring;
  return wiring;
}

let nodeWiring: LearnWiring | null = null;

/** The learn routes of this node's wiring (the minion page mounts them next to its own routes); null when the node has none. */
export function nodeLearnHttp(): LearnWiring["http"] | null {
  return nodeWiring?.http ?? null;
}

/** R112b: learned skills formatted for the planner's app card on this node, or [] when learn wiring is not active. */
export async function nodeLearnAbilities(appOrigin?: string): Promise<Array<{ name: string; inputs: string[]; goal: string }>> {
  return (await nodeWiring?.abilities(appOrigin)) ?? [];
}

/** R112d: this node's learned skills with their test status (working / not_working / untested); empty when the learning service is off. */
export async function nodeLearnSkillCard(appOrigin?: string): Promise<Array<AbilitySkill & { status: "working" | "not_working" | "untested" }>> {
  return (await nodeWiring?.skillCard(appOrigin)) ?? [];
}

/**
 * R112d: what the mission runner needs to run a planned once step on this node: run a learned skill by name with its inputs (replay with
 * its goal check; its direct way is part of it) and look at the page structure. Looks the node's learning service up at call time,
 * so it can be handed to the runner before the learning service starts. The skill runs as the agent, as an agent's run_skill does.
 * D109c: a step with a command is done with the app's own tool (direct), and a command watch reads it again at each check (watchCommand).
 * D109e: with `ledger` (the node's core, missions.ts) the port also gives a stuck step the advisers' recommendation lines.
 */
export function nodeStepPort(ledger?: AdviceLedger): StepPort {
  // v1.0.11: an answer's view link is opened in the pane (the owner's attached tab shows what the command found)
  // R166: data older than this many seconds is not live (KHEIRA_STALE_AFTER_S; default 300)
  const staleAfterS = parseStaleAfterS(process.env["KHEIRA_STALE_AFTER_S"]);
  const commands = createCommandWay({
    ...(staleAfterS !== undefined ? { staleAfterS } : {}),
    find: async (paneId, name) => nodeWiring?.commandTool(paneId, name),
    show: async (paneId, url) => {
      if (!nodeWiring) throw new Error("this machine's learning service is not running");
      await nodeWiring.showAddress(paneId, url);
    },
    // R165: an answer with no view address is shown with the app's own show command (a read), when it has one
    showTool: async (paneId, not) => nodeWiring?.showTool(paneId, not),
  });
  return {
    direct: (p) => commands.direct(p),
    watchCommand: (p) => commands.watch(p),
    // R166: a watch whose data went old or froze looks once for a fresh pick (the find command again)
    watchRefresh: (p) => commands.refresh(p),
    ...(ledger ? { advice: (p: { mission_id: string; since_ms: number }) => recommendationLines(ledger, p.mission_id, p.since_ms) } : {}),
    async runSkill(p) {
      const w = nodeWiring;
      if (!w) throw new Error("this machine's learning service is not running");
      // C13: the mission run's record waits for the step's proof (stepLearn.used), so one mission run writes one record
      const res = await w.service.replay(p.name, p.pane_id, "agent", p.signal, undefined, p.inputs, { ...(p.search ? { search: true } : {}), run: { via: "mission", defer: true } });
      return { status: res.status, message: res.message, ...(res.confirmed ? { confirmed: res.confirmed } : {}), ...(res.page ? { page: res.page } : {}) };
    },
    async look(paneId, keep) {
      const w = nodeWiring;
      return w ? w.service.look(paneId, keep ?? []) : [];
    },
    // R154: a dialog over the page is closed (close-only controls) before the agent works the step; nothing without a learning service
    async uncover(p) {
      return nodeWiring ? nodeWiring.uncover(p.pane_id, `${p.step.instruction} ${p.step.goal} ${p.step.done_when}`) : { cleared: [] };
    },
    // R122: the agent's live step becomes a skill; a skill a step ran keeps or fails its test result (nothing without a learning service)
    async learnBegin(p) {
      return nodeWiring?.stepLearn.begin(p.pane_id, stepSkillTitle(p.step));
    },
    async learnEnd(p) {
      return nodeWiring?.stepLearn.end(p.token, p.confirmed);
    },
    async skillResult(p) {
      await nodeWiring?.stepLearn.used(p.pane_id, p.name, p.confirmed, p.message);
    },
    // R160: the app's skills that passed their test run here (and its commands), listed in the step prompt so the agent uses one that fits
    async appSkills(p) {
      return (await nodeLearnSkillCard(p.app))
        .filter((k) => k.status === "working" || k.status === undefined)
        .map((k) => ({ name: k.name, goal: k.goal, inputs: k.inputs, ...(k.command ? { command: true } : {}) }));
    },
  };
}

/** D109e: the node's ledger, where the mission chat's recommendation lines are kept (own events and, on the main machine, minions'). */
type AdviceLedger = Pick<MissionsCorePort, "ledgerRead" | "ledgerReadImported">;
const ADVICE_LINES = 5;
const ADVICE_LINE_CHARS = 300;
const ADVICE_BATCH = 500;

/**
 * D109e: the mission's recommendation lines (the chat's "recommendation" messages: mission_recommendation events, from the
 * missioner's advisor or a minion's pane) posted since `since_ms`, newest last. Reads only.
 */
async function recommendationLines(ledger: AdviceLedger, mission_id: string, since_ms: number): Promise<string[]> {
  const found: Array<{ at: number; text: string }> = [];
  const readAll = async (read: (from: number, limit: number) => Promise<MissionLedgerEvent[]>, cursorOf: (e: MissionLedgerEvent) => number) => {
    for (let cursor = 0; ; ) {
      const batch = await read(cursor + 1, ADVICE_BATCH);
      for (const ev of batch) {
        cursor = Math.max(cursor, cursorOf(ev));
        if (ev.kind !== "mission_recommendation") continue;
        const p = (ev.payload ?? {}) as { mission_id?: unknown; text?: unknown };
        const at = Date.parse(ev.ts ?? "");
        if (p.mission_id === mission_id && typeof p.text === "string" && p.text.trim() && at >= since_ms) {
          found.push({ at, text: p.text.trim().slice(0, ADVICE_LINE_CHARS) });
        }
      }
      if (batch.length < ADVICE_BATCH) return;
    }
  };
  await readAll((from, limit) => ledger.ledgerRead(from, limit), (e) => e.seq);
  if (ledger.ledgerReadImported) await readAll((from, limit) => ledger.ledgerReadImported!(from, limit), (e) => e.import_seq ?? 0);
  return found
    .sort((a, b) => a.at - b.at)
    .slice(-ADVICE_LINES)
    .map((f) => f.text);
}

/** R122: the spoken name of a skill saved from a step the agent worked out live: the step's own words, short. */
export function stepSkillTitle(step: { instruction: string; goal?: string }): string {
  const t = step.instruction.replace(/\s+/g, " ").trim().replace(/[.!?]+$/, "");
  return t.length > 80 ? `${t.slice(0, 77).trimEnd()}...` : t;
}
