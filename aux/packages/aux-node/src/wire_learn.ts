// v1.4.0 cu10 (docs/v1.4.0/cu0-computer-use-design.md section 7): nodeStepPort().look on a desktop:<handle> pane is a fresh read of that
// window (desktopLook), so the runner checks a native window's outcome like a page's.
import crypto from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type http from "node:http";
import { parseSkillText, SkillStore, SKILL_FILE } from "@trellis/skills";
// same module as @trellis/skills uses (one write-origin store); not re-exported by its index (agent-runtime review.ts imports it the same way)
import { withWriteOrigin } from "../../skills/src/provenance.ts";
import { ApiLearnService, LearnError, LearnService, appDisplayName, handleLearnHttp, learnVocabFromSeed, pickVocab, vocabFileStore, vocabText, type AppAddressVocab, type LearnStorePort, type ReplayResult, type StoredSkill } from "../../mission/src/learn/index.ts";
import { skillRunsReader, type SkillRunCheck } from "../../mission/src/learn/skill_duel.ts";
import { clearCoverWith } from "../../mission/src/learn/blocker.ts";
import type { SourceTarget } from "../../mission/src/assist/source_chat.ts";
import { collectSeed, fetchSeedProbe, pickSeed, seedFileStore, seedText, type SeedList } from "../../mission/src/learn/seed.ts";
import { cdpSeedProbe, type SeedSession } from "../../pane/src/driver/seed_probe.ts";
import { commandInputNames, createCommandWay, showCommandName, viewOnlyAddress, type CommandTool } from "../../mission/src/plan/command_step.ts";
import { parseStaleAfterS } from "../../mission/src/runner/fresh.ts";
import type { AbilitySkill } from "../../mission/src/plan/abilities.ts";
import { EXPLORE_DEFAULT_MS, FeatureList } from "../../mission/src/learn/explore.ts";
import type { RunMeta } from "../../mission/src/learn/service.ts";
import type { SkillRunPayload } from "../../aux-sdk/src/types.ts";
import type { ExplorePaneRow, ExploreSessionPort } from "../../mission/src/assist/explore_chat.ts";
import { type OpFetch } from "../../pane/src/driver/op_call.ts";
import { type SynthCall, type SynthStep } from "../../mission/src/learn/ops_synth.ts";
import { type LearnOpsPorts } from "../../mission/src/learn/ops_review.ts";
import { nodeDesktop, setNodeCommandOps } from "./panes.ts";
import { isDesktopPaneId } from "../../mission/src/openapp/minion.ts";
import { PICTURE_LINE_PREFIX } from "../../mission/src/runner/step_loop.ts";
import type { NodeDesktop } from "../../pane/src/desktop/index.ts";
import { commandOps } from "../../mission/src/plan/command_ops.ts";
import type { BrowserExtService } from "../../mission/src/browserext/service.ts";
import { runApprovals as nodeRunApprovals, type RunApprovals } from "../../mission/src/trust/run_approvals.ts";
import { limitRunApprovals } from "../../mission/src/assist/approvals.ts";
import { setSkillRunner, type SkillRunIO, type SkillRunResult } from "../../pane/src/controller/act.ts";
import { nodeBrowserExt } from "./browser_ext.ts";
import { sharedSkillsDir, starterSkillsSource } from "./skills_home.ts";
import { nodeSkillShare } from "../../mission/src/plan/skills_sync.ts";
import { recordPatch, recordUse, usageFile } from "../../skills/src/usage.ts";
import { EXPLORE_PREFIX, forgetCovered, type ExploreSkillPort } from "../../mission/src/learn/explore_skill.ts";
import { originOf } from "./origin.ts";
import { setCleanupStore } from "./cleanup_hook.ts";
import type { StepPort } from "../../mission/src/runner/steps.ts";
import type { MissionLedgerEvent, MissionsCorePort } from "./missions.ts";
import { createExplorePort } from "./learn_explore_port.ts";
import { createExtRecording } from "./learn_ext_recording.ts";
import { createRepairHooks } from "./learn_repair.ts";
import { createStepLearning } from "./learn_step.ts";
import { createLogger, type Logger } from "../../aux-sdk/src/log.ts";
import { createToolAccess } from "./learn_tool_access.ts";
import { createApiCapture } from "./learn_api_capture.ts";
import { createAgentWatches } from "./learn_agent_watch.ts";
import { createTrialRuns, TEST_RUN_MS } from "./learn_trials.ts";
import { actorPanePort, extPaneRefs, EXT_TITLES_CAP, forgetClosedTitles, learnPanePort, setCapped, type LearnPaneController } from "./learn_tool_access.ts";
import { resolveEgressFetch, skillsRootDir, wireExploreReach } from "./learn_api_capture.ts";
import { decodeLearnHint, ENDED_CAP, type AgentWatch, type LearnHint } from "./learn_agent_watch.ts";
import { backupLearnedSkills, createSkillArrival } from "./learn_trials.ts";

// moved to the learn_* modules (N16b); every name this file exported before the split is still exported here
export { actorPanePort, askOwner, extPaneRefs, EXT_TITLES_CAP, forgetClosedTitles, learnPanePort, setCapped, versionSniffer, type AskOwnerOptions, type LearnPaneController } from "./learn_tool_access.ts";
export { keepExploredReads, wireExploreReach, type ExploreReachDeps, type KeepReadsDeps } from "./learn_api_capture.ts";
export { decodeLearnHint, ENDED_CAP, LEARN_HINT_PREFIX, type AgentWatch, type LearnHint } from "./learn_agent_watch.ts";
export { APP_NOT_OPEN, awaitsArrivalTest, backupLearnedSkills, createSkillArrival, readsOnlyCommand, SKILL_TEST_AGENT, stagedSkillStore, type SkillArrival, type SkillArrivalDeps } from "./learn_trials.ts";

/** The agent's run_skill knows done / failed / needs_input; a replay that needs the agent is a failed run whose message holds the hand-over (goal, failed step, what the page shows). */
/** inputs ride the pane act's skill name after this separator (tools/src/run_skill.ts). */
const SKILL_INPUTS_SEP = "\u001f";
/** The run's turn, model and mission ride after this one (tools/src/run_skill.ts RUN_META_SEP). JSON never holds it raw. */
const RUN_META_SEP = "\u001e";
const META_KEYS = ["agent_id", "turn_id", "model", "mission_id", "task_id"] as const;

/**
 * The skill name, its inputs and who ran it, from a pane act's run_skill name. An agent's run_skill call always carries
 * its turn (tools/src/run_skill.ts runMetaOf), so a call with no meta part is still an agent's run. A meta part that is not
 * readable JSON is dropped; it never breaks the call.
 */
export function decodeSkillCall(rawName: string, rawInputs?: unknown): { name: string; inputs?: Record<string, string>; run: RunMeta } {
  let head = rawName;
  const run: RunMeta = { via: "agent" };
  const m = rawName.lastIndexOf(RUN_META_SEP);
  if (m >= 0) {
    head = rawName.slice(0, m);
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

export function toSkillRunResult(res: ReplayResult): SkillRunResult {
  return { status: res.status === "needs_agent" ? "failed" : res.status, title: res.title, message: res.message, steps: res.steps };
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
      // Everything created here is a learned or an exploring skill (Watch/Learn, explore, source). Said here, not
      // left to provenance.ts createOrigin, which reads learned / explore_method at the top of the text only; in the Agent
      // Skills form (the default) they sit under metadata.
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
    // The steps a repair replaced are kept in the skill's own folder (references/)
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
 * The exploring session as Agent Chat starts it. KHEIRA starts it (guard on; no card when typed here, else one, K2) before the
 * agent's turn runs, ends it when the time is up or the agent stops, and saves what was recorded as a Learned skill named after
 * the app. Null when this node has no learn wiring.
 */
export function nodeExploreSession(): ExploreSessionPort | null {
  return exploreSession;
}

/**
 * What "use source code <folder>" in Agent Chat needs from this node's learn wiring: the apps open here, the ONE approval
 * card (this node's run approvals, like exploring), and the live-app side (pane, address, the app's command list, its tool client, the
 * skills store). Null when this node has no learn wiring. Built next to the explore port in createLearnWiring.
 */
export interface SourceHost {
  panes(): ExplorePaneRow[];
  machine(): string;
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
 * The review card of "use source code" is served on the same two routes as the Learn API card (assist/learn_review.ts).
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
  /** An exploring pass, a recording, a Watch/Learn or a Learn API session is on (closes the machine gate). */
  learningBusy?(): boolean;
  service: LearnService;
  /** The Learn API session service (Apprentice only). */
  api: ApiLearnService;
  /** Mounted on the mission routes (mountMissionHttp ext handler). */
  http: { handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<boolean> };
  /** Stops a still-running poll and removes the node-stop hook; the sessions themselves end through api.stopAll. */
  /** An agent's run_skill, as the node's skill runner runs it (a hand-over to the agent also starts following the agent's acts) */
  runSkill(io: SkillRunIO): Promise<SkillRunResult>;
  /** learned skills formatted for the planner's app card (`AppAbilities.skills`), including inputs. */
  abilities(appOrigin?: string): Promise<Array<{ name: string; inputs: string[]; goal: string }>>;
  /** The same list with each skill's test status, for the overlord's planner (it is told only the working ones). */
  skillCard(appOrigin?: string): Promise<Array<AbilitySkill & { status: "working" | "not_working" | "untested" }>>;
  /** The command skill (the app's own tool) of the pane's app, by skill name or tool name; never another app's. */
  commandTool(paneId: string, name: string): Promise<CommandTool | undefined>;
  /** The pane app's own show command (a learned read command whose name says it shows, flies to, zooms to ...), other than `not`; undefined when it has none. */
  showTool(paneId: string, not: string): Promise<CommandTool | undefined>;
  /** Opens one of the pane app's own addresses in the pane (a command answer's view link), as the agent; throws when it cannot. */
  showAddress(paneId: string, url: string): Promise<void>;
  /**
   * Before the agent works a page step: a dialog in the middle of the page is closed with a control that only closes it (never one that commits);
   * a dialog the step's own words name is left alone. `note` is for the agent when a dialog stays that could not be closed safely.
   */
  uncover(paneId: string, stepText: string): Promise<{ cleared: string[]; note?: string }>;
  /** The address vocabulary stored for one app (or every app). */
  addressVocab(appOrigin?: string): AppAddressVocab[];
  /**
   * What the mission runner needs to learn from a run. begin follows what the agent does on a pane while it works one step out live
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
  /** Optional browser extension service (defaults to nodeBrowserExt()?.service). */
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
  /** How long an attached browser tab may take to answer the check before a session starts (default 10 s). */
  probeMs?: number;
  /** How often the wiring looks whether the pane is still open (ms). */
  closePollMs?: number;
  /**
   * The agent a hidden skill-test pane is opened for when no pane here is held by one (wire_services: fleet.ts nodePaneAgent, "overlord"
   * on the overlord node, the minion's own default agent on a minion). Absent or no answer: "overlord", as before.
   */
  defaultAgent?: () => Promise<string | undefined>;
  /** How often an arrived skill is looked for (default 2 s; a look does nothing unless something changed). */
  arrivalEveryMs?: number;
  /**
   * How often the test run of new skills looks whether one waits (mission/src/learn/trials.ts; a look does nothing unless a skill was
   * saved, the open apps changed or 30 s passed). Absent or 0 = off: the node (wire_services.ts) turns it on with 2 s, so a test of the
   * wiring decides itself whether background test runs happen.
   */
  newSkillTestMs?: number;
  /** True while a mission step runs on this node (wire_services: the runner's current mission): no skill test run then. */
  busy?: () => boolean;
  /**
   * The machine gate (background_gate.ts runnersBusy): true while any agent's turn runs,
   * within 60 s after work, under machine load, or while a background job holds the slot. Skill trials and the arrival test wait.
   */
  backgroundBusy?: () => boolean;
  /** How long an exploring step waits for the browser to say a download was blocked (ms, default 150). */
  downloadWaitMs?: number;
  /**
   * How long an app_learn start of an AGENT waits for the owner's answer before the approval card is withdrawn and the start fails
   * with E_TIMEOUT (default 170 s, just under the tool's own 180 s). A card nobody can answer must not stay open to be approved later.
   */
  agentApprovalWaitMs?: number;
  /** Where an error of the agent's app_learn call is written, with its cause (default: one JSON line on stderr, the aux log). */
  log?: (line: string) => void;
  /** Egress fetch for verifying and calling public (auth: "none") read ops. */
  egressFetch?: OpFetch;
  /** Optional T1 change-proposal port when wire_learn runs without bindLearnOps. */
  propose?: LearnOpsPorts["propose"];
  /** Structured logger for exploring try lines (defaults to aux-sdk createLogger). */
  logger?: Pick<Logger, "info">;
}

function nodeSkillRuns(stateDir: string): (skill: string) => SkillRunCheck[] {
  const dbPath = path.join(stateDir, "node.db");
  return (skill) => {
    if (!existsSync(dbPath)) return [];
    let db: DatabaseSync | undefined;
    try {
      db = new DatabaseSync(dbPath);
      db.exec("PRAGMA busy_timeout = 1000");
      return skillRunsReader({ stmt: (sql) => db!.prepare(sql) })(skill);
    } catch {
      return [];
    } finally {
      try {
        db?.close();
      } catch {
        // ignore close error
      }
    }
  };
}

/** Null when this node has no pane controller (or browser extension) or no state dir (nothing to watch, nowhere to save). */
export function createLearnWiring(o: LearnWiringOptions): LearnWiring | null {
  const auxLog = o.logger ?? createLogger();
  const ext = o.browserExt !== undefined ? o.browserExt : (nodeBrowserExt()?.service ?? null);
  if ((!o.controller && !ext) || !o.stateDir) return null;
  const ctl: LearnPaneController = o.controller ?? { list: () => [], get: () => undefined };
  const stateDir = o.stateDir;
  const vocabStore = vocabFileStore(path.join(stateDir, "learn-vocab"));
  const trialsRef: { saved?: () => void } = {};
  // One skill_run per run of a learned skill, appended after the run and never awaited by it
  const appendRun = (p: SkillRunPayload): Promise<unknown> => o.append([{ kind: "skill_run", payload: p, sensitivity: "internal" } as never]);
  const hostMachine = o.machine?.() ?? os.hostname();
  const cardMachine = o.machine?.() ?? "this machine";
  const machineName = (): string => hostMachine;
  const approvals = o.approvals ?? nodeRunApprovals;
  limitRunApprovals(approvals); // R113k: every explore / Watch / Learn / skill approval of this node runs out after 15 minutes
  const now = o.now ?? Date.now;
  const tools = createToolAccess({ ...o, ctl, ext, stateDir, approvals, hostMachine, cardMachine });
  const { panes, toolsPort, toolClientFor, toolOpts, toolLimits, toolSeen, approvedOriginsByPane, addonDisconnected, edgeGoneError, probeTab, liveAddress } = tools;
  const service = new LearnService({
    panes,
    store: learnStorePort({ stateDir, append: o.append }),
    run: appendRun,
    runs: nodeSkillRuns(stateDir),
    machine: machineName,
    vocab: vocabStore,
    // A near-copy merged away is removed on every machine and never installed here again (skills_sync.ts merged)
    share: nodeSkillShare,
    // A saved skill is test-run right away (trials below); "delete all" writes a backup of the folders first
    onSaved: () => trialsRef.saved?.(),
    backup: (ids) => backupLearnedSkills(stateDir, ids, new Date(now())),
    // What exploring remembers as covered by the deleted skills goes too (its method is kept); the plan also checks it at use time
    afterDeleteAll: (apps) => forgetCoveredBy(apps),
    ...(o.settleMs !== undefined ? { settleMs: o.settleMs } : {}),
  });

  service.setTools(toolsPort);
  const { api, ports, dispose: stopCapturePolls } = createApiCapture({ ...o, ctl, ext, panes, service, approvals, stateDir, now, tools });
  const watch = createAgentWatches({
    ...o,
    ...{ ctl, ext, service, api, ports, panes, approvals, cardMachine, stateDir, now, tools },
    hookRepair: (paneId) => repair.api.hook(paneId),
    recording: (paneId) => extRecording.api.holds(paneId),
    seedAnswer: (ask) => seedAnswer(ask),
    vocabAnswer: (ask) => vocabAnswer(ask),
  });
  const { watches, ended, endedPane, endingNow, keptState, toldState, uniqueName, hookActor, nameTaken, endWatch, startWatch, refreshAppName, handler } = watch;
  agentLearnHandler = handler;
  // Before exploring, the app's own files are read into a seed list (mission/src/learn/seed.ts). Read-only, same site only, bounded; a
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
    // The ask names an app I have no settings for; say so and name the apps I do know, never another app's keys
    const known = vocabs.map((v) => v.app || v.origin).join(", ");
    return `I have not learned the address settings of that app yet. I know them for: ${known}. Explore that app and I will learn its settings.`;
  };
  const seedAnswer = (ask: string): string => {
    const lists = [...seedsNow.values(), ...seedStore.all().filter((l) => !seedsNow.has(l.origin))].sort((a, b) => String(b.taken_at).localeCompare(String(a.taken_at)));
    const pick = pickSeed(lists, ask);
    return pick ? seedText(pick) : "I have not read any app's own files yet. Ask me to explore an app and I will read its scripts, address keys and tool list first, then show you what I found.";
  };
  /**
   * The address an approved explore starts on: the address the app was opened on when it is on the app's own site (its hash dropped,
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
  // The app's exploring skill (explore-<app>, in the same skills folder): read before a run, patched after it. One run's state per session.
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
   * "delete all learned skills" removed the skills of these apps, so what exploring remembers as covered by them is dropped: the covered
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
        // app_name at the top (old form) or under metadata (Agent Skills form), read by the skills loader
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
  // The explore port (learn_explore_port.ts): the chat's exploring session, and the guard on ctl.open while it runs.
  const explore = createExplorePort({
    ctl,
    ext,
    service,
    auxLog,
    now,
    settleMs: o.settleMs,
    watches,
    ended,
    endedPane,
    endingNow,
    keptState,
    toldState,
    sessionOrigin,
    seedsNow,
    seedStore,
    vocabStore,
    toolLimits,
    toolSeen,
    exploreFiles,
    seedAnswer,
    startWatch,
    endWatch,
    refreshAppName,
    uniqueName,
    loadStartView,
    readShippedApp,
    saveSeedCoverage,
    reach: (objectives, w, isExt, seed) =>
      wireExploreReach(objectives, {
        app: w.app,
        sessionId: w.sessionId,
        toolClient: () => toolClientFor(w.app.origin, w.paneId, toolOpts(w.app.origin, true)),
        seed,
        page: isExt ? undefined : (ctl.get(w.paneId)?.page as { send: (m: string, p?: Record<string, unknown>) => Promise<unknown> } | undefined),
        live: () => {
          const snap = api.snapshot(w.paneId);
          return snap ? { calls: snap.calls as unknown as SynthCall[], steps: snap.steps.map((x): SynthStep => ({ index: x.index, kind: x.kind, at: x.at, ...(x.text !== undefined ? { text: x.text } : {}), ...(x.words !== undefined ? { words: x.words } : {}) })) } : undefined;
        },
        approvedOrigins: () => [...(approvedOriginsByPane.get(w.paneId) ?? [])],
        skillsDir: skillsRootDir(stateDir),
        egressFetch: resolveEgressFetch(o.egressFetch),
      }),
    addonDisconnected,
    edgeGoneError,
  });
  // The live-app side of "use source code <folder>" (assist/source_chat.ts). No approval card (R210: the owner typed it): the pane's own address,
  // command list and tool client; the skills are written through the same store, vocabulary and pane port exploring uses.
  const sourceHostImpl: SourceHost = {
    panes: () => explore.api.panes() as ExplorePaneRow[],
    machine: () => cardMachine,
    async target(pane, { signal }) {
      const isExt = ext?.isExtId(pane.pane_id) === true;
      const found = panes.app(pane.pane_id);
      if (!found) throw new LearnError("E_NOT_FOUND", `no open pane ${pane.pane_id}`);
      const origin = originOf(found.origin);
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
  exploreSession = explore.api;
  const unStop = o.onStop?.(() => {
    // The node's Stop: nothing is saved, the agent's pane acts normally again
    for (const w of [...watches.values()]) void endWatch(w, { save: false, reason: "node_stop" }).catch(() => {});
    void api.stopAll("node_stop").catch(() => {});
    repair.api.releaseAll(); // D97: no skill is repaired after the node's Stop
  });

  // Watch me + Learn API from the browser extension side panel (learn_ext_recording.ts), Apprentice mode only and the 15-min cap.
  const extRecording = createExtRecording({
    ext,
    service,
    api,
    approvals,
    mode: () => ports.mode(),
    panes,
    probeTab,
    now,
    capMs: o.capMs ?? EXPLORE_DEFAULT_MS,
    testRunMs: TEST_RUN_MS,
  });

  // exploring / watching sessions the clean-up finder may judge (cleanup_hook.ts): each with its window and the time its limit ran out.
  const unSessions = setCleanupStore("sessions", {
    sessions: () => [
      ...[...watches.values()].map((w) => ({ session_id: w.sessionId, kind: w.explore ? ("explore" as const) : ("watch" as const), pane_id: w.paneId, ends_ms: Date.parse(w.endsAt) })),
      ...extRecording.api.sessions().map((r) => ({ session_id: r.session_id, kind: "watch" as const, pane_id: r.pane_id, ends_ms: Date.parse(r.ends_at) })),
    ].filter((x) => Number.isFinite(x.ends_ms)),
    async end(session_id) {
      const w = [...watches.values()].find((x) => x.sessionId === session_id);
      if (w) {
        await endWatch(w, { save: false, reason: "node_stop" });
        return;
      }
      const rec = extRecording.api.sessions().find((r) => r.session_id === session_id);
      if (rec) await extRecording.api.stop(rec.pane_id, false);
    },
  });

  // The repair hooks (learn_repair.ts): after a run_skill that handed the goal over to the agent, its acts repair the skill.
  const repair = createRepairHooks({ ctl, ext, service });
  const runSkill = async (io: SkillRunIO): Promise<SkillRunResult> => {
    // The agent's turn and model go into the run's record
    const { name, inputs, run } = decodeSkillCall(io.name, (io as { inputs?: unknown }).inputs);
    const res = await service.replay(name, io.pane_id, "agent", io.signal, actorPanePort(panes, io), inputs, { run });
    if (service.repairing(io.pane_id)) repair.api.hook(io.pane_id);
    return toSkillRunResult(res);
  };

  // Step learning (learn_step.ts): a mission step the agent works out live becomes a skill for its app when the step is confirmed.
  const stepLearning = createStepLearning({ ctl, ext, service, api, panes, watches, hookActor, nameTaken, hookRepair: (paneId) => repair.api.hook(paneId), now });

  // A skill from another machine is checked on arrival and tried once here; every new skill is test-run right away (learn_trials.ts)
  const trialRuns = createTrialRuns({
    ...o,
    ...{ stateDir, ctl, ext, panes, service, api, vocabStore, appendRun, machineName, hostMachine, toolsPort, now },
    free: (id) => !extRecording.api.holds(id) && ![...watches.values()].some((w) => w.paneId === id),
    learning: () => stepLearning.busy() || watches.size > 0,
  });
  trialsRef.saved = () => trialRuns.trials.saved();

  // What close() lets go, in this order, each once: a second close() finds the list empty
  const disposers: Array<() => void> = [
    trialRuns.close,
    () => {
      if (agentLearnHandler === handler) agentLearnHandler = null;
      if (exploreSession === explore.api) exploreSession = null;
      if (sourceHost === sourceHostImpl) sourceHost = null;
    },
    explore.dispose,
    () => {
      if (nodeWiring !== wiring) return;
      nodeWiring = null;
      setNodeCommandOps(null);
    },
    unSessions,
    extRecording.dispose,
    () => {
      for (const w of watches.values()) {
        clearTimeout(w.timer);
        w.restore();
      }
      watches.clear();
    },
    stepLearning.dispose,
    repair.dispose,
    () => unStop?.(),
    stopCapturePolls,
  ];
  const wiring: LearnWiring = {
    learningBusy: () => api.status().learning || stepLearning.busy() || watches.size > 0,
    service,
    api,
    runSkill,
    abilities: (appOrigin?: string) => service.abilities(appOrigin),
    // A command skill says what it takes and answers; a read the app answered while it was explored counts as working
    async skillCard(appOrigin?: string) {
      const card = await service.skillCard(appOrigin);
      const all = (await service.listWithData()).filter((s) => !appOrigin || s.info.app.origin === appOrigin);
      return card.map((c) => {
        const way = all.find((s) => s.info.name === c.name)?.data.tool;
        const step = way?.steps.length === 1 ? way.steps[0]! : undefined;
        if (!way || !step) return c;
        const reads = step.kind === "read";
        // Only this machine's own test run makes a skill "working" (a read the app answered while exploring is not one): the new skill
        // test run (trials) runs it right away
        // Which arguments the tool took as numbers (the plan check refuses text for those only; "321" learned as text stays text)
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
      // Only the view changes: on the page already open, the link's view settings are laid over the address the pane is on (its layers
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
    stepLearn: stepLearning.api,
    http: { handle: async (req, res) => (sourceHttp ? await sourceHttp(req, res) : false) || handleLearnHttp(service, req, res, api) },
    close() {
      for (const dispose of disposers.splice(0)) dispose();
    },
  };
  // An agent's run_skill (pane.act kind run_skill) is run here, through the pane actor that holds the lease
  setSkillRunner(runSkill);
  // The agent's app_op and pane_act kind read see the app's learned commands too ("has no learned ops" while the runner ran
  // them). Same skills and same client as commandTool above; a call goes from the agent's pane on the app, else any pane or attached tab of it.
  const commandPane = (origin: string, agentId: string, paneId?: string): string | undefined => {
    const onApp = (id: string): boolean => (originOf(panes.app(id)?.origin ?? "") ?? "") === origin;
    if (paneId) return onApp(paneId) ? paneId : undefined;
    const own = ctl.list().filter((p) => onApp(p.pane_id));
    return (own.find((p) => p.agent_id === agentId) ?? own[0])?.pane_id ?? (ext?.list() ?? []).find((t) => (originOf(t.url ?? "") ?? "") === origin)?.pane_id;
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
    // The agent's show command opens its view link in the same pane the call ran from, like the runner's direct way (showAddress)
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

/** learned skills formatted for the planner's app card on this node, or [] when learn wiring is not active. */
export async function nodeLearnAbilities(appOrigin?: string): Promise<Array<{ name: string; inputs: string[]; goal: string }>> {
  return (await nodeWiring?.abilities(appOrigin)) ?? [];
}

/** This node's learned skills with their test status (working / not_working / untested); empty when the learning service is off. */
export async function nodeLearnSkillCard(appOrigin?: string): Promise<Array<AbilitySkill & { status: "working" | "not_working" | "untested" }>> {
  return (await nodeWiring?.skillCard(appOrigin)) ?? [];
}

/**
 * What the mission runner needs to run a planned once step on this node: run a learned skill by name with its inputs (replay with
 * its goal check; its direct way is part of it) and look at the page structure. Looks the node's learning service up at call time,
 * so it can be handed to the runner before the learning service starts. The skill runs as the agent, as an agent's run_skill does.
 * A step with a command is done with the app's own tool (direct), and a command watch reads it again at each check (watchCommand).
 * With `ledger` (the node's core, missions.ts) the port also gives a stuck step the advisers' recommendation lines.
 */
export function nodeStepPort(ledger?: AdviceLedger): StepPort {
  // An answer's view link is opened in the pane (the owner's attached tab shows what the command found)
  // Data older than this many seconds is not live (KHEIRA_STALE_AFTER_S; default 300)
  const staleAfterS = parseStaleAfterS(process.env["KHEIRA_STALE_AFTER_S"]);
  const commands = createCommandWay({
    ...(staleAfterS !== undefined ? { staleAfterS } : {}),
    find: async (paneId, name) => nodeWiring?.commandTool(paneId, name),
    show: async (paneId, url) => {
      if (!nodeWiring) throw new Error("this machine's learning service is not running");
      await nodeWiring.showAddress(paneId, url);
    },
    // An answer with no view address is shown with the app's own show command (a read), when it has one
    showTool: async (paneId, not) => nodeWiring?.showTool(paneId, not),
  });
  return {
    direct: (p) => commands.direct(p),
    watchCommand: (p) => commands.watch(p),
    // A watch whose data went old or froze looks once for a fresh pick (the find command again)
    watchRefresh: (p) => commands.refresh(p),
    ...(ledger ? { advice: (p: { mission_id: string; since_ms: number }) => recommendationLines(ledger, p.mission_id, p.since_ms) } : {}),
    async runSkill(p) {
      const w = nodeWiring;
      if (!w) throw new Error("this machine's learning service is not running");
      // The mission run's record waits for the step's proof (stepLearn.used), so one mission run writes one record
      const res = await w.service.replay(p.name, p.pane_id, "agent", p.signal, undefined, p.inputs, { ...(p.search ? { search: true } : {}), run: { via: "mission", defer: true } });
      return { status: res.status, message: res.message, ...(res.confirmed ? { confirmed: res.confirmed } : {}), ...(res.page ? { page: res.page } : {}) };
    },
    async look(paneId, keep) {
      // cu10: a desktop window is read from this node's desktop, not the learning service (that one knows browser panes only)
      if (isDesktopPaneId(paneId)) return desktopLook(nodeDesktop(), paneId);
      const w = nodeWiring;
      return w ? w.service.look(paneId, keep ?? []) : [];
    },
    // A dialog over the page is closed (close-only controls) before the agent works the step; nothing without a learning service
    async uncover(p) {
      return nodeWiring ? nodeWiring.uncover(p.pane_id, `${p.step.instruction} ${p.step.goal} ${p.step.done_when}`) : { cleared: [] };
    },
    // The agent's live step becomes a skill; a skill a step ran keeps or fails its test result (nothing without a learning service)
    async learnBegin(p) {
      return nodeWiring?.stepLearn.begin(p.pane_id, stepSkillTitle(p.step));
    },
    async learnEnd(p) {
      return nodeWiring?.stepLearn.end(p.token, p.confirmed);
    },
    async skillResult(p) {
      await nodeWiring?.stepLearn.used(p.pane_id, p.name, p.confirmed, p.message);
    },
    // The app's skills that passed their test run here (and its commands), listed in the step prompt so the agent uses one that fits
    async appSkills(p) {
      return (await nodeLearnSkillCard(p.app))
        .filter((k) => k.status === "working" || k.status === undefined)
        .map((k) => ({ name: k.name, goal: k.goal, inputs: k.inputs, ...(k.command ? { command: true } : {}) }));
    },
  };
}

/** What desktopLook needs of the node's desktop: the windows Open app started, a read of one, and its picture. */
export type DesktopLookHost = Pick<NodeDesktop, "panes" | "shot"> & { driver: Pick<NodeDesktop["driver"], "snapshot"> };

/** Why a desktop read failed, in the owner's words, by the UIA error code (pane/src/desktop/types.ts UiaErrorCode). */
const DESKTOP_LOOK_WHY: Record<string, string> = {
  uia_no_window: "the window is gone: it was closed on the machine",
  desktop_locked: "the screen is locked, so the window could not be read",
  secure_desktop: "a Windows administrator prompt is on the screen, so the window could not be read",
  uia_unavailable: "the desktop helper is not running, so the window could not be read",
  uia_elevated: "the app runs as administrator, so its window cannot be read",
  uia_timeout: "the window did not answer in time",
};
/** A picture the helper cannot take (an older helper, a minimised window) leaves the hash out; the words are still read. */
const NO_PICTURE = new Set(["uia_not_supported", "uia_failed"]);
const codeOf = (err: unknown): string => String((err as { code?: unknown } | null)?.code ?? "");

/** One snapshot line ('  e7 Button "Seven" id=num7Button [Invoke]') as a look line ('button "Seven"'); undefined for a nameless or hidden control. */
const SNAPSHOT_LINE_RE = /^\s*e\d+\s+(\S+)\s+"(.*)"(?:\s+id=\S*|\s+class=\S*)?(?:\s+\[[^\]]*\])?((?:\s+(?:disabled|offscreen|selected))*)\s*$/;
const DESKTOP_LOOK_MAX = 120;

/**
 * v1.4.0 cu10 (design 7): a fresh read of a desktop window Open app started (pane id desktop:<handle>), for the runner's outcome check:
 * one line per named control as the page look writes them (`text "Display is 7"`, `button "Equals"`, `[on]` when selected), then ONE
 * line with the window picture's hash (PICTURE_LINE_PREFIX + 16 hex). No picture bytes and no window title leave the node. The text is
 * the agent's own desktop_snapshot view (owner content redacted; a field's value, a password's above all, is never in a snapshot).
 * The window gone, a locked screen or the helper down throws an Error whose message says so in plain words (the gate is then unsure).
 */
export async function desktopLook(desktop: DesktopLookHost | null | undefined, paneId: string): Promise<string[]> {
  if (!desktop) throw new Error(DESKTOP_LOOK_WHY["uia_unavailable"]);
  try {
    const row = (await desktop.panes()).find((r) => r.pane_id === paneId);
    if (!row) throw Object.assign(new Error("not an open window"), { code: "uia_no_window" });
    const snap = await desktop.driver.snapshot(row.window_query);
    const lines: string[] = [];
    for (const l of snap.text.split("\n")) {
      const m = SNAPSHOT_LINE_RE.exec(l);
      const name = m?.[2]?.replace(/\s+/g, " ").trim();
      if (!m || !name || name === "[redacted]") continue;
      lines.push(`${m[1]!.toLowerCase()} "${name.slice(0, 80)}"${/\bselected\b/.test(m[3] ?? "") ? " [on]" : ""}`);
      if (lines.length >= DESKTOP_LOOK_MAX) break;
    }
    let picture: string | undefined;
    try {
      const shot = await desktop.shot(paneId);
      picture = crypto.createHash("sha256").update(Buffer.from(shot.jpeg, "base64")).digest("hex").slice(0, 16);
    } catch (err) {
      if (!NO_PICTURE.has(codeOf(err))) throw err;
    }
    return picture ? [...lines, `${PICTURE_LINE_PREFIX}${picture}`] : lines;
  } catch (err) {
    const why = DESKTOP_LOOK_WHY[codeOf(err)];
    throw new Error(why ?? `the window could not be read: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/** The node's ledger, where the mission chat's recommendation lines are kept (own events and, on the main machine, minions'). */
type AdviceLedger = Pick<MissionsCorePort, "ledgerRead" | "ledgerReadImported">;
const ADVICE_LINES = 5;
const ADVICE_LINE_CHARS = 300;
const ADVICE_BATCH = 500;

/**
 * The mission's recommendation lines (the chat's "recommendation" messages: mission_recommendation events, from the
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
  const kinds = ["mission_recommendation"]; // cu43: without this the core sends the whole ledger
  await readAll((from, limit) => ledger.ledgerRead(from, limit, kinds), (e) => e.seq);
  if (ledger.ledgerReadImported) await readAll((from, limit) => ledger.ledgerReadImported!(from, limit, kinds), (e) => e.import_seq ?? 0);
  return found
    .sort((a, b) => a.at - b.at)
    .slice(-ADVICE_LINES)
    .map((f) => f.text);
}

/** The spoken name of a skill saved from a step the agent worked out live: the step's own words, short. */
export function stepSkillTitle(step: { instruction: string; goal?: string }): string {
  const t = step.instruction.replace(/\s+/g, " ").trim().replace(/[.!?]+$/, "");
  return t.length > 80 ? `${t.slice(0, 77).trimEnd()}...` : t;
}
