// R162 + R163 (Windows, Kheira v1.0.12): renaming the temp file over assist.json / assist-sessions.json failed with
// "EPERM: operation not permitted, rename ..." and the owner saw that text as the agent's answer; and a New chat whose
// sessions-map save failed never switched, so the old messages stayed. The fake fs below makes rename fail the way
// Windows does (these tests run on Linux, where the real error cannot happen).
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, test } from "node:test";

import { createAssist, postMissionChatLine, readAssistChatsSync, setAssistWriteOptionsForTest, SAVE_FAILED_LINE } from "./assist.ts";

function failingIo(failures: number, opts?: { inPlaceFails?: boolean }) {
  let left = failures;
  const calls = { rename: 0 };
  const eperm = (from: string, to: string) =>
    Object.assign(new Error(`EPERM: operation not permitted, rename '${from}' -> '${to}'`), { code: "EPERM" });
  return {
    calls,
    options: {
      retry: { tries: 10, delayMs: () => 0 },
      io: {
        rename: async (from: string, to: string) => {
          calls.rename++;
          if (left > 0) {
            left--;
            throw eperm(from, to);
          }
          await fs.promises.rename(from, to);
        },
        renameSync: (from: string, to: string) => {
          calls.rename++;
          if (left > 0) {
            left--;
            throw eperm(from, to);
          }
          fs.renameSync(from, to);
        },
        ...(opts?.inPlaceFails
          ? {
              writeFile: async (p: string) => {
                throw eperm(p, p);
              },
            }
          : {}),
      },
    },
  };
}

afterEach(() => setAssistWriteOptionsForTest({}));

const tmp = (n: string) => fs.mkdtempSync(path.join(os.tmpdir(), `assist-eperm-${n}-`));
// R200 F9: the chat files sit in <state>/assist-chats/, so temp files are looked for in sub-folders too
const leftovers = (dir: string) => fs.readdirSync(dir, { recursive: true }).map(String).filter((f) => f.includes("tmp"));
const savedText = (dir: string) => JSON.stringify(readAssistChatsSync(dir));

test("rename over the chat file fails with EPERM twice: ask answers normally, history saved, no temp left", async () => {
  const dir = tmp("a");
  try {
    const fake = failingIo(2);
    setAssistWriteOptionsForTest(fake.options);
    const a = createAssist({ stateDir: dir, agentName: () => "", runTurn: async () => '{"say":"Saved it to memory.","patch":null}' });
    const out = await a.ask({ screen: "operate", text: "save what you did today as memory" });
    assert.equal(out.say, "Saved it to memory.");
    assert.ok(fake.calls.rename >= 3);
    assert.match(savedText(dir), /save what you did today as memory/);
    assert.match(savedText(dir), /Saved it to memory/);
    assert.deepEqual(leftovers(dir), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("rename always EPERM: the in-place fallback still saves the chat file and the answer is normal", async () => {
  const dir = tmp("b");
  try {
    setAssistWriteOptionsForTest(failingIo(Infinity).options);
    const a = createAssist({ stateDir: dir, agentName: () => "", runTurn: async () => '{"say":"Hello there.","patch":null}' });
    const out = await a.ask({ screen: "operate", text: "hello" });
    assert.equal(out.say, "Hello there.");
    assert.match(savedText(dir), /Hello there\./);
    assert.deepEqual(leftovers(dir), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("nothing can be saved at all: the owner gets one plain line, never the raw EPERM text; the failure is logged", async () => {
  const dir = tmp("c");
  try {
    setAssistWriteOptionsForTest(failingIo(Infinity, { inPlaceFails: true }).options);
    const logged: string[] = [];
    const a = createAssist({ stateDir: dir, agentName: () => "", saveRetryMs: 0, log: (l) => logged.push(l), runTurn: async () => '{"say":"Done.","patch":null}' });
    const out = await a.ask({ screen: "operate", text: "save my memory" });
    assert.equal(out.say, SAVE_FAILED_LINE);
    assert.doesNotMatch(JSON.stringify(out), /EPERM|rename|\.tmp/);
    assert.ok(logged.some((l) => /EPERM/.test(l)), "the real error is logged");
    assert.deepEqual(leftovers(dir), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("the agent's answer saved after the turn fails to save: the owner still gets the answer, not the error", async () => {
  const dir = tmp("d");
  try {
    const a = createAssist({ stateDir: dir, agentName: () => "", saveRetryMs: 0, log: () => {}, runTurn: async () => {
      // the first save (the owner's line) worked; from now on nothing can be written
      setAssistWriteOptionsForTest(failingIo(Infinity, { inPlaceFails: true }).options);
      return '{"say":"Here you go.","patch":null}';
    } });
    const out = await a.ask({ screen: "operate", text: "hi" });
    assert.equal(out.say, "Here you go.");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("R163: New chat with the sessions-map write failing with EPERM twice still switches and shows an empty chat", async () => {
  const dir = tmp("e");
  try {
    const a = createAssist({ stateDir: dir, agentName: () => "Kheira", runTurn: async () => '{"say":"old answer","patch":null}' });
    await a.ask({ screen: "operate", text: "old question" });
    assert.ok((await a.history("operate")).length >= 2);
    const fake = failingIo(2);
    setAssistWriteOptionsForTest(fake.options);
    const res = await a.newChatInfo!("operate");
    assert.ok(fake.calls.rename >= 3, "the sessions write hit the EPERM and retried");
    assert.notEqual(res.session_id, "assist-operate");
    setAssistWriteOptionsForTest({});
    const after = await a.history("operate");
    assert.equal(after.length, 1, "only the New chat line");
    assert.match(after[0]!.text, /New chat started/);
    assert.doesNotMatch(JSON.stringify(after), /old question|old answer/);
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "assist-sessions.json"), "utf8"))["assist-operate"], res.session_id);
    assert.deepEqual(leftovers(dir), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("R163: New chat while nothing can be written still answers with the new session id (no error), and that id works with an explicit session", async () => {
  const dir = tmp("f");
  try {
    const a = createAssist({ stateDir: dir, agentName: () => "", saveRetryMs: 0, log: () => {}, runTurn: async () => '{"say":"fresh","patch":null}' });
    await a.ask({ screen: "operate", text: "old question" });
    setAssistWriteOptionsForTest(failingIo(Infinity, { inPlaceFails: true }).options);
    const res = await a.newChatInfo!("operate");
    setAssistWriteOptionsForTest({});
    assert.match(res.session_id, /^assist-operate-/);
    assert.deepEqual(await a.history("operate", undefined, res.session_id), [], "nothing from the old chat");
    const out = await a.ask({ screen: "operate", text: "new question", session_id: res.session_id });
    assert.equal(out.say, "fresh");
    const h = await a.history("operate", undefined, res.session_id);
    assert.deepEqual(h.map((m) => m.text), ["new question", "fresh"]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("postMissionChatLine retries the rename too (EPERM twice) and leaves no temp file", async () => {
  const dir = tmp("g");
  try {
    const fake = failingIo(2);
    setAssistWriteOptionsForTest(fake.options);
    assert.equal(await postMissionChatLine(dir, "m1", "hello from the mission"), true);
    assert.match(savedText(dir), /hello from the mission/);
    assert.equal(fake.calls.rename, 3);
    assert.deepEqual(leftovers(dir), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
