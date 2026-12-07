// R165 (Cheng 7 Dec: "why can't i see the interaction of what the Kheira trying to do, the verbose is zero ... nothing on the chat"):
// the minion's own page. What this machine's runner says about its task (step starts, "ran the skill ...", "ran the app command ...",
// "confirmed") is listed by GET /mission/api/assist (the minion page's Agent Chat and the add-on's side panel on this node), and a
// line that arrives later shows on the next poll. The work recorder (chat/task_context.ts) keeps the timed lines.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

import { createWorkRecorder } from "../chat/task_context.ts";
import { createMinionUi } from "./index.ts";

const dirs: string[] = [];
after(() => dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

test("the work recorder keeps each progress line with its time and task, newest last, capped", () => {
  let t = Date.parse("2026-12-07T14:08:00.000Z");
  const w = createWorkRecorder({ now: () => t });
  w.assign({ task_id: "t1", mission_id: "m-1", body: JSON.stringify({ title: "steps 1, 2" }) });
  for (const text of ["Step 1 of 2: Open the app", 'Step 1 of 2 · ran the skill "Open app" -> ok', "Step 1 of 2 confirmed"]) {
    t += 2000;
    w.event("task.progress", { task_id: "t1", text });
  }
  w.event("task.progress", { task_id: "t1", text: "   " });
  const lines = w.lines!();
  assert.deepEqual(lines.map((l) => l.text), ["Step 1 of 2: Open the app", 'Step 1 of 2 · ran the skill "Open app" -> ok', "Step 1 of 2 confirmed"]);
  assert.ok(lines.every((l) => l.task_id === "t1" && /^2026-12-07T14:08:0\d\.000Z$/.test(l.at)));
  assert.equal(new Set(lines.map((l) => l.id)).size, 3, "each line has its own id");
  for (let i = 0; i < 400; i++) w.event("task.progress", { task_id: "t1", text: `line ${i}` });
  assert.ok(w.lines!().length <= 200 && w.lines!().at(-1)!.text === "line 399");
});

test("minion page: GET /mission/api/assist lists the runner's lines, and a new one shows on the next poll", async () => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "minionui-r165-"));
  dirs.push(stateDir);
  const w = createWorkRecorder();
  w.event("task.progress", { task_id: "t1", text: "Step 1 of 2: Open the app" });
  const ui = createMinionUi({ stateDir, join: async () => ({ state: "joined" }), login: () => "sam", chat: { history: () => [], ask: async () => "ok", reset: () => "chat-2" }, workLines: () => w.lines!() });
  const server = http.createServer((req, res) => void ui.handle(req, res).then((ok) => { if (!ok) res.writeHead(404).end(); }));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  const get = async () => (await (await fetch(`http://127.0.0.1:${port}/mission/api/assist?screen=operate`)).json()) as { messages: Array<{ msg_id: string; role: string; text: string }>; live?: boolean };
  try {
    const a = await get();
    assert.deepEqual(a.messages.map((m) => [m.role, m.text]), [["agent", "Step 1 of 2: Open the app"]]);
    assert.equal(a.live, true);
    w.event("task.progress", { task_id: "t1", text: 'Step 1 of 2 · ran the app command "Aircraft in area" -> ok' });
    const b = await get();
    assert.deepEqual(b.messages.map((m) => m.text), ["Step 1 of 2: Open the app", 'Step 1 of 2 · ran the app command "Aircraft in area" -> ok']);
    assert.equal(b.messages[0]!.msg_id, a.messages[0]!.msg_id, "the same line keeps its id between polls");
    // New chat: the earlier lines stay hidden, a later one shows
    await new Promise((r) => setTimeout(r, 10));
    const fresh = await fetch(`http://127.0.0.1:${port}/mission/api/assist/new`, { method: "POST" });
    assert.equal(fresh.status, 200);
    assert.deepEqual((await get()).messages, []);
    await new Promise((r) => setTimeout(r, 10));
    w.event("task.progress", { task_id: "t1", text: "Step 2 of 2: Track it" });
    assert.deepEqual((await get()).messages.map((m) => m.text), ["Step 2 of 2: Track it"]);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
  }
});
