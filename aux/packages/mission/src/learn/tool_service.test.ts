// R116: LearnService saves, tests and runs a skill whose first way is the app's own tool (a FAKE app; nothing here names a real app).
import assert from "node:assert/strict";
import { test } from "node:test";
import { LearnService, parseSkillText } from "./index.ts";
import { FixturePane, MemStore } from "./fixture.test-util.ts";
import { unsafeReason } from "./skilltest.ts";
import { toolClient, type ToolFetch } from "./tool_way.ts";
import type { ToolWay } from "./types.ts";

const settle = { settleMs: 0, sleep: async () => {} };
const ORIGIN = "http://maps.test:8080";

const readWay: ToolWay = { via: "mcp", endpoint: "/mcp", steps: [{ tool: "list_orders", args: {}, kind: "read" }] };
const changeWay: ToolWay = { via: "mcp", endpoint: "/mcp", steps: [{ tool: "clear_cache", args: {}, kind: "change" }] };
const check = { kind: "data" as const, op: "List orders", fields: ["id"] };

function fakeFetch() {
  const calls: string[] = [];
  const f: ToolFetch = async (_u, init) => {
    const b = JSON.parse(init?.body ?? "{}") as { method?: string; id?: number; params?: { name?: string } };
    if (b.method === "tools/call") {
      calls.push(b.params?.name ?? "?");
      return { status: 200, text: JSON.stringify({ jsonrpc: "2.0", id: b.id, result: { content: [{ type: "text", text: JSON.stringify([{ id: 1, total: 2 }]) }] } }) };
    }
    return { status: 200, text: JSON.stringify({ jsonrpc: "2.0", id: b.id, result: {} }) };
  };
  return { f, calls };
}

async function setup() {
  const pane = new FixturePane();
  const store = new MemStore();
  const svc = new LearnService({ panes: pane, store, ...settle, newId: () => "lr-1" });
  const s = await svc.start({ name: "Fake app", pane_id: "p1" });
  return { pane, store, svc, sid: s.id };
}

test("R116: cut with a tool and no recorded steps saves a skill whose data has the tool and no steps, and the file says so", async () => {
  const t = await setup();
  const r = await t.svc.cut(t.sid, "List orders", { objective: "List orders", check, tool: readWay });
  assert.equal(r.skill.steps, 0);
  const [stored] = await t.store.list();
  const parsed = parseSkillText(stored!)!;
  assert.deepEqual(parsed.data.tool, readWay);
  assert.deepEqual(parsed.data.steps, []);
  assert.equal((parsed.info as { uses_tool?: boolean }).uses_tool, true);
  assert.match(stored!.text, /Tool way:/);
  assert.match(stored!.text, /list_orders \[read\]/);

  const r2 = await t.svc.cut(t.sid, "Clear cache", { objective: "Clear cache", tool: changeWay });
  assert.equal(r2.skill.steps, 0);
  const texts = (await t.store.list()).map((x) => x.text).filter((x) => /clear_cache/.test(x));
  assert.equal(texts.length, 1);
  assert.match(texts[0]!, /clear_cache \[change\]/);
});

test("R116: the same objective found again updates the skill (steps_version 2) and keeps the tool", async () => {
  const t = await setup();
  await t.svc.cut(t.sid, "List orders", { objective: "List orders", check, tool: readWay });
  const again = await t.svc.cut(t.sid, "List orders", { objective: "List orders", check, tool: readWay });
  assert.equal(again.updated, true);
  assert.equal((await t.store.list()).length, 1);
  const [stored] = await t.store.list();
  const parsed = parseSkillText(stored!)!;
  assert.equal(parsed.data.steps_version, 2);
  assert.deepEqual(parsed.data.tool, readWay);
});

test("R116: unsafeReason is set for a change tool and null for a read tool", async () => {
  const t = await setup();
  await t.svc.cut(t.sid, "List orders", { objective: "List orders", check, tool: readWay });
  await t.svc.cut(t.sid, "Clear cache", { objective: "Clear cache", tool: changeWay });
  const all = await t.svc.listWithData();
  const read = all.find((s) => s.data.tool?.steps[0]?.tool === "list_orders")!;
  const change = all.find((s) => s.data.tool?.steps[0]?.tool === "clear_cache")!;
  assert.equal(unsafeReason(read.data), null);
  assert.match(unsafeReason(change.data) ?? "", /clear_cache/);
});

test("R116: verify of a read tool skill is working, by the tool, with no click on the pane", async () => {
  const t = await setup();
  const app = fakeFetch();
  t.svc.setTools({ client: () => toolClient(ORIGIN, app.f) });
  const r = await t.svc.cut(t.sid, "List orders", { objective: "List orders", check, tool: readWay });
  const res = await t.svc.verify(r.skill.id, "p1");
  assert.equal(res.status, "working", res.reason);
  assert.deepEqual(app.calls, ["list_orders"]);
  assert.deepEqual(t.pane.clicked, []);
});

test("R116: verify of a change tool skill is untested (mentions change) and never calls the tool", async () => {
  const t = await setup();
  const app = fakeFetch();
  t.svc.setTools({ client: () => toolClient(ORIGIN, app.f), approve: async () => true });
  const r = await t.svc.cut(t.sid, "Clear cache", { objective: "Clear cache", tool: changeWay });
  const res = await t.svc.verify(r.skill.id, "p1");
  assert.equal(res.status, "untested");
  assert.match(res.reason ?? "", /change/);
  assert.deepEqual(app.calls, []);
});

test("R116: replay asks the owner before a change step, with the skill, title, app, tool and words", async () => {
  const t = await setup();
  const app = fakeFetch();
  const asked: Array<Record<string, unknown>> = [];
  t.svc.setTools({
    client: () => toolClient(ORIGIN, app.f),
    approve: async (ask) => {
      asked.push(ask as unknown as Record<string, unknown>);
      return true;
    },
  });
  const r = await t.svc.cut(t.sid, "Clear cache", { objective: "Clear cache", tool: changeWay });
  const res = await t.svc.replay("Clear cache", "p1", "agent");
  assert.equal(res.status, "done", res.message);
  assert.equal(asked.length, 1);
  assert.equal(asked[0]!["skill"], r.skill.id);
  assert.equal(asked[0]!["title"], r.skill.title);
  assert.equal(asked[0]!["app"], r.skill.app.name);
  assert.equal(asked[0]!["tool"], "clear_cache");
  assert.match(String(asked[0]!["words"]), /clear_cache/);
  assert.deepEqual(app.calls, ["clear_cache"]);
});
