// D102 (Kheira v1.0.4): app_learn action "checkup" is the agent's skill check-up ("check my skills", "tidy my skills"). It rides the
// existing app_learn request of the pane socket (the node reads the "wl1:" hint), asks nothing of the owner, and hands the node's
// plain summary to the agent word for word.
import assert from "node:assert/strict";
import { test } from "node:test";
import { appLearnTools, type AppLearnHost } from "./app_learn.ts";
import { Registry } from "./registry.ts";
import { makeCtx, rmrf, tempDir, text } from "./testutil.ts";

test("D102: checkup sends one request with the app and merge choice, and returns the node's summary", async () => {
  const seen: Array<Record<string, unknown>> = [];
  const host = {
    async start(p: Record<string, unknown>) {
      seen.push(p);
      return { checkup: true, summary: "Skill check-up for World map: I looked at 3 skills and 2 are left.\nNothing was deleted." };
    },
  } as unknown as AppLearnHost;
  const reg = new Registry();
  for (const t of appLearnTools(() => host)) reg.register(t);
  const ws = tempDir();
  try {
    const r = await reg.runTool("app_learn", { action: "checkup", app_name: "World map", merge: false }, { ...makeCtx(ws), toolCallId: "tc-1" });
    assert.ok(!r.isError, text(r));
    assert.match(text(r), /Skill check-up for World map: I looked at 3 skills/);
    assert.match(text(r), /Tell the owner/);
    assert.equal(seen.length, 1);
    assert.equal(seen[0]!["pane_id"], "*");
    const hint = String(seen[0]!["app_name"]);
    assert.ok(hint.startsWith("wl1:"));
    assert.deepEqual(JSON.parse(hint.slice(4)), { checkup: true, app: "World map", merge: false });
    // all apps, default merge: nothing extra is sent
    await reg.runTool("app_learn", { action: "checkup" }, { ...makeCtx(ws), toolCallId: "tc-2" });
    assert.deepEqual(JSON.parse(String(seen[1]!["app_name"]).slice(4)), { checkup: true });
  } finally {
    rmrf(ws);
  }
});

test("D102: the tool's own words tell the agent when to use the check-up and that nothing is deleted without the owner's yes", () => {
  const spec = appLearnTools(() => undefined)[0]!;
  assert.match(spec.description, /check my skills/i);
  assert.match(spec.description, /tidy my skills/i);
  assert.match(spec.description, /never deletes/i);
});

test("D102: a node that answers without a summary is an error the agent can read, not an empty answer", async () => {
  const host = { async start() { return {}; } } as unknown as AppLearnHost;
  const reg = new Registry();
  for (const t of appLearnTools(() => host)) reg.register(t);
  const ws = tempDir();
  try {
    const r = await reg.runTool("app_learn", { action: "checkup" }, { ...makeCtx(ws), toolCallId: "tc-3" });
    assert.ok(r.isError);
    assert.match(text(r), /could not check/i);
  } finally {
    rmrf(ws);
  }
});
