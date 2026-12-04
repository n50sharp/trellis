// Binds the Learn API session (apilearn.ts) to the op synthesis, the one check replay and the review card (R75-3):
//   a stopped session -> synthesizeOps -> verify once each in the app's own pane (op_call.ts callOp) -> a review in Agent Chat
//   -> Keep / Drop / Rename + Save -> a new version of app-driver-<slug> through the T1 change path (the `propose` port).
// The node (aux-node wire_services.ts) supplies the pane's page, the T1 proposal path, the skills folder reader and the ledger.
// Nothing here opens a browser, imports a cookie or calls a registry; the only network is the page's own fetch.

import type http from "node:http";
import { handleLearnReviewHttp } from "../assist/learn_review.ts";
import type { ApiLearnService, ApiStoppedEvent } from "./apilearn.ts";
import { LearnOpsService, type LearnOpsPorts, type StoppedSession } from "./ops_review.ts";
import type { PageSession } from "./ops_verify.ts";
import type { OpFetch } from "../../../pane/src/driver/op_call.ts";
import { nodeLearnedOps } from "../../../pane/src/controller/app_ops.ts";
import type { SynthCall, SynthStep } from "./ops_synth.ts";

export interface LearnOpsWireDeps {
  api: Pick<ApiLearnService, "setSynthesizer">;
  /** The pane's CDP page (the same session the capture used), or undefined when the pane is closed. */
  page(paneId: string): PageSession | undefined;
  propose: LearnOpsPorts["propose"];
  existing?: LearnOpsPorts["existing"];
  /** Ledger append (core ledger.append). */
  append(events: Array<{ kind: string; payload: Record<string, unknown>; sensitivity?: string }>): Promise<unknown>;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
  paceMs?: number;
  egressFetch?: OpFetch;
}

export interface LearnOpsWiring {
  ops: LearnOpsService;
  http: { handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<boolean> };
  close(): void;
}

/** What the agent is told when a session ends (its own words to the owner follow the plain-reply rule). */
export function synthSummary(app: string, r: { ops: Array<{ verify: { state: string } }>; seen_not_saved: Array<{ count: number }> }): string {
  if (r.ops.length === 0) return `I did not find anything in ${app} that I can safely look up on my own, so nothing is proposed.`;
  const works = r.ops.filter((o) => o.verify.state === "works").length;
  const writes = r.seen_not_saved.reduce((n, w) => n + w.count, 0);
  return (
    `I found ${r.ops.length} thing${r.ops.length === 1 ? "" : "s"} I can look up in ${app} and tried each once: ${works} worked. ` +
    `${writes ? `I also saw ${writes} action${writes === 1 ? "" : "s"} that change something; those are not saved. ` : ""}` +
    "A card in the chat lets the owner Keep or Drop each one and Save. Tell the owner that, in plain words, and wait for them."
  );
}

export function bindLearnOps(d: LearnOpsWireDeps): LearnOpsWiring {
  const ports: LearnOpsPorts = {
    page: (paneId) => d.page(paneId) ?? null,
    ...(d.existing ? { existing: d.existing } : {}),
    propose: d.propose,
    audit: async (kind, payload) => {
      await d.append([{ kind, payload, sensitivity: "internal" }]);
    },
  };
  const ops = new LearnOpsService({
    ports,
    ...(d.now ? { now: d.now } : {}),
    ...(d.sleep ? { sleep: d.sleep } : {}),
    ...(d.random ? { random: d.random } : {}),
    ...(d.paceMs !== undefined ? { paceMs: d.paceMs } : {}),
    ...(d.egressFetch ? { egressFetch: d.egressFetch } : {}),
    resolveEgressFetch: () => d.egressFetch ?? nodeLearnedOps()?.egressFetch,
  });
  d.api.setSynthesizer(async (e: ApiStoppedEvent) => {
    const s: StoppedSession = {
      session_id: e.session.id,
      pane_id: e.session.pane_id,
      app: e.session.app,
      reason: e.reason,
      calls: e.calls as unknown as SynthCall[],
      steps: e.steps.map((x): SynthStep => ({ index: x.index, kind: x.kind, at: x.at, ...(x.text !== undefined ? { text: x.text } : {}), ...(x.words !== undefined ? { words: x.words } : {}) })),
      ...(e.capture ? { capture_ref: e.capture.ref } : {}),
      ...(e.approvedOrigins?.length ? { approvedOrigins: e.approvedOrigins } : {}),
    };
    const r = await ops.begin(s);
    const works = r.ops.filter((o) => o.verify.state === "works");
    // R117 review 2: say "kept" only when the save really went through, and pass its own words (saved / waiting for the owner's OK)
    let savedOk = false;
    let savedMessage: string | undefined;
    if (e.explore && works.length > 0) {
      for (const o of works) ops.decide(r.id, o.id, { action: "keep" });
      try {
        const v = await ops.save(r.id);
        savedOk = true;
        savedMessage = v.saved?.message;
      } catch {
        savedOk = false;
      }
    }
    return {
      message: synthSummary(e.session.app.name, r),
      review_id: r.id,
      ...(e.explore
        ? { kept: savedOk ? works.map((o) => ({ name: o.id, title: o.title, ...(o.control ? { control: o.control } : {}) })) : [], opsTotal: r.ops.length, ...(savedMessage ? { savedMessage } : {}), ...(works.length > 0 && !savedOk ? { saveFailed: true } : {}) }
        : {}),
    };
  });
  return {
    ops,
    http: { handle: (req, res) => handleLearnReviewHttp(ops, req, res) },
    close() {
      d.api.setSynthesizer(null);
    },
  };
}
