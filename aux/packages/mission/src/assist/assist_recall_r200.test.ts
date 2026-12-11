// R200 F3 (docs/ux/v112/r200-chat-speed.md section 3, card F3): every agent turn made for an owner's ask carries the owner's
// own words (opts.recall_text, recallTextFor(session_id)), so recall does not search the wrapped prompt.
// Stub deps copied from assist_timing_r200.test.ts.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as assistMod from "./assist.ts";

const { createAssist } = assistMod;
// read through the namespace so each test fails on its own while the exports do not exist
const mod = assistMod as unknown as {
  withRecallText?: <T>(sessionId: string, words: string, fn: () => Promise<T>) => Promise<T>;
  recallTextFor?: (sessionId: string) => string | undefined;
};
const held = (sid: string): string | undefined => {
  assert.equal(typeof mod.recallTextFor, "function", "recallTextFor is exported");
  return mod.recallTextFor!(sid);
};

interface Seen {
  prompt: string;
  session_id: string;
  recall_text: unknown;
  held: string | undefined;
}

function stubDeps(t: TestContext, replies: string[], extra: Record<string, unknown> = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "assist-recall-r200-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const seen: Seen[] = [];
  const deps = {
    stateDir: dir,
    agentName: () => "",
    runTurn: async (prompt: string, opts: { session_id: string; profile: string; recall_text?: string }) => {
      seen.push({ prompt, session_id: opts.session_id, recall_text: opts.recall_text, held: mod.recallTextFor?.(opts.session_id) });
      return replies[Math.min(seen.length - 1, replies.length - 1)]!;
    },
    context: async () => ({ mission: "m1", steps: [], machines_online: [] }),
    missionMachine: async () => null,
    mainNode: async () => "n-local",
    browserTabs: async () => [],
    missionBrief: async () => "",
    machines: async () => [{ node: "n-ryzen", name: "Ryzen", online: true }],
    machineTasks: async () => [],
    browserStatus: async () => null,
    work: {
      open: async () => true,
      take: async () => ({ task_id: "t1", moved_to_running: false }),
      stop: async () => 0,
      status: () => "",
    },
    log: () => undefined,
    ...extra,
  };
  return { deps, seen };
}

const OK_REPLY = '{"say":"Fine","patch":null}';
const WORDS = "please check the pump in the north shed";

test("R200 F3: withRecallText holds the words only while fn runs and returns fn's result", async () => {
  assert.equal(typeof mod.withRecallText, "function", "withRecallText is exported");
  assert.equal(held("s-a"), undefined);
  const out = await mod.withRecallText!("s-a", "the words", async () => {
    await new Promise((r) => setTimeout(r, 5));
    assert.equal(held("s-a"), "the words");
    assert.equal(held("s-other"), undefined);
    return 7;
  });
  assert.equal(out, 7);
  assert.equal(held("s-a"), undefined);
});

test("R200 F3: withRecallText clears the words when fn throws", async () => {
  assert.equal(typeof mod.withRecallText, "function", "withRecallText is exported");
  await assert.rejects(
    mod.withRecallText!("s-b", "the words", async () => {
      throw new Error("boom");
    }),
    /boom/,
  );
  assert.equal(held("s-b"), undefined);
});

test("R200 F3: the helper turn gets the owner's own words, not the prompt", async (t) => {
  const { deps, seen } = stubDeps(t, [OK_REPLY]);
  await createAssist(deps as never).ask({ screen: "operate", mission_id: "m1", text: WORDS });
  assert.equal(seen.length, 1);
  assert.notEqual(seen[0]!.prompt, WORDS, "the prompt is wrapped");
  assert.equal(seen[0]!.recall_text, WORDS);
  assert.equal(seen[0]!.held, WORDS);
  assert.equal(held(seen[0]!.session_id), undefined, "cleared after the turn");
});

test("R200 F3 + F8: a plain-words reply is the answer in one turn, and that turn got the owner's words", async (t) => {
  const { deps, seen } = stubDeps(t, ["this is not JSON", OK_REPLY]);
  const out = await createAssist(deps as never).ask({ screen: "operate", mission_id: "m1", text: WORDS });
  assert.equal(seen.length, 1, "R200 F8: plain words cost no second model call");
  assert.match(out.say, /this is not JSON/);
  assert.equal(seen[0]!.recall_text, WORDS);
  assert.equal(seen[0]!.held, WORDS);
});

test("R200 F3: the helper's retry turn (a cut-off JSON reply) gets the owner's words too", async (t) => {
  const { deps, seen } = stubDeps(t, ['{"say": "cut', OK_REPLY]);
  await createAssist(deps as never).ask({ screen: "operate", mission_id: "m1", text: WORDS });
  assert.equal(seen.length, 2);
  for (const s of seen) {
    assert.equal(s.recall_text, WORDS);
    assert.equal(s.held, WORDS);
  }
});

test("R200 F3: the follow-up turn after a pane action gets the owner's words too", async (t) => {
  const { deps, seen } = stubDeps(t, ['{"say":"Looking","patch":null,"pane_act":{"node":"n-local","pane_id":"p1","kind":"snapshot"}}', OK_REPLY], {
    paneAct: async () => "the page text",
  });
  await createAssist(deps as never).ask({ screen: "operate", mission_id: "m1", text: WORDS });
  assert.ok(seen.length >= 2, `expected a follow-up turn, got ${seen.length}`);
  for (const s of seen) {
    assert.equal(s.recall_text, WORDS);
    assert.equal(s.held, WORDS);
  }
});

test("R200 F3: a runTurn that fails leaves no words behind", async (t) => {
  let sid = "";
  let during: string | undefined;
  const { deps } = stubDeps(t, [OK_REPLY], {
    runTurn: async (_p: string, opts: { session_id: string }) => {
      sid = opts.session_id;
      during = mod.recallTextFor?.(sid);
      throw new Error("model down");
    },
  });
  await assert.rejects(createAssist(deps as never).ask({ screen: "operate", mission_id: "m1", text: WORDS }), /model down/);
  assert.equal(during, WORDS);
  assert.equal(held(sid), undefined);
});

test("R200 F3: the mission agent turn (to: mission) gets the owner's words", async (t) => {
  const { deps, seen } = stubDeps(t, ['{"say":"Fine"}']);
  await createAssist(deps as never).ask({ screen: "operate", mission_id: "m1", text: WORDS, to: "mission" });
  assert.equal(seen.length, 1);
  assert.equal(seen[0]!.session_id, "mission-agent:m1");
  assert.equal(seen[0]!.recall_text, WORDS);
  assert.equal(seen[0]!.held, WORDS);
  assert.equal(held("mission-agent:m1"), undefined);
});

test("R200 F3: a machine agent ask holds the owner's words for chat:<sid>:<node> while machineTurn runs", async (t) => {
  const calls: Array<{ text: string; session_id: string; held: string | undefined }> = [];
  const { deps } = stubDeps(t, [OK_REPLY], {
    machineTurn: async (_node: string, text: string, session_id: string) => {
      calls.push({ text, session_id, held: mod.recallTextFor?.(session_id) });
      return "all good";
    },
  });
  await createAssist(deps as never).ask({ screen: "operate", mission_id: "m1", text: WORDS, to: "machine:n-ryzen" });
  assert.equal(calls.length, 1);
  assert.match(calls[0]!.session_id, /^chat:.+:n-ryzen$/);
  assert.equal(calls[0]!.held, WORDS);
  assert.equal(held(calls[0]!.session_id), undefined);
});
