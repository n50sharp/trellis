// D77: an agent start that gets Kheira's already running exploring session back is told not to start another one.
import assert from "node:assert/strict";
import { test } from "node:test";
import { appLearnTools, type AppLearnHost, type AppLearnSessionView } from "./app_learn.ts";
import { Registry } from "./registry.ts";
import { makeCtx, rmrf, tempDir, text } from "./testutil.ts";

const session = (o: Partial<AppLearnSessionView> = {}): AppLearnSessionView => ({ id: "la-9", pane_id: "p-1", app: { name: "God's Eye View", origin: "http://127.0.0.1:42003" }, state: "learning", started_at: "2026-12-03T10:00:00.000Z", ends_at: "2026-12-03T10:10:00.000Z", seen: 0, calls: 0, writes: 0, ...o });

function rig(already: boolean) {
  const host: AppLearnHost = {
    async start(p) {
      return { ...session({ pane_id: p.pane_id, ...(already ? { already_running: true } : {}) }), watch: { id: "lr-9", explore: true, ends_at: "2026-12-03T10:05:00.000Z", steps: 0, refused: 0 } };
    },
    async stop() {
      throw new Error("unused");
    },
    async status() {
      return { learning: true, sessions: [session()] };
    },
  };
  const reg = new Registry();
  for (const t of appLearnTools(() => host)) reg.register(t);
  const ws = tempDir();
  const ctx = makeCtx(ws);
  return { call: (a: unknown) => reg.runTool("app_learn", a, { ...ctx, toolCallId: "tc-1" }), done: () => rmrf(ws) };
}

test("D77: already_running -> Kheira started it, do not start another, use save and stop", async () => {
  const t = rig(true);
  const r = await t.call({ action: "start", pane_id: "p-1", explore: true });
  const txt = text(r);
  assert.ok(!r.isError, txt);
  assert.match(txt, /Kheira already started the exploring session/);
  assert.match(txt, /Do not start another/i);
  assert.match(txt, /app_learn save/);
  assert.match(txt, /app_learn stop/);
  assert.match(txt, /2026-12-03T10:05:00/);
  t.done();
});

test("D77: a normal start keeps its old text", async () => {
  const t = rig(false);
  const txt = text(await t.call({ action: "start", pane_id: "p-1", explore: true }));
  assert.doesNotMatch(txt, /Kheira already started/);
  assert.match(txt, /exploring/i);
  t.done();
});
