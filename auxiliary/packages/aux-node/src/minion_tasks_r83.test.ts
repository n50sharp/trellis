// R83 (v0.11.2): through the real minion page server (startMinionPages): the finished tasks clear, the page serves the
// Clear finished button, terminal.mjs and the files they load, and nothing is served that the page whitelist does not list.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

import { startMinionPages } from "./minion_pages.ts";

const dirs: string[] = [];
after(() => dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

test("30 finished + 2 running tasks: POST /mission/api/minion/tasks/clear leaves the 2 running; the page has no Clear finished button (R198-E: the chat clears)", async () => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "minion-r83-"));
  dirs.push(stateDir);
  fs.writeFileSync(path.join(stateDir, "welcome.json"), JSON.stringify({ name: "Ada", provider: "p", model: "m", by: "human:sam", at: "2026-12-01T10:00:00Z", setup_complete: true, completed_at: "2026-12-01T10:00:00Z", role: "minion" }));
  const tasks = [
    ...Array.from({ length: 30 }, (_, i) => ({ task_id: `f${i}`, title: `done ${i}`, state: (i % 2 ? "blocked" : "done") as "done" | "blocked", assigned_at: new Date(Date.now() - 60_000).toISOString() })),
    { task_id: "r1", title: "working", state: "running" as const, assigned_at: new Date(Date.now() - 1000).toISOString() },
    { task_id: "q1", title: "waiting", state: "queued" as const, assigned_at: new Date(Date.now() - 500).toISOString() },
  ];
  const h = await startMinionPages({ stateDir, join: async () => ({ state: "joined", overlord: "o1" }), login: () => "sam", tasks: async () => tasks.map((t) => ({ ...t })), port: 0 });
  try {
    const base = h.url.replace(/mission\/$/, "");
    const get = async (p: string) => (await fetch(`${base}${p}`)).json() as Promise<any>;
    assert.equal((await get("mission/api/minion/tasks")).tasks.length, 32);
    const out = await (await fetch(`${base}mission/api/minion/tasks/clear`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).json() as { cleared: number };
    assert.equal(out.cleared, 30);
    assert.deepEqual((await get("mission/api/minion/tasks")).tasks.map((t: { task_id: string }) => t.task_id).sort(), ["q1", "r1"]);
    const html = await (await fetch(`${base}mission/static/operate.html`)).text();
    assert.doesNotMatch(html, /id="tasks-clear"/, "R198-E: no Clear finished button on the minion page; the route stays for the chat");
    assert.equal((await fetch(`${base}mission/static/terminal.mjs`)).status, 200);
    assert.equal((await fetch(`${base}mission/static/live-feed.mjs`)).status === 200, false, "live-feed.mjs is not served on a minion");
  } finally {
    await h.close();
  }
});
