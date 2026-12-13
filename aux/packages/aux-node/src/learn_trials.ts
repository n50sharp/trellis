
import fs from "node:fs/promises";
import path from "node:path";
import { SkillStore } from "@trellis/skills";
import { ApiLearnService, LearnError, LearnService, createSkillTrials, unsafeReason, vocabFileStore, type LearnedSkillData, type LearnPanePort, type LearnStorePort, type SkillTest } from "../../mission/src/learn/index.ts";
import { siteStateKeeper, type SiteStatePage } from "../../mission/src/learn/site_state.ts";
import { aroundOnPane } from "../../mission/src/learn/pane_turn.ts";
import type { SkillRunPayload } from "../../aux-sdk/src/types.ts";
import type { BrowserExtService } from "../../mission/src/browserext/service.ts";
// A skill that arrives from another machine (see "arrival" below)
import { unpackSkill, validatePackage, type SharePackage } from "../../mission/src/learn/share_pack.ts";
import { parseSkillText as parseLearnedText } from "../../mission/src/learn/skillfile.ts";
import { nodeSkillShare, type SkillShare } from "../../mission/src/plan/skills_sync.ts";
import type { ShareAnswer, ShareEntry, ShareList } from "../../mission/src/plan/skills_remote.ts";
import { scanPackage, shouldAllowInstall } from "../../skills/src/scan.ts";
import { recordUse, usageFile } from "../../skills/src/usage.ts";
import { atomicWriteFile } from "@trellis/aux-sdk";
import { originOf, sameOrigin } from "./origin.ts";
import { type LearnPaneController, type ToolAccess } from "./learn_tool_access.ts";
import type { LearnWiringOptions } from "./wire_learn.ts";


// ---- arrival: a skill from another machine --------------------------------------------------------------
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
/** The most one skill's test run may take (ms): Watch/Learn stops, check-ups, arrival and new-skill test runs */
export const TEST_RUN_MS = 30_000;
/** The agent id the hidden pane of an arrival test run is opened for (never an exploring agent's, so the explore guard lets it open). */
export const SKILL_TEST_AGENT = "kheira-skill-test";
export const ARRIVAL_SWEEP_MS = 60_000;

/** True while a skill that arrived from another machine still waits for this machine's own test run. */
export function awaitsArrivalTest(test: SkillTest | undefined): boolean {
  return test?.status === "untested" && !test.at && /^(it arrived from another machine|untested here)/.test(test.reason ?? "");
}

/**
 * A skill that only calls the app's own command to read, with no clicks to fall back on. Its test run may go through the owner's
 * attached tab: the command is sent from this machine (no click, no page load), so the page the owner sees is not changed.
 */
export function readsOnlyCommand(data: LearnedSkillData): boolean {
  const way = data.tool;
  return Boolean(way && way.steps.length > 0 && way.steps.every((x) => x.kind === "read") && data.steps.length === 0);
}

/** The pane port of a test run through the owner's tab: it never looks at or acts on the page (a command-only run needs neither). */
export const OWNER_TAB_PORT: LearnPanePort = {
  view: async () => {
    throw new Error("a test run does not look at the owner's tab");
  },
  app: () => null,
  exec: async () => ({ ok: false, error: "a test run does not act on the owner's tab" }),
};

/** What this machine remembers about an arriving skill, for the sharing list and the skills page. */
export interface ArrivalNote {
  /** Plain words shown with the skill. */
  text?: string;
  title?: string;
  made_on?: string;
  made_by?: string;
  /** Versions this machine did not take: "remove from every machine" has to cover them too. */
  shas: string[];
}
export interface ArrivalState {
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
   * Opens a hidden Kheira pane of the app for one test run (not on the canvas; closed right after). Used for a skill that needs clicks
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
export function skillDifference(here: LearnedSkillData, theirs: LearnedSkillData): string {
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
      if (JSON.stringify(s) !== before) await atomicWriteFile(d.stateFile, `${JSON.stringify(s, null, 1)}\n`);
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
  /** The hidden panes opened for a test run: never counted as an app the owner opened (that would wake the sweep again). */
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
   * A Kheira pane of the app when one is open. Else, while the app is open as the owner's attached tab: a read-only command runs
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

  /** The one test run of what arrived: reads, address and click skills run; a change command never does. */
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
    // The owner's tabs count (a tab attached later wakes what waited for its app); the hidden test panes do not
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
 * The backup "delete all learned skills" writes first: every learned skill's whole folder (SKILL.md, ops, references) and this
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

/** What the test runs need from the learn wiring. */
export interface TrialRunsOptions extends Pick<LearnWiringOptions, "append" | "defaultAgent" | "backgroundBusy" | "busy" | "arrivalEveryMs" | "newSkillTestMs" | "settleMs"> {
  stateDir: string;
  ctl: LearnPaneController;
  ext: BrowserExtService | null;
  panes: LearnPanePort;
  service: LearnService;
  api: ApiLearnService;
  vocabStore: ReturnType<typeof vocabFileStore>;
  appendRun: (p: SkillRunPayload) => Promise<unknown>;
  machineName: () => string;
  hostMachine: string;
  toolsPort: ToolAccess["toolsPort"];
  now: () => number;
  /** a pane no recording, Watch/Learn or exploring holds */
  free(paneId: string): boolean;
  /** a Watch/Learn, exploring or step recording is on */
  learning(): boolean;
}

/** The arrival test of shared skills and the right-away test run of new ones; close stops both. */
export function createTrialRuns(o: TrialRunsOptions) {
  const { ctl, ext, panes, service, api, vocabStore, appendRun, machineName, hostMachine, toolsPort, now } = o;
  // A skill from another machine is checked on arrival and tried once on this one, on Trellis's own panes, not one that is
  // being watched, explored or listened to. while the app is open here only as the owner's attached tab, a read-only command is tried
  // through that tab (sent from this machine; the page is not touched) and a skill that needs clicks gets a hidden Kheira pane for its run.
  const skillStore = new SkillStore({ home: o.stateDir, append: async (e) => void (await o.append([e as never])) });
  const { free } = o;
  /** Trellis's own panes a test run may use (not one being watched, explored or listened to), and the owner's attached tabs marked `tab`. */
  const testPanes = (): Array<{ pane_id: string; origin: string; tab?: boolean }> => [
    ...ctl
      .list()
      .filter((p) => !ext?.isExtId(p.pane_id) && free(p.pane_id))
      .map((p) => ({ pane_id: p.pane_id, origin: originOf(panes.app(p.pane_id)?.origin ?? "") ?? "" }))
      .filter((p) => p.origin),
    ...(ext?.list() ?? []).filter((t) => free(t.pane_id)).map((t) => ({ pane_id: t.pane_id, origin: originOf(t.url ?? "") ?? "", tab: true })).filter((p) => p.origin),
  ];
  /** A hidden Kheira pane for one arrival test run (Trellis's own browser, not put on a canvas), closed by the caller right after. */
  const openTestPane = async (_origin: string, url: string): Promise<{ pane_id: string; close(): Promise<void> } | undefined> => {
    const close = ctl.close?.bind(ctl);
    if (typeof ctl.open !== "function" || !close) return undefined;
    let paneId: string | undefined;
    try {
      // Core opens a pane only for an agent account that exists (proc validatePane -> findAgent answers
      // E_NOT_FOUND for "kheira-skill-test", so click skills waited forever). The pane goes to an agent already holding a pane here, else
      //  this node's own default agent: a minion has no "overlord" account (only e.g. "coder"), so a hard-coded "overlord" never opened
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
  // Keep -> run -> put back is ONE turn on the pane (pane_turn.ts): two test runs on one pane never keep or put back around each other's run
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
    machine: hostMachine,
    audit: async (kind, payload) => void (await o.append([{ kind, payload, sensitivity: "internal" } as never]).catch(() => undefined)),
    limitMs: TEST_RUN_MS,
  });
  arrival.hook();
  const arrivalTimer = setInterval(() => void (o.backgroundBusy?.() ? Promise.resolve() : arrival.tick()).catch(() => undefined), o.arrivalEveryMs ?? 2_000);
  arrivalTimer.unref?.();

  // A learned skill is offered to the planner and agents only once its test run here worked, so every new skill (exploring, use source
  // code, Watch/Learn) is test-run RIGHT AWAY, one at a time; one that could change something is only marked, never run. Nothing runs while
  // a mission step, a recording, an exploring pass, a Learn API session or a mission step's recording is on (it goes on after); a skill whose
  // app is not open waits for a pane of it. Skills that arrived from another machine get the arrival test instead. Near-copies of a tested
  // app are merged into the working one afterwards.
  const trials = createSkillTrials({
    service,
    panes: () => testPanes().filter((p) => !p.tab), // Trellis's own panes only: the owner's tabs are left to the arrival test (R142)
    around: testAround,
    busy: () => Boolean(o.busy?.()) || Boolean(o.backgroundBusy?.()) || api.status().learning || o.learning(),
    paneBusy: (paneId) => service.repairing(paneId) !== undefined,
    skip: (s) => awaitsArrivalTest(s.data.test),
    limitMs: TEST_RUN_MS,
    now,
    audit: async (kind, payload) => void (await o.append([{ kind, payload, sensitivity: "internal" } as never]).catch(() => undefined)),
  });
  const trialTimer = o.newSkillTestMs ? setInterval(() => void trials.tick().catch(() => undefined), o.newSkillTestMs) : null;
  trialTimer?.unref?.();
  const close = (): void => {
    clearInterval(arrivalTimer);
    if (trialTimer) clearInterval(trialTimer);
    arrival.close();
  };
  return { trials, close };
}
