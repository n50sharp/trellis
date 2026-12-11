// R200 F4 (docs/ux/v112/r200-chat-speed.md section 3, card F4): assist.ts warms the chat session
// on history load (GET) and New chat, at most once per session, in the background; failures are logged only.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as assistMod from "./assist.ts";

const { createAssist } = assistMod;

function tmp(t: { after: (fn: () => void) => void }): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "assist-warm-r200-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("R200 F4: history warms in the background and at most once per session across repeated polls", async (t) => {
  const warmed: string[] = [];
  let releaseWarm!: () => void;
  const gate = new Promise<void>((r) => {
    releaseWarm = r;
  });

  const assist = createAssist({
    stateDir: tmp(t),
    agentName: () => "",
    warmSession: async (sid: string) => {
      warmed.push(sid);
      await gate;
    },
    runTurn: async () => '{"say":"OK","patch":null}',
  } as never);

  // history() must return right away without waiting for warmSession to finish.
  const t0 = performance.now();
  const h1 = await assist.history("operate", "m1");
  const elapsed = performance.now() - t0;
  assert.deepEqual(h1, []);
  assert.ok(elapsed < 100, `history waited ${elapsed} ms for warmSession`);

  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(warmed, ["assist-operate-m1"]);

  // Repeated GET polls must not re-warm the same session.
  await assist.history("operate", "m1");
  await assist.history("operate", "m1");
  releaseWarm();
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(warmed, ["assist-operate-m1"]);

  // Another session warms once too.
  await assist.history("operate", "m2");
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(warmed, ["assist-operate-m1", "assist-operate-m2"]);
});

test("R200 F4: newChat warms the new session once and a subsequent history call skips re-warming it", async (t) => {
  const warmed: string[] = [];
  const assist = createAssist({
    stateDir: tmp(t),
    agentName: () => "",
    warmSession: async (sid: string) => {
      warmed.push(sid);
    },
    runTurn: async () => '{"say":"OK","patch":null}',
  } as never);

  const created = await assist.newChatInfo!("operate", "m1");
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(warmed, [created.session_id]);

  await assist.history("operate", "m1", created.session_id);
  await assist.history("operate", "m1");
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(warmed, [created.session_id]);
});

test("R200 F4: rolled sessions warm the active runtime session (sid~rN)", async (t) => {
  const dir = tmp(t);
  fs.writeFileSync(path.join(dir, "assist-usage.json"), JSON.stringify({ "assist-operate-m1": { size: 100, run: 2 } }));
  const warmed: string[] = [];
  const assist = createAssist({
    stateDir: dir,
    agentName: () => "",
    warmSession: async (sid: string) => {
      warmed.push(sid);
    },
    runTurn: async () => '{"say":"OK","patch":null}',
  } as never);

  await assist.history("operate", "m1");
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(warmed, ["assist-operate-m1~r2"]);
});

test("R200 F4: a warm failure is logged only and never breaks history, newChat, or ask", async (t) => {
  const logs: string[] = [];
  const assist = createAssist({
    stateDir: tmp(t),
    agentName: () => "",
    log: (line: string) => logs.push(line),
    warmSession: async () => {
      throw new Error("agent warm boom");
    },
    runTurn: async () => '{"say":"Fine","patch":null}',
  } as never);

  const hist = await assist.history("operate", "m-fail");
  assert.deepEqual(hist, []);
  await new Promise((r) => setTimeout(r, 10));
  assert.ok(logs.some((l) => l.includes("agent warm boom")), "warm failure was logged");

  const created = await assist.newChatInfo!("operate", "m-fail");
  await new Promise((r) => setTimeout(r, 10));
  assert.ok(created.session_id.startsWith("assist-operate-m-fail-"));

  const ans = await assist.ask({ screen: "operate", mission_id: "m-fail", text: "OK" });
  assert.equal(ans.say, "Fine");
});

test("R200 F4: ask marks the session warmed so a later history poll does not warm it again", async (t) => {
  const warmed: string[] = [];
  const assist = createAssist({
    stateDir: tmp(t),
    agentName: () => "",
    warmSession: async (sid: string) => {
      warmed.push(sid);
    },
    runTurn: async () => '{"say":"OK","patch":null}',
  } as never);

  await assist.ask({ screen: "operate", mission_id: "m-asked", text: "hi" });
  await assist.history("operate", "m-asked");
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(warmed, []);
});
