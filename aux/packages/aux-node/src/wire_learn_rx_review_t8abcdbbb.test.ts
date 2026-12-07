// Review t_8abcdbbb (independent reviewer) repro, turned around by card t_13f3b8df (v1.0.12 item 3): Learn API / Watch-Learn on Ryzen's
// attached add-on tab, wired as on the node. A tab that answers nothing costs no approval card and says why; a live tab records the owner's steps.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createRunApprovals } from "../../mission/src/trust/run_approvals.ts";
import { runApprovalMessage } from "../../mission/src/assist/approvals.ts";
import { createLearnWiring } from "./wire_learn.ts";

type Handler = {
  startApi(paneId: string, appName?: string): Promise<Record<string, unknown>>;
  startRec(paneId: string, name: string, appName?: string): Promise<Record<string, unknown>>;
  status(paneId: string): Promise<Record<string, unknown>> | Record<string, unknown>;
  stopRec?(paneId: string, save?: boolean): Promise<unknown>;
};

function rig(o: { dead: boolean }) {
  const state = fs.mkdtempSync(path.join(os.tmpdir(), "rv-t8a-"));
  const approvals = createRunApprovals();
  let handler: Handler | null = null;
  const seen = { netStart: 0, watchStart: 0, snapshot: 0 };
  // the evidence's tab: x-225253142-a43f73, listed as attached, its pipe gives EPIPE (overnight-7dec.md) -> the add-on never answers
  const fail = async (): Promise<never> => {
    throw new Error("the browser did not answer in 30 s");
  };
  const fakeExt = {
    isExtId: (id: string) => id.startsWith("x-"),
    list: () => [{ pane_id: "x-225253142-a43f73", title: "God's Eye View", app: "God's Eye View", url: "http://127.0.0.1:42003/" }],
    listFor: () => [],
    setLearnHandler: (h: Handler) => void (handler = h),
    startWatchMe: async () => {
      seen.watchStart++;
      if (o.dead) await fail();
    },
    stopWatchMe: async () => {},
    startNetCapture: async () => {
      seen.netStart++;
      if (o.dead) await fail();
    },
    stopNetCapture: async () => ({ seen: 0, dropped: {}, calls: [] }),
    snapshot: async () => {
      seen.snapshot++;
      if (o.dead) return fail();
      return { text: "Page: God's Eye View\n[e1] button \"Live Flights\"", url: "http://127.0.0.1:42003/", title: "God's Eye View" };
    },
    act: async () => ({ ok: true, result: "ok", summary: "done" }),
  };
  const w = createLearnWiring({ controller: null, browserExt: fakeExt as never, stateDir: state, append: async () => {}, settleMs: 0, approvals, mode: () => "advisor", machine: () => "NGOM-RYZEN5800X" })!;
  return { w, approvals, h: () => handler!, seen };
}

const waitPending = async (approvals: ReturnType<typeof createRunApprovals>, n: number) => {
  for (let i = 0; i < 200 && approvals.pending().length < n; i++) await new Promise((r) => setTimeout(r, 5));
};

test("dead add-on tab: 'Record this app's data calls' asks NO card, says plainly why, and a retry asks none either", async () => {
  const r = rig({ dead: true });
  try {
    const results: string[] = [];
    for (let attempt = 1; attempt <= 3; attempt++) {
      results.push(await r.h().startApi("x-225253142-a43f73", "God's Eye View").then(() => "started", (e: { code?: string; message?: string }) => `${e.code}: ${e.message}`));
      assert.equal(r.approvals.pending().length, 0, `attempt ${attempt}: no card for a start that cannot work`);
    }
    assert.ok(results.every((x) => x.startsWith("E_NOT_FOUND: cannot look at the app's network: the browser did not answer in 30 s")), JSON.stringify(results));
    assert.ok(results.every((x) => /I did not ask for your approval and nothing was recorded/.test(x)), JSON.stringify(results));
    assert.equal(r.w.api.status().learning, false);
  } finally {
    r.w.close();
  }
});

test("dead add-on tab: the add-on Watch/Learn (startRec) asks no card and says the tab is not answering", async () => {
  const r = rig({ dead: true });
  try {
    const got = await r.h().startRec("x-225253142-a43f73", "Learned task", "God's Eye View").then(() => "started", (e: { code?: string; message?: string }) => `${e.code}: ${e.message}`);
    assert.match(got, /^E_UNAVAILABLE: your browser tab with God's Eye View is not answering/);
    assert.equal(r.approvals.pending().length, 0);
    assert.equal(r.seen.watchStart, 0);
  } finally {
    r.w.close();
  }
});

test("live add-on tab through the add-on route: one 'Watch your steps' card, and the owner's clicks on the tab are listened to", async () => {
  const r = rig({ dead: false });
  try {
    const p = r.h().startRec("x-225253142-a43f73", "Learned task", "God's Eye View");
    await waitPending(r.approvals, 1);
    const card = r.approvals.pending()[0]!;
    assert.match(card.what, /^Watch your steps and record/);
    r.approvals.decide(card.id, "approve", "owner");
    await p;
    assert.equal(r.seen.watchStart, 1);
    assert.equal(r.approvals.pending().length, 0);
  } finally {
    await r.h().stopRec?.("x-225253142-a43f73", false).catch(() => undefined);
    r.w.close();
  }
});
