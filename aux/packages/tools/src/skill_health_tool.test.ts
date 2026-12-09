// v1.1.0 C9 (docs/78-v110-design.md 6.5): skill_health through the real registry path (createDefaultRegistry -> runTool):
// memory toolset, hidden without the node's bus, one skill.health request per call, the node's plain words returned.
import assert from "node:assert/strict";
import os from "node:os";
import { test } from "node:test";

import { createDefaultRegistry, crossToolsetMentions, SKILL_HEALTH_ACTIONS, type ToolContext } from "./index.ts";

const text = (r: { content: Array<{ type: string; text?: string }> }) => r.content.map((c) => c.text ?? "").join("");

test("skill_health is in the memory toolset of the default registry, E_UNAVAILABLE without the bus; descriptions name no other toolset's tool", async () => {
  const reg = createDefaultRegistry();
  const spec = reg.get("skill_health");
  assert.ok(spec);
  assert.equal(spec.toolset, "memory");
  assert.deepEqual([...SKILL_HEALTH_ACTIONS], ["status", "try_again", "rollback", "repair", "relearn", "retire"]);
  const bare = await reg.runTool("skill_health", { action: "status", skill: "deploy" }, { agentId: "a", sessionId: "s", workspace: os.tmpdir(), toolCallId: "b" });
  assert.equal(bare.isError, true);
  assert.match(text(bare), /^E_UNAVAILABLE skill_health needs this machine's memory service/);
  assert.deepEqual(crossToolsetMentions(reg.list()).filter((m) => m.tool === "skill_health" || m.tool === "memory_manage"), []);
});

test("each action is one skill.health request; try_again answers in the turn, rollback answers that it waits", async () => {
  const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  const ctx: ToolContext = {
    agentId: "overlord",
    sessionId: "s1",
    workspace: os.tmpdir(),
    core: {
      busRequest: async (method, params) => {
        calls.push({ method, params });
        if (params.action === "try_again") return { text: "The hold on deploy is lifted: it will be tried once more." };
        if (params.action === "rollback") return { text: "I will do it as soon as deploy is not in use; you will see it under Changes made in the background (change:owner:1).", queued: true };
        return { text: "deploy: working, 4 of 5 runs worked" };
      },
    },
  };
  const reg = createDefaultRegistry();
  assert.match(text(await reg.runTool("skill_health", { action: "status", skill: "deploy" }, { ...ctx, toolCallId: "a" })), /4 of 5 runs worked/);
  assert.match(text(await reg.runTool("skill_health", { action: "try_again", skill: "skill:deploy" }, { ...ctx, toolCallId: "b" })), /hold on deploy is lifted/);
  assert.match(text(await reg.runTool("skill_health", { action: "rollback", skill: "deploy" }, { ...ctx, toolCallId: "c" })), /as soon as deploy is not in use/);
  assert.deepEqual(calls.map((c) => [c.method, c.params.action, c.params.skill]), [
    ["skill.health", "status", "deploy"],
    ["skill.health", "try_again", "skill:deploy"],
    ["skill.health", "rollback", "deploy"],
  ]);
  const bad = await reg.runTool("skill_health", { action: "retire", skill: "the one that broke" }, { ...ctx, toolCallId: "d" });
  assert.equal(bad.isError, true);
  assert.equal(calls.length, 3, "a free-text skill never reaches the node");
  const unknown = await reg.runTool("skill_health", { action: "delete", skill: "deploy" }, { ...ctx, toolCallId: "e" });
  assert.equal(unknown.isError, true, "only the six actions");
});
