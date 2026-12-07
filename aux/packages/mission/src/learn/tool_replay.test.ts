// R116: replaySkill runs the app's own tool first (tool > address > clicks). A FAKE app and a fake pane (nothing here names a real app).
import assert from "node:assert/strict";
import { test } from "node:test";
import { replaySkill } from "./replay.ts";
import { toolClient, type ToolFetch } from "./tool_way.ts";
import type { ExecAction, ExecResult, LearnPanePort, LearnStep, LearnTarget, LearnedSkillData, PaneRef, PaneView, ToolWay } from "./types.ts";

const START = "http://x.test/app";
const tgt = (name: string): LearnTarget => ({ role: "button", name, point: { x: 10, y: 10 }, vw: 1000, vh: 800 });
const click = (name: string): LearnStep => ({ kind: "click", target: tgt(name) });

class Fake implements LearnPanePort {
  clicks: string[] = [];
  navigated: string[] = [];
  views = 0;
  async view(): Promise<PaneView> {
    this.views++;
    const refs: PaneRef[] = [{ ref: "e1", role: "button", name: "Refresh" }];
    return { url: START, title: "t", viewport: { w: 1000, h: 800 }, refs };
  }
  app() {
    return { name: "x", origin: "http://x.test" };
  }
  async exec(_p: string, a: ExecAction): Promise<ExecResult> {
    if (a.kind === "navigate") this.navigated.push(a.url);
    else if (a.kind === "click") this.clicks.push(a.text ?? "?");
    return { ok: true };
  }
}

function fetcher(status = 200, out: unknown = [{ id: 1, total: 2 }]) {
  const calls: string[] = [];
  const f: ToolFetch = async (_url, init) => {
    const b = JSON.parse(init?.body ?? "{}") as { method?: string; id?: number; params?: { name?: string } };
    if (b.method === "tools/call") {
      calls.push(b.params?.name ?? "?");
      if (status !== 200) return { status, text: "" };
      return { status: 200, text: JSON.stringify({ jsonrpc: "2.0", id: b.id, result: { content: [{ type: "text", text: JSON.stringify(out) }] } }) };
    }
    return { status: 200, text: JSON.stringify({ jsonrpc: "2.0", id: b.id, result: {} }) };
  };
  return { f, calls };
}

const readWay: ToolWay = { via: "mcp", endpoint: "/mcp", steps: [{ tool: "list_orders", args: {}, kind: "read" }] };
const changeWay: ToolWay = { via: "mcp", endpoint: "/mcp", steps: [{ tool: "clear_cache", args: {}, kind: "change" }] };

const skill = (tool: ToolWay, steps: LearnStep[], goal?: LearnedSkillData["goal"]) => ({
  id: "s",
  title: "Orders: list",
  data: { v: 1 as const, app: { name: "x", origin: "http://x.test" }, name: "list orders", start_url: START, steps, tool, ...(goal ? { goal } : {}) } as LearnedSkillData,
});
const GOAL: LearnedSkillData["goal"] = { text: "list orders", check: { kind: "data", op: "list_orders", fields: ["id"] } } as LearnedSkillData["goal"];
const CHANGE_GOAL: LearnedSkillData["goal"] = { text: "clear the cache" } as LearnedSkillData["goal"];
const OPT = { as: "agent" as const, settleMs: 0, sleep: async () => {} };

test("R116: a read-only tool skill runs by the app's tool, answers with its text, and never touches the pane", async () => {
  const p = new Fake();
  const app = fetcher();
  const r = await replaySkill(p, "p1", skill(readWay, [], GOAL), { ...OPT, tools: { client: toolClient("http://x.test", app.f) } });
  assert.equal(r.status, "done", r.message);
  assert.deepEqual(app.calls, ["list_orders"]);
  assert.match(r.result ?? "", /total/);
  assert.match(r.message, /total/);
  assert.deepEqual(p.clicks, []);
  assert.deepEqual(p.navigated, []);
});

test("R116: a change tool skill that is not approved changes nothing and the clicks fallback does NOT run", async () => {
  const p = new Fake();
  const app = fetcher();
  const r = await replaySkill(p, "p1", skill(changeWay, [click("Refresh")], CHANGE_GOAL), { ...OPT, tools: { client: toolClient("http://x.test", app.f), approve: async () => false } });
  assert.equal(r.status, "needs_input", r.message);
  assert.match(r.message, /nothing was changed/);
  assert.deepEqual(app.calls, []);
  assert.deepEqual(p.clicks, []);
  assert.deepEqual(p.navigated, []);
});

test("R116: a change tool skill that is approved calls the tool and is done", async () => {
  const p = new Fake();
  const app = fetcher(200, { ok: true });
  const r = await replaySkill(p, "p1", skill(changeWay, [click("Refresh")], CHANGE_GOAL), { ...OPT, tools: { client: toolClient("http://x.test", app.f), approve: async () => true } });
  assert.equal(r.status, "done", r.message);
  assert.deepEqual(app.calls, ["clear_cache"]);
  assert.deepEqual(p.clicks, []);
});

test("R116: a read tool that fails falls back to the clicks; with no steps it fails", async () => {
  const p = new Fake();
  const app = fetcher(500);
  const r = await replaySkill(p, "p1", skill(readWay, [click("Refresh")]), { ...OPT, tools: { client: toolClient("http://x.test", app.f) } });
  assert.deepEqual(app.calls, ["list_orders"]);
  assert.deepEqual(p.clicks, ["Refresh"], r.message);
  assert.equal(r.status, "done", r.message);

  const p2 = new Fake();
  const app2 = fetcher(500);
  const r2 = await replaySkill(p2, "p2", skill(readWay, []), { ...OPT, tools: { client: toolClient("http://x.test", app2.f) } });
  assert.equal(r2.status, "failed", r2.message);
  assert.deepEqual(p2.clicks, []);
});

test("v1.0.12: source-made command skill run with step inputs calls the tool with step inputs, not saved test args", async () => {
  const seenArgs: Array<Record<string, unknown>> = [];
  const f: ToolFetch = async (_url, init) => {
    const b = JSON.parse(init?.body ?? "{}") as { method?: string; id?: number; params?: { arguments?: Record<string, unknown> } };
    if (b.method === "tools/call") {
      seenArgs.push(b.params?.arguments ?? {});
      return { status: 200, text: JSON.stringify({ jsonrpc: "2.0", id: b.id, result: { content: [{ type: "text", text: JSON.stringify([{ callsign: "SIA321" }]) }] } }) };
    }
    return { status: 200, text: JSON.stringify({ jsonrpc: "2.0", id: b.id, result: {} }) };
  };
  const areaSkill: { id: string; title: string; data: LearnedSkillData } = {
    id: "learned-god-s-eye-view-aircraft-in-area",
    title: "God's Eye View: Aircraft in area",
    data: {
      v: 1,
      app: { name: "God's Eye View", origin: "http://x.test" },
      name: "Aircraft in area",
      start_url: START,
      steps: [],
      inputs: [{ name: "area", example: '{"lat":37.5013,"lon":-94.9984,"radius_km":1000.05}' }],
      tool: { via: "mcp", endpoint: "/mcp", steps: [{ tool: "aircraft_in_area", args: { area: { lat: 37.5013, lon: -94.9984, radius_km: 1000.05 } }, kind: "read" }] },
      made_by: "source",
    },
  };
  const client = toolClient("http://x.test", f);

  await replaySkill(new Fake(), "p1", areaSkill, { ...OPT, inputs: { area: "Changi" }, tools: { client } });
  await replaySkill(new Fake(), "p1", areaSkill, { ...OPT, inputs: { area: '{"lat":1.36,"lon":103.99,"radius_km":25}' }, tools: { client } });
  await replaySkill(new Fake(), "p1", areaSkill, { ...OPT, inputs: { "area.lat": "1.36", "area.lon": "103.99", "area.radius_km": "25" }, tools: { client } });
  await replaySkill(new Fake(), "p1", areaSkill, { ...OPT, tools: { client } });

  assert.deepEqual(seenArgs, [
    { area: "Changi" },
    { area: { lat: 1.36, lon: 103.99, radius_km: 25 } },
    { area: { lat: 1.36, lon: 103.99, radius_km: 25 } },
    { area: { lat: 37.5013, lon: -94.9984, radius_km: 1000.05 } },
  ]);
});
