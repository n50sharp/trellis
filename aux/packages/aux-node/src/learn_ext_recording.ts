// Watch me + Learn API from the browser extension side panel (the add-on recording of the learn wiring, createLearnWiring in
// wire_learn.ts), with Apprentice approval and the 15-min cap. Split out by research/v1.2/03-thermo-nuclear.md item N16 (card n16a).
// Specification: PRD E16-S07 (app drivers as skills), docs/learn-mode.md.
import type { BrowserExtService } from "../../mission/src/browserext/service.ts";
import { APPRENTICE_MODE, LearnError, NEEDS_APPRENTICE_MESSAGE, looksLikeAddress, testWords, type ApiLearnService, type LearnPanePort, type LearnService } from "../../mission/src/learn/index.ts";
import { runApprovalRanOut } from "../../mission/src/assist/approvals.ts";
import type { RunApprovals } from "../../mission/src/trust/run_approvals.ts";
// wire_learn.ts imports this module too: these two are only read when a recording starts, never while the modules load
import { RAN_OUT_MESSAGE, watchLearnApprovalText } from "./wire_learn.ts";

export interface ExtRecordingDeps {
  ext: BrowserExtService | null;
  service: Pick<LearnService, "start" | "stop" | "status" | "events" | "verify">;
  api: Pick<ApiLearnService, "hold" | "status" | "start" | "stop">;
  approvals: RunApprovals;
  /** the node's run-approvals mode (Watch me needs Apprentice) */
  mode: () => string | undefined;
  panes: Pick<LearnPanePort, "app">;
  /** panes whose Learn API start was already approved by the Watch me card (the API start asks no card of its own) */
  preapprovedApi: Set<string>;
  /** looks at the tab before the card goes up (a dead tab costs no card); lateFail settles when it fails after that */
  probeTab: (paneId: string, label: string) => Promise<{ title?: string; lateFail?: Promise<LearnError> }>;
  notAnswering: (label: string, e: unknown) => LearnError;
  now: () => number;
  /** the longest one recording runs (ms) */
  capMs: number;
  /** the machine named on the approval card */
  machine: string;
  /** the most the saved skill's one test run may take (ms) */
  testRunMs: number;
}

export interface ExtRecording {
  api: {
    /** Ends the Watch me of this tab (saved unless `save` is false) and gives the saved skill its one test run there. */
    stop(paneId: string, save?: boolean): Promise<Record<string, unknown>>;
    /** a Watch me runs on this tab */
    holds(paneId: string): boolean;
    /** every Watch me running now, for the clean-up finder */
    sessions(): Array<{ pane_id: string; session_id: string; ends_at: string }>;
  };
  /** the add-on's Learn handler goes and every running cap timer is stopped */
  dispose(): void;
}

export function createExtRecording({ ext, service, api, approvals, mode, panes, preapprovedApi, probeTab, notAnswering, now, capMs, machine, testRunMs }: ExtRecordingDeps): ExtRecording {
  const extRec = new Map<string, { sessionId: string; endsAt: string; timer: ReturnType<typeof setTimeout> }>();
  let recApprovalSeq = 0;
  const stopExtRec = async (paneId: string, save = true): Promise<Record<string, unknown>> => {
    const live = extRec.get(paneId);
    if (!live) throw new LearnError("E_NOT_FOUND", "no Watch me session is running on this tab");
    extRec.delete(paneId);
    clearTimeout(live.timer);
    if (ext) await ext.stopWatchMe(paneId).catch(() => {});
    const res = await service.stop(live.sessionId, save);
    // The saved skill gets its one test run on the same tab
    if (res.skill) {
      // The data-call capture of this tab does not keep the test run's own calls
      const release = api.hold(paneId);
      const t = await service.verify(res.skill.id, paneId, { limitMs: testRunMs }).catch(() => undefined).finally(release);
      if (t) return { ...res, skill: { ...res.skill, test: t, test_words: testWords(t) } } as unknown as Record<string, unknown>;
    }
    return res as unknown as Record<string, unknown>;
  };

  if (ext) {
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
          mode: mode() ?? null,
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
        if (mode() !== APPRENTICE_MODE) throw new LearnError("E_NEEDS_APPRENTICE", NEEDS_APPRENTICE_MESSAGE);
        if (extRec.has(paneId)) throw new LearnError("E_CONFLICT", "already watching you on this tab; stop that one first");
        const found = panes.app(paneId);
        if (!found) throw new LearnError("E_NOT_FOUND", "that tab is not attached");
        const appLabel = ((appName && !looksLikeAddress(appName) ? appName.trim() : "") || found.name || found.origin).slice(0, 60);
        const minutes = Math.max(1, Math.round(capMs / 60_000));
        // The one approval the data-call start joins is registered BEFORE the tab is looked at: a "Record this app's data calls"
        // asked at the same moment must wait for this card, never ask its own (the look made the two race, and the second card hung)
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
          minion: machine,
          what: watchLearnApprovalText(appLabel, machine, minutes),
        });
        // A tab that had not answered when the card went up and then fails withdraws the card and says why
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
        if (mode() !== APPRENTICE_MODE) throw new LearnError("E_NEEDS_APPRENTICE", NEEDS_APPRENTICE_MESSAGE);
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
  return {
    api: {
      stop: stopExtRec,
      holds: (paneId) => extRec.has(paneId),
      sessions: () => [...extRec].map(([pane_id, r]) => ({ pane_id, session_id: r.sessionId, ends_at: r.endsAt })),
    },
    dispose() {
      ext?.setLearnHandler(null);
      for (const live of extRec.values()) clearTimeout(live.timer);
      extRec.clear();
    },
  };
}
