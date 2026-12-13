// Watch me + Learn API from the browser extension side panel (the add-on recording of the learn wiring, createLearnWiring in
// wire_learn.ts), Apprentice mode only and the 15-min cap; no approval card (R210: the owner pressed it). Split out by research/v1.2/03-thermo-nuclear.md item N16 (card n16a).
// Specification: PRD E16-S07 (app drivers as skills), docs/learn-mode.md.
import type { BrowserExtService } from "../../mission/src/browserext/service.ts";
import { APPRENTICE_MODE, LearnError, NEEDS_APPRENTICE_MESSAGE, looksLikeAddress, testWords, type ApiLearnService, type LearnPanePort, type LearnService } from "../../mission/src/learn/index.ts";
import type { RunApprovals } from "../../mission/src/trust/run_approvals.ts";

export interface ExtRecordingDeps {
  ext: BrowserExtService | null;
  service: Pick<LearnService, "start" | "stop" | "status" | "events" | "verify">;
  api: Pick<ApiLearnService, "hold" | "status" | "start" | "stop">;
  approvals: RunApprovals;
  /** the node's run-approvals mode (Watch me needs Apprentice) */
  mode: () => string | undefined;
  panes: Pick<LearnPanePort, "app">;
  /** looks at the tab first: a dead tab is said plainly and nothing starts */
  probeTab: (paneId: string, label: string) => Promise<{ title?: string }>;
  now: () => number;
  /** the longest one recording runs (ms) */
  capMs: number;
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

export function createExtRecording({ ext, service, api, approvals, mode, panes, probeTab, now, capMs, testRunMs }: ExtRecordingDeps): ExtRecording {
  const extRec = new Map<string, { sessionId: string; endsAt: string; timer: ReturnType<typeof setTimeout> }>();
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
        return {
          attached: true,
          pane_id: paneId,
          mode: mode() ?? null,
          cap_ms: capMs,
          api: { learning: apiSessions.length > 0, session: apiSessions[0] ?? null },
          rec: { recording: recSession !== null, session: recSession, ...(recLive ? { ends_at: recLive.endsAt } : {}) },
          approvals: [], // the add-on still reads it; Watch me and data calls ask no card any more (R210)
        };
      },
      async startApi(paneId, appName) {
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
        await probeTab(paneId, appLabel); // v1.0.12: a dead tab is said plainly and nothing starts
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
