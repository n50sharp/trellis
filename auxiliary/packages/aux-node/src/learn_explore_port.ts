// The explore port of the learn wiring (createLearnWiring in wire_learn.ts): the chat's "explore <app>" session (open, start, the
// feature sweep, the test runs and re-checks, the journal review) and the guard that refuses an exploring agent a second app pane.
// Split out by research/v1.2/03-thermo-nuclear.md item N16 (card n16a). Specification: D110a (explore-<app> skill), docs/learn-mode.md.
import type { BrowserExtService } from "../../mission/src/browserext/service.ts";
import type { ExploreEnded, ExplorePaneRow, ExploreSessionPort, ExploreStarted, SkillTestRun } from "../../mission/src/assist/explore_chat.ts";
import { LearnError, appDisplayName, exploreViewFromText, testWords, unsafeReason, type ExploreView, type LearnedSkillData, type LearnService, type SkillTest, type VocabStore } from "../../mission/src/learn/index.ts";
import { applyTestRunsToCoverage } from "../../mission/src/learn/coverage.ts";
import type { SweepResult, SweepSurface } from "../../mission/src/learn/explore.ts";
import { ExplorePlan, appBuild, continuedFrom, itemKey, loadExplore, mergeRechecks, methodPromptText, saveRun, skillByName, startFresh, type Continued, type ExploreSkillPort, type ItemTrail, type LoadedExplore, type RecheckRun } from "../../mission/src/learn/explore_skill.ts";
import { exploreObjectives, pageReady, SAVED_STATE_NOT_PUT_BACK, type KnownSkill, type ObjectiveSurface } from "../../mission/src/learn/objective.ts";
import { inPaneTurn } from "../../mission/src/learn/pane_turn.ts";
import { seedPromptLine, type SeedList, type SeedStore } from "../../mission/src/learn/seed.ts";
import type { SiteStateKeeper } from "../../mission/src/learn/site_state.ts";
import { validateAppUrl } from "../../mission/src/openapp/url.ts";
import type { Logger } from "../../aux-sdk/src/log.ts";
import { originOf } from "./origin.ts";
// wire_learn.ts imports this module too: these are only read while a session runs, never while the modules load
import { ENDED_CAP, setCapped, type AgentWatch, type LearnHint, type LearnPaneController } from "./wire_learn.ts";

export interface ExplorePortDeps {
  ctl: LearnPaneController;
  ext: BrowserExtService | null;
  service: LearnService;
  auxLog: Pick<Logger, "info">;
  now: () => number;
  settleMs: number | undefined;
  /** the Watch/Learn and exploring sessions by pane */
  watches: ReadonlyMap<string, AgentWatch>;
  /** how each session ended, the pane it ran on, and the end still being saved, by session id */
  ended: ReadonlyMap<string, ExploreEnded>;
  endedPane: ReadonlyMap<string, string>;
  endingNow: ReadonlyMap<string, Promise<unknown>>;
  /** per explore session, the copy of the site's saved state taken before anything was pressed */
  keptState: Map<string, SiteStateKeeper>;
  /** sessions whose owner was already told the saved state is not back */
  toldState: Set<string>;
  sessionOrigin: Map<string, string>;
  seedsNow: Map<string, SeedList>;
  seedStore: Pick<SeedStore, "load" | "save">;
  vocabStore: Pick<VocabStore, "merge">;
  /** per app, the tool time limits its exploring skill sets, and the times its tools were seen to take */
  toolLimits: Map<string, Record<string, number>>;
  toolSeen: Map<string, Record<string, number>>;
  /** the app's exploring skill (explore-<app>) in the skills folder */
  exploreFiles: ExploreSkillPort;
  /** the chat's seed-list answer */
  seedAnswer: (ask: string) => string;
  startWatch: (agent: string, paneId: string, hint: LearnHint, appNameIn: undefined, signal: AbortSignal | undefined, so: { kheira: boolean; agents: string[]; asked_here?: boolean }) => Promise<unknown>;
  endWatch: (w: AgentWatch, eo: { skill?: string; save: boolean; reason: "kheira" }) => Promise<Record<string, unknown>>;
  refreshAppName: (w: AgentWatch) => void;
  uniqueName: (origin: string, base: string) => Promise<string>;
  loadStartView: (w: AgentWatch, openedOn?: string) => Promise<void>;
  readShippedApp: (paneId: string, isExt: boolean, origin: string, pageUrl: string) => Promise<SeedList | undefined>;
  saveSeedCoverage: (origin: string, coverage: NonNullable<SeedList["coverage"]>) => void;
  /** the app's own tools and kept reads on the sweep's objectives (wireExploreReach) */
  reach: (objectives: ObjectiveSurface, w: AgentWatch, isExt: boolean, seed: () => SeedList | undefined) => void;
  addonDisconnected: (paneId?: string) => boolean;
  edgeGoneError: (app?: string) => LearnError;
}

export interface ExplorePort {
  api: ExploreSessionPort;
  /** the pane open is the controller's own again */
  dispose(): void;
}

export function createExplorePort(d: ExplorePortDeps): ExplorePort {
  const { ctl, ext, service, auxLog, now, settleMs, watches, ended, endedPane, endingNow, keptState, toldState, sessionOrigin, seedsNow, seedStore, vocabStore, toolLimits, toolSeen, exploreFiles, seedAnswer } = d;
  const { startWatch, endWatch, refreshAppName, uniqueName, loadStartView, readShippedApp, saveSeedCoverage, reach, addonDisconnected, edgeGoneError } = d;
  /** The running session by its id (an exploring one only when `explore`). */
  const bySession = (sessionId: string, explore = false): AgentWatch | undefined => [...watches.values()].find((x) => x.sessionId === sessionId && (!explore || x.explore));
  interface ExploreRun {
    app: { name: string; origin: string };
    loaded: LoadedExplore;
    build?: string;
    plan?: ExplorePlan;
    trail: ItemTrail[];
    /** The items a saved working skill covers (from the passes), re-checked by recheck() after the pass and the new skills' tests. */
    rechecks?: Array<{ name: string; kind: "ability" | "feature"; skill: string }>;
    /** The app's saved skills by item key of their name -> skill id (the re-check finds its skill by the name the journal gives). */
    skillIds?: Map<string, string>;
    /** The copy of the site's saved state (verify drops it from keptState; the re-checks start from it too). */
    keeper?: SiteStateKeeper;
    /** How the re-checks went (review merges them into the trail). */
    rechecked?: RecheckRun[];
  }
  const exploreRuns = new Map<string, ExploreRun>();
  /** Skills already duel-verified during this session's sweep so verify() does not run them a third time. */
  const duelVerified = new Map<string, Set<string>>();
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
      // The tabs the owner attached in the browser add-on are apps the owner sees too
      const tabs = ext
        ? ext.list().map((t): ExplorePaneRow => ({ pane_id: t.pane_id, app: t.app, ...(t.title ? { title: t.title } : {}), url: t.url, owner_opened: true, in_canvas: t.in_canvas !== "none", via_addon: true }))
        : [];
      // The pane list can already hold an add-on tab (ctl.list()); each tab is listed once, as the add-on row
      const tabIds = new Set(tabs.map((t) => t.pane_id));
      return [...rows.filter((r) => !tabIds.has(r.pane_id)), ...tabs];
    },
    /**
     * "explore <url>": the address is opened in a NEW pane the way the owner's Open app does it (the owner stamp, Trellis's own browser),
     * and that pane is what gets explored, never the tab the owner attached.
     */
    async open(url, agent): Promise<ExplorePaneRow> {
      const v = validateAppUrl(url);
      if (!v.ok) throw new LearnError("E_BAD_REQUEST", v.message);
      if (typeof ctl.open !== "function") throw addonDisconnected() ? edgeGoneError() : new LearnError("E_UNAVAILABLE", "this machine cannot open an app pane right now");
      const agentId = agent?.trim() || "overlord";
      // opened_by matches OWNER_STAMP in wire_ui_minion.ts so the pane picker shows it as the owner's
      const opened = (await ctl.open({ agentId, url: v.value.url, stamp: { source: "owner_open_app", url: v.value.url, title: v.value.host, opened_by: "minion-page-owner" }, trellisOnly: true })) as { pane?: { pane_id?: string; title?: string } } | undefined;
      const paneId = opened?.pane?.pane_id;
      if (!paneId) throw new LearnError("E_UNAVAILABLE", `${v.value.url} did not open`);
      const row = ctl.list().find((p) => p.pane_id === paneId);
      const title = (opened?.pane?.title ?? row?.title ?? "").trim();
      return { pane_id: paneId, app: row?.app ?? v.value.origin, title: title || v.value.host, url: row?.url ?? v.value.url, owner_opened: true, in_canvas: false };
    },
    async start({ pane_id, minutes, agent, from_scratch, asked_here }): Promise<ExploreStarted> {
      // An add-on tab is an add-on tab even when the pane list also holds a row for it
      const tab = ext?.list().find((t) => t.pane_id === pane_id);
      const ctlRow = ctl.list().find((p) => p.pane_id === pane_id);
      const row = tab ? undefined : ctlRow;
      if (!row && !tab) {
        if (addonDisconnected(pane_id)) throw edgeGoneError();
        throw new LearnError("E_NOT_FOUND", `no open pane ${pane_id}`);
      }
      const who = agent?.trim() || ctlRow?.agent_id || "overlord";
      // the skill is named after the app's real name (the name given at Open app, else the page title, else the host), resolved by startWatch
      const r = (await startWatch(who, pane_id, { explore: true, minutes }, undefined, { kheira: true, agents: [...(agent ? [agent] : []), ...(ctlRow?.agent_id ? [ctlRow.agent_id] : [])], ...(asked_here ? { asked_here } : {}) })) as { watch: { id: string; ends_at: string } };
      const w = bySession(r.watch.id);
      // The copy of what the site has saved was taken by startWatchOnce, before anything was pressed (and is tried again before the first
      // act, the load of the start view below, when the pane was not on the app yet). An add-on tab cannot be read (the sweep says so).
      // The agent and Kheira's pass start from the same view: the app's start address is loaded fresh (a tab left on an overlay or a
      // panel is not where exploring starts). Through the guarded act, so it is the first step of the recording too.
      if (w) await loadStartView(w, row?.url ?? tab?.url).catch(() => undefined);
      // Read the shipped app first (the session's own guard is already on; this only reads)
      const seed = w ? await readShippedApp(pane_id, !row, w.app.origin, row?.url ?? tab?.url ?? w.app.origin) : undefined;
      const seedLine = seed ? seedPromptLine(seed) : "";
      // The app's exploring skill is read before anything else is done with it ("explore again from scratch" clears its journal first)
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
     * The feature sweep of a running explore session. The agent's own steps are saved first (under the app's name), then each
     * clickable feature of the list gets its own skill: it is pressed through the same guarded and recorded act the agent uses, the
     * new screen's features join the list, and the steps are cut as one skill. Until the list is done or `limitMs` is used up.
     */
    async sweep(sessionId, limitMs, pass = 1): Promise<SweepResult> {
      const w = bySession(sessionId, true);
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
      // What the agent did itself so far must not start the first feature. it is dropped, not saved: it
      // has no goal, and saved it became a skill named only after the app ("Shop: Shop") that tested "working" whatever the page did
      refreshAppName(w);
      await service.drop(w.sessionId).catch(() => undefined);
      await surface.look().then((v) => w.features.add(v), () => 0);
      // The sweep works down the seed list and then the visible features: one objective + done-check per skill. A skill of an
      // objective the app already has is updated (service.cut with the objective), never added twice.
      const objectives: ObjectiveSurface = {
        look: surface.look,
        act: surface.act,
        save: async (name, goal) => {
          if (!goal) return surface.save(name);
          const r = await service.cut(w.sessionId, name, goal);
          if (!r.kept) {
            if (!w.kept.some((k) => k.id === r.skill.id)) w.kept.push(r.skill);
            if (r.updated && r.skill.test?.status === "working") {
              let set = duelVerified.get(w.sessionId);
              if (!set) {
                if (duelVerified.size >= ENDED_CAP) duelVerified.delete(duelVerified.keys().next().value!);
                duelVerified.set(w.sessionId, (set = new Set()));
              }
              set.add(r.skill.id);
            }
          }
          return {
            name: r.skill.name,
            updated: r.updated === true && !r.kept,
            ...(r.kept ? { kept: true } : {}),
            ...(r.summary ? { summary: r.summary } : {}),
          };
        },
        drop: () => service.drop(w.sessionId),
      };
      const keeper = keptState.get(w.sessionId);
      if (keeper) objectives.savedState = keeper;
      // The app's own tools and kept reads, the same wiring the bench uses (wireExploreReach)
      reach(objectives, w, isExt, () => seed);
      objectives.onVocab = (entries) => {
        try {
          vocabStore.merge(w.app.origin, w.app.name, entries);
        } catch {
          // best effort
        }
      };
      sessionOrigin.set(sessionId, w.app.origin);
      // A later pass of the same session works only on what is new (the abilities of the list were tried in the first pass)
      const seed = pass > 1 ? undefined : seedsNow.get(w.app.origin) ?? seedStore.load(w.app.origin);
      // The skills this app already has and how their test went: an ability or feature a WORKING one covers is skipped, the rest comes first
      const mine = (await service.listWithData().catch(() => [])).filter((x) => x.info.app.origin === w.app.origin && !w.kept.some((k) => k.id === x.info.id));
      const known: KnownSkill[] = mine
        .map((x) => ({
          name: x.data.name,
          ...(x.data.goal?.objective ? { objective: x.data.goal.objective } : {}),
          status: x.data.test?.status ?? ("untested" as const),
          controls: x.data.steps.flatMap((st) => ((st.kind === "click" || st.kind === "select") && st.target.name ? [st.target.name] : [])),
        }));
      const readyGap = settleMs === 0 ? { readyGapMs: 0 } : {};
      // An agent that stopped at once never looked at the page: the pass waits for the page to be ready, then reads its controls itself
      await pageReady({ surface: objectives, now, ...readyGap })().then((v) => w.features.add(v), () => 0);
      // What the app's exploring skill says to do with each item (not-reached first, failed ones by another way, covered ones left alone)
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
            origin: originOf(w.app.origin) ?? "",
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
        // What a working skill covers is re-checked after the pass (recheck); the skills are found by name, the keeper is kept for them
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
      const w = bySession(sessionId);
      if (w) w.wrapUp = false;
    },
    /**
     * After the test runs: the run goes into the app's explore-<app> skill (journal), the run is reviewed and the method is patched (version up,
     * ledger entry, one step back), and the closing line says what was continued. Never throws.
     */
    async review(sessionId, tests): Promise<Continued | undefined> {
      const run = exploreRuns.get(sessionId);
      if (!run) return undefined;
      exploreRuns.delete(sessionId);
      try {
        const observed = toolSeen.get(run.app.origin);
        toolSeen.delete(run.app.origin);
        // Each re-check that ran is a try of way "recheck" in the journal; one that did not run leaves its item as it was
        const trail = run.rechecked && run.rechecked.length > 0 ? mergeRechecks(run.trail, run.rechecked) : run.trail;
        const saved = await saveRun(exploreFiles, run.app, run.loaded, { trail, tests, ...(run.build ? { build: run.build } : {}), nowIso: new Date(now()).toISOString(), ...(observed ? { observed } : {}) });
        toolLimits.set(run.app.origin, saved.method.timeouts);
        return continuedFrom(run.plan ?? new ExplorePlan(run.loaded.journal, run.loaded.method, { now: now() }), trail, saved);
      } catch {
        return undefined;
      }
    },
    status(sessionId) {
      const w = bySession(sessionId);
      if (!w) return { active: false, steps: ended.get(sessionId)?.steps ?? 0 };
      try {
        return { active: !w.wrapUp, steps: service.status(sessionId).steps };
      } catch {
        return { active: false, steps: 0 };
      }
    },
    async finish(sessionId, fo) {
      const w = bySession(sessionId);
      if (w) {
        refreshAppName(w);
        // { save: false } is the owner's Stop: the session ends and nothing more is saved
        await endWatch(w, { skill: w.app.name, save: fo?.save !== false, reason: "kheira" });
      }
      await endingNow.get(sessionId)?.catch(() => undefined);
      return ended.get(sessionId) ?? { saved: [], steps: 0, refused: 0 };
    },
    /**
     * The one test run of every skill the explore session saved, in the same pane, from the skill's start. The session has ended, so
     * the pane's own act is back (nothing is guarded or recorded now). A skill that could change data is never run. When the time is
     * used up the skills not reached stay untested.
     */
    async verify(sessionId, limitMs): Promise<SkillTestRun[]> {
      const saved = ended.get(sessionId)?.saved ?? [];
      const alreadyTested = duelVerified.get(sessionId);
      duelVerified.delete(sessionId);
      const paneId = endedPane.get(sessionId);
      const t0 = now();
      const out: SkillTestRun[] = [];
      const keeper = keptState.get(sessionId);
      let ran = false;
      for (const sk of saved) {
        const left = limitMs - (now() - t0);
        const row = (t: SkillTest): SkillTestRun => ({ title: sk.title, status: t.status, words: testWords(t) });
        const id = sk.id;
        if (!id || !paneId) {
          out.push(row({ status: "untested", reason: "I could not find it again to test" }));
          continue;
        }
        let data: LearnedSkillData | undefined;
        try {
          data = (await service.get(id)).data;
        } catch {
          // gone (the owner deleted it already)
        }
        if (!data) continue;
        if (alreadyTested?.has(id) && data.test?.status === "working") {
          out.push(row(data.test));
          continue;
        }
        // an unsafe skill is never run, and says so even when the time is up
        if (left <= 0 && !unsafeReason(data)) {
          out.push(row({ status: "untested", reason: "the time was up" }));
          continue;
        }
        // Each test run starts from the owner's saved state, not from what exploring or the run before left
        // Put back -> test run -> put back is one turn on the pane, so another test run's keep / put back never lands in the middle
        const safe = !unsafeReason(data);
        if (safe) ran = true;
        const t = await inPaneTurn(paneId, async () => {
          if (safe) await keeper?.putBack();
          try {
            return await service.verify(id, paneId, { limitMs: Math.max(1, left) });
          } finally {
            if (safe) await keeper?.putBack().catch(() => false);
          }
        }).catch((e: unknown) => ({ status: "untested" as const, reason: `the test run could not start (${(e as Error)?.message ?? String(e)})` }));
        out.push(row(t));
      }
      // The test runs press things too, so the saved state is put back once more after the last one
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
     * re-checks the saved skills that cover this run's items (the pass listed them, ExploreRun.rechecks), after
     * the new skills' tests, in the time left of the same run and the same owner request. Each runs its own saved test through the same path
     * as verify (service.verify in the same pane, from the owner's saved state, put back after): no second runner and no model call. A pass keeps
     * the item covered; a fail is written by service.verify as a failed test (the skill is "not working", as any test run does). A skill whose
     * test would change the app's data is never re-run. Each re-check that ran writes one 'explore try' line (way recheck). Never throws.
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
          auxLog.info("explore try", { origin: originOf(run.app.origin) ?? "", item: item.name, way: "recheck", outcome: r.result === "works" ? "covered" : "failed", presses: 0, seconds: Number((Math.max(0, now() - s0) / 1000).toFixed(1)) });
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
  // While exploring runs for an agent, THAT AGENT's pane_open is refused (it could open a hidden copy of the app and explore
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
  // Left as a ctl.open wrapper: PaneActor only hooks per-pane act/snapshot and PaneController has no open interceptor.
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
  return {
    api: explorePort,
    dispose() {
      if (typeof rawOpen !== "function") return;
      if (ownOpen) ctl.open = rawOpen;
      else delete (ctl as { open?: unknown }).open;
    },
  };
}
