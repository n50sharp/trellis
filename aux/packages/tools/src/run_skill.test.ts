// run_skill (D41): one tool call runs a learned skill by name; offered only where a learned skill exists.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { Registry } from "./registry.ts";
import { paneTools, type PaneToolHost } from "./pane.ts";
import { hasLearnedSkills } from "./run_skill.ts";
import { makeCtx, rmrf, tempDir, text } from "./testutil.ts";

function host(answer: (req: Record<string, unknown>) => unknown) {
  const calls: Array<{ pane: string; agent: string; request: Record<string, unknown>; intent?: string; signal?: AbortSignal }> = [];
  const h = {
    async act(pane: string, agent: string, request: Record<string, unknown>, opts: { intent?: string; signal?: AbortSignal } = {}) {
      calls.push({ pane, agent, request, ...opts });
      return answer(request);
    },
  } as unknown as PaneToolHost;
  return { h, calls };
}

function skillsHome(learned: boolean) {
  const home = tempDir("trellis-skillhome-");
  const dir = path.join(home, "shared-skills", "learned-world-map-show-cloud-layer");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "SKILL.md"), `---\nname: learned-world-map-show-cloud-layer\ndescription: x\n${learned ? "learned: true\n" : ""}---\nbody\n`);
  return home;
}

test("run_skill is offered only where this agent can see a learned skill (a hand-written skill does not count)", async () => {
  const f = host(() => ({}));
  for (const [learned, offered] of [[true, true], [false, false]] as const) {
    const home = skillsHome(learned);
    const ws = tempDir();
    const reg = new Registry();
    for (const t of paneTools(() => f.h)) reg.register(t);
    const av = await reg.availability(makeCtx(ws, { home }));
    assert.equal(av.available.some((t) => t.name === "run_skill"), offered, `learned=${learned}`);
    assert.equal(hasLearnedSkills({ home }), offered);
    rmrf(home);
    rmrf(ws);
  }
  assert.equal(hasLearnedSkills({ home: "/nonexistent-home-d41" }), false);
});

test("run_skill: one call sends one pane.act of kind run_skill with the cleaned name, the intent and the signal; the result lists every step", async () => {
  const f = host((req) => ({
    ok: true,
    step: 5,
    kind: "run_skill",
    summary: `Ran 2 steps of World map: ${String(req.name)}.`,
    steps: [
      { ok: true, step: 4, kind: "click", summary: 'Clicked button "Layers"' },
      { ok: true, step: 5, kind: "click", summary: 'Clicked option "Cloud layer"', result: "ok" },
    ],
    snapshot: { text: "[e1] button Layers" },
  }));
  const home = skillsHome(true);
  const ws = tempDir();
  const reg = new Registry();
  for (const t of paneTools(() => f.h)) reg.register(t);
  const r = await reg.runTool("run_skill", { pane_id: "p-1", name: "  show   cloud layer ", intent: "show the clouds" }, { ...makeCtx(ws, { home }), toolCallId: "tc-1" });
  assert.equal(r.details.isError, false);
  assert.equal(f.calls.length, 1, "ONE host call, not one per step");
  assert.deepEqual([f.calls[0]!.pane, f.calls[0]!.agent, f.calls[0]!.request, f.calls[0]!.intent], ["p-1", "agent-test", { kind: "run_skill", name: "show cloud layer" }, "show the clouds"]);
  assert.ok(f.calls[0]!.signal, "the call can be cancelled");
  const t = text(r);
  assert.match(t, /Ran 2 steps of World map: show cloud layer/);
  assert.match(t, /step 4 click: Clicked button "Layers"/);
  assert.match(t, /step 5 click: Clicked option "Cloud layer" \(result ok\)/);
  assert.match(t, /\[e1\] button Layers/);
  rmrf(home);
  rmrf(ws);
});

test("run_skill: a failed run is a tool error that names the code; a host error keeps its code; a blank name is refused before any call", async () => {
  const home = skillsHome(true);
  const ws = tempDir();
  const failing = host(() => ({ ok: false, step: 3, kind: "run_skill", summary: "Step 2 types a secret, which was never stored.", steps: [{ ok: true, step: 3, kind: "click", summary: "Clicked" }], error: { code: "needs_input", message: "Step 2 types a secret, which was never stored. Do that one by hand." } }));
  let reg = new Registry();
  for (const t of paneTools(() => failing.h)) reg.register(t);
  const ctx = { ...makeCtx(ws, { home }), toolCallId: "tc-1" };
  const r = await reg.runTool("run_skill", { pane_id: "p-1", name: "log in" }, ctx);
  assert.equal(r.details.isError, true);
  assert.match(text(r), /needs_input: Step 2 types a secret/);

  const boom = host(() => {
    throw Object.assign(new Error('no learned skill called "zzz"'), { code: "E_NOT_FOUND" });
  });
  reg = new Registry();
  for (const t of paneTools(() => boom.h)) reg.register(t);
  const nf = await reg.runTool("run_skill", { pane_id: "p-1", name: "zzz" }, ctx);
  assert.equal(nf.details.isError, true);
  assert.match(text(nf), /E_NOT_FOUND/);
  assert.match(text(nf), /zzz/);

  const none = await reg.runTool("run_skill", { pane_id: "p-1", name: "   " }, ctx);
  assert.equal(none.details.isError, true);
  assert.equal(boom.calls.length, 1, "the blank name made no host call");
  rmrf(home);
  rmrf(ws);
});

test("run_skill does not name tools of another toolset in its description (registry rule)", () => {
  const spec = paneTools(() => undefined).find((t) => t.name === "run_skill")!;
  assert.ok(spec);
  assert.doesNotMatch(spec.description, /skill_view|skills_list|terminal|web_fetch/);
});

test("R112b: run_skill passes inputs to pane.act and rejects non-text input values", async () => {
  const home = skillsHome(true);
  const ws = tempDir();
  const f = host(() => ({ ok: true, step: 1, kind: "run_skill", summary: "ok", steps: [] }));
  const reg = new Registry();
  for (const t of paneTools(() => f.h)) reg.register(t);
  const ctx = { ...makeCtx(ws, { home }), toolCallId: "tc-2" };

  const r = await reg.runTool("run_skill", { pane_id: "p-1", name: "Go to [place]", inputs: { place: "Tokyo" } }, ctx);
  assert.equal(r.details.isError, false);
  assert.deepEqual(f.calls[0]!.request, {
    kind: "run_skill",
    name: `Go to [place]\u001f${JSON.stringify({ place: "Tokyo" })}`,
    inputs: { place: "Tokyo" },
  });

  const bad = await reg.runTool("run_skill", { pane_id: "p-1", name: "Go to [place]", inputs: { place: 123 } }, ctx);
  assert.equal(bad.details.isError, true);
  assert.match(text(bad), /E_BAD_REQUEST/);
  rmrf(home);
  rmrf(ws);
});
