// A chat's file (R200 F9: <state>/assist-chats/chat-<id>.json, was assist.json) is replaced whole (temp file + rename), so a read
// during a write never sees a half-written file.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { assistChatFile, createAssist, readAssistChatsSync } from "./assist.ts";

const temps = (dir: string): string[] =>
  fs.readdirSync(dir, { recursive: true }).map(String).filter((f) => f.endsWith(".tmp") || f.includes("trellis-tmp"));

test("the chat file is never seen half-written while the chat is saved, so the history is not lost", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "assist-atomic-"));
  try {
    const a = createAssist({ stateDir: dir, runTurn: async () => '{"say":"' + "x".repeat(20000) + '","patch":null}' });
    let reading = true;
    let bad = 0;
    const reader = (async () => {
      while (reading) {
        try {
          const t = fs.readFileSync(assistChatFile(dir, "assist-operate"), "utf8");
          JSON.parse(t);
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code !== "ENOENT") bad++;
        }
        await new Promise((r) => setImmediate(r));
      }
    })();
    for (let i = 0; i < 15; i++) await a.ask({ screen: "operate", text: `message ${i}` });
    reading = false;
    await reader;
    assert.equal(bad, 0, "no half-written reads");
    const hist = readAssistChatsSync(dir);
    const all = Object.values(hist).flat().map((m) => m.text).join("\n");
    for (let i = 0; i < 15; i++) assert.match(all, new RegExp(`message ${i}\\b`), `message ${i} kept`);
    assert.deepEqual(temps(dir), [], "no temp files left");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("postMissionChatLine also replaces the chat file whole, so a reader never sees half a file", async () => {
  const { postMissionChatLine } = await import("./assist.ts");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "assist-atomic-post-"));
  try {
    let reading = true;
    let bad = 0;
    const reader = (async () => {
      while (reading) {
        try {
          JSON.parse(fs.readFileSync(assistChatFile(dir, "assist-mission-m1"), "utf8"));
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code !== "ENOENT") bad++;
        }
        await new Promise((r) => setImmediate(r));
      }
    })();
    for (let i = 0; i < 30; i++) await postMissionChatLine(dir, "m1", `line ${i} ` + "y".repeat(20000));
    reading = false;
    await reader;
    assert.equal(bad, 0, "no half-written reads");
    assert.deepEqual(temps(dir), []);
    assert.equal(readAssistChatsSync(dir)["assist-mission-m1"]!.length, 30);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
