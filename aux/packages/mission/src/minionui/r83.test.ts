// R83 (v0.11.2): "Clear finished" on the minion task list. POST /mission/api/minion/tasks/clear hides every finished task
// assigned before now (done or blocked: failed / cancelled come back as blocked); running and waiting ones stay. The hidden
// set is a "cleared before" time in the node's own state; nothing in the ledger changes, one audit row is written.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

import { createMinionUi, type MinionTask } from "./index.ts";

const dirs: string[] = [];
after(() => dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

async function start(opts: { audit?: boolean } = {}) {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "minionui-r83-"));
  dirs.push(stateDir);
  let clock = Date.parse("2026-12-01T12:00:00.000Z");
  const all: MinionTask[] = [];
  const audit: Array<{ kind: string; payload: Record<string, unknown> }> = [];
  const ui = createMinionUi({
    stateDir,
    join: async () => ({ state: "joined", overlord: "o1" }),
    login: () => "sam",
    now: () => new Date(clock),
    tasks: async () => all.map((t) => ({ ...t })),
    ...(opts.audit === false ? {} : { audit: async (kind: string, payload: Record<string, unknown>) => void audit.push({ kind, payload }) }),
  });
  const server = http.createServer((req, res) => void ui.handle(req, res).then((ok) => ok || res.writeHead(404).end()));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  const call = async (method: string, p: string, body?: unknown) => {
    const r = await fetch(`http://127.0.0.1:${port}${p}`, { method, headers: body === undefined ? {} : { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, body: (await r.json()) as any };
  };
  const add = (id: string, state: MinionTask["state"], at: number): void => {
    all.unshift({ task_id: id, title: `task ${id}`, state, assigned_at: new Date(at).toISOString() });
  };
  return { call, add, all, audit, stateDir, tick: (ms: number) => (clock += ms), now: () => clock, close: () => new Promise<void>((r) => server.close(() => r())) };
}

test("30 finished + 2 running: Clear finished leaves the 2 running, writes one audit row, ledger side untouched", async () => {
  const s = await start();
  try {
    for (let i = 0; i < 30; i++) s.add(`f${i}`, i % 3 === 0 ? "blocked" : "done", s.now() - 100_000 + i);
    s.add("r1", "running", s.now() - 5000);
    s.add("q1", "queued", s.now() - 4000);
    assert.equal((await s.call("GET", "/mission/api/minion/tasks")).body.tasks.length, 32);

    const out = await s.call("POST", "/mission/api/minion/tasks/clear", {});
    assert.equal(out.status, 200);
    assert.equal(out.body.cleared, 30);
    const list = (await s.call("GET", "/mission/api/minion/tasks")).body.tasks as MinionTask[];
    assert.deepEqual(list.map((t) => t.task_id).sort(), ["q1", "r1"]);
    assert.deepEqual(s.audit, [{ kind: "minion_tasks_cleared", payload: { count: 30 } }]);

    // clearing again hides nothing new and says so (no second audit row for an empty clear)
    const again = await s.call("POST", "/mission/api/minion/tasks/clear", {});
    assert.equal(again.body.cleared, 0);
    assert.equal(s.audit.length, 1);
  } finally {
    await s.close();
  }
});

test("a task that was running at the clear and finishes later still shows; so does one assigned after the clear", async () => {
  const s = await start();
  try {
    s.add("old", "done", s.now() - 9000);
    s.add("working", "running", s.now() - 8000);
    assert.equal((await s.call("POST", "/mission/api/minion/tasks/clear", {})).body.cleared, 1);
    s.tick(60_000);
    s.all.find((t) => t.task_id === "working")!.state = "done"; // finished AFTER the clear
    s.add("new", "done", s.now() - 1000); // assigned after the clear, already finished
    const ids = ((await s.call("GET", "/mission/api/minion/tasks")).body.tasks as MinionTask[]).map((t) => t.task_id).sort();
    assert.deepEqual(ids, ["new", "working"]);
  } finally {
    await s.close();
  }
});

test("the cleared-before time lives in the node's own state file and survives a restart", async () => {
  const s = await start();
  try {
    s.add("a", "done", s.now() - 1000);
    await s.call("POST", "/mission/api/minion/tasks/clear", {});
    const file = path.join(s.stateDir, "minion-tasks-cleared.json");
    const saved = JSON.parse(fs.readFileSync(file, "utf8"));
    assert.equal(saved.cleared_before, new Date(s.now()).toISOString());
    // a second UI over the same state dir hides the same task
    const ui2 = createMinionUi({ stateDir: s.stateDir, join: async () => ({ state: "joined" }), tasks: async () => s.all.map((t) => ({ ...t })) });
    const server = http.createServer((req, res) => void ui2.handle(req, res).then((ok) => ok || res.writeHead(404).end()));
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as { port: number }).port;
    const got = (await (await fetch(`http://127.0.0.1:${port}/mission/api/minion/tasks`)).json()) as { tasks: unknown[] };
    assert.equal(got.tasks.length, 0);
    await new Promise<void>((r) => server.close(() => r()));
  } finally {
    await s.close();
  }
});

test("without an audit hook the row goes to minion-audit.jsonl in the state dir; a wrong method is refused", async () => {
  const s = await start({ audit: false });
  try {
    s.add("a", "done", s.now() - 1000);
    s.add("b", "blocked", s.now() - 900);
    assert.equal((await s.call("GET", "/mission/api/minion/tasks/clear")).status, 400);
    await s.call("POST", "/mission/api/minion/tasks/clear", {});
    const lines = fs.readFileSync(path.join(s.stateDir, "minion-audit.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    assert.equal(lines.length, 1);
    assert.equal(lines[0].kind, "minion_tasks_cleared");
    assert.equal(lines[0].count, 2);
    assert.equal(typeof lines[0].at, "string");
  } finally {
    await s.close();
  }
});
