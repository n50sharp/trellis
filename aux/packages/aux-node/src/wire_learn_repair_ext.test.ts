// D97 review fix (Kheira v1.0.4): a skill on an add-on tab (the owner's own browser, most owner apps) is repaired like one on a Kheira pane.
// After a run_skill hand-over (needs_agent) the agent's acts on that tab go through the add-on act path of browser_ext.ts (wrapExtAct):
// they are recorded the same way, and when the goal is confirmed the skill's steps are updated (old version kept), under the same rules
// (a confirmed goal only; nothing that saves, sends, deletes or types a password). Real browser_ext wiring (http + WebSocket as the
// add-on), real LearnService and skills store in a temp dir. "Flights app" is only the test app.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createRunApprovals } from "../../mission/src/trust/run_approvals.ts";
import { buildSkillText, deriveGoal, type LearnStep } from "../../mission/src/learn/index.ts";
import { createBrowserExt, extActWrapFor, setPaneOpenGuard, wrapExtAct } from "./browser_ext.ts";
import { agentLearn, createLearnWiring, extPaneRefs } from "./wire_learn.ts";

const ORIGIN = "http://gev.test:8080";
const NAME = "turn on live flight";
const ID = "learned-flights-app-turn-on-live-flight";
const tgt = (name: string) => ({ role: "button", name, point: { x: 10, y: 10 }, vw: 1280, vh: 720 });
const OLD: LearnStep[] = [
  { kind: "click", target: tgt("DATA LAYERS") },
  { kind: "click", target: tgt("Live Flights: OFF") },
  { kind: "click", target: tgt("DATA LAYERS") },
];

/** The owner's browser tab: a page whose switch was renamed since the skill was recorded ("All flights: OFF"; it was "Live Flights: OFF"). */
async function rig() {
  delete process.env["TRELLIS_SHARED_SKILLS_DIR"];
  const state = fs.mkdtempSync(path.join(os.tmpdir(), "learn-d97ext-"));
  const ext = createBrowserExt({ nodeId: () => "minion", core: { call: async () => [] as never }, publisher: { publish: async () => ({}) } as never, desktop: () => null, approve: async () => ({ approved: true }) });
  const server = http.createServer((req, res) => {
    void ext.http.handle(req, res).then((done) => {
      if (!done) {
        res.writeHead(404);
        res.end();
      }
    });
  });
  server.on("upgrade", (req, socket, head) => {
    if (!ext.http.upgrade(req, socket, head)) socket.destroy();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const post = async (p: string, body?: unknown) => (await fetch(base + p, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body ?? {}) })).json() as Promise<any>;
  const t = await post("/mission/api/browser/ticket");
  const paired = await post("/mission/api/browser/pair", { ticket: t.ticket });
  const ws = new WebSocket(`${base.replace("http", "ws")}/mission/api/browser/session`, [`trellis-ext.${paired.session_token}`]);
  await new Promise<void>((res, rej) => {
    ws.onopen = () => res();
    ws.onerror = () => rej(new Error("ws failed"));
  });
  const page = { open: false, flights: false, clicks: [] as string[] };
  const names = (): string[] => ["DATA LAYERS", "Help", "Save settings", ...(page.open ? [`All flights: ${page.flights ? "ON" : "OFF"}`] : [])];
  const text = (): string => ["Page: Flights app", `URL: ${ORIGIN}/map`, "Viewport: 1280x720 CSS px", "Interactive elements:", ...names().map((n, i) => `[e${i + 1}] button "${n}"`), "Text:", ""].join("\n");
  ws.onmessage = (e) => {
    const m = JSON.parse(String(e.data));
    if (m.type === "snapshot") ws.send(JSON.stringify({ type: "snapshot_result", req_id: m.req_id, ok: true, result: { text: text(), url: `${ORIGIN}/map`, title: "Flights app" } }));
    if (m.type === "act") {
      const a = m.action as { kind?: string; ref?: string; text?: string };
      if (a.kind === "navigate") {
        page.open = false; // a fresh start from the skill's start address (the check-up test run)
        ws.send(JSON.stringify({ type: "act_result", req_id: m.req_id, ok: true, result: "opened" }));
        return;
      }
      const list = names();
      const name = a.ref ? list[Number(a.ref.replace(/\D/g, "")) - 1] : list.find((n) => n === a.text);
      if (a.kind !== "click" || !name) {
        ws.send(JSON.stringify({ type: "act_result", req_id: m.req_id, ok: false, error: { code: "E_NOT_FOUND", message: "not found" } }));
        return;
      }
      page.clicks.push(name);
      if (name === "DATA LAYERS") page.open = !page.open;
      if (name.startsWith("All flights")) page.flights = !page.flights;
      ws.send(JSON.stringify({ type: "act_result", req_id: m.req_id, ok: true, result: `clicked ${name}` }));
    }
  };
  ws.send(JSON.stringify({ type: "hello", ext_version: "0.1.0", browser: "Chrome 140", caps: [] }));
  ws.send(JSON.stringify({ type: "tab_attached", tab: { tab_id: 7, title: "Flights app", url: `${ORIGIN}/map` } }));
  for (let i = 0; i < 100 && ext.service.list().length === 0; i++) await new Promise((x) => setTimeout(x, 10));
  const paneId = ext.service.list()[0]!.pane_id;
  const panes = ext.panes(null) as { snapshot(p: string, a: string): Promise<{ text: string; url: string }>; act(p: string, a: string, r: Record<string, unknown>, o?: unknown): Promise<any> };
  const w = createLearnWiring({ controller: null, browserExt: ext.service, downloadWaitMs: 5, stateDir: state, append: async () => {}, settleMs: 0, approvals: createRunApprovals(), mode: () => "advisor", machine: () => "effibit01", closePollMs: 20 })!;
  assert.ok(w);
  const data = { v: 1 as const, app: { name: "Flights app", origin: ORIGIN }, name: NAME, start_url: `${ORIGIN}/map`, steps: OLD, goal: deriveGoal(NAME, OLD) };
  const dir = path.join(state, "skills", ID);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "SKILL.md"), buildSkillText(data));
  /** the agent's run_skill, as the node's skill runner runs it on this tab */
  const run = () =>
    w.runSkill({
      name: NAME,
      pane_id: paneId,
      view: async () => {
        const s = await panes.snapshot(paneId, "coder");
        return { url: s.url, title: "Flights app", viewport: { w: 1280, h: 720 }, refs: extPaneRefs(s.text) };
      },
      step: (req: Record<string, unknown>) => ext.service.act(paneId, "coder", req),
    } as never);
  const close = async () => {
    w.close();
    ws.close();
    ext.service.close();
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
  };
  return { ext, panes, paneId, w, page, dir, run, close };
}

test("D97 add-on: after a hand-over the agent's confirmed finish on an add-on tab updates the skill (old version kept) and adds one plain line", async () => {
  const t = await rig();
  try {
    const r = await t.run();
    assert.equal(r.status, "failed");
    assert.match(r.message, /keep the steps you take/i);
    assert.ok(extActWrapFor(t.paneId), "the add-on act path follows the agent while the hand-over lasts");
    const a = await t.panes.act(t.paneId, "coder", { kind: "click", text: "All flights: OFF" });
    assert.equal(a.ok, true);
    assert.match(a.summary, /I updated the skill Flights app: turn on live flight: the page had changed\.$/);
    assert.equal(t.page.flights, true, "the goal was reached");
    assert.equal(extActWrapFor(t.paneId), undefined, "the add-on act path is put back");
    const file = fs.readFileSync(path.join(t.dir, "SKILL.md"), "utf8");
    assert.match(file, /Steps version: 2/);
    assert.match(file, /2\. Click button "All flights: OFF"/);
    assert.match(file, /Test run: working/);
    const kept = JSON.parse(fs.readFileSync(path.join(t.dir, "references", "steps-v1.json"), "utf8")) as { steps: LearnStep[] };
    assert.equal(kept.steps.length, 3);
  } finally {
    await t.close();
  }
});

test("D97 add-on: no repair when the goal is not confirmed, or when the agent saved something on the way; the wrap goes with the wiring", async () => {
  const t = await rig();
  try {
    const before = fs.readFileSync(path.join(t.dir, "SKILL.md"), "utf8");
    await t.run();
    const a = await t.panes.act(t.paneId, "coder", { kind: "click", text: "Help" });
    assert.equal(a.ok, true);
    assert.doesNotMatch(a.summary, /I updated/);
    await t.panes.act(t.paneId, "coder", { kind: "click", text: "Save settings" });
    const b = await t.panes.act(t.paneId, "coder", { kind: "click", text: "All flights: OFF" });
    assert.equal(t.page.flights, true, "the goal was reached");
    assert.doesNotMatch(b.summary, /I updated/, "an agent that saved something on the way never repairs the skill from that turn");
    assert.equal(fs.readFileSync(path.join(t.dir, "SKILL.md"), "utf8"), before);
    assert.equal(fs.existsSync(path.join(t.dir, "references")), false);
    assert.ok(extActWrapFor(t.paneId));
    t.w.close();
    assert.equal(extActWrapFor(t.paneId), undefined, "closing the wiring takes the wrap off");
  } finally {
    await t.close();
  }
});

test("D97 add-on: an exploring session's wrap on the tab is never replaced by the repair hook", async () => {
  const t = await rig();
  try {
    const own = wrapExtAct(t.paneId, async (c) => c.run());
    const mine = extActWrapFor(t.paneId);
    await t.run();
    assert.equal(extActWrapFor(t.paneId), mine, "the wrap that was there stays");
    own();
    setPaneOpenGuard(null);
  } finally {
    await t.close();
  }
});

test("D102 add-on: a check-up test run that cannot finish on an add-on tab hands the goal to the agent; its confirmed finish repairs the skill", async () => {
  const t = await rig();
  try {
    const r = (await agentLearn({ action: "start", agent_id: "coder", pane_id: "*", app_name: `wl1:${JSON.stringify({ checkup: true })}` })) as { summary: string; handOver: Array<{ pane_id: string }> };
    assert.deepEqual(r.handOver.map((x) => x.pane_id), [t.paneId]);
    assert.match(r.summary, /I can mend "Flights app: turn on live flight" now/);
    assert.match(fs.readFileSync(path.join(t.dir, "SKILL.md"), "utf8"), /Test run: not working/);
    assert.ok(extActWrapFor(t.paneId), "the add-on act path follows the agent while the hand-over lasts");
    const a = await t.panes.act(t.paneId, "coder", { kind: "click", text: "All flights: OFF" });
    assert.equal(a.ok, true);
    assert.match(a.summary, /I updated the skill Flights app: turn on live flight: the page had changed\.$/);
    assert.equal(extActWrapFor(t.paneId), undefined, "the add-on act path is put back");
    const file = fs.readFileSync(path.join(t.dir, "SKILL.md"), "utf8");
    assert.match(file, /Steps version: 2/);
    assert.match(file, /Test run: working/);
    assert.equal(fs.existsSync(path.join(t.dir, "references", "steps-v1.json")), true);
  } finally {
    await t.close();
  }
});
