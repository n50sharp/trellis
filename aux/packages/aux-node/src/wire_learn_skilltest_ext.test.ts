// D96 (rework): the one test run of a skill saved by Watch/Learn on a browser add-on tab (pane x-*) must see the page's named elements.
// The add-on's snapshot is page text ("[e1] button "Compose""), so the wiring reads the elements out of that text; before, an add-on tab
// showed no elements at all and every skill saved there was marked "not working yet: Step 1: ... not found" although it worked.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createRunApprovals } from "../../mission/src/trust/run_approvals.ts";
import { BrowserExtService } from "../../mission/src/browserext/service.ts";
import type { WsConn } from "../../mission/src/browserext/ws.ts";
import { createLearnWiring, extPaneRefs } from "./wire_learn.ts";

const tick = (ms = 5): Promise<void> => new Promise((r) => setTimeout(r, ms));
const URL0 = "https://mail.example/inbox";

function snapText(names: string[]): string {
  return [
    "Page: Inbox",
    `URL: ${URL0}`,
    "Viewport: 1280x800 CSS px (x and y clicks use these units)",
    "",
    "Interactive elements:",
    ...names.map((n, i) => `[e${i + 1}] button "${n}"`),
  ].join("\n");
}

function setup(names: string[]) {
  const state = fs.mkdtempSync(path.join(os.tmpdir(), "learn-d96-ext-"));
  const approvals = createRunApprovals();
  const acts: Array<Record<string, unknown>> = [];
  let onEvent: ((ev: Record<string, unknown>) => void) | null = null;
  let handler: { startRec(p: string, n: string, a?: string): Promise<Record<string, unknown>>; stopRec(p: string, save?: boolean): Promise<Record<string, unknown>> } | null = null;
  let shown = names;
  const fakeExt = {
    isExtId: (id: string) => id.startsWith("x-"),
    list: () => [{ pane_id: "x-11", title: "Inbox", app: "Inbox", url: URL0 }],
    setLearnHandler: (h: typeof handler) => {
      handler = h;
    },
    startWatchMe: async (_p: string, cb: (ev: Record<string, unknown>) => void) => {
      onEvent = cb;
    },
    stopWatchMe: async () => {},
    startNetCapture: async () => {},
    stopNetCapture: async () => ({ seen: 0, dropped: {}, calls: [] }),
    snapshot: async () => ({ text: snapText(shown), url: URL0, title: "Inbox" }),
    act: async (_p: string, _as: string, req: Record<string, unknown>) => {
      acts.push(req);
      return { ok: true, result: "ok", summary: "done" };
    },
  };
  const w = createLearnWiring({ controller: null, browserExt: fakeExt as never, stateDir: state, append: async () => {}, settleMs: 0, approvals, mode: () => "advisor", machine: () => "ryzen" })!;
  assert.ok(w);
  const watched = async (name: string, clicked: string): Promise<Record<string, unknown>> => {
    const rec = handler!.startRec("x-11", name, "Inbox");
    for (let i = 0; i < 100 && approvals.pending().length < 1; i++) await tick();
    assert.ok(approvals.decide(approvals.pending()[0]!.id, "approve", "owner"));
    await rec;
    onEvent!({ type: "down", x: 40, y: 20, button: "left", clicks: 1, vw: 1280, vh: 800, url: URL0, target: { role: "button", name: clicked } });
    await tick(20);
    return handler!.stopRec("x-11", true);
  };
  return { w, acts, watched, hide: (n: string): void => void (shown = shown.filter((x) => x !== n)) };
}

test("D96: a skill saved by Watch/Learn on an add-on tab is test-run on that tab and marked working (the tab's elements are seen)", async () => {
  const t = setup(["Compose", "Refresh"]);
  try {
    const res = (await t.watched("Open compose", "Compose")) as { skill?: { test?: { status: string }; test_words?: string } };
    assert.equal(res.skill?.test?.status, "working", `got ${JSON.stringify(res.skill)}`);
    assert.match(res.skill?.test_words ?? "", /^working/);
    // the step was found by name and pressed by the add-on's own ref, once
    const clicks = t.acts.filter((a) => a["kind"] === "click");
    assert.equal(clicks.length, 1);
    assert.equal(clicks[0]!["ref"], "e1");
  } finally {
    t.w.close();
  }
});

test("D96: on an add-on tab a button that is really gone still gives 'not working yet' with the reason and what the page shows", async () => {
  const t = setup(["Compose", "Refresh"]);
  try {
    // the owner clicked a button the page does not show any more at test time
    const res = (await t.watched("Open archive", "Archive")) as { skill?: { test?: { status: string; reason?: string } } };
    assert.equal(res.skill?.test?.status, "not_working");
    assert.match(res.skill?.test?.reason ?? "", /Archive not found/);
    assert.match(res.skill?.test?.reason ?? "", /button "Compose"/);
    assert.equal(t.acts.filter((a) => a["kind"] === "click").length, 0);
  } finally {
    t.w.close();
  }
});

test("extPaneRefs reads the add-on's page text into named elements with their on/off state", () => {
  const refs = extPaneRefs(
    [
      "Page: App",
      "Interactive elements:",
      '[e1] button "Layers" (expanded)',
      '[e2] switch "Live flights" (checked)',
      '[e3] checkbox "Say \\"hi\\""',
      "[e4] link",
      "Text:",
      '[e9] button "not an element line"',
    ].join("\n"),
  );
  assert.deepEqual(
    refs.map((r) => [r.ref, r.role, r.name]),
    [
      ["e1", "button", "Layers"],
      ["e2", "switch", "Live flights"],
      ["e3", "checkbox", 'Say "hi"'],
      ["e4", "link", ""],
    ],
  );
  assert.equal(refs[1]!.checked, true);
  assert.equal(refs[0]!.checked, undefined);
});

// The REAL add-on service (BrowserExtService) over a fake socket that answers like the add-on: a page read gives the same text the agent's
// pane_snapshot shows, an act is done, the Watch me start and stop are accepted. The skill is saved by Watch me and test-run on the tab.
test("D96: through the real add-on service, a skill saved on an attached tab is test-run on it and marked working", async () => {
  const state = fs.mkdtempSync(path.join(os.tmpdir(), "learn-d96-real-"));
  const ext = new BrowserExtService({ nodeId: "node-1" });
  const { ticket } = ext.issueTicket();
  const { session_token } = ext.pair(ticket);
  const sent: Array<Record<string, unknown>> = [];
  let onMsg: (text: string) => void = () => {};
  let closed = false;
  const reply = (m: Record<string, unknown>): void => {
    const base = { req_id: m["req_id"], tab_id: m["tab_id"], ok: true };
    setImmediate(() => {
      switch (m["type"]) {
        case "snapshot":
          return onMsg(JSON.stringify({ ...base, type: "snapshot_result", result: { text: snapText(["Compose", "Refresh"]), url: URL0, title: "Inbox" } }));
        case "act":
          return onMsg(JSON.stringify({ ...base, type: "act_result", result: "ok" }));
        case "learn_rec_start":
          return onMsg(JSON.stringify({ ...base, type: "learn_rec_start_result" }));
        case "learn_rec_stop":
          return onMsg(JSON.stringify({ ...base, type: "learn_rec_stop_result" }));
      }
    });
  };
  const ws: WsConn = {
    send(text: string) {
      if (closed) return false;
      const m = JSON.parse(text) as Record<string, unknown>;
      sent.push(m);
      reply(m);
      return true;
    },
    close() {
      closed = true;
    },
    get closed() {
      return closed;
    },
    onMessage(fn) {
      onMsg = fn;
    },
    onClose() {},
  };
  ext.connect(session_token, ws);
  const hello = (m: Record<string, unknown>): void => onMsg(JSON.stringify(m));
  hello({ type: "hello", ext_version: "0.1.0", browser: "chrome", caps: ["shot", "learn"] });
  hello({ type: "tab_attached", tab: { tab_id: 7, title: "Inbox", url: URL0 } });
  const paneId = ext.list()[0]!.pane_id;
  const approvals = createRunApprovals();
  const w = createLearnWiring({ controller: null, browserExt: ext, stateDir: state, append: async () => {}, settleMs: 0, approvals, mode: () => "advisor", machine: () => "ryzen" })!;
  try {
    const h = ext.learnHandler()!;
    const rec = h.startRec(paneId, "Open compose", "Inbox");
    for (let i = 0; i < 100 && approvals.pending().length < 1; i++) await tick();
    assert.ok(approvals.decide(approvals.pending()[0]!.id, "approve", "owner"));
    await rec;
    hello({ type: "learn_rec_event", tab_id: 7, event: { type: "down", x: 40, y: 20, button: "left", clicks: 1, vw: 1280, vh: 800, url: URL0, target: { role: "button", name: "Compose" } } });
    await tick(20);
    const res = (await h.stopRec(paneId, true)) as { skill?: { test?: { status: string }; test_words?: string } };
    assert.equal(res.skill?.test?.status, "working", `got ${JSON.stringify(res.skill)}`);
    assert.match(res.skill?.test_words ?? "", /^working/);
    const acts = sent.filter((m) => m["type"] === "act").map((m) => m["action"] as Record<string, unknown>);
    assert.equal(acts.filter((a) => a["kind"] === "click").length, 1, JSON.stringify(acts));
    // the page was read for the test run (the learn view asked the add-on for the tab's elements)
    assert.ok(sent.some((m) => m["type"] === "snapshot"));
  } finally {
    w.close();
  }
});
