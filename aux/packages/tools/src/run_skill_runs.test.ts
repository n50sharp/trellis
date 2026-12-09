// C13 (Kheira v1.1.0 M13b, docs/78-v110-design.md 5.1 'Hooks'): run_skill passes the turn's id and model (and the mission task)
// from the ToolContext with the pane act, so the node's skill_run record says which turn and model ran the skill. A call
// with none of them (the fast path, which has no turn) sends the name exactly as before.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { Registry, type ToolContext } from "./registry.ts";
import { paneTools, type PaneToolHost } from "./pane.ts";
import { RUN_META_SEP, runMetaOf } from "./run_skill.ts";
import { makeCtx, rmrf, tempDir } from "./testutil.ts";

function host() {
  const calls: Array<{ request: Record<string, unknown>; intent?: string }> = [];
  const h = {
    async act(_pane: string, _agent: string, request: Record<string, unknown>, opts: { intent?: string } = {}) {
      calls.push({ request, ...(opts.intent !== undefined ? { intent: opts.intent } : {}) });
      return { ok: true, step: 1, kind: "run_skill", summary: "ok", steps: [] };
    },
  } as unknown as PaneToolHost;
  return { h, calls };
}

function learnedHome() {
  const home = tempDir("trellis-skillhome-");
  const dir = path.join(home, "shared-skills", "learned-world-map-show-cloud-layer");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "SKILL.md"), "---\nname: learned-world-map-show-cloud-layer\ndescription: x\nlearned: true\n---\nbody\n");
  return home;
}

test("C13: an agent turn's run_skill carries agent_id, turn_id, model and the mission task after the record separator; input values stay where they were", async () => {
  const home = learnedHome();
  const ws = tempDir();
  const f = host();
  const reg = new Registry();
  for (const t of paneTools(() => f.h)) reg.register(t);
  const ctx = { ...makeCtx(ws, { home, turnId: "turn-9", mission: { mission_id: "m-1", task_id: "t-2" } }), model: "glm-5" } as ToolContext & { toolCallId: string };
  await reg.runTool("run_skill", { pane_id: "p-1", name: "Go to [place]", inputs: { place: "Tokyo" } }, ctx);
  const name = String(f.calls[0]!.request["name"]);
  const at = name.lastIndexOf(RUN_META_SEP);
  assert.ok(at > 0, "the meta part is there");
  assert.equal(name.slice(0, at), `Go to [place]\u001f${JSON.stringify({ place: "Tokyo" })}`);
  const meta = JSON.parse(name.slice(at + 1)) as Record<string, unknown>;
  assert.deepEqual(meta, { agent_id: "agent-test", turn_id: "turn-9", model: "glm-5", mission_id: "m-1", task_id: "t-2" });
  assert.ok(!JSON.stringify(meta).includes("Tokyo"), "the meta never holds an input value");
  // the pane's step line says the skill in plain words, not the meta
  assert.equal(f.calls[0]!.intent, "skill: Go to [place]");
  rmrf(home);
  rmrf(ws);
});

test("C13: without a turn, model or mission (the fast path) the name is sent exactly as before", async () => {
  const home = learnedHome();
  const ws = tempDir();
  const f = host();
  const reg = new Registry();
  for (const t of paneTools(() => f.h)) reg.register(t);
  await reg.runTool("run_skill", { pane_id: "p-1", name: "show cloud layer", intent: "skill: show cloud layer (picked by fast path, 0.2 s)" }, makeCtx(ws, { home }));
  assert.deepEqual(f.calls[0]!.request, { kind: "run_skill", name: "show cloud layer" });
  assert.equal(f.calls[0]!.intent, "skill: show cloud layer (picked by fast path, 0.2 s)");
  assert.equal(runMetaOf({ agentId: "a", sessionId: "s", workspace: "" }), undefined);
  assert.deepEqual(runMetaOf({ agentId: "a", sessionId: "s", workspace: "", turnId: "t" }), { agent_id: "a", turn_id: "t" });
  rmrf(home);
  rmrf(ws);
});
