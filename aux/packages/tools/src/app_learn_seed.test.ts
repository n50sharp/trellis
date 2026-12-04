// R114: the agent shows the owner the feature seed list through app_learn action seed_list (a tool, not a chat regex). The tool asks the
// node over the same wl1: hint the check-up uses and gives the node's plain words back, with a line telling the agent to pass them on.
import assert from "node:assert/strict";
import { test } from "node:test";
import { appLearnTools, type AppLearnHost } from "./app_learn.ts";
import { Registry } from "./registry.ts";
import { makeCtx, rmrf, tempDir, text } from "./testutil.ts";

function reg(host: AppLearnHost | undefined) {
  const r = new Registry();
  for (const t of appLearnTools(() => host)) r.register(t);
  return r;
}

test("R114: seed_list asks the node with the seed_list hint (app name and pane go along) and returns its words", async () => {
  const calls: Array<{ pane_id: string; app_name?: string }> = [];
  const host = {
    async start(p: { pane_id: string; app_name?: string }) {
      calls.push(p);
      return { seed_list: true, text: "Before exploring I read the app's own files. Found 2 candidate abilities:\n- List orders (read)\n- Export report (change)" };
    },
  } as unknown as AppLearnHost;
  const ws = tempDir();
  try {
    const r = await reg(host).runTool("app_learn", { action: "seed_list", pane_id: "p1", app_name: "Shop" }, { ...makeCtx(ws), toolCallId: "tc-1" });
    assert.ok(!r.isError, text(r));
    assert.match(text(r), /List orders \(read\)/);
    assert.match(text(r), /Export report \(change\)/);
    assert.match(text(r), /Tell the owner/);
    assert.equal(calls.length, 1);
    assert.equal(calls[0]!.pane_id, "p1");
    assert.deepEqual(JSON.parse(calls[0]!.app_name!.slice(4)), { seed_list: true, app: "Shop" });
    assert.ok(calls[0]!.app_name!.startsWith("wl1:"));
  } finally {
    rmrf(ws);
  }
});

test("R114: seed_list needs no pane and no approval; an empty node answer is an error that says so", async () => {
  const ws = tempDir();
  try {
    let seen = "";
    const ok = { async start(p: { pane_id: string }) { seen = p.pane_id; return { seed_list: true, text: "I have not read any app's own files yet." }; } } as unknown as AppLearnHost;
    const r = await reg(ok).runTool("app_learn", { action: "seed_list" }, { ...makeCtx(ws), toolCallId: "tc-2" });
    assert.ok(!r.isError, text(r));
    assert.equal(seen, "*");
    const empty = { async start() { return {}; } } as unknown as AppLearnHost;
    const bad = await reg(empty).runTool("app_learn", { action: "seed_list" }, { ...makeCtx(ws), toolCallId: "tc-3" });
    assert.ok(bad.isError);
    assert.match(text(bad), /no answer/);
  } finally {
    rmrf(ws);
  }
});

test("R114: the tool's description tells the agent to use seed_list when the owner asks for the feature list", () => {
  const spec = appLearnTools(() => undefined)[0]!;
  assert.match(spec.description, /seed_list/);
  assert.match(spec.description, /feature list/i);
});
