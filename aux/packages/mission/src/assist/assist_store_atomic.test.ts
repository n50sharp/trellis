// assist.json is replaced whole (temp file + rename), so a read during a write never sees a half-written file.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { createAssist } from "./assist.ts";

test("assist.json is never seen half-written while the chat is saved, so the history is not lost", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "assist-atomic-"));
  try {
    const a = createAssist({ stateDir: dir, runTurn: async () => '{"say":"' + "x".repeat(20000) + '","patch":null}' });
    let reading = true;
    let bad = 0;
    const reader = (async () => {
      while (reading) {
        try {
          const t = fs.readFileSync(path.join(dir, "assist.json"), "utf8");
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
    const hist = JSON.parse(fs.readFileSync(path.join(dir, "assist.json"), "utf8")) as Record<string, Array<{ text: string }>>;
    const all = Object.values(hist).flat().map((m) => m.text).join("\n");
    for (let i = 0; i < 15; i++) assert.match(all, new RegExp(`message ${i}\\b`), `message ${i} kept`);
    assert.deepEqual(fs.readdirSync(dir).filter((f) => f.endsWith(".tmp") || f.includes("trellis-tmp")), [], "no temp files left");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("postMissionChatLine also replaces assist.json whole, so a reader never sees half a file", async () => {
  const { postMissionChatLine } = await import("./assist.ts");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "assist-atomic-post-"));
  try {
    let reading = true;
    let bad = 0;
    const reader = (async () => {
      while (reading) {
        try {
          JSON.parse(fs.readFileSync(path.join(dir, "assist.json"), "utf8"));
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
    assert.deepEqual(fs.readdirSync(dir).filter((f) => f.endsWith(".tmp") || f.includes("trellis-tmp")), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
