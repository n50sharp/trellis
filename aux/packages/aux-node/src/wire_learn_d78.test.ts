// D77/D78/D74 (Kheira v1.0.3): exploring asks the owner once (the agent's own start joins Kheira's), a card nobody answers is withdrawn,
// exploring runs on the add-on tab the owner sees (guard + steps through the pane_act wrap), the agent cannot open a hidden pane while
// exploring, and the skill is filed under the app's real name. Real LearnService + skills store in temp dirs, real run approvals.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createRunApprovals } from "../../mission/src/trust/run_approvals.ts";
import { exploreClosing } from "../../mission/src/assist/explore_chat.ts";
import { extActWrapFor, type ExtActCall } from "./browser_ext.ts";
import { agentLearn, createLearnWiring, learnPanePort, nodeExploreSession, type LearnPaneController } from "./wire_learn.ts";
import { RefStore, linkTarget, renderSnapshot, type SnapshotElementInput } from "../../pane/src/driver/snapshot.ts";

type Handler = (p: Record<string, unknown>) => void;
const hint = (h: Record<string, unknown>): string => `wl1:${JSON.stringify(h)}`;
const tick = (ms = 5): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** An app pane with the REAL pane driver snapshot shape (RefStore + renderSnapshot), owned by "coder". */
function appPane(o: { listTitle?: string; pageTitle?: string; app?: string } = {}) {
  const handlers = new Map<string, Set<Handler>>();
  const app = o.app ?? "http://shop.test:8080";
  let url = `${app}/orders`;
  const scope = { paneId: "p1", leaseId: "l1", frameId: "main", documentGeneration: 1 };
  const store = new RefStore();
  const box = (x: number) => ({ x, y: 10, w: 60, h: 30 });
  const nodes: SnapshotElementInput[] = [
    { backendDOMNodeId: 1, role: "menuitem", name: "Reports", box: box(10), point: { x: 40, y: 25 } },
    { backendDOMNodeId: 2, role: "searchbox", name: "Search orders", box: box(110) },
    { backendDOMNodeId: 3, role: "button", name: "Delete", box: box(330) },
    { backendDOMNodeId: 8, role: "link", name: "Quarterly numbers", tagName: "a", href: linkTarget("/reports/q3", url), box: box(770) },
  ];
  const page = {
    send: async (): Promise<unknown> => ({}),
    on: (m: string, h: Handler): (() => void) => {
      if (!handlers.has(m)) handlers.set(m, new Set());
      handlers.get(m)!.add(h);
      return () => void handlers.get(m)?.delete(h);
    },
  };
  const acts: unknown[] = [];
  const actor = {
    driver: {
      snapshot: async () => {
        const minted = store.replace(scope, nodes);
        if (!minted.ok) throw new Error("no refs");
        return renderSnapshot({ url, title: o.pageTitle ?? "Orders", viewport: { w: 1280, h: 720 }, nodes, headings: [], text: "" }, minted.refs, scope);
      },
    },
    act: async (req: unknown): Promise<{ ok: boolean; result?: string; summary: string }> => {
      acts.push(req);
      if ((req as { kind?: string }).kind === "navigate") url = (req as { url: string }).url;
      return { ok: true, result: "ok", summary: "done" };
    },
  };
  const pane = { app, actor, page };
  const ctl: LearnPaneController = {
    list: (agent) => (agent && agent !== "coder" ? [] : [{ pane_id: "p1", title: o.listTitle ?? "Shop", app, agent_id: "coder", source: "owner_open_app", in_canvas: "main" }]),
    get: (id) => (id === "p1" ? pane : undefined),
  };
  return { ctl, actor, original: actor.act, acts };
}

function setup(o: { controller?: LearnPaneController | null; browserExt?: unknown; agentApprovalWaitMs?: number; pane?: Parameters<typeof appPane>[0] } = {}) {
  delete process.env["TRELLIS_SHARED_SKILLS_DIR"];
  const state = fs.mkdtempSync(path.join(os.tmpdir(), "learn-d78-"));
  const pane = appPane(o.pane);
  const approvals = createRunApprovals();
  const w = createLearnWiring({
    controller: o.controller === undefined ? pane.ctl : o.controller,
    ...(o.browserExt !== undefined ? { browserExt: o.browserExt as never } : {}),
    downloadWaitMs: 20,
    stateDir: state,
    append: async () => {},
    settleMs: 0,
    approvals,
    mode: () => "advisor",
    machine: () => "effibit01",
    closePollMs: 20,
    ...(o.agentApprovalWaitMs !== undefined ? { agentApprovalWaitMs: o.agentApprovalWaitMs } : {}),
  })!;
  assert.ok(w);
  const port = nodeExploreSession()!;
  assert.ok(port);
  const waitCard = async (n = 1) => {
    for (let i = 0; i < 100 && approvals.pending().length < n; i++) await tick();
    return approvals.pending();
  };
  return { state, pane, approvals, w, port, waitCard };
}

test("D77: ONE approval: the agent's own start while Kheira's is pending joins it; later starts get the running session", async () => {
  const t = setup();
  try {
    const kheira = t.port.start({ pane_id: "p1", minutes: 5, agent: "missioner" });
    const cards = await t.waitCard();
    assert.equal(cards.length, 1);
    const agent = agentLearn({ action: "start", agent_id: "missioner", pane_id: "p1", app_name: hint({ explore: true }) }) as Promise<Record<string, any>>;
    await tick(30);
    assert.equal(t.approvals.pending().length, 1, "the agent's start adds no card");
    assert.ok(t.approvals.decide(cards[0]!.id, "approve", "owner"));
    const [st, a] = await Promise.all([kheira, agent]);
    assert.equal(a["already_running"], true);
    assert.equal(a["watch"]["id"], st.session_id);
    // again: the running session, no card, no conflict
    const again = (await agentLearn({ action: "start", agent_id: "missioner", pane_id: "p1", app_name: hint({ explore: true }) })) as Record<string, any>;
    assert.equal(again["already_running"], true);
    assert.equal(again["watch"]["id"], st.session_id);
    assert.equal(t.approvals.pending().length, 0);
    // the chat's agent can save and stop that session
    assert.equal((await t.pane.actor.act({ kind: "click", ref: "e1" })).ok, true);
    const kept = (await agentLearn({ action: "stop", agent_id: "missioner", pane_id: "p1", app_name: hint({ keep: true, skill: "Open the reports" }) })) as { saved: { title: string } };
    assert.equal(kept.saved.title, "Shop: Open the reports");
    await t.pane.actor.act({ kind: "click", ref: "e2" });
    const out = (await agentLearn({ action: "stop", agent_id: "missioner", pane_id: "p1", app_name: hint({ skill: "Search" }) })) as { watch: { saved: Array<{ title: string }> } };
    assert.deepEqual(out.watch.saved.map((s) => s.title), ["Shop: Search"]);
    // R110b: the agent's stop keeps its own skill but leaves the session to Kheira (the sweep), which is told the agent is done
    assert.equal(t.port.status(st.session_id).active, false);
    const end = await t.port.finish(st.session_id);
    assert.deepEqual(end.saved.map((x) => x.title), ["Shop: Open the reports", "Shop: Search"]);
    assert.equal(t.port.status(st.session_id).active, false);
  } finally {
    t.w.close();
  }
});

test("D77: a start nobody answers in time is withdrawn (E_TIMEOUT, card cancelled), and a retry asks once and works", async () => {
  const t = setup({ agentApprovalWaitMs: 30 });
  try {
    const first = agentLearn({ action: "start", agent_id: "coder", pane_id: "p1", app_name: hint({ explore: true, minutes: 3 }) });
    const [card] = await t.waitCard();
    await assert.rejects(first, (e: { code?: string }) => e.code === "E_TIMEOUT");
    assert.equal(t.approvals.pending().length, 0);
    assert.equal(t.approvals.list().find((r) => r.id === card!.id)?.state, "cancelled");
    assert.equal(t.approvals.decide(card!.id, "approve", "owner"), false, "a late approve of the withdrawn card does nothing");
    // retry: one card, approved in time
    const retry = agentLearn({ action: "start", agent_id: "coder", pane_id: "p1", app_name: hint({ explore: true, minutes: 3 }) });
    const cards = await t.waitCard();
    assert.equal(cards.length, 1);
    assert.ok(t.approvals.decide(cards[0]!.id, "approve", "owner"));
    const s = (await retry) as { watch: { explore: boolean } };
    assert.equal(s.watch.explore, true);
    await agentLearn({ action: "stop", agent_id: "coder", pane_id: "p1", app_name: hint({ save: false }) });
  } finally {
    t.w.close();
  }
});

test("D77: a start whose chat stops (abort) while waiting is withdrawn (E_DENIED, card cancelled), and a retry works", async () => {
  const t = setup();
  try {
    const ac = new AbortController();
    const first = agentLearn({ action: "start", agent_id: "coder", pane_id: "p1", app_name: hint({ explore: true }), signal: ac.signal });
    const [card] = await t.waitCard();
    ac.abort();
    await assert.rejects(first, (e: { code?: string }) => e.code === "E_DENIED");
    assert.equal(t.approvals.pending().length, 0);
    assert.equal(t.approvals.list().find((r) => r.id === card!.id)?.state, "cancelled");
    assert.equal(t.approvals.decide(card!.id, "approve", "owner"), false);
    const retry = agentLearn({ action: "start", agent_id: "coder", pane_id: "p1", app_name: hint({ explore: true }) });
    const cards = await t.waitCard();
    assert.equal(cards.length, 1);
    assert.ok(t.approvals.decide(cards[0]!.id, "approve", "owner"));
    await retry;
  } finally {
    t.w.close();
  }
});

test("D77: a second start on the same pane joins the first (one card)", async () => {
  const t = setup();
  try {
    const a = agentLearn({ action: "start", agent_id: "coder", pane_id: "p1", app_name: hint({ explore: true }) }) as Promise<Record<string, any>>;
    await t.waitCard();
    const b = agentLearn({ action: "start", agent_id: "coder", pane_id: "p1", app_name: hint({ explore: true }) }) as Promise<Record<string, any>>;
    await tick(30);
    const cards = t.approvals.pending();
    assert.equal(cards.length, 1);
    assert.ok(t.approvals.decide(cards[0]!.id, "approve", "owner"));
    const [ra, rb] = await Promise.all([a, b]);
    assert.equal(ra["watch"]["id"], rb["watch"]["id"]);
  } finally {
    t.w.close();
  }
});

const EXT_TEXT = 'Page: God\'s Eye View\nURL: http://127.0.0.1:42003/\nViewport: 1280x800 CSS px\n\nInteractive elements:\n[e1] link "Machines"\n[e2] button "Delete all"\n[e3] link "report.pdf"\n[e4] searchbox "Search"';

function fakeExt(title = "God's Eye View") {
  const tab = { pane_id: "x-7-abcdef", title, app: "127.0.0.1", url: "http://127.0.0.1:42003/", in_canvas: "none" as const };
  const ext = {
    isExtId: (id: string) => /^x-[A-Za-z0-9_-]+-[0-9a-f]{6}$/.test(id),
    list: () => [tab],
    listFor: () => [],
    missionOfAgent: () => undefined,
    snapshot: async () => ({ text: EXT_TEXT, url: tab.url }),
    act: async () => ({ ok: true, result: "ok", summary: "done" }),
    startNetCapture: async () => {},
    stopNetCapture: async () => ({ seen: 0, dropped: {}, calls: [] }),
    startWatchMe: async () => {},
    stopWatchMe: async () => {},
    setLearnHandler: () => {},
  };
  return { ext, tab };
}

test("D78: exploring on an add-on tab: one card, the tab's pane_act is wrapped (guard + steps), off-site goes back, finish saves under the app name", async () => {
  const f = fakeExt();
  const t = setup({ controller: null, browserExt: f.ext });
  try {
    const rows = await t.port.panes();
    const row = rows.find((r) => r.pane_id === "x-7-abcdef");
    assert.ok(row && row.via_addon === true, JSON.stringify(rows));
    const go = t.port.start({ pane_id: "x-7-abcdef", minutes: 5, agent: "missioner" });
    const cards = await t.waitCard();
    assert.equal(cards.length, 1);
    assert.match(cards[0]!.what, /God's Eye View/);
    assert.ok(t.approvals.decide(cards[0]!.id, "approve", "owner"));
    const st = await go; // no E_UNAVAILABLE on a browser tab any more
    assert.equal(st.app, "God's Eye View");
    const wrap = extActWrapFor("x-7-abcdef");
    assert.ok(wrap, "the tab's pane_act is wrapped while exploring runs");

    const ran: Array<Record<string, unknown> | undefined> = [];
    let leave = false;
    const call = (request: Record<string, unknown>): ExtActCall => ({
      paneId: "x-7-abcdef",
      agentId: "missioner",
      request,
      opts: undefined,
      run: async (req) => {
        ran.push(req);
        if (leave && (req ?? request)["kind"] === "click") f.tab.url = "https://other.example/away";
        if ((req ?? request)["kind"] === "navigate") f.tab.url = String((req ?? request)["url"]);
        return { ok: true, step: 1, kind: "click", summary: "done" };
      },
    });

    const ok = (await wrap!(call({ kind: "click", ref: "@e1" }))) as { ok: boolean };
    assert.equal(ok.ok, true);
    assert.equal(ran.length, 1);
    assert.equal(ran[0]!["ref"], "e1", "@e1 is read as e1");
    assert.equal(t.w.service.status(st.session_id).steps, 1);

    const del = (await wrap!(call({ kind: "click", ref: "e2" }))) as { ok: boolean; error: { code: string } };
    assert.equal(del.ok, false);
    assert.equal(del.error.code, "E_EXPLORE_REFUSED");
    assert.equal(ran.length, 1, "a refused act never runs");
    const pdf = (await wrap!(call({ kind: "click", ref: "e3" }))) as { ok: boolean; error: { code: string } };
    assert.equal(pdf.ok, false);
    assert.equal(pdf.error.code, "E_EXPLORE_REFUSED");
    assert.equal(ran.length, 1);

    const br = (await wrap!(call({ kind: "click", ref: "[e1]" }))) as { ok: boolean };
    assert.equal(br.ok, true, "[e1] is read as e1");
    assert.equal(ran.length, 2);
    assert.equal(ran[1]!["ref"], "e1");

    leave = true;
    const off = (await wrap!(call({ kind: "click", ref: "e1" }))) as { ok: boolean; error: { code: string } };
    leave = false;
    assert.equal(off.ok, false);
    assert.equal(off.error.code, "E_EXPLORE_REFUSED");
    const navs = ran.filter((r) => r?.["kind"] === "navigate");
    assert.equal(navs.length, 1, JSON.stringify(ran));
    assert.ok(String(navs[0]!["url"]).startsWith("http://127.0.0.1:42003"), String(navs[0]!["url"]));

    // a skill saved by name while exploring is filed under the app's name
    const kept = await t.w.service.cut(st.session_id, "Open machines");
    assert.equal(kept.skill.app.name, "God's Eye View");
    await wrap!(call({ kind: "click", ref: "e1" }));
    const end = await t.port.finish(st.session_id);
    // v1.0.12 (card t_13f3b8df item 6): the click left over has no goal, so no skill named only after the app is saved
    assert.ok(!end.saved.some((s) => s.name === "God's Eye View"), JSON.stringify(end.saved));
    const list = await t.w.service.list();
    assert.ok(list.length >= 1 && list.every((x) => x.app.name === "God's Eye View" && x.name !== "God's Eye View"), JSON.stringify(list.map((x) => x.title)));
    assert.equal(extActWrapFor("x-7-abcdef"), undefined, "the wrap is removed when exploring ends");
  } finally {
    t.w.close();
  }
});

test("D78b: an add-on tab titled by its address (127.0.0.1:42003) is filed under the page title of the snapshot, not the host", async () => {
  const f = fakeExt("127.0.0.1:42003");
  const t = setup({ controller: null, browserExt: f.ext });
  try {
    const go = t.port.start({ pane_id: "x-7-abcdef", minutes: 5, agent: "missioner" });
    const cards = await t.waitCard();
    assert.match(cards[0]!.what, /God's Eye View/);
    assert.doesNotMatch(cards[0]!.what, /127\.0\.0\.1:42003/);
    assert.ok(t.approvals.decide(cards[0]!.id, "approve", "owner"));
    const st = await go;
    assert.equal(st.app, "God's Eye View");
    await extActWrapFor("x-7-abcdef")!({ paneId: "x-7-abcdef", agentId: "missioner", request: { kind: "click", ref: "e1" }, opts: undefined, run: async () => ({ ok: true, step: 1, kind: "click", summary: "done" }) });
    // v1.0.12 (item 6): leftovers are not saved, so the filing is checked on a skill saved by name while exploring
    const kept = await t.w.service.cut(st.session_id, "Open machines");
    assert.equal(kept.skill.app.name, "God's Eye View");
    const end = await t.port.finish(st.session_id);
    assert.ok(!end.saved.some((s) => s.name === "God's Eye View"), JSON.stringify(end.saved));
    const list = await t.w.service.list();
    assert.ok(list.length >= 1, "the named skill is kept");
    for (const x of list) assert.equal(x.app.name, "God's Eye View");
  } finally {
    t.w.close();
  }
});

test("D78: while exploring runs for the chat's agent its pane_open is refused ; the owner's Open app is not refused; others may open; all put back after", async () => {
  const base = appPane();
  const opened: unknown[] = [];
  const ctl = { ...base.ctl, open: async (p: Record<string, unknown>) => (opened.push(p), { pane: { pane_id: "p9" } }) } as LearnPaneController & { open(p: Record<string, unknown>): Promise<unknown> };
  const originalOpen = ctl.open;
  const ownBefore = Object.prototype.hasOwnProperty.call(ctl, "open");
  const t = setup({ controller: ctl });
  let closed = false;
  try {
    const go = t.port.start({ pane_id: "p1", minutes: 5, agent: "missioner" });
    const [card] = await t.waitCard();
    assert.ok(t.approvals.decide(card!.id, "approve", "owner"));
    const st = await go;
    await assert.rejects(ctl.open({ agentId: "missioner", url: "http://x" }), (e: { code?: string; message?: string }) => e.code === "E_FORBIDDEN" && /exploring/.test(e.message ?? "") && (e.message ?? "").includes("p1"));
    assert.equal(opened.length, 0);
    // D78b: the OWNER's Open app (and an overlord open_app) carries the owner stamp: it opens on the same machine while exploring runs
    await ctl.open({ agentId: "missioner", url: "http://x", stamp: { source: "owner_open_app", url: "http://x", title: "x", opened_by: "owner" }, trellisOnly: true });
    assert.equal(opened.length, 1);
    opened.length = 0;
    // a stamp the agent writes itself that is not the owner's does not lift the refusal
    await assert.rejects(ctl.open({ agentId: "missioner", url: "http://x", stamp: { source: "mission_task" } }), (e: { code?: string }) => e.code === "E_FORBIDDEN");
    assert.equal(opened.length, 0);
    await ctl.open({ agentId: "other", url: "http://x" });
    assert.equal(opened.length, 1);
    await t.port.finish(st.session_id);
    await ctl.open({ agentId: "missioner", url: "http://x" });
    assert.equal(opened.length, 2);
    t.w.close();
    closed = true;
    assert.equal(ctl.open, originalOpen);
    assert.equal(Object.prototype.hasOwnProperty.call(ctl, "open"), ownBefore);
    await ctl.open({ agentId: "missioner", url: "http://x" });
    assert.equal(opened.length, 3);
  } finally {
    if (!closed) t.w.close();
  }
});

test("D74/D78: a pane titled with its address is filed under its page title; a real pane title wins over the page title", async () => {
  {
    const t = setup({ pane: { listTitle: "127.0.0.1:42003", pageTitle: "God's Eye View", app: "http://127.0.0.1:42003" } });
    try {
      const go = t.port.start({ pane_id: "p1", minutes: 5, agent: "missioner" });
      const [card] = await t.waitCard();
      assert.doesNotMatch(card!.what, /127\.0\.0\.1:42003/);
      assert.ok(t.approvals.decide(card!.id, "approve", "owner"));
      const st = await go;
      assert.equal(st.app, "God's Eye View");
      await t.pane.actor.act({ kind: "click", ref: "e1" });
      // v1.0.12 (item 6): leftovers are not saved: the filing is checked on a skill saved by name while exploring
      await t.w.service.cut(st.session_id, "Open machines");
      const end = await t.port.finish(st.session_id);
      const list = await t.w.service.list();
      assert.ok(list.length >= 1);
      for (const x of list) assert.equal(x.app.name, "God's Eye View");
      const closing = exploreClosing(st.app, end);
      assert.match(closing, /God's Eye View/);
      assert.doesNotMatch(closing, /127\.0\.0\.1:42003/);
    } finally {
      t.w.close();
    }
  }
  {
    const t = setup({ pane: { listTitle: "Mission Control", pageTitle: "Dashboard - home" } });
    try {
      const go = t.port.start({ pane_id: "p1", minutes: 5, agent: "missioner" });
      const [card] = await t.waitCard();
      assert.ok(t.approvals.decide(card!.id, "approve", "owner"));
      const st = await go;
      assert.equal(st.app, "Mission Control");
      await t.pane.actor.act({ kind: "click", ref: "e1" });
      await t.w.service.cut(st.session_id, "Open machines");
      await t.port.finish(st.session_id);
      const list = await t.w.service.list();
      assert.ok(list.length >= 1);
      for (const x of list) assert.equal(x.app.name, "Mission Control");
    } finally {
      t.w.close();
    }
  }
});

test("D74: learnPanePort names an address-titled pane by its page title after a look, by its host before", async () => {
  const p = appPane({ listTitle: "ngom-virtualbox.taile6e66b.ts.net", pageTitle: "Mission Control", app: "http://ngom-virtualbox.taile6e66b.ts.net" });
  const port = learnPanePort(p.ctl);
  assert.equal(port.app("p1")!.name, "ngom-virtualbox.taile6e66b.ts.net");
  await port.view("p1");
  assert.equal(port.app("p1")!.name, "Mission Control");
});
