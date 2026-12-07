// D109c (Kheira v1.0.8): this node's skill card and step port with an app's own commands, through the real learning wiring (pane fetch with
// no sign-in, run approvals). The only fake is the app: two panes of two sites whose /mcp answers inside the page.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import type { ToolWay } from "../../mission/src/learn/types.ts";
import type { StepSpec } from "../../mission/src/runner/steps.ts";
import { createRunApprovals } from "../../mission/src/trust/run_approvals.ts";
import { RefStore, renderSnapshot, type SnapshotElementInput } from "../../pane/src/driver/snapshot.ts";
import { createLearnWiring, nodeLearnSkillCard, nodeStepPort, type LearnPaneController } from "./wire_learn.ts";

const tick = (ms = 5): Promise<void> => new Promise((r) => setTimeout(r, ms));
const APP = "http://fake.test:8080";
const OTHER = "http://other.test:8080";

const calls: Array<{ app: string; tool: string; args: unknown }> = [];
const point = (i: number) => ({ time: new Date(1_800_000_000_000 + i * 1000).toISOString(), lat: i / 1000, lon: 2 });
const ANSWERS: Record<string, unknown> = {
  list_orders: [{ id: "ord-1", total: 2 }],
  track: { points: Array.from({ length: 400 }, (_v, i) => point(i + 1)) },
  clear_cache: { done: true },
  set_view: { ok: true },
};

function pane(paneId: string, app: string) {
  const scope = { paneId, leaseId: "l1", frameId: "main", documentGeneration: 1 };
  const store = new RefStore();
  const nodes: SnapshotElementInput[] = [{ backendDOMNodeId: 1, role: "button", name: "Orders", box: { x: 10, y: 10, w: 60, h: 30 } }];
  const facts = { url: `${app}/`, scripts: [], inlineScripts: [], addressKeys: [], storageKeys: [], globals: [], routes: [] };
  const page = {
    send: async (method: string, params?: Record<string, unknown>): Promise<unknown> => {
      if (method !== "Runtime.evaluate") return {};
      const e = String(params?.["expression"] ?? "");
      if (e.includes("getEntriesByType")) return { result: { value: JSON.stringify(facts) } };
      const q = /const q = (\{.*\});/.exec(e);
      if (!q) return { result: { value: null } };
      const req = JSON.parse(q[1]!) as { url: string; method: string; body?: string };
      if (new URL(req.url, app).pathname !== "/mcp" || req.method !== "POST") return { result: { value: { status: 404, text: "", headers: {} } } };
      const rpc = JSON.parse(req.body ?? "{}") as { method?: string; id?: number; params?: { name?: string; arguments?: unknown } };
      let result: unknown = {};
      if (rpc.method === "tools/call") {
        const tool = String(rpc.params?.name);
        calls.push({ app, tool, args: rpc.params?.arguments });
        result = tool in ANSWERS ? { content: [{ type: "text", text: JSON.stringify(ANSWERS[tool]) }] } : { isError: true, content: [{ type: "text", text: "broken" }] };
      }
      return { result: { value: { status: 200, text: JSON.stringify({ jsonrpc: "2.0", id: rpc.id, result }), headers: {} } } };
    },
    on: (): (() => void) => () => undefined,
  };
  const actor = {
    driver: {
      snapshot: async () => {
        const minted = store.replace(scope, nodes);
        if (!minted.ok) throw new Error("no refs");
        return renderSnapshot({ url: `${app}/`, title: "Fake", viewport: { w: 1280, h: 720 }, nodes, headings: [], text: "" }, minted.refs, scope);
      },
    },
    act: async (): Promise<{ ok: boolean; result?: string; summary: string }> => ({ ok: true, result: "ok", summary: "done" }),
  };
  return { app, actor, page };
}

const way = (tool: string, args: Record<string, unknown>, kind: "read" | "change", fields?: string[]): ToolWay => ({ via: "mcp", endpoint: "/mcp", steps: [{ tool, args, kind }], ...(fields ? { fields } : {}) });
const spec = (name: string, inputs: Record<string, string> = {}): StepSpec => ({ command: { name, inputs } }) as StepSpec;

async function setup() {
  delete process.env["TRELLIS_SHARED_SKILLS_DIR"];
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "learn-d109c-"));
  const panes: Record<string, ReturnType<typeof pane>> = { p1: pane("p1", APP), p2: pane("p2", OTHER) };
  const ctl: LearnPaneController = {
    list: () => Object.entries(panes).map(([pane_id, p]) => ({ pane_id, title: "Fake", app: p.app, agent_id: "coder", source: "owner_open_app", in_canvas: "main" })),
    get: (id) => panes[id],
  };
  const approvals = createRunApprovals();
  const w = createLearnWiring({ controller: ctl, downloadWaitMs: 5, stateDir, append: async () => {}, settleMs: 0, approvals, mode: () => "advisor", machine: () => "testbox", closePollMs: 20, agentApprovalWaitMs: 2_000 })!;
  const s = await w.service.start({ name: "Fake", pane_id: "p1" });
  const save = (name: string, tool: ToolWay) => w.service.cut(s.id, name, { objective: name, tool });
  await save("List orders", way("list_orders", { filter: { state: "open", limit: 5 } }, "read", ["id", "total"]));
  await save("Order track", way("track", {}, "read"));
  await save("Recent flights", way("recent_flights", { limit: 5, flight: "321" }, "read", ["id"]));
  await save("Clear cache", way("clear_cache", { all: true }, "change", ["done"]));
  const broken = await save("Broken read", way("broken", {}, "read", ["id"]));
  const o = await w.service.start({ name: "Other", pane_id: "p2" });
  await w.service.cut(o.id, "Other things", { objective: "Other things", tool: way("other_things", {}, "read", ["id"]) });
  calls.length = 0;
  return { w, approvals, brokenId: broken.skill.id, close: () => (w.close(), fs.rmSync(stateDir, { recursive: true, force: true })) };
}

/** Waits for the owner's approval card and answers it. */
async function answer(approvals: ReturnType<typeof createRunApprovals>, decision: "approve" | "deny"): Promise<void> {
  for (let i = 0; i < 200 && approvals.pending().length < 1; i++) await tick();
  assert.equal(approvals.pending().length, 1);
  assert.ok(approvals.decide(approvals.pending()[0]!.id, decision, "owner"));
}

test("D109c: the skill card says each command's tool, inputs, whether it only reads and what it answers", async () => {
  const t = await setup();
  try {
    assert.equal((await t.w.service.verify(t.brokenId, "p1")).status, "not_working");
    const card = await nodeLearnSkillCard(APP);
    const by = Object.fromEntries(card.map((c) => [c.name, c]));
    assert.deepEqual(Object.keys(by).sort(), ["Broken read", "Clear cache", "List orders", "Order track", "Recent flights"]);
    // v1.0.12: the card says which arguments the tool took as numbers (the learned number 5), not the text "321"
    assert.deepEqual(by["Recent flights"]!.command, { tool: "recent_flights", inputs: ["limit", "flight"], reads_only: true, answers: ["id"], numbers: ["limit"] });
    assert.equal(by["List orders"]!.command!.numbers, undefined, "a number inside an object argument is not a top-level input");
    assert.deepEqual(by["List orders"]!.command, { tool: "list_orders", inputs: ["filter.state", "filter.limit"], reads_only: true, answers: ["id", "total"] });
    // R141: only this machine's own test run makes a skill working (the new-skill test run does it right away), not a read seen while exploring
    assert.equal(by["List orders"]!.status, "untested", "an untested read the app answered while explored is still untested");
    assert.deepEqual(by["Order track"]!.command, { tool: "track", inputs: [], reads_only: true });
    assert.equal(by["Order track"]!.status, "untested", "no answer fields: nothing shows it ever answered");
    assert.deepEqual(by["Clear cache"]!.command, { tool: "clear_cache", inputs: ["all"], reads_only: false, answers: ["done"] });
    assert.equal(by["Clear cache"]!.status, "untested");
    assert.equal(by["Broken read"]!.status, "not_working");
  } finally {
    t.close();
  }
});

test("D109c: direct and watchCommand call the app's command on the pane and return its answer line", async () => {
  const t = await setup();
  try {
    const port = nodeStepPort();
    assert.equal(port.watchRead, undefined, "a port with watchRead would read every watch");
    const res = await port.direct!({ pane_id: "p1", step: spec("List orders", { "filter.limit": "2" }) });
    assert.equal(res.status, "done", res.message);
    assert.match(res.message!, /^"List orders" answered: ord-1/);
    assert.equal(res.confirmed, res.message);
    assert.deepEqual(calls, [{ app: APP, tool: "list_orders", args: { filter: { state: "open", limit: 2 } } }]);
    calls.length = 0;
    const seen = await port.watchCommand!({ pane_id: "p1", step: spec("list_orders") });
    assert.equal(seen.readable, true, seen.detail);
    assert.equal(seen.target, "ord-1");
    assert.deepEqual(calls.map((c) => c.tool), ["list_orders"], "found by its tool name too");
    // a long track is kept whole: the newest point is read, not the newest of a cut-off half
    const track = await port.watchCommand!({ pane_id: "p1", step: spec("Order track") });
    assert.match(track.detail, /position 0\.4000, 2\.0000/);
    assert.equal(t.approvals.pending().length, 0);
  } finally {
    t.close();
  }
});

test("D109c: a command of another app is not found", async () => {
  const t = await setup();
  try {
    const port = nodeStepPort();
    for (const name of ["Other things", "other_things"]) {
      const res = await port.direct!({ pane_id: "p1", step: spec(name) });
      assert.equal(res.status, "failed");
      assert.match(res.message!, /no command/);
    }
    assert.equal((await port.watchCommand!({ pane_id: "p2", step: spec("List orders") })).readable, false);
    assert.equal((await port.direct!({ pane_id: "nope", step: spec("List orders") })).status, "failed");
    assert.deepEqual(calls, []);
  } finally {
    t.close();
  }
});

test("D109c: a change command is not called when refused, never by watchCommand, and once when approved", async () => {
  const t = await setup();
  try {
    const port = nodeStepPort();
    const watched = await port.watchCommand!({ pane_id: "p1", step: spec("Clear cache") });
    assert.equal(watched.readable, false);
    assert.match(watched.detail, /never repeated by a watch/);
    assert.equal(t.approvals.pending().length, 0);
    const refused = port.direct!({ pane_id: "p1", step: spec("Clear cache") });
    await answer(t.approvals, "deny");
    assert.equal((await refused).status, "needs_input");
    assert.deepEqual(calls, []);
    const allowed = port.direct!({ pane_id: "p1", step: spec("Clear cache") });
    await answer(t.approvals, "approve");
    const done = await allowed;
    assert.equal(done.status, "done", done.message);
    assert.deepEqual(calls.map((c) => c.tool), ["clear_cache"]);
  } finally {
    t.close();
  }
});

test("R165: a command's answer with no view link is shown with the app's own show command (a read), through the real wiring; nothing to show with says so", async () => {
  const t = await setup();
  try {
    const port = nodeStepPort();
    // no show command yet: the answer is read in the background and the line says so
    const before = await port.direct!({ pane_id: "p1", step: spec("Order track") });
    assert.equal(before.status, "done", before.message);
    assert.match(before.message!, /; ran in the background, nothing shown on the app screen$/);
    // the app has a learned read command that shows a place: the track's position moves the view
    const s2 = await t.w.service.start({ name: "Fake", pane_id: "p1" });
    await t.w.service.cut(s2.id, "Show in gods eye view", { objective: "Show a place", tool: way("set_view", { lat: 0, lon: 0, zoom: 10 }, "read") });
    calls.length = 0;
    const res = await port.direct!({ pane_id: "p1", step: spec("Order track") });
    assert.equal(res.status, "done", res.message);
    assert.match(res.message!, /; shown on the app screen \(ran "Show in gods eye view"\)$/);
    assert.deepEqual(calls.map((c) => c.tool), ["track", "set_view"]);
    const view = calls[1]!.args as { lat: number; lon: number; zoom: number };
    assert.ok(typeof view.lat === "number" && view.lat > 0 && view.lon === 2 && view.zoom === 10, JSON.stringify(view));
    assert.equal(t.approvals.pending().length, 0, "a view move asks nobody");
    // a command that changes something is never used to move the view
    await t.w.service.cut(s2.id, "Show the cache", { objective: "x", tool: way("clear_cache", { lat: 0 }, "change") });
    calls.length = 0;
    await port.direct!({ pane_id: "p1", step: spec("Order track") });
    assert.deepEqual(calls.map((c) => c.tool), ["track", "set_view"], "clear_cache was not called");
  } finally {
    t.close();
  }
});
