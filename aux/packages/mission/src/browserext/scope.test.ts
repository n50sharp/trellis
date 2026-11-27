// Mission scope of attached tabs (card t_88ec307b): a mission's agent lists and drives the tabs of its own mission only;
// an agent with no mission keeps seeing every tab.
import assert from "node:assert/strict";
import { test } from "node:test";

import { scopePanesToMission } from "./scope.ts";

const tab = (id: string, mission?: string) => ({ pane_id: id, app: "mail", url: "https://m/", source: "browser_ext", ...(mission ? { mission_id: mission } : {}) });
const own = { pane_id: "p-1", app: "x", url: "https://x/", source: "mission_task" };

function rig() {
  const calls: string[] = [];
  const base = {
    list: (_a?: string) => [own, tab("x-1-aaaaaa", "m1"), tab("x-2-aaaaaa", "m2"), tab("x-3-aaaaaa")],
    snapshot: async (id: string) => (calls.push(`snap ${id}`), { text: "t", url: "u" }),
    act: async (id: string) => (calls.push(`act ${id}`), { ok: true }),
    other: () => "kept",
  };
  const agents: Record<string, string | undefined> = { "agent-m1": "m1", "agent-m2": "m2" };
  const scoped = scopePanesToMission(base, { missionOfAgent: (a) => agents[a], isExtId: (id) => /^x-/.test(id) });
  return { scoped, calls };
}

test("a mission agent lists its own pane and its mission's tabs, not another mission's", () => {
  const { scoped } = rig();
  const ids = (scoped.list("agent-m1") as Array<{ pane_id: string }>).map((p) => p.pane_id);
  assert.deepEqual(ids, ["p-1", "x-1-aaaaaa"]);
  assert.deepEqual((scoped.list("agent-m2") as Array<{ pane_id: string }>).map((p) => p.pane_id), ["p-1", "x-2-aaaaaa"]);
  assert.equal(scoped.other(), "kept");
});

test("an agent with no mission still sees every tab", () => {
  const { scoped } = rig();
  assert.equal((scoped.list("chat-assistant") as unknown[]).length, 4);
});

test("the step agent can snapshot and act on its mission's tab; another mission's tab is E_FORBIDDEN", async () => {
  const { scoped, calls } = rig();
  await scoped.snapshot("x-1-aaaaaa", "agent-m1");
  await scoped.act("x-1-aaaaaa", "agent-m1", { kind: "click" });
  assert.deepEqual(calls, ["snap x-1-aaaaaa", "act x-1-aaaaaa"]);
  await assert.rejects(() => scoped.snapshot("x-2-aaaaaa", "agent-m1"), { code: "E_FORBIDDEN" });
  await assert.rejects(() => scoped.act("x-2-aaaaaa", "agent-m1", { kind: "click" }), { code: "E_FORBIDDEN" });
  await scoped.snapshot("x-2-aaaaaa", "chat-assistant"); // no mission: as before
});
