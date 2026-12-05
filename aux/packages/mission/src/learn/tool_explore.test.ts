// R116: exploring saves a seed item's own tool as the skill's first way. A FAKE surface (nothing here names a real app).
import assert from "node:assert/strict";
import { test } from "node:test";
import { FeatureList, type ExploreView } from "./explore.ts";
import { exploreObjectives, type ObjectiveSurface } from "./objective.ts";
import type { SeedItem, SeedList } from "./seed.ts";
import type { ObjectiveGoal, ToolWay } from "./types.ts";

const ORIGIN = "http://shop.test:8080";

const viewOf = (names: string[]): ExploreView =>
  ({
    url: `${ORIGIN}/app`,
    title: "Fake shop",
    viewport: { w: 1280, h: 720 },
    refs: names.map((name, i) => ({ ref: `e${i + 1}`, role: "button", name, box: { x: 20, y: 20 + i * 40, w: 120, h: 30 } })),
  }) as ExploreView;

const toolOf = (name: string, kind: "read" | "change"): SeedItem["tool"] => ({ via: "mcp", endpoint: "/mcp", name, params: [] }) as SeedItem["tool"] & { kind?: string };
const item = (name: string, kind: "read" | "change", tool: string | undefined): SeedItem => ({
  name,
  kind,
  evidence: [{ source: "tool", text: `${tool ?? name} (${name})` }],
  ...(tool ? { tool: toolOf(tool, kind) } : {}),
});
const seed = (items: SeedItem[]): SeedList => ({ app: ORIGIN, origin: ORIGIN, taken_at: "2026-12-05T00:00:00Z", items, notes: [], looked: { scripts: 0, tool_lists: 1 } });
const wayOf = (tool: string, kind: "read" | "change"): ToolWay => ({ via: "mcp", endpoint: "/mcp", steps: [{ tool, args: {}, kind }] });

function setup(toolFn: ObjectiveSurface["tool"], controls: string[] = []) {
  const view = viewOf(controls);
  const saved: Array<{ name: string; goal?: ObjectiveGoal }> = [];
  const acts: string[] = [];
  let drops = 0;
  const surface: ObjectiveSurface = {
    look: async () => view,
    act: async (req) => {
      acts.push(JSON.stringify(req));
      return { ok: true };
    },
    save: async (name, goal) => {
      saved.push({ name, ...(goal ? { goal } : {}) });
      return { name, updated: false };
    },
    drop: async () => {
      drops++;
    },
    ...(toolFn ? { tool: toolFn } : {}),
  };
  const features = new FeatureList(ORIGIN);
  features.add(view);
  const run = (items: SeedItem[]) => exploreObjectives({ readyGapMs: 0, seed: seed(items), features, surface, limitMs: 60_000, now: Date.now });
  return { run, saved, acts, drops: () => drops };
}

test("R116: a read item whose tool answers saves ONE skill with a data check and the tool way, and says it uses the app's own tools", async () => {
  const t = setup(async (it) => ({ way: wayOf(it.tool!.name, "read"), data: [{ id: 1, total: 2 }] }));
  const r = await t.run([item("List orders", "read", "list_orders")]);
  assert.equal(t.saved.length, 1, r.message);
  const g = t.saved[0]!.goal!;
  assert.equal(g.objective, "List orders");
  assert.deepEqual(g.check, { kind: "data", op: "List orders", fields: ["id", "total"] });
  assert.equal(g.tool?.steps[0]?.tool, "list_orders");
  assert.ok(t.drops() >= 1);
  assert.equal(r.viaTool.length, 1);
  assert.equal(r.viaTool[0]!.name, "List orders");
  assert.match(r.message, /app's own tools/);
  assert.deepEqual(t.acts, []);
});

test("R116: a change item saves with the tool way and NO check", async () => {
  const t = setup(async (it) => ({ way: wayOf(it.tool!.name, "change") }));
  const r = await t.run([item("Clear cache", "change", "clear_cache")]);
  assert.equal(t.saved.length, 1, r.message);
  const g = t.saved[0]!.goal!;
  assert.equal(g.check, undefined);
  assert.equal(g.tool?.steps[0]?.kind, "change");
  assert.equal(r.viaTool.length, 1);
  assert.deepEqual(t.acts, []);
});

test("R116: a change item whose tool has no way is skipped and never pressed, even with a matching control on screen", async () => {
  const t = setup(async () => ({ why: 'its tool needs "id" and I cannot guess a safe value' }), ["Clear cache"]);
  const r = await t.run([item("Clear cache", "change", "clear_cache")]);
  assert.equal(t.saved.length, 0);
  assert.equal(r.skipped.length >= 1, true);
  assert.match(r.skipped[0]!.why, /"id"/);
  assert.deepEqual(t.acts, []);
  assert.equal(r.viaTool.length, 0);
});

test("R116: a read item whose tool answers nothing is skipped with the reason", async () => {
  const t = setup(async (it) => ({ way: wayOf(it.tool!.name, "read"), data: [] }));
  const r = await t.run([item("List orders", "read", "list_orders")]);
  assert.equal(t.saved.length, 0);
  const sk = r.skipped.find((x) => x.name === "List orders");
  assert.ok(sk, JSON.stringify(r.skipped));
  assert.match(sk.why, /nothing came back/);
  assert.equal(r.viaTool.length, 0);
});
