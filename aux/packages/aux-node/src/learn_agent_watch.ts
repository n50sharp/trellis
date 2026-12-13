
import { ApiLearnService, APPRENTICE_MODE, LearnError, LearnService, NEEDS_APPRENTICE_MESSAGE, agentEvents, appDisplayName, checkupSkills, deleteAllLearned, exploreCheck, exploreLimitMs, exploreViewFromText, looksLikeAddress, testWords, type ApiLearnPorts, type ExploreView, type LearnedSkillInfo, type LearnPanePort } from "../../mission/src/learn/index.ts";
import { FeatureList, noteAct } from "../../mission/src/learn/explore.ts";
import { SAVED_STATE_NOT_PUT_BACK } from "../../mission/src/learn/objective.ts";
import { siteStateKeeper, type SiteStateKeeper, type SiteStatePage } from "../../mission/src/learn/site_state.ts";
import { stopExploring } from "../../mission/src/learn/explore_stop.ts";
import type { ExploreEnded } from "../../mission/src/assist/explore_chat.ts";
import { type SynthCall, type SynthStep } from "../../mission/src/learn/ops_synth.ts";
import { denyDownloads, type DownloadGuard } from "../../pane/src/driver/downloads.ts";
import type { BrowserExtService } from "../../mission/src/browserext/service.ts";
import { type RunApprovals } from "../../mission/src/trust/run_approvals.ts";
import { runApprovalRanOut } from "../../mission/src/assist/approvals.ts";
import { useActInterceptor } from "../../pane/src/controller/act.ts";
import { wrapExtAct } from "./browser_ext.ts";
import { nodeSkillSync } from "../../mission/src/plan/skills_sync.ts";
import { originOf } from "./origin.ts";
import { normRequestRefs } from "./learn_repair.ts";
import { askOwner, exploreApprovalText, RAN_OUT_MESSAGE, setCapped, watchLearnApprovalText, type LearnPaneController, type ToolAccess } from "./learn_tool_access.ts";
import { keepExploredReads, resolveEgressFetch, skillsRootDir } from "./learn_api_capture.ts";
import { TEST_RUN_MS } from "./learn_trials.ts";
import type { AgentLearnCall, LearnWiringOptions } from "./wire_learn.ts";


/**
 * The agent's full Watch/Learn (and explore) rides the existing app_learn request of the pane socket (panes.ts passes only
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
  /** The agent's skill check-up (app = which app, merge:false = do not merge duplicates) */
  checkup?: boolean;
  merge?: boolean;
  /** The agent shows the owner the feature seed list (app = which app); reads nothing new, changes nothing */
  seed_list?: boolean;
  /** The agent shows the app's learned address vocabulary (app = which app); reads nothing new, changes nothing */
  address_vocab?: boolean;
  /** The owner asked in Agent Chat to delete every learned skill (scope "all" = every machine, "here" = this one); asks the owner first */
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
export const ENDED_CAP = 100;

/** One Watch/Learn or exploring session of an agent on a pane (the learn wiring's own state; learn_step.ts and learn_explore_port.ts read it). */
export interface AgentWatch {
  paneId: string;
  agent: string;
  sessionId: string;
  explore: boolean;
  /** The owner gave the app's name, so it stays; otherwise the name follows the page's title (a late title renames the app) */
  nameFixed: boolean;
  /** Kheira started it for an Agent Chat (the agent never starts one itself) */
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
  /** The clickable features of every screen the session saw (the agent's own looks and the sweep's); the sweep works down it */
  features: FeatureList;
  /** The agent said stop (as its prompt tells it): Kheira keeps the session open for the feature sweep and ends it itself */
  wrapUp: boolean;
}

/** What the agent's Watch/Learn and exploring sessions need from the learn wiring. */
export interface AgentWatchOptions extends Pick<LearnWiringOptions, "capMs" | "downloadWaitMs" | "agentApprovalWaitMs" | "append" | "propose" | "egressFetch" | "settleMs" | "log"> {
  ctl: LearnPaneController;
  ext: BrowserExtService | null;
  service: LearnService;
  api: ApiLearnService;
  ports: ApiLearnPorts;
  panes: LearnPanePort;
  approvals: RunApprovals;
  cardMachine: string;
  stateDir: string;
  now: () => number;
  tools: ToolAccess;
  /** panes whose Learn API start was already approved on the Watch/Learn card */
  preapprovedApi: Set<string>;
  /** a run_skill handed over to the agent: its acts on the pane repair the skill (learn_repair.ts) */
  hookRepair(paneId: string): void;
  /** the add-on side panel's own recording holds this pane */
  recording(paneId: string): boolean;
  seedAnswer(ask: string): string;
  vocabAnswer(ask: string): string;
}

/** The agent's app_learn: its Watch/Learn and exploring sessions, one per pane, and the handler of its tool calls. */
export function createAgentWatches(o: AgentWatchOptions) {
  const { ctl, ext, service, api, ports, panes, approvals, cardMachine, stateDir, now, preapprovedApi } = o;
  const { approvedOriginsByPane, addonDisconnected, edgeGoneError, probeTab } = o.tools;
  // The agent's tool (app_learn): the same service, but an agent only reaches its own panes and sessions.
  const mine = (agent: string): Set<string> =>
    new Set([...ctl.list(agent).map((p) => p.pane_id), ...(ext ? ext.listFor(ext.missionOfAgent(agent)).map((p) => p.pane_id) : []), ...[...watches.values()].filter((w) => w.agents.has(agent)).map((w) => w.paneId)]);
  // The agent's own Watch/Learn (and explore) sessions. One per pane. While one runs, an interceptor sits on the pane's actor: an exploring
  // session refuses what is not looking around (explore.ts), and every action that worked is fed to the recorder as the same steps the
  // owner's hands make. The interceptor is disposed when the session ends.
  const watches = new Map<string, AgentWatch>();
  const finished = new Map<string, Record<string, unknown>>();
  /** How each Watch/Learn session ended, by session id: every skill it saved (the agent's own saves and the last one), for the chat's closing message */
  const ended = new Map<string, ExploreEnded>();
  /** The pane each ended session ran on (its saved skills get their one test run there) */
  const endedPane = new Map<string, string>();
  /** per explore session, the copy of the site's saved state taken before anything was pressed */
  const keptState = new Map<string, SiteStateKeeper>();
  /** sessions whose owner was already told the saved state is not back (a repeat in a later pass would count as progress) */
  const toldState = new Set<string>();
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
  const takenNames = async (origin: string): Promise<Set<string>> =>
    new Set((await service.list()).filter((x) => x.app.origin === origin).map((x) => norm(x.name)));
  const nameTaken = async (origin: string, name: string): Promise<boolean> => (await takenNames(origin)).has(norm(name));
  const uniqueName = async (origin: string, base: string): Promise<string> => {
    const taken = await takenNames(origin);
    if (!taken.has(norm(base))) return base;
    const stamp = new Date(now()).toISOString().slice(11, 16);
    for (let i = 0; i < 20; i++) {
      const n = `${base} ${stamp}${i ? ` ${i + 1}` : ""}`;
      if (!taken.has(norm(n))) return n;
    }
    return `${base} ${now()}`;
  };

  // One interceptor per session on the pane's actor (PaneActor.use): the dispose it returns is the session's restore
  const hookActor = (paneId: string, w: () => AgentWatch | undefined): (() => void) => {
    const p = ctl.get(paneId);
    if (!p) throw new LearnError("E_NOT_FOUND", "that pane is not open here");
    const actor = p.actor;
    type Outcome = Awaited<ReturnType<typeof actor.act>>;
    const refused = (reason: string, message = `${reason}. This is exploring: it only looks around the app.`): Outcome => ({ ok: false, result: "refused", summary: reason, error: { code: "E_EXPLORE_REFUSED", message } });
    /** per act: the session it ran under and the page before it */
    const calls = new WeakMap<object, { live: AgentWatch; view: ExploreView | undefined; blockedBefore: number; actAt: number; keeper: SiteStateKeeper | undefined }>();
    return useActInterceptor<unknown, Outcome, unknown>(actor, {
      // Every look at the page while exploring (the agent's own pane_snapshot, the one before an act, the page a navigate landed on) feeds the feature list
      onSnapshot(v) {
        const live = w();
        if (live?.explore && v && typeof v === "object") live.features.add(v as ExploreView);
      },
      async before(call) {
        const live = w();
        if (!live) return;
        const view = (await actor.driver.snapshot().catch(() => undefined)) as ExploreView | undefined;
        if (live.explore && view) live.features.add(view);
        if (live.explore) {
          // safe actions only: with no way to look at the page the agent cannot be checked, so it waits
          const verdict = view ? exploreCheck(call.request, { view, appOrigin: p.app }) : ({ ok: false, reason: "I cannot look at the page right now, so I do not act" } as const);
          if (!verdict.ok) {
            live.refused++;
            return refused(verdict.reason);
          }
        }
        // What the next look shows that was not there is credited to this press (the presses that reveal a control from the page's start view)
        if (live.explore && view) noteAct(live.features, call.request, view);
        // Every explore start takes the copy of the app's saved settings (not only Kheira's chat start): a copy that was not possible at the
        // start (the pane was not on the app yet) is tried again right before the first act, then no more copies are taken
        const keeper = live.explore ? keptState.get(live.sessionId) : undefined;
        calls.set(call, { live, view, blockedBefore: live.blocked, actAt: now(), keeper });
        if (keeper) await keeper.keep().catch(() => false);
      },
      async after(call, out) {
        const c = calls.get(call);
        if (!c) return;
        const { live, view, blockedBefore, actAt, keeper } = c;
        keeper?.seal();
        if (live.explore && !out.ok) live.features.loaded();
        if (live.explore && live.blocked === blockedBefore) await new Promise((r) => setTimeout(r, o.downloadWaitMs ?? 150)); // the browser says a blocked download a moment late
        if (live.explore && live.blocked > blockedBefore) {
          // the browser itself refused a file download (explore-an-app): the step did not do what it meant, so it is not recorded
          live.refused++;
          return refused("that started a file download, and exploring does not download files, so the browser blocked it");
        }
        if (!out.ok || !view) return;
        if (live.explore) {
          // whatever the click or key press was, if the page is now on another site: go back, and do not keep that step
          const after = (await actor.driver.snapshot().catch(() => undefined)) as ExploreView | undefined;
          if (after && originOf(after.url) && (originOf(after.url) ?? "") !== (originOf(p.app) ?? "")) {
            live.refused++;
            const back = (originOf(view.url) ?? "") === (originOf(p.app) ?? "") ? view.url : p.app;
            await call.act({ kind: "navigate", url: back }).catch(() => undefined);
            const reason = "that led off the app's site, so I went back; exploring stays inside the app";
            return refused(reason, reason);
          }
        }
        const events = agentEvents(call.request, view);
        if (events.length > 0) await service.events(live.sessionId, events, actAt).catch(() => undefined);
      },
    });
  };

  /** Ends one agent session: the data calls first (they link to the steps), then the steps, saved as a skill under `skill`. */
  // The watch is out of `watches` as soon as its end begins, but what it saved is only in `ended` when the save is done: finish() waits for it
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
    // The owner's Watch/Learn Stop on a session Kheira's chat explores ends the WHOLE exploring session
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
      // The steps left over when Kheira's exploring ends (her finish, the time limit) have no goal: saved,
      // they became skills named only after the app ("God's Eye View: God's Eye View") that tested "working" whatever the page did. They
      // are not saved; the agent's own named saves and the feature pass's skills were already kept (w.kept). The owner's Stop still saves.
      const goalless = w.kheira && w.explore && eo.reason !== "owner";
      const res = await service.stop(w.sessionId, eo.save && !goalless && steps > 0, skill);
      if (res.skill) saved.push(res.skill);
    } catch (e) {
      await service.stop(w.sessionId, false).catch(() => undefined);
      if (!(e instanceof LearnError && e.code === "E_BAD_REQUEST")) throw e;
    } finally {
      // however exploring ends, the site's saved state goes back to the copy (nothing is recorded any more here)
      // (a session with no copy is told by the sweep instead)
      const keeper = keptState.get(w.sessionId);
      if (keeper && (await keeper.keep())) stateNotBack = !(await keeper.putBack());
      // the chat keeps its copy for the test runs (explorePort.verify drops it); an agent-started session has no later user of it
      if (!w.kheira) keptState.delete(w.sessionId);
    }
    setCapped(endedPane, w.sessionId, w.paneId, ENDED_CAP);
    // A Watch/Learn that is not exploring (the agent's own) tests what it saved now; an exploring session is tested by the chat
    // after its sweep, in the time that is left (explorePort.verify)
    if (!w.explore && eo.save && eo.reason !== "node_stop") {
      for (const sk of [...w.kept, ...saved]) {
        const t = await service.verify(sk.id, w.paneId, { limitMs: TEST_RUN_MS }).catch(() => undefined);
        if (t) Object.assign(sk, { test: t, test_words: testWords(t) });
      }
    }
    // Tested read ops captured while exploring become kept read ops via LearnOpsService (change/review save path + merge + version bump).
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

  // Exploring on a tab of the owner's browser (the add-on). The add-on gives the page as text (no link addresses, no boxes) and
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
          if (originOf(now) && (originOf(now) ?? "") !== (originOf(live.app.origin) ?? "")) {
            live.refused++;
            const back = (originOf(view.url) ?? "") === (originOf(live.app.origin) ?? "") ? view.url : live.app.origin;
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

  /** Starts that wait for the owner's answer, by pane: a second start on the same pane joins the first, so the owner sees ONE card. */
  const pendingStarts = new Map<string, Promise<unknown>>();
  /** Panes Kheira is starting an Agent Chat exploring on, and which agents they guard (known before the owner answers). */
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

  /** A title that arrived after the watch began names the app now (never when the owner gave the name). */
  const refreshAppName = (w: AgentWatch): void => {
    if (w.nameFixed) return;
    const now = panes.app(w.paneId);
    if (now?.name && (originOf(now.origin) ?? "") === w.app.origin) w.app = { ...w.app, name: now.name };
  };
  const startWatchOnce = async (agent: string, paneId: string, hint: LearnHint, appNameIn: string | undefined, signal: AbortSignal | undefined, so: StartOpts): Promise<unknown> => {
    const isExt = ext?.isExtId(paneId) === true;
    // Exploring works in every mode (the owner asked for it and approves it, and the guard allows only looking around); Watch/Learn and Learn API keep Apprentice only
    const anyMode = hint.explore === true;
    if (!anyMode && ports.mode() !== APPRENTICE_MODE) throw new LearnError("E_NEEDS_APPRENTICE", NEEDS_APPRENTICE_MESSAGE);
    // A start that died half way leaves nothing behind: its recording is stopped before this one begins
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
    // The app's real name: the name given at Open app, else the page title (never just its address), else the host
    const looked = isExt ? await probeTab(paneId, appNameIn?.trim() || found.name || "the app") : undefined;
    const pageTitle = isExt ? looked?.title : await panes.view(paneId).then((v) => v.title, () => undefined);
    const app = { name: appDisplayName({ given: appNameIn, ...(isExt ? { title: pageTitle, pageTitle: found.name } : { title: found.name, pageTitle }), url: found.origin, friendly: isExt }), origin: originOf(found.origin) ?? found.origin };
    const skillName = hint.skill?.trim() || (so.kheira ? app.name : hint.explore ? "Look around" : "Watched steps");
    // 15 minutes unless the minutes are asked for, 30 at most, on every path (explore or watch)
    const limit = o.capMs ?? exploreLimitMs(hint.minutes);
    const minutes = Math.max(1, Math.round(limit / 60_000));
    const machine = cardMachine;
    const task = `learn-rec:${paneId}:${++watchSeq}`;
    const { decision, approval } = approvals.request({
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
      // A tab whose look fails while the card is open withdraws the card and says why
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
    // Only a name the owner gave is fixed; otherwise the app is named after the page's title as it is when each skill is saved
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
      // EVERY explore start takes the copy of the app's saved settings before anything is pressed, whoever started it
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

  // An app_learn call that fails is written to the aux log with its cause (it used to reach the agent as a bare "internal error" and nothing else)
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
  // The agent's skill check-up (app_learn checkup): refile, test-run the safe old skills, merge duplicates, one plain summary.
  // It runs through the agent's own panes (the service's pane port, as the agent), so a pane that is being recorded is left alone.
  const CHECKUP_TOTAL_MS = 150_000; // just under the tool's own 180 s: skills it did not reach are listed, and the owner asks again
  const runCheckup = async (c: AgentLearnCall, app: string | undefined, merge: boolean): Promise<unknown> => {
    if ([...watches.values()].some((w) => w.agents.has(c.agent_id))) throw new LearnError("E_CONFLICT", "you are exploring or watching an app right now: stop that first (app_learn stop), then ask for the skill check-up");
    const open = [...mine(c.agent_id)].filter((id) => !service.recordingOn(id) && !o.recording(id) && ![...watches.values()].some((w) => w.paneId === id));
    const rows = open.flatMap((id) => {
      const a = panes.app(id);
      return a ? [{ pane_id: id, origin: a.origin, name: a.name }] : [];
    });
    const r = await checkupSkills(service, { panes: rows, ...(app ? { app } : {}), ...(merge ? {} : { merge: false }), limitMs: TEST_RUN_MS, totalMs: CHECKUP_TOTAL_MS, ...(c.signal ? { signal: c.signal } : {}) });
    // A test run that stopped on a changed page is handed to the agent: its acts on that pane (or add-on tab) are followed from now on
    for (const h of r.handOver) if (service.repairing(h.pane_id)) o.hookRepair(h.pane_id);
    return { checkup: true, ...r };
  };
  // "delete all learned skills" from Agent Chat: the owner approves it on a card first (the words say a backup is written), then the
  // backup, the archive of every learned skill and (scope all) every machine through sharing (mission/src/learn/delete_all.ts)
  let deleteAsk = 0;
  const runDeleteAll = async (scope: "all" | "here"): Promise<unknown> => {
    const count = (await service.list()).length;
    if (count === 0) return { delete_all: true, deleted: [], message: "There are no learned skills to delete." };
    const where = scope === "all" ? "on every machine" : "on this machine";
    let timedOut = false;
    const ok = await askOwner(approvals, { tag: `learn-delete-all:${++deleteAsk}`, mission: approvals.currentMode()?.mission_id ?? "learn-skills", minion: cardMachine, what: `Delete all ${count} learned skill${count === 1 ? "" : "s"} ${where}? A backup of every one is written first; new skills are then built and test-run again.`, waitMs: o.agentApprovalWaitMs ?? 170_000, onTimeout: () => { timedOut = true; } });
    if (!ok) return { delete_all: true, deleted: [], message: timedOut ? "The owner did not answer the card in time, so no skill was deleted." : "The owner said no, so no skill was deleted." };
    return { delete_all: true, ...(await deleteAllLearned(service, { scope, realm: nodeSkillSync() })) };
  };
  const handlerRun = async (c: AgentLearnCall): Promise<unknown> => {
    if (c.action === "start" && typeof c.app_name === "string" && c.app_name.startsWith(LEARN_HINT_PREFIX)) {
      const d = decodeLearnHint(c.app_name);
      if (d.hint?.checkup) return runCheckup(c, d.app_name, d.hint.merge !== false);
      if (d.hint?.delete_all) return runDeleteAll(d.hint.scope ?? "all");
      // "show me the feature list" is the agent's tool call (any chat path): what was read in the app's own files, stored with the app
      if (d.hint?.seed_list) return { seed_list: true, text: o.seedAnswer(d.app_name ?? "") };
      if (d.hint?.address_vocab) return { address_vocab: true, text: o.vocabAnswer(d.app_name ?? "") };
    }
    const own = mine(c.agent_id);
    const want = c.pane_id && c.pane_id !== "*" ? c.pane_id : undefined;
    if (c.action === "start") {
      // Kheira starts exploring for an Agent Chat (one approval). The agent that still calls start gets that session back: no second card, no conflict.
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
        // The agent says it has mapped the app. Kheira's chat is still to go through the clickable features it saw (one skill each) on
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
        // The answer has the SAME shape as an ended session (session, reason, endpoints, ...): the app_learn tool reads r.endpoints.slice and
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
  return { watches, finished, ended, endedPane, endingNow, keptState, toldState, nameTaken, uniqueName, hookActor, endWatch, startWatch, refreshAppName, handler, seq: () => ++watchSeq };
}
