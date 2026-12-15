// Learn service: the "Watch me" sessions and the owner's learned skills (list, rename, delete, replay, run by name).
// Skills live in the existing skills store (LearnStorePort), tied to the app's origin like any app driver skill.
// replay, verify and the mission proof (markTest with a run) each write one
// `skill_run` through skill_run.ts recordRun, after the run and never awaited by its result.
// before an agent / mission / fast_route run, the guard
// health_guard.ts mayRun (one indexed read of skill_health) holds a skill that failed the same way twice with nothing changed;
// verify(id, pane, {data}) test-runs other steps without writing anything (the rollback check), and rollbackTo writes the old
// steps as version n+1 in saveRepair's order (the current steps kept first).

import { looksLikeAddress } from "./app_name.ts";
import { panelLines, readoutLines } from "../runner/positions.ts";
import { mergeDirectWays } from "./direct.ts";
import { Recorder, type RecInputEvent } from "./recorder.ts";
import { replaySkill } from "./replay.ts";
import { deriveGoal, goalStepIndex } from "./goal.ts";
import { applySkillBlanks, plannerSkillCard, unblankName, withObjectiveInputs } from "./params.ts";
import type { ToolApproval, ToolClient } from "./tool_way.ts";
import { sameObjective } from "./objective.ts";
import { learnCandidateFromScratch, loadStartPage } from "./relearn.ts";
import { REPAIR_MAX_ACTS, REPAIR_WINDOW_MS, confirmsGoal, keptStepsPath, keptStepsText, repairedSteps, repairedWords } from "./repair.ts";
import { aliasPatches, buildSkillText, cleanName, legacyBlankPatches, parseSkillText, refilePatches, renamePatches, repairedText, skillId, stepWords, testPatches, titleOf } from "./skillfile.ts";
import { outcomeOfReplay, testWords, unsafeReason } from "./skilltest.ts";
import { dropIdleOpeners } from "./idle_opener.ts";
import { inPaneTurn, withinBound } from "./pane_turn.ts";
import { nearCopy, nearCopyGroups } from "./near_copy.ts";
import { appOf, recordRun, skillRunOf, type RunCtx, type RunRes } from "./skill_run.ts";
import { mayRun, type GuardVerdict, type HeldInfo, type HoldRead } from "./health_guard.ts";
import { isCleanSkill, runSkillDuel, type SkillRunCheck } from "./skill_duel.ts";
import { skillHash } from "../../../aux-sdk/src/fingerprint.ts";
import type { SkillHoldLiftedPayload, SkillRunPayload, SkillRunVia } from "../../../aux-sdk/src/types.ts";
import type { VocabStore } from "./vocab.ts";
import {
  LearnError,
  type AddressVocabEntry,
  type AppAddressVocab,
  type DirectWay,
  type LearnedApp,
  type LearnGoal,
  type LearnedSkillData,
  type LearnedSkillInfo,
  type LearnStep,
  type LearnPanePort,
  type LearnStorePort,
  type ObjectiveGoal,
  type ReplayAs,
  type ReplayResult,
  type SkillTest,
} from "./types.ts";

export interface LearnSession {
  id: string;
  pane_id: string;
  name: string;
  app: LearnedApp;
  started_at: string;
  state: "recording" | "saved" | "discarded";
  steps: number;
  secrets: number;
}

/** How a run reaches the app's own tools, and asks the owner before a change. */
export interface LearnToolsPort {
  /** The client for the app's own site as seen from this pane (no sign-in sent), or undefined when none can be made. */
  client(origin: string, paneId: string): ToolClient | undefined;
  /** Asks the owner before a change step (true = approved). Without it a change is never called. */
  approve?(ask: ToolApproval & { skill: string; title: string; app: string }): Promise<boolean>;
  /** The version the app's MCP server said of itself (serverInfo.version), when one answered here; never guessed. */
  appVersion?(origin: string): string | undefined;
}

/**
 * Who ran a skill, for its run record. `via` defaults to owner / agent from the replay's `as`. `defer` (the mission runner):
 * the record waits for the step's proof (markTest with a run), so one mission run writes one record with the step's judgement.
 */
export interface RunMeta {
  via?: SkillRunVia;
  agent_id?: string;
  turn_id?: string;
  model?: string;
  mission_id?: string;
  task_id?: string;
  defer?: boolean;
}

export interface LearnServiceDeps {
  panes: LearnPanePort;
  store: LearnStorePort;
  now?: () => Date;
  newId?: () => string;
  /** Pause between replay steps (ms). */
  settleMs?: number;
  sleep?: (ms: number) => Promise<void>;
  /** How long after a test run's limit its pane turn is given up when an act never answers (ms, default 20 s). */
  turnGraceMs?: number;
  /** Ledger note for a saved, renamed, deleted or replayed skill (best effort). */
  audit?: (what: string, detail: Record<string, unknown>) => void;
  /** per-app address vocabulary store (keys and value meanings). */
  vocab?: VocabStore;
  /**
   * This machine's skill sharing (plan/skills_sync.ts SkillShare), told when a copy is merged away so the copy is removed on every
   * machine and never comes back from one (null or absent: the node shares nothing). Looked up at each merge.
   */
  share?: () => MergeShare | null | undefined;
  /**
   * Writes a backup of these learned skills (whole folders) before "delete all" archives them; returns where. Without it delete all
   * refuses: nothing is deleted without a backup first.
   */
  backup?: (ids: string[]) => Promise<string>;
  /**
   * Told after "delete all" with the apps whose skills were really deleted (not the ones that stayed), so the node forgets what it
   * remembers as covered by them (the exploring skill's journal, the last coverage report). Best effort: a failure here never undoes a delete.
   */
  afterDeleteAll?: (apps: LearnedApp[]) => Promise<void> | void;
  /** A skill was saved or its steps replaced: the node test-runs it right away (mission/src/learn/trials.ts). */
  onSaved?: (id: string) => void;
  /** Gets one `skill_run` record per run of a skill (best effort, never awaited; a throw is dropped). */
  run?: (p: SkillRunPayload) => unknown;
  /** This machine's name and Kheira's version for the run record (only when known). */
  machine?: () => string | undefined;
  kheiraVersion?: string;
  /**
   * The one indexed read of a skill's hold (health_guard.ts holdReader over node.db skill_health). Absent = nothing is
   * ever held. A lifted hold (7 days, skill or app changed) is written as one `skill_hold_lifted` through `audit`.
   */
  health?: HoldRead;
  /**
   * Reads the run records of one skill (for deciding whether a working skill is clean before replacing it).
   * Combined with the runs recorded through this service instance.
   */
  runs?: (skill: string) => readonly SkillRunCheck[] | Promise<readonly SkillRunCheck[]>;
}

/** Outcome of re-learning one skill from scratch on a pane (K20). */
export interface RelearnResult {
  skill: LearnedSkillInfo;
  status: "working" | "still_not_working";
  replaced: boolean;
  kept?: boolean;
  reason?: string;
  test?: SkillTest;
}

/** What the learn service needs of skill sharing when it merges a copy away. */
export interface MergeShare {
  /** Records each folder's identity and versions (read before the copy is archived). */
  list(): Promise<unknown>;
  /** The owner deleted this skill: on "all" machines or "here" only. */
  forget(skill: string, scope: "all" | "here"): Promise<void>;
  /** The copy `skill` was merged into `into`: removed on every machine, and no version of it is installed here again. */
  merged(skill: string, into: string): Promise<void>;
}

/** One near-copy merged into the skill that stays. */
export interface MergedCopy {
  kept: string;
  dropped: string;
  alias: string;
}

interface Live {
  info: LearnSession;
  rec: Recorder;
  /** How many recorded steps earlier skills (cut) already took, and the page the next one starts on. */
  cutAt: number;
  cutUrl: string | undefined;
  /** No name was given, so the app's name follows the page's title as it is when a skill is saved (a late title renames it) */
  autoName: boolean;
}

export function originOf(u: string): string {
  try {
    return new URL(u).origin;
  } catch {
    return u;
  }
}

import { normSpace } from "../util/text.ts";

const norm = normSpace;

/** The pane was held by something else (the controller's refusal, in its words or the code's): not a fault of the skill. */
const PANE_BUSY = /another pane\.act is running|controller_busy/i;
/** How many times a test run is started again when the pane was busy, and how long it waits between (ms). */
const BUSY_TRIES = 4;
const BUSY_WAIT_MS = 1500;
/** The reason of a test run that never got the pane: the skill stays untested and is tried again later. */
export const PANE_BUSY_REASON = "the pane was busy with something else, so I could not test it yet";
/** The reason of a test run whose pane never answered an act: the run was given up (the skill is not blamed; it is tried again when the open apps change). */
export const PANE_NO_ANSWER = "the pane did not answer";
/** A pane's turn ends this long after the run's time limit even when an act never answers (ms), and the cap of a run with no limit. */
export const TURN_GRACE_MS = 20_000;
const TURN_NO_LIMIT_MS = 60_000;
/** A test that ended with one of these reasons ran nothing of the skill: it writes no run record. */
const NOT_RUN: ReadonlySet<string> = new Set([PANE_BUSY_REASON, PANE_NO_ANSWER, "the time was up before the test could start"]);

/** A skill run that handed over to the agent, on one pane: what the agent does next is recorded as the candidate new steps. */
interface RepairTurn {
  skill: string;
  title: string;
  /** the step the run could not match (the steps before it ran) */
  failedAt: number;
  rec: Recorder;
  since: number;
  acts: number;
}

export class LearnService {
  private readonly live = new Map<string, Live>();
  private readonly repairs = new Map<string, RepairTurn>();
  private readonly deps: LearnServiceDeps;
  private seq = 0;
  private tools: LearnToolsPort | undefined;
  /** The SKILL.md text of each skill as last read (skill_hash of its run record). */
  private readonly texts = new Map<string, string>();
  /** A mission replay whose record waits for the step's proof, per pane (the next replay on the pane replaces it). */
  private readonly deferred = new Map<string, { skill: string; res: RunRes; ctx: RunCtx; held?: true }>();
  /** Holds already written as lifted (skill + held_since), so a lift is written once, not on every run. */
  private readonly lifted = new Set<string>();
  /** Run records observed by this service instance (fallback when deps.runs is absent). */
  private readonly runHistory = new Map<string, SkillRunPayload[]>();
  /** Sessions currently running a K1 duel (events from hookActor during the duel are ignored). */
  private readonly dueling = new Set<string>();

  constructor(deps: LearnServiceDeps) {
    this.deps = deps;
  }

  private noteHistory(p: SkillRunPayload | undefined): void {
    if (!p) return;
    const list = this.runHistory.get(p.skill) ?? [];
    list.push(p);
    if (list.length > 50) list.splice(0, list.length - 50);
    this.runHistory.set(p.skill, list);
  }

  /** The node gives the service its way to reach an app's own tools once the panes and the approvals exist. */
  setTools(t: LearnToolsPort | undefined): void {
    this.tools = t;
  }

  /** The tools option of one run: the client for this pane's app, and the owner's approval for a change step (the test run never gets one). */
  private toolsFor(origin: string, paneId: string, skill: { id: string; title: string; app: string }, asker: boolean): { client: ToolClient; approve?: (ask: ToolApproval) => Promise<boolean> } | undefined {
    const client = this.tools?.client(origin, paneId);
    if (!client) return undefined;
    const approve = asker ? this.tools?.approve : undefined;
    return { client, ...(approve ? { approve: (ask: ToolApproval) => approve.call(this.tools, { ...ask, skill: skill.id, title: skill.title, app: skill.app }) } : {}) };
  }

  private now(): Date {
    return this.deps.now?.() ?? new Date();
  }

  async start(p: { name: unknown; pane_id: unknown; app_name?: unknown }): Promise<LearnSession> {
    const name = cleanName(p.name);
    const paneId = typeof p.pane_id === "string" ? p.pane_id : "";
    if (!paneId) throw new LearnError("E_BAD_REQUEST", "pane_id is required: open the app on the canvas first");
    const app = this.deps.panes.app(paneId);
    if (!app) throw new LearnError("E_NOT_FOUND", "that pane is not open here");
    for (const l of this.live.values()) {
      if (l.info.state === "recording" && l.info.pane_id === paneId) throw new LearnError("E_CONFLICT", `already watching you in this app (${l.info.name}); stop that one first`);
    }
    const given = typeof p.app_name === "string" ? p.app_name.replace(/\s+/g, " ").trim().slice(0, 60) : "";
    // A "name" that is only an address is not a name: the page's own title (or the site's name) is used instead
    const custom = looksLikeAddress(given) ? "" : given;
    const learned: LearnedApp = { name: custom || app.name || originOf(app.origin), origin: originOf(app.origin) };
    const id = this.deps.newId?.() ?? `lr-${this.now().getTime().toString(36)}-${(++this.seq).toString(36)}`;
    const rec = new Recorder(this.deps.panes, paneId);
    try {
      await rec.begin();
    } catch (e) {
      throw new LearnError("E_NOT_FOUND", `cannot look at the app: ${(e as Error).message}`);
    }
    const info: LearnSession = { id, pane_id: paneId, name, app: learned, started_at: this.now().toISOString(), state: "recording", steps: 0, secrets: 0 };
    this.live.set(id, { info, rec, cutAt: 0, cutUrl: undefined, autoName: custom === "" });
    return { ...info };
  }

  /** The steps of the Watch-me recording running on a pane, with the time each was recorded (links captured calls by it). */
  stepTimeline(paneId: string): Array<{ index: number; kind: string; at: number; text?: string; words: string }> {
    for (const l of this.live.values()) {
      if (l.info.state !== "recording" || l.info.pane_id !== paneId) continue;
      // The typed text (never a secret one) finds an op's arguments; the words are saved with the learned ops
      return l.rec.steps.map((s, index) => ({
        index,
        kind: s.kind,
        at: l.rec.times[index] ?? 0,
        words: stepWords(s),
        ...(s.kind === "type" && !s.secret && typeof s.text === "string" ? { text: s.text } : {}),
      }));
    }
    return [];
  }

  private session(id: string): Live {
    const l = this.live.get(id);
    if (!l) throw new LearnError("E_NOT_FOUND", "no such recording");
    return l;
  }

  /** Is a Watch/Learn recording running on this pane (the owner's, or an agent's)? The check-up leaves such a pane alone. */
  recordingOn(paneId: string): boolean {
    for (const l of this.live.values()) if (l.info.pane_id === paneId && l.info.state === "recording") return true;
    return false;
  }

  status(id: string): LearnSession {
    const l = this.session(id);
    const st = l.rec.state();
    return { ...l.info, steps: st.steps, secrets: st.secrets };
  }

  /** The owner's input events for a recording; resolves once they were looked at (the canvas then delivers them). */
  async events(id: string, events: unknown, at?: number): Promise<LearnSession> {
    const l = this.session(id);
    if (l.info.state !== "recording") throw new LearnError("E_CONFLICT", `this recording is ${l.info.state}`);
    if (!Array.isArray(events)) throw new LearnError("E_BAD_REQUEST", "events must be a list");
    if (this.dueling.has(id)) return this.status(id);
    await l.rec.feed(events.filter(validEvent) as RecInputEvent[], at);
    return this.status(id);
  }

  private buildRecordedSkill(o: {
    rec: Recorder;
    cutAt: number;
    startUrl: string;
    app: LearnedApp;
    stepsIn: LearnStep[];
    nameRaw: unknown;
    objective?: ObjectiveGoal;
  }): LearnedSkillData {
    // A skill never starts with a click that only opened a popover or menu its next step did not use
    const { steps, lead } = dropIdleOpeners(o.stepsIn);
    const name = cleanName(o.nameRaw);
    const derived = deriveGoal(name, steps);
    // An exploring objective keeps its plain words and (unless the goal is a switch end state) its done-check
    const goal: LearnGoal = o.objective ? { ...derived, objective: o.objective.objective, ...(o.objective.check && !derived.end ? { check: o.objective.check } : {}) } : derived;
    // The direct way (1 to 3 address parameters) of the control step(s) in this skill, when the recording saw them work
    const gi = goalStepIndex(steps);
    const cutDirects: DirectWay[] = [];
    for (let idx = 0; idx < steps.length; idx++) {
      const d = o.rec.direct.get(o.cutAt + lead + idx);
      if (d) cutDirects.push(d);
    }
    const direct =
      (goal.end || (goal.check && goal.check.kind !== "data")) && cutDirects.length > 0
        ? mergeDirectWays(cutDirects) ?? (gi >= 0 ? o.rec.direct.get(o.cutAt + lead + gi) : undefined)
        : undefined;
    if (this.deps.vocab) {
      const entries: AddressVocabEntry[] = [];
      for (let idx = 0; idx < steps.length; idx++) {
        const es = o.rec.vocab.get(o.cutAt + lead + idx);
        if (es) entries.push(...es);
      }
      if (entries.length > 0) this.deps.vocab.merge(o.app.origin, o.app.name, entries);
    }
    // Extract inputs (blanks) from typed values and address values; update the skill title with [blank]
    return withObjectiveInputs(
      applySkillBlanks({
        v: 1,
        app: o.app,
        name,
        start_url: o.objective?.start ?? o.startUrl,
        steps,
        goal,
        ...(direct ? { direct } : {}),
        ...(o.objective?.tool ? { tool: o.objective.tool } : {}),
      }),
      o.objective?.inputs,
    );
  }

  /** Saves one skill from the steps recorded and not yet taken, keeps the recording running for the next. */
  private async saveSteps(l: Live, stepsIn: LearnStep[], nameRaw: unknown, objective?: ObjectiveGoal): Promise<{ skill: LearnedSkillInfo; data: LearnedSkillData; updated?: boolean; kept?: boolean; summary?: string }> {
    // A title that arrived after the watch began names the app now, so the skill is filed under it
    if (l.autoName) {
      const now = this.deps.panes.app(l.info.pane_id);
      if (now && now.name && originOf(now.origin) === l.info.app.origin) l.info.app = { ...l.info.app, name: now.name };
    }
    const data = this.buildRecordedSkill({
      rec: l.rec,
      cutAt: l.cutAt,
      startUrl: l.cutUrl ?? l.rec.startUrl,
      app: l.info.app,
      stepsIn,
      nameRaw,
      ...(objective ? { objective } : {}),
    });
    const steps = data.steps;
    const goal = data.goal!;
    const name = data.name;
    const everything = await this.all();
    // The same objective in the same app is updated, never saved twice
    if (objective) {
      const mine = { objective: objective.objective, ...(goal.check ? { check: goal.check } : {}) };
      // A name merged into a skill (its alias) is that skill's objective too: exploring finding it again updates the merged skill
      const dup = everything.find((s) => s.info.app.origin === data.app.origin && (sameObjective(mine, { objective: s.data.goal?.objective ?? s.data.name, ...(s.data.goal?.check ? { check: s.data.goal.check } : {}) }) || (s.data.aliases ?? []).some((a) => sameObjective(mine, { objective: a }))));
      if (dup) return this.updateObjective(dup, data, l.rec.startUrl, l.info.pane_id, l.info.id);
    }
    // A near-copy of a skill of this app (the same objective in other words) is never a second skill: a WORKING one stays as it is
    // (the new name becomes another name of it), any other is updated with these steps (kept older steps, test cleared: tested again)
    const candidate = { info: { id: "", title: titleOf(data.app, data.name), name: data.name, app: data.app, steps: steps.length }, data };
    const near = everything.find((s) => nearCopy(candidate, s));
    if (near && near.data.test?.status === "working") return this.keepWorking(near, data.name);
    if (near && this.deps.store.writeFile) return this.updateObjective(near, data, l.rec.startUrl, l.info.pane_id, l.info.id);
    let sid = skillId(data.app, data.name);
    let taken = everything.find((s) => s.info.id === sid || (norm(s.info.name) === norm(data.name) && s.info.app.origin === data.app.origin));
    if (taken && objective) {
      // another objective has this name: this one gets the next free number ("Use Orders 2")
      for (let n = 2; taken && n < 50; n++) {
        data.name = `${name} ${n}`;
        sid = skillId(data.app, data.name);
        taken = everything.find((s) => s.info.id === sid || (norm(s.info.name) === norm(data.name) && s.info.app.origin === data.app.origin));
      }
    }
    if (taken) throw new LearnError("E_CONFLICT", `"${taken.info.title}" already exists: pick another name, or delete it first`);
    await this.deps.store.create(sid, buildSkillText(data));
    this.deps.audit?.("learn_saved", { skill: sid, app: data.app.origin, steps: steps.length });
    this.deps.onSaved?.(sid);
    return {
      skill: {
        id: sid,
        title: titleOf(data.app, data.name),
        name: data.name,
        app: data.app,
        steps: steps.length,
        ...(data.inputs?.length ? { inputs: data.inputs } : {}),
      },
      data,
    };
  }

  /** A new recording is a near-copy of this working skill: it stays as it is and answers to the new name too. */
  private async keepWorking(near: { info: LearnedSkillInfo; data: LearnedSkillData }, name: string): Promise<{ skill: LearnedSkillInfo; data: LearnedSkillData; updated: boolean }> {
    const names = [near.data.name, ...(near.data.aliases ?? [])].map(norm);
    if (!names.includes(norm(name))) {
      const aliases = [...(near.data.aliases ?? []), name];
      for (const p of aliasPatches(near.data, aliases)) await this.deps.store.patch(near.info.id, p.from, p.to);
      this.deps.audit?.("learn_kept_working", { skill: near.info.id, alias: name });
      return { skill: { ...near.info, aliases }, data: { ...near.data, aliases }, updated: true };
    }
    this.deps.audit?.("learn_kept_working", { skill: near.info.id });
    return { ...near, updated: true };
  }

  /**
   * Save the steps recorded since the last save as a skill with this name and keep recording (an exploring agent saves one
   * skill per useful path it finds). The next skill starts on the page the app is on now.
   */
  async cut(id: string, name: unknown, objective?: ObjectiveGoal): Promise<{ session: LearnSession; skill: LearnedSkillInfo; updated?: boolean; kept?: boolean; summary?: string }> {
    const l = this.session(id);
    if (l.info.state !== "recording") throw new LearnError("E_CONFLICT", `this recording is already ${l.info.state}`);
    const all = await l.rec.finish();
    // A skill whose first way is the app's own tool needs no recorded step
    const fresh = objective?.tool ? [] : all.slice(l.cutAt);
    if (fresh.length === 0 && !objective?.tool) throw new LearnError("E_BAD_REQUEST", "nothing new was recorded since the last saved skill: do the path in the app, then save it");
    const { skill, updated, kept, summary } = await this.saveSteps(l, fresh, name, objective);
    await this.moveCut(l, objective?.tool ? l.cutAt : all.length);
    return { session: this.status(id), skill, ...(updated ? { updated: true } : {}), ...(kept ? { kept: true } : {}), ...(summary ? { summary } : {}) };
  }

  private async moveCut(l: Live, at: number): Promise<void> {
    l.cutAt = at;
    try {
      l.cutUrl = (await this.deps.panes.view(l.info.pane_id)).url;
    } catch {
      l.cutUrl = undefined;
    }
  }

  /** Forgets the steps recorded since the last saved skill (a press that led nowhere must not become the start of the next skill). */
  async drop(id: string): Promise<void> {
    const l = this.session(id);
    if (l.info.state !== "recording") throw new LearnError("E_CONFLICT", `this recording is already ${l.info.state}`);
    await this.moveCut(l, (await l.rec.finish()).length);
  }

  /**
   * The exploring pass found an objective this app already has a skill for. If the existing skill is clean and working (no failed
   * run on its current steps_version), both old and candidate are dueled twice on the same pane and the better one stays; otherwise
   * it is replaced as today (old steps kept in references/steps-v<n>.json, version + 1, test cleared).
   */
  private async updateObjective(
    dup: { info: LearnedSkillInfo; data: LearnedSkillData },
    fresh: LearnedSkillData,
    startUrl: string,
    paneId?: string,
    sessionId?: string,
    verifiedTest?: SkillTest,
  ): Promise<{ skill: LearnedSkillInfo; data: LearnedSkillData; updated: boolean; kept?: boolean; summary?: string }> {
    const write = this.deps.store.writeFile;
    if (!write) throw new LearnError("E_CONFLICT", `"${dup.info.title}" already has this objective, and the old steps cannot be kept, so I left it as it is`);
    const was = dup.data;
    const version = was.steps_version ?? 1;
    const { direct: _d, test: _t, inputs: _i, tool: _tw, ...rest } = was;
    const goal: LearnGoal = { ...fresh.goal!, text: was.goal?.text ?? was.name, objective: was.goal?.objective ?? fresh.goal?.objective ?? was.name };
    const nextBase = withObjectiveInputs(applySkillBlanks({ ...rest, ...(fresh.tool ? { tool: fresh.tool } : {}), ...(fresh.direct ? { direct: fresh.direct } : {}), start_url: fresh.start_url || startUrl, steps: fresh.steps, goal, steps_version: version + 1, repaired: { at: this.now().toISOString(), why: "exploring found the same objective again" } }), fresh.inputs?.filter((i) => i.source === "item"));

    let duelTest: SkillTest | undefined;
    const dbRuns = this.deps.runs ? await this.deps.runs(dup.info.id) : [];
    const memRuns = this.runHistory.get(dup.info.id) ?? [];
    const runs = [...dbRuns, ...memRuns];
    if (isCleanSkill(was, runs, this.texts.get(dup.info.id))) {
      const app = paneId ? this.deps.panes.app(paneId) : null;
      const appOpen = !!app && dup.info.app.origin === originOf(app.origin);
      if (sessionId) this.dueling.add(sessionId);
      try {
        const duel = await runSkillDuel({
          title: dup.info.title,
          oldData: was,
          newData: nextBase,
          appOpen,
          verify: (data, inputs) => this.verify(dup.info.id, paneId!, { data, ...(inputs ? { inputs } : {}) }),
          now: () => this.now().getTime(),
        });
        if (duel.winner === "old") {
          this.deps.audit?.("learn_kept", { skill: dup.info.id, old: duel.old, new: duel.new, reason: duel.reason });
          return { skill: dup.info, data: dup.data, updated: false, kept: true, summary: duel.summary };
        }
        duelTest = { status: "working", at: this.now().toISOString(), reason: duel.reason };
      } finally {
        if (sessionId) this.dueling.delete(sessionId);
      }
    }

    const testToSave = duelTest ?? verifiedTest;
    const next: LearnedSkillData = testToSave ? { ...nextBase, test: testToSave } : nextBase;
    await write.call(this.deps.store, dup.info.id, keptStepsPath(version), keptStepsText(was));
    const stored = (await this.deps.store.list()).find((x) => x.id === dup.info.id);
    if (!stored) throw new LearnError("E_NOT_FOUND", "the skill is gone");
    const newText = repairedText(stored.text, was, next);
    await this.deps.store.patch(dup.info.id, stored.text, newText);
    this.texts.set(dup.info.id, newText);
    if (verifiedTest && !duelTest) {
      try {
        this.noteHistory(recordRun({ test: verifiedTest }, this.runCtx({ info: dup.info, data: next }, "test", undefined, this.now().getTime())));
      } catch {
        // a run record never breaks an update
      }
    }
    this.deps.audit?.("learn_updated", { skill: dup.info.id, version: version + 1, steps: next.steps.length });
    this.deps.onSaved?.(dup.info.id);
    return {
      skill: {
        ...dup.info,
        steps: next.steps.length,
        ...(testToSave ? { test: testToSave, test_words: testWords(testToSave) } : {}),
        ...(next.inputs?.length ? { inputs: next.inputs } : {}),
      },
      data: next,
      updated: true,
    };
  }

  /**
   * K20: Re-learn a saved skill from scratch on `paneId`, resetting to its saved start URL before relearning and before verifying.
   * K1's overwrite rule stays: a working skill is never replaced by a worse result; a not-working skill is replaced only when
   * the new result passes its own check (`verify`), otherwise the old skill stays unchanged.
   */
  async relearn(id: string, paneId: string, o: { limitMs?: number; signal?: AbortSignal } = {}): Promise<RelearnResult> {
    const cur = await this.get(id);
    if (!paneId) throw new LearnError("E_BAD_REQUEST", "pane_id is required");
    const app = this.deps.panes.app(paneId);
    if (!app) throw new LearnError("E_NOT_FOUND", "that pane is not open here");
    if (cur.info.app.origin !== originOf(app.origin)) {
      throw new LearnError("E_BAD_REQUEST", `"${cur.info.title}" belongs to ${cur.info.app.origin}; this pane shows ${originOf(app.origin)}`);
    }
    if (this.recordingOn(paneId)) throw new LearnError("E_CONFLICT", "already watching or learning in this pane");
    if (!this.deps.store.writeFile) throw new LearnError("E_CONFLICT", `"${cur.info.title}" cannot keep its old steps, so I left it as it is`);

    const wasWorking = cur.data.test?.status === "working";
    const unsafe = unsafeReason(cur.data);
    if (unsafe) {
      return { skill: cur.info, status: wasWorking ? "working" : "still_not_working", replaced: false, ...(wasWorking ? { kept: true } : {}), reason: `may change data (${unsafe})` };
    }

    const startUrl = cur.data.start_url || cur.info.app.origin;
    const loadDeps = {
      now: () => this.now(),
      ...(this.deps.settleMs !== undefined ? { settleMs: this.deps.settleMs } : {}),
      ...(this.deps.sleep ? { sleep: this.deps.sleep } : {}),
    };
    try {
      await loadStartPage(this.deps.panes, paneId, startUrl, loadDeps, {
        skill: cur.info.id,
        title: cur.info.title,
        step: -1,
        steps: cur.data.steps.length,
      });
    } catch (e) {
      return {
        skill: cur.info,
        status: wasWorking ? "working" : "still_not_working",
        replaced: false,
        ...(wasWorking ? { kept: true } : {}),
        reason: (e as Error).message,
      };
    }

    const candidate = await learnCandidateFromScratch(
      cur,
      paneId,
      startUrl,
      {
        panes: this.deps.panes,
        now: () => this.now(),
        ...(this.deps.settleMs !== undefined ? { settleMs: this.deps.settleMs } : {}),
        ...(this.deps.sleep ? { sleep: this.deps.sleep } : {}),
        buildCandidate: (input) => this.buildRecordedSkill({ ...input, app: cur.info.app }),
      },
      o,
    );

    if (!candidate && cur.data.tool && !o.signal?.aborted) {
      const t = await this.verify(cur.info.id, paneId, { data: { ...cur.data, start_url: startUrl }, ...(o.signal ? { signal: o.signal } : {}) });
      if (t.status === "working") {
        await this.markTest(cur.info.id, t, { via: "test" });
        const latest = await this.get(cur.info.id);
        return { skill: latest.info, status: "working", replaced: false, test: t };
      }
      return { skill: cur.info, status: wasWorking ? "working" : "still_not_working", replaced: false, ...(wasWorking ? { kept: true } : {}), reason: t.reason ?? "the skill did not pass its check", test: t };
    }

    if (!candidate) {
      return {
        skill: cur.info,
        status: wasWorking ? "working" : "still_not_working",
        replaced: false,
        ...(wasWorking ? { kept: true } : {}),
        reason: "could not find a working way for this skill on the page",
      };
    }

    if (wasWorking) {
      const dbRuns = this.deps.runs ? await this.deps.runs(cur.info.id) : [];
      const memRuns = this.runHistory.get(cur.info.id) ?? [];
      if (!isCleanSkill(cur.data, [...dbRuns, ...memRuns], this.texts.get(cur.info.id))) {
        if (candidate.steps.some((x) => x.kind === "navigate")) {
          await loadStartPage(this.deps.panes, paneId, startUrl, loadDeps).catch(() => undefined);
        }
        const check = await this.verify(cur.info.id, paneId, { data: candidate, ...(o.signal ? { signal: o.signal } : {}) });
        if (check.status !== "working") {
          return { skill: cur.info, status: "working", replaced: false, kept: true, reason: check.reason ?? "new path did not pass its check", test: check };
        }
      }
      const res = await this.updateObjective(cur, candidate, startUrl, paneId);
      if (res.kept) {
        return { skill: cur.info, status: "working", replaced: false, kept: true, ...(res.summary ? { reason: res.summary } : {}) };
      }
      const finalTest = res.skill.test ?? (await this.verify(cur.info.id, paneId, { ...(o.signal ? { signal: o.signal } : {}) }));
      return { skill: (await this.get(cur.info.id)).info, status: "working", replaced: true, test: finalTest };
    }

    if (candidate.steps.some((x) => x.kind === "navigate")) {
      await loadStartPage(this.deps.panes, paneId, startUrl, loadDeps).catch(() => undefined);
    }
    const testRes = await this.verify(cur.info.id, paneId, { data: candidate, ...(o.signal ? { signal: o.signal } : {}) });
    if (testRes.status !== "working") {
      return {
        skill: cur.info,
        status: "still_not_working",
        replaced: false,
        reason: testRes.reason || "the new skill did not pass its check",
        test: testRes,
      };
    }

    const updated = await this.updateObjective(cur, candidate, startUrl, paneId, undefined, testRes);
    return { skill: updated.skill, status: "working", replaced: true, test: testRes };
  }

  /** Stop and save as a skill tied to the app's origin (or discard). `name` names the last skill; steps earlier cuts took are not saved twice. */
  async stop(id: string, save = true, name?: unknown): Promise<{ session: LearnSession; skill?: LearnedSkillInfo }> {
    const l = this.session(id);
    if (l.info.state !== "recording") throw new LearnError("E_CONFLICT", `this recording is already ${l.info.state}`);
    const all = await l.rec.finish();
    const steps = all.slice(l.cutAt);
    if (!save) {
      l.info.state = "discarded";
      this.live.delete(id);
      return { session: { ...l.info, steps: all.length } };
    }
    if (steps.length === 0 && l.cutAt > 0) {
      l.info.state = "saved";
      this.live.delete(id);
      return { session: { ...l.info, steps: all.length } };
    }
    if (steps.length === 0) throw new LearnError("E_BAD_REQUEST", "nothing was recorded: do the task by hand in the app, then stop");
    const { skill } = await this.saveSteps(l, steps, name ?? l.info.name);
    l.info.state = "saved";
    this.live.delete(id);
    return { session: { ...l.info, steps: all.length }, skill };
  }

  private async all(): Promise<Array<{ info: LearnedSkillInfo; data: LearnedSkillData }>> {
    const out: Array<{ info: LearnedSkillInfo; data: LearnedSkillData }> = [];
    for (const s of await this.deps.store.list()) {
      const p = parseSkillText(s);
      if (!p) continue;
      // Persist derived blanks once on load so SKILL.md on disk matches loaded data for rename/verify/repair patches
      const patches = legacyBlankPatches(s);
      if (patches.length > 0) {
        try {
          for (const pt of patches) await this.deps.store.patch(s.id, pt.from, pt.to);
        } catch {
          // best-effort for read-only or mock stores
        }
      }
      this.texts.set(p.info.id, s.text);
      out.push(p);
    }
    return out.sort((a, b) => a.info.title.localeCompare(b.info.title));
  }

  async list(): Promise<LearnedSkillInfo[]> {
    return (await this.all()).map((s) => s.info);
  }

  /** Every learned skill with its data (the check-up reads what each skill holds). */
  async listWithData(): Promise<Array<{ info: LearnedSkillInfo; data: LearnedSkillData }>> {
    return this.all();
  }

  /** Skill list formatted for the planner's app card (`AppAbilities.skills`), including each skill's inputs. */
  async abilities(appOrigin?: string): Promise<Array<{ name: string; inputs: string[]; goal: string }>> {
    // Only skills whose last test run here worked are offered
    return plannerSkillCard((await this.all()).filter((s) => s.data.test?.status === "working"), appOrigin);
  }

  /** The skill list for the planner with each skill's test status (working / not_working / untested): the planner is told only working ones. */
  async skillCard(appOrigin?: string): Promise<Array<{ name: string; inputs: string[]; goal: string; status: "working" | "not_working" | "untested"; way: "command" | "address" | "clicks"; examples?: Record<string, string> }>> {
    const all = (await this.all()).filter((s) => !appOrigin || s.info.app.origin === appOrigin);
    const card = plannerSkillCard(all);
    // How each skill works and an example per input, so the planner can choose the exact skill for a step
    return card.map((c, i) => {
      const s = all[i]!;
      const way = (s.data.tool?.steps.length ?? 0) > 0 ? ("command" as const) : s.data.direct ? ("address" as const) : ("clicks" as const);
      const ex = Object.fromEntries((s.info.inputs ?? s.data.inputs ?? []).filter((x) => x.example).map((x) => [x.name, x.example.slice(0, 60)]));
      return { ...c, status: s.data.test?.status ?? "untested", way, ...(Object.keys(ex).length ? { examples: ex } : {}) };
    });
  }

  /** The address vocabulary stored for one app (or every app). */
  addressVocab(appOrigin?: string): AppAddressVocab[] {
    if (!this.deps.vocab) return [];
    if (appOrigin) {
      const v = this.deps.vocab.load(originOf(appOrigin));
      return v ? [v] : [];
    }
    return this.deps.vocab.all();
  }

  /**
   * The page structure of the pane now, one line per named element (`switch "Live Flights: ON" [on]`), never pixels. A mission step's
   * done-when is checked against these lines. Password-like fields are left out.
   */
  async look(paneId: string, keep: readonly string[] = []): Promise<string[]> {
    const v = await this.deps.panes.view(paneId, { refs: true });
    const lines: string[] = [];
    if (v.title) lines.push(`page "${v.title.slice(0, 80)}"`);
    // The page address counts as page text for a step's done-when (the map position lives in it: lat=..&lon=..).
    if (v.url) lines.push(`address "${v.url.slice(0, 300)}"`);
    // A map's position readout is page text, not a named element ("NORMAL METRO SECTOR 1.35N 104.00E", "01°21'51\"N 103°59'29\"E"):
    // without it the step check never saw that a search had moved the map to the place
    const readouts = readoutLines(v.text);
    for (const t of readouts) lines.push(`text "${t}"`);
    const names = new Set<string>();
    for (const r of v.refs) {
      if (r.sensitive || !r.name) continue;
      names.add(r.name.replace(/\s+/g, " ").trim().toLowerCase());
      const on = r.checked === true || r.pressed === true ? " [on]" : r.checked === false || r.pressed === false ? " [off]" : "";
      lines.push(`${r.role} "${r.name.replace(/\s+/g, " ").slice(0, 80)}"${on}`);
      if (lines.length >= 120) break;
    }
    // The page's short plain-text lines (a details card, a panel: "## SIA934", "Singapore Airlines · Airliner"), not only its controls:
    // Changi run step 4 was refused three times while the app's own card named the aircraft the agent had selected
    lines.push(...panelLines(v.text, names, new Set(readouts), keep));
    return lines;
  }

  async get(id: string): Promise<{ info: LearnedSkillInfo; data: LearnedSkillData }> {
    const s = (await this.all()).find((x) => x.info.id === id);
    if (!s) throw new LearnError("E_NOT_FOUND", `no learned skill ${id}`);
    return s;
  }

  async rename(id: string, nextRaw: unknown): Promise<LearnedSkillInfo> {
    const s = await this.get(id);
    const next = cleanName(nextRaw);
    if (next === s.data.name) return s.info;
    const clash = (await this.all()).find((x) => x.info.id !== id && x.info.app.origin === s.data.app.origin && norm(x.info.name) === norm(next));
    if (clash) throw new LearnError("E_CONFLICT", `"${clash.info.title}" already exists`);
    for (const p of renamePatches(s.data, next)) await this.deps.store.patch(id, p.from, p.to);
    this.deps.audit?.("learn_renamed", { skill: id, from: s.data.name, to: next });
    return { ...s.info, name: next, title: titleOf(s.data.app, next) };
  }

  /**
   * Files a skill under another app name (the check-up does this for a skill saved under a bare address). Only the name the owner
   * sees changes: the skill's id, steps and test result stay. Refuses a name that is another bare address.
   */
  async refile(id: string, appNameRaw: unknown): Promise<LearnedSkillInfo> {
    const s = await this.get(id);
    const name = cleanName(appNameRaw).slice(0, 60);
    if (name === s.data.app.name) return s.info;
    for (const p of refilePatches(s.data, name)) await this.deps.store.patch(id, p.from, p.to);
    this.deps.audit?.("learn_refiled", { skill: id, from: s.data.app.name, to: name });
    return { ...s.info, app: { ...s.data.app, name }, title: titleOf({ ...s.data.app, name }, s.data.name) };
  }

  /**
   * Folds a duplicate into the skill that stays: the stayer also answers to the duplicate's name (and the names it had), and the
   * duplicate leaves the active list. It is archived, not deleted: the archive keeps it (the owner can bring it back).
   */
  async merge(keepId: string, dropId: string): Promise<{ kept: LearnedSkillInfo; alias: string }> {
    if (keepId === dropId) throw new LearnError("E_BAD_REQUEST", "a skill cannot be merged into itself");
    const keep = await this.get(keepId);
    const drop = await this.get(dropId);
    // Sharing learns the copy's identity while its folder is still there (the same order as Delete: list, archive, then tell)
    const share = this.deps.share?.() ?? null;
    await share?.list().catch(() => undefined);
    // The kept skill keeps what the copy was (its steps, goal and test result) next to its own older steps (local only, not shared)
    const write = this.deps.store.writeFile;
    const history = { merged_at: this.now().toISOString(), skill: dropId, name: drop.data.name, ...(JSON.parse(keptStepsText(drop.data)) as object) };
    if (write) await write.call(this.deps.store, keepId, `references/merged-${dropId.slice(0, 80)}.json`, `${JSON.stringify(history, null, 1)}\n`).catch(() => undefined);
    const have = new Set([norm(keep.data.name), ...(keep.data.aliases ?? []).map(norm)]);
    const names = [drop.data.name, ...(drop.data.aliases ?? [])].filter((n) => !have.has(norm(n)));
    const aliases = [...(keep.data.aliases ?? []), ...names];
    if (names.length > 0) for (const p of aliasPatches(keep.data, aliases)) await this.deps.store.patch(keepId, p.from, p.to);
    await this.deps.store.archive(dropId);
    // The copy is gone on every machine and never comes back from one (skills_sync.ts merged); best effort, like Delete's
    await share?.merged(dropId, keepId).catch(() => undefined);
    this.deps.audit?.("learn_merged", { kept: keepId, dropped: dropId, aliases: names });
    return { kept: { ...keep.info, ...(aliases.length ? { aliases } : {}) }, alias: drop.data.name };
  }

  /**
   * Merges the near-copies of each app (the same objective in other words, near_copy.ts nearCopy) into the one that stays (the working
   * one, then untested, then not working yet; then the one with an end state and more repairs). The copy's name stays as an alias, its
   * steps are kept in the kept skill's folder, the copy goes to the archive, and sharing removes it from every machine. `app` limits it to
   * one app's origin. Never throws for a copy that cannot be merged (it stays as it is).
   */
  async mergeNearCopies(o: { app?: string } = {}): Promise<MergedCopy[]> {
    const all = (await this.all()).filter((s) => !o.app || s.info.app.origin === originOf(o.app));
    const out: MergedCopy[] = [];
    for (const members of nearCopyGroups(all)) {
      const keep = members[0]!;
      for (const drop of members.slice(1)) {
        try {
          const r = await this.merge(keep.info.id, drop.info.id);
          out.push({ kept: keep.info.title, dropped: drop.info.title, alias: r.alias });
        } catch {
          // a copy that could not be folded in stays as it is
        }
      }
    }
    return out;
  }

  /**
   * Every learned skill of this machine is backed up (deps.backup,
   * whole folders) and only then archived (nothing is erased: the archive keeps them too). Sharing is told for each, on `scope` ("all": the
   * realm removes them from every machine and an older copy never comes back). Refuses without a backup, or while a recording runs.
   */
  async deleteAll(scope: "all" | "here" = "all"): Promise<{ deleted: string[]; kept: Array<{ skill: string; reason: string }>; backup: string }> {
    if (!this.deps.backup) throw new LearnError("E_UNAVAILABLE", "no backup can be written on this machine, so no skill was deleted");
    if (this.recording()) throw new LearnError("E_CONFLICT", "an app is being watched or explored right now: stop that first, then delete the skills");
    const every = await this.all();
    const ids = every.map((s) => s.info.id);
    const backup = await this.deps.backup(ids); // throws: nothing is deleted
    const share = this.deps.share?.() ?? null;
    await share?.list().catch(() => undefined); // records each folder's identity before it goes (as Delete does)
    const deleted: string[] = [];
    const kept: Array<{ skill: string; reason: string }> = [];
    for (const id of ids) {
      try {
        await this.deps.store.archive(id);
      } catch (e) {
        kept.push({ skill: id, reason: (e as Error).message.slice(0, 200) });
        continue;
      }
      deleted.push(id);
      await share?.forget(id, scope).catch(() => undefined);
    }
    this.repairs.clear();
    // What the node remembers as covered by these skills goes with them (never for a skill that stayed: it still covers)
    const apps = new Map<string, LearnedApp>();
    for (const s of every) if (deleted.includes(s.info.id) && !kept.some((k) => k.skill === s.info.id)) apps.set(s.info.app.origin, s.info.app);
    if (apps.size > 0) {
      try {
        await this.deps.afterDeleteAll?.([...apps.values()]);
      } catch {
        // the skills are deleted either way; the use-time check in the exploring plan covers what this could not clear
      }
    }
    this.deps.audit?.("learn_deleted_all", { deleted: deleted.length, kept: kept.length, scope, backup });
    return { deleted, kept, backup };
  }

  /** Is any Watch/Learn or exploring recording running on this node (the background tidy waits for it to end)? */
  recording(): boolean {
    for (const l of this.live.values()) if (l.info.state === "recording") return true;
    return false;
  }

  async remove(id: string): Promise<void> {
    await this.get(id);
    await this.deps.store.archive(id);
    this.deps.audit?.("learn_deleted", { skill: id });
  }

  /** Finds a skill by what the owner or an agent says: "show cloud layer", "Orders console: show cloud layer" or its id. */
  async find(query: string, pane_id?: string): Promise<{ info: LearnedSkillInfo; data: LearnedSkillData }> {
    const q = norm(query);
    if (q === "") throw new LearnError("E_BAD_REQUEST", "name the skill to run, for example: show cloud layer");
    const all = await this.all();
    const origin = pane_id ? this.deps.panes.app(pane_id)?.origin : undefined;
    const here = origin ? all.filter((s) => s.info.app.origin === originOf(origin)) : all;
    const pools = origin ? [here, all] : [all];
    for (const pool of pools) {
      const hit = pool.filter(
        (s) =>
          s.info.id === query ||
          norm(s.info.title) === q ||
          norm(s.info.name) === q ||
          norm(unblankName(s.info.name, s.info.inputs)) === q ||
          norm(titleOf(s.info.app, unblankName(s.info.name, s.info.inputs))) === q,
      );
      // A name merged into this skill by the check-up still finds it
      if (hit.length === 0) hit.push(...pool.filter((s) => (s.data.aliases ?? []).some((a) => norm(a) === q)));
      if (hit.length === 1) return hit[0]!;
      if (hit.length > 1) throw new LearnError("E_CONFLICT", `more than one app has "${query}": say "<app>: ${query}" (${hit.map((h) => h.info.title).join("; ")})`);
    }
    const near = all.filter((s) => norm(s.info.title).includes(q) || norm(s.info.name).includes(q));
    if (near.length === 1) return near[0]!;
    throw new LearnError("E_NOT_FOUND", near.length > 1 ? `which one: ${near.map((n) => n.info.title).join("; ")}` : `no learned skill called "${query}"`);
  }

  /** The run record's context of one run of this skill (who, where, which version); recordRun builds the rest. */
  private runCtx(s: { info: LearnedSkillInfo; data: LearnedSkillData }, via: SkillRunVia, meta: RunMeta | undefined, t0: number, inputs?: Record<string, string>): RunCtx {
    let machine: string | undefined;
    try {
      machine = this.deps.machine?.();
    } catch {
      machine = undefined;
    }
    const app = appOf(s.info, s.data, (origin) => {
      try {
        return this.tools?.appVersion?.(origin);
      } catch {
        return undefined;
      }
    });
    return {
      via,
      skill: s.info.id,
      write: this.deps.run,
      text: this.texts.get(s.info.id),
      ...(s.data.steps_version !== undefined ? { steps_version: s.data.steps_version } : {}),
      ...app,
      machine,
      kheira_version: this.deps.kheiraVersion,
      agent_id: meta?.agent_id,
      turn_id: meta?.turn_id,
      model: meta?.model,
      mission_id: meta?.mission_id,
      task_id: meta?.task_id,
      inputs,
      ms: this.now().getTime() - t0,
      at: new Date(t0).toISOString(),
    };
  }

  /** `port` runs the steps instead of the service's own pane port (an agent's run_skill goes through the pane actor that holds the lease). */
  async replay(query: string, paneId: string, as: ReplayAs = "owner", signal?: AbortSignal, port?: LearnPanePort, inputs?: Record<string, string>, opts: { search?: boolean; run?: RunMeta } = {}): Promise<ReplayResult> {
    if (!paneId) throw new LearnError("E_BAD_REQUEST", "pane_id is required");
    // A new run of the agent on this pane ends an earlier hand-over
    if (as === "agent") this.repairs.delete(paneId);
    const app = this.deps.panes.app(paneId);
    if (!app) throw new LearnError("E_NOT_FOUND", "that pane is not open here");
    const s = await this.find(query, paneId);
    if (s.info.app.origin !== originOf(app.origin)) {
      throw new LearnError("E_BAD_REQUEST", `"${s.info.title}" belongs to ${s.info.app.origin}; this pane shows ${originOf(app.origin)}`);
    }
    const via: SkillRunVia = opts.run?.via ?? (as === "owner" ? "owner" : "agent");
    // A skill that failed the same way twice with nothing changed is not run again by an agent, a mission or the fast path.
    // The guard comes before the run's start time, so a lift it writes is older than the run it lets through.
    const verdict = this.guard(s, via, opts.run, inputs);
    const t0 = this.now().getTime();
    if (!verdict.run) return this.heldRun(s, paneId, as, via, opts.run, t0, inputs, verdict);
    // One record per run, written after it and never awaited; a mission run's record waits for the step's proof
    const noteRun = (r: RunRes): void => {
      try {
        const ctx = this.runCtx(s, via, opts.run, t0, inputs);
        if (opts.run?.defer) this.deferred.set(paneId, { skill: s.info.id, res: r, ctx });
        else this.noteHistory(recordRun(r, ctx));
      } catch {
        // a run record never breaks a run
      }
    };
    if (opts.run?.defer) this.deferred.delete(paneId);
    let res: ReplayResult;
    try {
      res = await this.replaySteps(s, paneId, as, signal, port, inputs, opts, app.origin);
    } catch (e) {
      noteRun({ error: String((e as Error)?.message ?? e) });
      throw e;
    }
    noteRun({ replay: res });
    this.deps.audit?.("learn_replayed", { skill: s.info.id, as, status: res.status });
    // The agent finishes what the run could not: its next pane actions are the candidate new steps (only for a skill with an end state to confirm)
    if (as === "agent" && res.status === "needs_agent" && res.failed_step && goalStepIndex(s.data.steps) >= 0) await this.armRepair(paneId, s.info, res.failed_step.index);
    // A skill whose test run did not work (or never ran) says so, so the agent tells the owner and does not trust it blindly
    const t = s.data.test;
    if (t && t.status !== "working" && as === "agent") {
      const note = t.status === "not_working" ? `Note: this skill's test run did not work yet (${t.reason ?? "no reason kept"}): tell the owner you used a skill that is not working yet, and check the result yourself.` : `Note: this skill was never test-run${t.reason ? ` (${t.reason})` : ""}: tell the owner, and check the result yourself.`;
      return { ...res, message: `${res.message} ${note}` };
    }
    // An owner run of a held skill runs, and says so
    if (verdict.note) return { ...res, message: `${verdict.note} ${res.message}` };
    return res;
  }

  /** The hold check of one run (health_guard.ts mayRun on the one indexed read); a lifted hold is written once. */
  private guard(s: { info: LearnedSkillInfo; data: LearnedSkillData }, via: SkillRunVia, meta: RunMeta | undefined, inputs?: Record<string, string>): GuardVerdict {
    if (!this.deps.health) return { run: true };
    let v: GuardVerdict;
    const t0 = this.now().getTime();
    try {
      const ctx = this.runCtx(s, via, meta, t0, inputs);
      v = mayRun(this.deps.health, {
        skill: s.info.id,
        via,
        kind: "learned",
        ...(ctx.text !== undefined ? { skill_hash: skillHash(ctx.text, "learned") } : {}),
        ...(ctx.app_version ? { app_version: ctx.app_version } : {}),
        now: t0,
      });
    } catch {
      return { run: true }; // the guard never stops a run by failing
    }
    if (v.run && v.lifted) {
      const key = `${s.info.id}|${v.fp ?? ""}|${v.since ?? ""}`;
      if (!this.lifted.has(key)) {
        this.lifted.add(key);
        const p: SkillHoldLiftedPayload = { skill: s.info.id, ...(v.fp ? { fp: v.fp } : {}), reason: v.lifted, by: via };
        try {
          this.deps.audit?.("skill_hold_lifted", p as unknown as Record<string, unknown>);
        } catch {
          // best effort, like every record
        }
      }
    }
    return v;
  }

  /** A held run: nothing runs; one `skill_run {result: held}` grouped with the failure it repeats, and the plain line. */
  private async heldRun(s: { info: LearnedSkillInfo; data: LearnedSkillData }, paneId: string, as: ReplayAs, via: SkillRunVia, meta: RunMeta | undefined, t0: number, inputs: Record<string, string> | undefined, v: Extract<GuardVerdict, { run: false }>): Promise<ReplayResult> {
    const res: ReplayResult & { held: true } = { skill: s.info.id, title: s.info.title, status: "failed", steps: [], message: v.message, held: true };
    if (this.deps.run) {
      try {
        const ctx = this.runCtx(s, via, meta, t0, inputs);
        const p = skillRunOf({ error: v.held.error_text ?? "held" }, ctx);
        const held: SkillRunPayload = { ...p, result: "held", error_code: "held", fp: v.held.fp };
        delete held.failed_step;
        if (v.held.failed_step) held.failed_step = v.held.failed_step;
        if (v.held.error_text) held.error_text = v.held.error_text.slice(0, 300);
        const out = this.deps.run(held);
        if (out && typeof (out as Promise<unknown>).then === "function") (out as Promise<unknown>).then(undefined, () => undefined);
        // a held mission run's proof (markTest) writes no second record
        if (meta?.defer) this.deferred.set(paneId, { skill: s.info.id, res: { error: v.message }, ctx, held: true });
      } catch {
        // a run record never breaks a run
      }
    }
    // "your finish repairs the skill": what the agent now does on this pane becomes the new steps when the end state shows
    // (nothing of the skill ran, so the agent's actions are the whole new way; only for a skill with an end state to confirm)
    if (as === "agent" && goalStepIndex(s.data.steps) >= 0) await this.armRepair(paneId, s.info, 0);
    return res;
  }

  /** skill_hash of the skill text as last read (get / list fill it), or undefined. */
  textHash(id: string): string | undefined {
    const t = this.texts.get(id);
    return t === undefined ? undefined : skillHash(t, "learned");
  }

  /**
   * The hold that stands for an agent run of this skill now (the check-up's once-a-day rule), or undefined. Uses the skill
   * text as last read (listWithData / get fill it). Never throws.
   */
  heldFor(id: string): HeldInfo | undefined {
    if (!this.deps.health) return undefined;
    try {
      const text = this.texts.get(id);
      const v = mayRun(this.deps.health, { skill: id, via: "agent", kind: "learned", ...(text !== undefined ? { skill_hash: skillHash(text, "learned") } : {}), now: this.now().getTime() });
      return v.run ? undefined : v.held;
    } catch {
      return undefined;
    }
  }

  /** The replay of one found skill on its pane (replay's body). */
  private replaySteps(s: { info: LearnedSkillInfo; data: LearnedSkillData }, paneId: string, as: ReplayAs, signal: AbortSignal | undefined, port: LearnPanePort | undefined, inputs: Record<string, string> | undefined, opts: { search?: boolean }, appOrigin: string): Promise<ReplayResult> {
    return replaySkill(port ?? this.deps.panes, paneId, { id: s.info.id, title: s.info.title, data: s.data }, {
      as,
      ...(this.deps.settleMs !== undefined ? { settleMs: this.deps.settleMs } : {}),
      ...(this.deps.sleep ? { sleep: this.deps.sleep } : {}),
      ...(signal ? { signal } : {}),
      ...(inputs ? { inputs } : {}),
      ...(opts.search ? { search: true } : {}),
      ...(s.data.tool ? (() => { const t = this.toolsFor(originOf(appOrigin), paneId, { id: s.info.id, title: s.info.title, app: s.info.app.name }, true); return t ? { tools: t } : {}; })() : {}),
    });
  }

  private async armRepair(paneId: string, info: LearnedSkillInfo, failedAt: number): Promise<void> {
    try {
      const rec = new Recorder(this.deps.panes, paneId, () => this.now().getTime(), async () => {});
      await rec.begin();
      this.repairs.set(paneId, { skill: info.id, title: info.title, failedAt, rec, since: this.now().getTime(), acts: 0 });
    } catch {
      // the pane cannot be looked at: no repair
    }
  }

  /** The skill whose hand-over the agent is finishing on this pane, or undefined (none, or the repair window is over). */
  repairing(paneId: string): { skill: string; title: string } | undefined {
    const t = this.repairs.get(paneId);
    if (!t) return undefined;
    if (this.now().getTime() - t.since > REPAIR_WINDOW_MS) {
      this.repairs.delete(paneId);
      return undefined;
    }
    return { skill: t.skill, title: t.title };
  }

  /** The hand-over on this pane is over (the pane closed, or the node stopped). Nothing is changed. */
  stopRepair(paneId: string): void {
    this.repairs.delete(paneId);
  }

  /**
   * The agent did something on a pane (its pane action, as the recorder's input events) after a run handed the goal over to it.
   * The action is recorded; when the page now shows the goal's end state (page structure, never a picture), the steps of this turn
   * become the skill's new steps: version + 1, the old steps kept in the skill's folder, "not working yet" becomes "working". Returns
   * the one plain line for the owner when it did, else undefined. Nothing is changed for a goal that is not confirmed, for actions that
   * could save, send, delete or type a password, or when the old version cannot be kept. Never throws.
   */
  async repairAct(paneId: string, events: RecInputEvent[]): Promise<string | undefined> {
    const t = this.repairs.get(paneId);
    if (!t || !this.repairing(paneId)) return undefined;
    if (++t.acts > REPAIR_MAX_ACTS) {
      this.repairs.delete(paneId);
      return undefined;
    }
    try {
      await t.rec.feed(events);
      if (t.rec.steps.length === 0) return undefined;
      const view = await this.deps.panes.view(paneId, { refs: true });
      const cur = await this.get(t.skill);
      if (!confirmsGoal(cur.data, t.rec.steps, view)) return undefined;
      this.repairs.delete(paneId); // one repair per hand-over
      const agentSteps = await t.rec.finish();
      const unsafe = unsafeReason({ ...cur.data, name: "", goal: undefined, steps: agentSteps });
      if (unsafe) {
        this.deps.audit?.("learn_repair_refused", { skill: t.skill, why: unsafe });
        return undefined;
      }
      return await this.saveRepair(cur, t, agentSteps);
    } catch (e) {
      this.deps.audit?.("learn_repair_failed", { skill: t.skill, error: (e as Error).message.slice(0, 200) });
      return undefined;
    }
  }

  private async saveRepair(cur: { info: LearnedSkillInfo; data: LearnedSkillData }, t: RepairTurn, agentSteps: LearnStep[]): Promise<string | undefined> {
    const write = this.deps.store.writeFile;
    if (!write) return undefined; // the old version cannot be kept: leave the skill as it is
    const was = cur.data;
    const version = was.steps_version ?? 1;
    const at = this.now().toISOString();
    const steps = repairedSteps(was.steps, t.failedAt, agentSteps);
    const goal = deriveGoal(was.name, steps);
    const { direct: _dropped, ...rest } = was;
    const next: LearnedSkillData = {
      ...rest,
      steps,
      goal: goal.end ? goal : (was.goal ?? goal),
      steps_version: version + 1,
      repaired: { at, why: "the page had changed" },
      test: { status: "working", reason: "the agent finished the goal and its end state showed; the steps were updated", at },
    };
    // the old version is kept first: no repair that cannot be undone (the store may touch SKILL.md's version when it writes the file, so the text is read after)
    await write.call(this.deps.store, cur.info.id, keptStepsPath(version), keptStepsText(was));
    const stored = (await this.deps.store.list()).find((x) => x.id === cur.info.id);
    if (!stored) return undefined;
    const text = repairedText(stored.text, was, next);
    await this.deps.store.patch(cur.info.id, stored.text, text);
    this.deps.audit?.("learn_repaired", { skill: cur.info.id, version: version + 1, steps: steps.length });
    return repairedWords(cur.info.title);
  }

  /**
   * Writes an older version's steps as version n+1, in saveRepair's order: the current steps are kept
   * first as references/steps-v<n>.json, then SKILL.md is patched. `expectHash` (the skill_hash the caller tested against):
   * when the skill changed in between, nothing is written (design 6.4, no lost update). Returns the before/after hashes and the
   * new version, or undefined when nothing was written (no way to keep the old steps, the skill changed or is gone).
   */
  async rollbackTo(id: string, cand: LearnedSkillData, o: { fromVersion: number; expectHash?: string }): Promise<{ version: number; before_hash: string; after_hash: string } | undefined> {
    const write = this.deps.store.writeFile;
    if (!write) return undefined;
    const cur = await this.get(id);
    const beforeText = this.texts.get(id);
    if (beforeText === undefined) return undefined;
    const before_hash = skillHash(beforeText, "learned");
    if (o.expectHash && o.expectHash !== before_hash) return undefined;
    const was = cur.data;
    const version = was.steps_version ?? 1;
    const at = this.now().toISOString();
    const { direct: _d, ...rest } = was;
    const next: LearnedSkillData = {
      ...rest,
      steps: cand.steps,
      goal: cand.goal ?? was.goal,
      start_url: cand.start_url ?? was.start_url,
      ...(cand.direct ? { direct: cand.direct } : {}),
      steps_version: version + 1,
      repaired: { at, why: `rolled back to version ${o.fromVersion}, the last one that worked` },
      test: { status: "working", reason: `version ${o.fromVersion} passed a test run, so I rolled back to it`, at },
    };
    await write.call(this.deps.store, id, keptStepsPath(version), keptStepsText(was));
    const stored = (await this.deps.store.list()).find((x) => x.id === id);
    if (!stored) return undefined;
    // the store may bump the front-matter version when it writes the kept file (see saveRepair), so the text is read again;
    // repairedText throws when the steps themselves changed in between (no lost update)
    const text = repairedText(stored.text, was, next);
    await this.deps.store.patch(id, stored.text, text);
    this.texts.set(id, text);
    return { version: version + 1, before_hash, after_hash: skillHash(text, "learned") };
  }

  /**
   * The one test run of a saved skill, in the same pane, from the skill's start address (a fresh start, not wherever the pane is).
   * A skill that could change data (its words or what its steps touch) or types into a password field is never run: "untested: may
   * change data". Otherwise the skill is replayed once and marked "working" only when its goal was met (its end state was seen on the
   * page), else "not working yet" with the plain reason. The result is written into the skill's file. Never throws for a failed run.
   * `port` runs the steps instead of the service's own pane port; `limitMs` stops the run between steps when the time is used up.
   * `handOver` (the check-up): a run that stops on a step the page no longer has hands the goal to the agent like a skill run does,
   * so the agent's own finish of the goal on that pane repairs the skill through `repairAct`. Only the last such run on a pane stays armed.
   * `stay`: the start page is not loaded first: a command-only test run through the owner's attached tab leaves the page as it is.
   * a test that really ran writes one `skill_run` (via `o.via`, else check-up for a hand-over run, else test); one that ran
   * nothing (may change data, app not open, pane busy or not answering) writes none.
   */
  async verify(id: string, paneId: string, o: { port?: LearnPanePort; limitMs?: number; signal?: AbortSignal; handOver?: boolean; stay?: boolean; via?: "test" | "checkup" | "share_test"; data?: LearnedSkillData; inputs?: Record<string, string> } = {}): Promise<SkillTest> {
    const cur = await this.get(id);
    // `data` = run these steps instead of the file's (the rollback check): nothing is written, no record, no hand-over
    const dry = o.data !== undefined;
    const s = dry ? { info: cur.info, data: o.data! } : cur;
    if (dry) o = { ...o, handOver: false };
    const at = this.now().toISOString();
    const t0 = this.now().getTime();
    const ran: { res?: ReplayResult; threw?: string } = {};
    const unsafe = unsafeReason(s.data) ?? (dry ? unsafeReason(cur.data) : undefined);
    let result: SkillTest;
    if (unsafe) {
      result = { status: "untested", reason: `may change data (${unsafe})`, at };
    } else {
      const app = this.deps.panes.app(paneId);
      if (!app || s.info.app.origin !== originOf(app.origin)) {
        result = { status: "untested", reason: "the app was not open in that pane, so I could not test it", at };
      } else {
        const port = o.port ?? this.deps.panes;
        const nap = this.deps.sleep ?? ((ms: number) => new Promise<void>((r2) => setTimeout(r2, ms)));
        // One test run at a time on a pane; the time limit starts when this run's turn does, not while it waits for the one before
        // a turn is bounded too. The run's limit is checked between steps only, so an act that never answers would hold the pane's turn
        // (and every later test run on it) for the life of the process: the turn ends at the limit + a grace, the run is told to stop (`gone`),
        // and whatever it answers later is dropped (it is not stored, it arms no repair).
        const bound = (o.limitMs ?? TURN_NO_LIMIT_MS) + (this.deps.turnGraceMs ?? TURN_GRACE_MS);
        result = await inPaneTurn(paneId, () => withinBound(bound, (gone) => this.testTurn(s, paneId, port, nap, o, at, gone, ran), () => ({ status: "untested", reason: PANE_NO_ANSWER, at })));
      }
    }
    if (dry) return result;
    if ((ran.res || ran.threw !== undefined) && !NOT_RUN.has(result.reason ?? "")) {
      try {
        this.noteHistory(recordRun({ test: result, ...(ran.res ? { replay: ran.res } : {}), ...(ran.threw !== undefined ? { error: ran.threw } : {}) }, this.runCtx(s, o.via ?? (o.handOver ? "checkup" : "test"), undefined, t0, o.inputs)));
      } catch {
        // a run record never breaks a test
      }
    }

    try {
      for (const p of testPatches(s.data, result)) await this.deps.store.patch(id, p.from, p.to);
    } catch {
      // the result is still returned; the file keeps its old status
    }
    this.deps.audit?.("learn_tested", { skill: id, status: result.status });
    return result;
  }

  /** The run of one test inside its turn on the pane (verify's body): retried while the pane is busy; stops when `gone` says the turn was given up. */
  private async testTurn(s: { info: LearnedSkillInfo; data: LearnedSkillData }, paneId: string, port: LearnPanePort, nap: (ms: number) => Promise<void>, o: { limitMs?: number; signal?: AbortSignal; handOver?: boolean; stay?: boolean; inputs?: Record<string, string> }, at: string, gone: AbortSignal, ran: { res?: ReplayResult; threw?: string } = {}): Promise<SkillTest> {
    const t0 = this.now().getTime();
    for (let n = 1; ; n++) {
      const left = o.limitMs === undefined ? undefined : o.limitMs - (this.now().getTime() - t0);
      if (gone.aborted) return { status: "untested", reason: PANE_NO_ANSWER, at };
      // a busy pane that did not free up in time stays busy: never "the time was up" for a run that was refused
      if (n > 1 && left !== undefined && left <= 0) return { status: "untested", reason: PANE_BUSY_REASON, at };
      let out: SkillTest;
      // A check-up run that cannot finish may hand the goal to the agent: a new run on this pane ends an earlier hand-over
      if (o.handOver) this.repairs.delete(paneId);
      const timer = left !== undefined ? AbortSignal.timeout(Math.max(1, left)) : undefined;
      const signal = AbortSignal.any([gone, ...(o.signal ? [o.signal] : []), ...(timer ? [timer] : [])]);
      try {
        // fresh start: the skill's own start address, even when the pane is on it already (a panel may be open, a switch already flipped)
        if (s.data.start_url && !o.stay && !s.data.steps.some((x) => x.kind === "navigate")) {
          await loadStartPage(
            port,
            paneId,
            s.data.start_url,
            {
              now: () => this.now(),
              ...(this.deps.settleMs !== undefined ? { settleMs: this.deps.settleMs } : {}),
              ...(this.deps.sleep ? { sleep: this.deps.sleep } : {}),
            },
            { skill: s.info.id, title: s.info.title, step: -1, steps: s.data.steps.length },
          );
        }
        const res = await replaySkill(port, paneId, { id: s.info.id, title: s.info.title, data: s.data }, {
          as: "agent",
          ...(this.deps.settleMs !== undefined ? { settleMs: this.deps.settleMs } : {}),
          ...(this.deps.sleep ? { sleep: this.deps.sleep } : {}),
          ...(signal ? { signal } : {}),
          ...(o.inputs ? { inputs: o.inputs } : {}),
          ...(s.data.tool ? (() => { const t = this.toolsFor(s.info.app.origin, paneId, { id: s.info.id, title: s.info.title, app: s.info.app.name }, false); return t ? { tools: t } : {}; })() : {}),
        });
        if (!gone.aborted) ran.res = res;
        out = outcomeOfReplay(res, s.data, at);
        // The time was used up before the first step could run: that says nothing about the skill (it is not "not working yet")
        if (res.status === "failed" && res.steps.length === 0 && timer?.aborted && !o.signal?.aborted && /^Stopped before step 1$/.test(res.message)) out = { status: "untested", reason: "the time was up before the test could start", at };
        // The agent finishes what the check-up run could not (rules: only a skill with an end state to confirm; nothing that saves, sends or deletes)
        if (!gone.aborted && o.handOver && res.status === "needs_agent" && res.failed_step && goalStepIndex(s.data.steps) >= 0) await this.armRepair(paneId, s.info, res.failed_step.index);
      } catch (e) {
        out = { status: "not_working", reason: `the test run stopped: ${(e as Error).message}`.slice(0, 300), at };
        if (!gone.aborted) ran.threw = (e as Error).message;
      }
      // the pane was held by something else (a repair, an act of the owner's agent): not the skill's fault; wait and run it again
      if (out.status !== "not_working" || !PANE_BUSY.test(out.reason ?? "")) return out;
      if (n >= BUSY_TRIES || o.signal?.aborted) return { status: "untested", reason: PANE_BUSY_REASON, at };
      await nap(BUSY_WAIT_MS);
    }
  }

  /**
   * Keep a test result that a mission run proved: the skill ran in a mission step and the step's done-when was confirmed (working), or
   * it ran and did not get there (not working yet; the repair can turn it back to working). Written into the skill's file like
   * verify() does, without a test run of its own. Never throws; a skill that is gone changes nothing.
   * with `run` (the mission proof) it writes the one `skill_run` of that mission run: the replay on `run.pane_id` that waited for
   * this proof (its failed step and page) with the step's judgement, or, for a skill just saved from a confirmed live step, a run of
   * its own. Without `run` (a result kept for another reason) it writes none.
   */
  async markTest(id: string, result: SkillTest, run?: RunMeta & { pane_id?: string }): Promise<SkillTest> {
    try {
      const s = await this.get(id);
      for (const p of testPatches(s.data, result)) await this.deps.store.patch(id, p.from, p.to);
      this.deps.audit?.("learn_tested", { skill: id, status: result.status });
      if (run) {
        const waiting = run.pane_id !== undefined ? this.deferred.get(run.pane_id) : undefined;
        if (waiting && waiting.skill === id) {
          this.deferred.delete(run.pane_id!);
          // A held run already wrote its one record
          if (!waiting.held) this.noteHistory(recordRun({ ...waiting.res, test: result }, waiting.ctx));
        } else {
          this.noteHistory(recordRun({ test: result }, this.runCtx(s, run.via ?? "mission", run, this.now().getTime())));
        }
      }
    } catch {
      // the skill is gone or its file cannot be written: the run's result is not kept
    }
    return result;
  }

  /** The words for a test result, for a message or a list ("working", "not working yet: ...", "untested: ..."). */
  testWords(t: SkillTest | undefined): string {
    return testWords(t);
  }
}

function validEvent(e: unknown): boolean {
  if (!e || typeof e !== "object") return false;
  const t = (e as { type?: unknown }).type;
  const num = (k: string): boolean => Number.isFinite((e as Record<string, unknown>)[k]);
  switch (t) {
    case "down":
    case "tap":
    case "up":
    case "move":
    case "select":
      return num("x") && num("y");
    case "wheel":
      return num("x") && num("y") && num("dx") && num("dy");
    case "key_down":
    case "key_up":
      return typeof (e as { key?: unknown }).key === "string";
    case "text":
      return typeof (e as { text?: unknown }).text === "string";
    default:
      return false;
  }
}
