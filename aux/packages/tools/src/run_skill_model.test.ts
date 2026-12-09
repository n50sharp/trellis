// C13b (Kheira v1.1.0, docs/78-v110-design.md 5.1 'Hooks'): ToolContext has a typed `model` (the turn's model, set by the
// agent runtime), and an agent's run_skill sends it in the run meta. Driven the way the runtime drives it: Registry.toAgentTools
// with one ToolContext for the session whose model is read when each call runs (a fallback mid-turn changes it).
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { Registry, type ToolContext } from "./registry.ts";
import { paneTools, type PaneToolHost } from "./pane.ts";
import { RUN_META_SEP } from "./run_skill.ts";
import { makeCtx, rmrf, tempDir } from "./testutil.ts";

function host() {
  const names: string[] = [];
  const h = {
    async act(_pane: string, _agent: string, request: Record<string, unknown>) {
      names.push(String(request["name"]));
      return { ok: true, step: 1, kind: "run_skill", summary: "ok", steps: [] };
    },
  } as unknown as PaneToolHost;
  return { h, names };
}

function metaOf(wireName: string): Record<string, unknown> | undefined {
  const at = wireName.lastIndexOf(RUN_META_SEP);
  return at < 0 ? undefined : (JSON.parse(wireName.slice(at + 1)) as Record<string, unknown>);
}

test("C13b: an agent run_skill through the registry carries the turn's model from ToolContext.model, read at each call", async () => {
  const home = tempDir("trellis-skillhome-");
  const dir = path.join(home, "shared-skills", "learned-world-map-show-cloud-layer");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "SKILL.md"), "---\nname: learned-world-map-show-cloud-layer\ndescription: x\nlearned: true\n---\nbody\n");
  const ws = tempDir();
  const f = host();
  const reg = new Registry();
  for (const t of paneTools(() => f.h)) reg.register(t);

  // like agent-runtime/src/loop.ts: one context per session, turn and model are getters on the live turn
  const live = { turnId: "turn-1", model: "claude-test" as string | undefined };
  const base = makeCtx(ws, { home });
  const ctx: ToolContext = {
    agentId: base.agentId,
    sessionId: base.sessionId,
    workspace: base.workspace,
    home,
    ...(base.core ? { core: base.core } : {}),
    get turnId() {
      return live.turnId;
    },
    get model() {
      return live.model;
    },
  };
  const tools = await reg.toAgentTools(ctx, ["pane"]);
  // each call on its own pane: the registry loop guard refuses the same call repeated in a session
  const runSkill = tools.find((t) => t.name === "run_skill");
  assert.ok(runSkill, `run_skill is offered: ${tools.map((t) => t.name).join(", ")}`);

  await runSkill.execute("tc-1", { pane_id: "p-1", name: "show cloud layer" });
  assert.deepEqual(metaOf(f.names[0]!), { agent_id: "agent-test", turn_id: "turn-1", model: "claude-test" });

  // the turn moved to its fallback model: the next call says so
  live.model = "claude-fallback";
  await runSkill.execute("tc-2", { pane_id: "p-2", name: "show cloud layer" });
  assert.deepEqual(metaOf(f.names[1]!), { agent_id: "agent-test", turn_id: "turn-1", model: "claude-fallback" });

  // no model known (an empty or absent one): the meta leaves it out, never an empty string
  live.model = undefined;
  await runSkill.execute("tc-3", { pane_id: "p-3", name: "show cloud layer" });
  assert.equal(f.names.length, 3, "every call reached the pane");
  assert.deepEqual(metaOf(f.names[2]!), { agent_id: "agent-test", turn_id: "turn-1" });
  assert.equal(f.names[2]!.slice(0, f.names[2]!.lastIndexOf(RUN_META_SEP)), "show cloud layer");
  rmrf(home);
  rmrf(ws);
});
