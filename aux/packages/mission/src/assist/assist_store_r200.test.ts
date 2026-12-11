// R200 F8 + F9 (docs/ux/v112/r200-chat-speed.md section 3, cards F8 and F9).
// F8: on operate/browser a reply with no JSON but plain words is the answer (one model call, no pane action).
// F9: each chat session has its own small file under <aux state>/assist-chats/ instead of one assist.json that was read
// and rewritten whole (409 KB on Ryzen) twice per turn; an old assist.json is moved in once and kept as assist.json.bak.
// The assist module is imported as a namespace so this file also runs on the code before the change (its numbers are the
// "before" of the handoff): a missing export then fails an assertion instead of the whole file.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, test } from "node:test";

import * as A from "./assist.ts";

type Msg = { msg_id: string; role: string; text: string; at: string };
type ChatsReader = (stateDir: string) => Record<string, Msg[]>;

const tmp = (n: string) => fs.mkdtempSync(path.join(os.tmpdir(), `assist-r200-${n}-`));
const readChats = (dir: string): Record<string, Msg[]> => {
  const fn = (A as unknown as { readAssistChatsSync?: ChatsReader }).readAssistChatsSync;
  assert.equal(typeof fn, "function", "assist.ts exports readAssistChatsSync (the one reader of every chat)");
  return fn!(dir);
};
const chatsDir = (dir: string) => path.join(dir, "assist-chats");
const allFiles = (dir: string): string[] =>
  fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => path.relative(dir, path.join(e.parentPath, e.name)));

afterEach(() => A.setAssistWriteOptionsForTest({}));

/** An old-style assist.json the size of Ryzen's (about 409 KB over many chats). */
function legacyHistory(sessions = 40, perSession = 50): Record<string, Msg[]> {
  const out: Record<string, Msg[]> = {};
  for (let s = 0; s < sessions; s++) {
    const sid = s === 0 ? "assist-operate" : `assist-operate-m${s}`;
    out[sid] = Array.from({ length: perSession }, (_, i) => ({
      msg_id: `am_${s}_${i}`,
      role: i % 2 ? "agent" : "owner",
      text: `message ${i} of chat ${s} ` + "w".repeat(150),
      at: new Date(Date.UTC(2026, 11, 1, 0, s, i)).toISOString(),
    }));
  }
  return out;
}

test("R200 F8: a plain-words reply on operate costs one model call and is the answer (no pane action)", async () => {
  let calls = 0;
  let acted = 0;
  const a = A.createAssist({
    agentName: () => "",
    runTurn: async () => (calls++, "The mission is running fine."),
    paneAct: async () => (acted++, "ok"),
  });
  const out = await a.ask({ screen: "operate", text: "how is it going?" });
  assert.equal(calls, 1, "no second model call for plain words");
  assert.equal(out.say, "The mission is running fine.");
  assert.equal(out.patch, null);
  assert.equal(acted, 0, "plain words never act on a pane");
});

test("R200 F8: the browser screen takes plain words the same way", async () => {
  let calls = 0;
  const a = A.createAssist({ agentName: () => "", runTurn: async () => (calls++, "That page lists 12 flights.") });
  const out = await a.ask({ screen: "browser", text: "what is on this page?" });
  assert.equal(calls, 1);
  assert.equal(out.say, "That page lists 12 flights.");
});

test("R200 F8: a reply that tried JSON and broke still gets the one retry", async () => {
  const replies = ['{"say": "The page shows the', '{"say":"The page shows the flights.","patch":null}'];
  let calls = 0;
  const a = A.createAssist({ agentName: () => "", runTurn: async () => replies[calls++] ?? "" });
  const out = await a.ask({ screen: "operate", text: "what does it show?" });
  assert.equal(calls, 2, "a cut-off JSON answer is asked again once");
  assert.equal(out.say, "The page shows the flights.");
});

test("R200 F9: a turn writes only its own chat's file (never one file of every chat)", async () => {
  const dir = tmp("one");
  try {
    const a = A.createAssist({ stateDir: dir, agentName: () => "", runTurn: async () => '{"say":"Hi.","patch":null}' });
    await a.ask({ screen: "operate", text: "hello A", session_id: "chat-a" });
    await a.ask({ screen: "operate", text: "hello B", session_id: "chat-b" });
    const targets: string[] = [];
    A.setAssistWriteOptionsForTest({ io: { rename: async (from: string, to: string) => (targets.push(to), fs.promises.rename(from, to)) } });
    await a.ask({ screen: "operate", text: "again A", session_id: "chat-a" });
    const history = targets.filter((t) => path.basename(t) !== "assist-usage.json" && path.basename(t) !== "assist-sessions.json");
    assert.ok(history.length >= 1, `the chat was saved: ${JSON.stringify(targets)}`);
    assert.ok(!fs.existsSync(path.join(dir, "assist.json")), "no assist.json any more");
    const files = new Set(history.map((t) => path.relative(dir, t)));
    assert.equal(files.size, 1, `only one history file written in the turn: ${[...files].join(", ")}`);
    const [only] = [...files];
    assert.equal(path.dirname(only!), "assist-chats");
    const own = JSON.parse(fs.readFileSync(path.join(dir, only!), "utf8")) as { session_id: string; messages: Msg[] };
    assert.equal(own.session_id, "chat-a");
    assert.deepEqual(own.messages.map((m) => m.text), ["hello A", "Hi.", "again A", "Hi."]);
    const chats = readChats(dir);
    assert.deepEqual(chats["chat-b"]!.map((m) => m.text), ["hello B", "Hi."], "the other chat is untouched");
    assert.deepEqual((await a.history("operate", undefined, "chat-b")).map((m) => m.text), ["hello B", "Hi."]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("R200 F9: chat ids that differ only in case or carry odd characters get their own files (Windows names are case-blind)", async () => {
  const dir = tmp("names");
  try {
    const a = A.createAssist({ stateDir: dir, agentName: () => "", runTurn: async () => '{"say":"ok","patch":null}' });
    const ids = ["Chat-X", "chat-x", "aux", "../../etc", "a/b\\c:d*?", "café ☕ 🚀", "x".repeat(128)];
    for (const id of ids) await a.ask({ screen: "operate", text: `to ${id}`, session_id: id });
    const names = fs.readdirSync(chatsDir(dir));
    assert.equal(names.length, ids.length, names.join(", "));
    assert.equal(new Set(names.map((n) => n.toLowerCase())).size, ids.length, "no two names clash on a case-blind disk");
    for (const n of names) {
      assert.match(n, /^chat-[a-z0-9_%~-]+\.json$/, n);
      assert.ok(n.length <= 200, n);
    }
    for (const id of ids) assert.equal((await a.history("operate", undefined, id))[0]!.text, `to ${id}`);
    assert.deepEqual(allFiles(dir).filter((f) => !f.startsWith("assist-chats")).sort(), ["assist-usage.json"]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("R200 F9: an old assist.json is moved into per-chat files once, kept as assist.json.bak, and nothing is lost", async () => {
  const dir = tmp("move");
  try {
    const old = legacyHistory(6, 10);
    const raw = JSON.stringify(old);
    fs.writeFileSync(path.join(dir, "assist.json"), raw);
    const a = A.createAssist({ stateDir: dir, agentName: () => "", runTurn: async () => '{"say":"Still here.","patch":null}' });
    // two readers at once: the move happens once
    const [h1, h2] = await Promise.all([a.history("operate"), a.history("operate", "m3")]);
    assert.deepEqual(h1.map((m) => m.msg_id), old["assist-operate"]!.map((m) => m.msg_id));
    assert.deepEqual(h2.map((m) => m.msg_id), old["assist-operate-m3"]!.map((m) => m.msg_id));
    assert.ok(!fs.existsSync(path.join(dir, "assist.json")), "the old file is moved away");
    assert.equal(fs.readFileSync(path.join(dir, "assist.json.bak"), "utf8"), raw, "kept whole as .bak");
    assert.equal(fs.readdirSync(chatsDir(dir)).length, Object.keys(old).length, "one file per old chat");
    await a.ask({ screen: "operate", text: "and now?" });
    const chats = readChats(dir);
    assert.deepEqual(Object.keys(chats).sort(), Object.keys(old).sort());
    for (const [sid, list] of Object.entries(old)) {
      const now = chats[sid]!.map((m) => m.msg_id);
      assert.deepEqual(now.slice(0, list.length), list.map((m) => m.msg_id), `${sid} kept every old message`);
    }
    assert.deepEqual(chats["assist-operate"]!.slice(-2).map((m) => m.text), ["and now?", "Still here."]);
    // a second start (another process) finds nothing to move and changes nothing
    const b = A.createAssist({ stateDir: dir, agentName: () => "", runTurn: async () => '{"say":"x","patch":null}' });
    assert.equal((await b.history("operate", "m3")).length, old["assist-operate-m3"]!.length);
    assert.equal(fs.readFileSync(path.join(dir, "assist.json.bak"), "utf8"), raw);
    assert.deepEqual(allFiles(dir).filter((f) => f.includes("tmp")), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("R200 F9: a move cut short (chat files written, assist.json still there) is finished without doubling a message", async () => {
  const dir = tmp("half");
  try {
    const old = legacyHistory(3, 4);
    const a = A.createAssist({ stateDir: dir, agentName: () => "", runTurn: async () => '{"say":"new answer","patch":null}' });
    fs.writeFileSync(path.join(dir, "assist.json"), JSON.stringify(old));
    await a.history("operate");
    // the old file is back (a crash before the rename on another start): its chats are merged by message id, once
    fs.renameSync(path.join(dir, "assist.json.bak"), path.join(dir, "assist.json"));
    const chats = readChats(dir);
    for (const [sid, list] of Object.entries(old)) assert.deepEqual(chats[sid]!.map((m) => m.msg_id), list.map((m) => m.msg_id), sid);
    const b = A.createAssist({ stateDir: dir, agentName: () => "", runTurn: async () => '{"say":"new answer","patch":null}' });
    const h = await b.history("operate", "m1");
    assert.deepEqual(h.map((m) => m.msg_id), old["assist-operate-m1"]!.map((m) => m.msg_id));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("R200 F9 + R162: EPERM twice on the chat file's rename still saves the turn, and the mission line too", async () => {
  const dir = tmp("eperm");
  try {
    let left = 2;
    let renames = 0;
    A.setAssistWriteOptionsForTest({
      retry: { tries: 10, delayMs: () => 0 },
      io: {
        rename: async (from: string, to: string) => {
          renames++;
          if (left > 0) {
            left--;
            throw Object.assign(new Error(`EPERM: operation not permitted, rename '${from}' -> '${to}'`), { code: "EPERM" });
          }
          await fs.promises.rename(from, to);
        },
      },
    });
    const a = A.createAssist({ stateDir: dir, agentName: () => "", runTurn: async () => '{"say":"Saved.","patch":null}' });
    const out = await a.ask({ screen: "operate", text: "save it" });
    assert.equal(out.say, "Saved.");
    assert.ok(renames >= 3);
    left = 2;
    assert.equal(await A.postMissionChatLine(dir, "m7", "a line from the mission"), true);
    const chats = readChats(dir);
    assert.deepEqual(chats["assist-operate"]!.map((m) => m.text), ["save it", "Saved."]);
    assert.deepEqual(chats["assist-mission-m7"]!.map((m) => m.text), ["a line from the mission"]);
    assert.deepEqual(allFiles(dir).filter((f) => f.includes("tmp")), [], "no temp file left");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("R200 F9: the planner's reader sees every chat, old assist.json and per-chat files alike", async () => {
  const dir = tmp("read");
  try {
    const a = A.createAssist({ stateDir: dir, agentName: () => "", runTurn: async () => '{"say":"ok","patch":null}' });
    await a.ask({ screen: "operate", text: "zoom to singapore", mission_id: "m-1" });
    // an assist.json left by an older version that nothing has moved yet is read too (the reader never writes)
    fs.writeFileSync(path.join(dir, "assist.json"), JSON.stringify({ "assist-operate-m-2": [{ msg_id: "x1", role: "owner", text: "zoom to paris", at: "2026-12-01T00:00:00Z" }] }));
    const chats = readChats(dir);
    // the answer may carry the evidence note ("zoom" asks for an action): only who said what, in order, matters here
    assert.deepEqual(chats["assist-operate-m-1"]!.map((m) => m.role), ["owner", "agent"]);
    assert.equal(chats["assist-operate-m-1"]![0]!.text, "zoom to singapore");
    assert.match(chats["assist-operate-m-1"]![1]!.text, /^ok/);
    assert.deepEqual(chats["assist-operate-m-2"]!.map((m) => m.text), ["zoom to paris"]);
    assert.ok(fs.existsSync(path.join(dir, "assist.json")), "reading changes nothing");
    assert.deepEqual(readChats(tmp("none")), {}, "no state yet: no chats");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// The "assist timing" line (R200 F1) of a stub turn, for the handoff's before/after numbers. Not a pass/fail check on speed.
test("R200 F8/F9 stub timing: model calls and chat-file time of a turn next to a 409 KB history", async () => {
  const dir = tmp("timing");
  try {
    fs.writeFileSync(path.join(dir, "assist.json"), JSON.stringify(legacyHistory()));
    const size = fs.statSync(path.join(dir, "assist.json")).size;
    const lines: Array<Record<string, number | string>> = [];
    let calls = 0;
    const replies = ['{"say":"First.","patch":null}', '{"say":"Second.","patch":null}'];
    const a = A.createAssist({
      stateDir: dir,
      agentName: () => "",
      log: (l) => {
        if (l.includes('"assist timing"')) lines.push(JSON.parse(l) as Record<string, number | string>);
      },
      runTurn: async () => {
        await new Promise((r) => setTimeout(r, 25));
        return replies[calls++] ?? "Plain words from the model, no JSON.";
      },
    });
    await a.ask({ screen: "operate", text: "first" }); // the one-time move lands here
    const t0 = performance.now();
    await a.ask({ screen: "operate", text: "second" });
    const jsonMs = performance.now() - t0;
    const before = calls;
    const t1 = performance.now();
    const plain = await a.ask({ screen: "operate", text: "third" });
    const plainMs = performance.now() - t1;
    const second = lines[1] ?? {};
    console.log(
      `R200 F8/F9 stub timing: history ${Math.round(size / 1024)} KB; JSON turn ${Math.round(jsonMs)} ms (load_save_ms ${second.load_save_ms}, total_ms ${second.total_ms}); ` +
        `plain-words turn ${Math.round(plainMs)} ms, model calls ${calls - before} (say ${JSON.stringify(plain.say.slice(0, 40))})`,
    );
    assert.equal(lines.length, 3, "one assist timing line per turn");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
