// R141: app_learn action "delete_all" is how the owner deletes every learned skill from Agent Chat (no page button). It rides the app_learn
// request of the pane socket like checkup (the node reads the "wl1:" hint, asks the owner on a card and writes a backup first) and hands
// the node's plain answer, with where the backup is, to the agent.
import assert from "node:assert/strict";
import { test } from "node:test";
import { appLearnTools, type AppLearnHost } from "./app_learn.ts";
import { Registry } from "./registry.ts";
import { makeCtx, rmrf, tempDir, text } from "./testutil.ts";

test("R141: delete_all sends one request with the scope (default every machine) and returns the node's answer", async () => {
  const seen: Array<Record<string, unknown>> = [];
  const host = {
    async start(p: Record<string, unknown>) {
      seen.push(p);
      return { delete_all: true, deleted: ["learned-a"], backup: "/state/learned-skills-backup/t1", message: "I deleted 1 learned skill. A backup of every one was written first, to /state/learned-skills-backup/t1." };
    },
  } as unknown as AppLearnHost;
  const reg = new Registry();
  for (const t of appLearnTools(() => host)) reg.register(t);
  const ws = tempDir();
  try {
    const r = await reg.runTool("app_learn", { action: "delete_all" }, { ...makeCtx(ws), toolCallId: "tc-1" });
    assert.ok(!r.isError, text(r));
    assert.match(text(r), /I deleted 1 learned skill/);
    assert.match(text(r), /backup/);
    assert.equal(seen[0]!["pane_id"], "*");
    assert.deepEqual(JSON.parse(String(seen[0]!["app_name"]).slice(4)), { delete_all: true, scope: "all" });
    await reg.runTool("app_learn", { action: "delete_all", scope: "here" }, { ...makeCtx(ws), toolCallId: "tc-2" });
    assert.deepEqual(JSON.parse(String(seen[1]!["app_name"]).slice(4)), { delete_all: true, scope: "here" });
  } finally {
    rmrf(ws);
  }
});

test("R141: the tool's words say delete_all is only for the owner's ask, needs the owner's yes on a card, and backs up first", () => {
  const spec = appLearnTools(() => undefined)[0]!;
  assert.match(spec.description, /delete_all deletes EVERY learned skill: use it only when the owner asks/);
  assert.match(spec.description, /approves it on a card first/);
  assert.match(spec.description, /backup of every skill is written before anything is deleted/);
});

test("R141: a node that gives no answer about deleting is an error the agent can read", async () => {
  const host = { async start() { return {}; } } as unknown as AppLearnHost;
  const reg = new Registry();
  for (const t of appLearnTools(() => host)) reg.register(t);
  const ws = tempDir();
  try {
    const r = await reg.runTool("app_learn", { action: "delete_all" }, { ...makeCtx(ws), toolCallId: "tc-3" });
    assert.ok(r.isError);
    assert.match(text(r), /no answer about deleting/);
  } finally {
    rmrf(ws);
  }
});
