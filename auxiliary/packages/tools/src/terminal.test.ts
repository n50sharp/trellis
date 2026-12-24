import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { harness, text } from "./testutil.ts";

const isWin = process.platform === "win32";
/** A shell command running node with a script (script uses single quotes only). */
const node = (args: string) => `"${process.execPath}" ${args}`;

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
  } catch {
    return false;
  }
  if (!isWin) {
    try {
      const stat = fs.readFileSync(`/proc/${pid}/stat`, "utf8");
      if (/^\d+ \(.*\) Z/.test(stat)) return false; // zombie awaiting reaping
    } catch {
      return false;
    }
  }
  return true;
}

async function waitDead(pid: number, ms = 3000): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (!alive(pid)) return true;
    await new Promise((r) => setTimeout(r, 50));
  }
  return !alive(pid);
}

test("shell: runs in the workspace, captures stdout and stderr, reports exit code", async () => {
  const h = harness();
  try {
    fs.writeFileSync(path.join(h.ws, "marker.txt"), "m");
    const r = await h.call("shell", { command: isWin ? "dir /b && echo oops 1>&2" : "ls && echo oops 1>&2" });
    assert.notEqual(r.isError, true, text(r));
    assert.match(text(r), /^exit code 0\n/);
    assert.match(text(r), /marker\.txt/);
    assert.match(text(r), /oops/);
    const bad = await h.call("shell", { command: "exit 3" });
    assert.equal(bad.isError, true);
    assert.match(text(bad), /^exit code 3/);
  } finally {
    await h.done();
  }
});

test("shell: environment comes from ctx.env", async () => {
  const h = harness({ env: { ...process.env, TRELLIS_TOOLS_T: "from-ctx" } });
  try {
    const r = await h.call("shell", { command: isWin ? "echo %TRELLIS_TOOLS_T%" : "echo $TRELLIS_TOOLS_T" });
    assert.match(text(r), /from-ctx/);
  } finally {
    await h.done();
  }
});

test("shell: big output is cut to the result cap", async () => {
  const h = harness();
  try {
    const r = await h.call("shell", { command: node(`-e "process.stdout.write('x'.repeat(100000))"`) });
    assert.match(text(r), /\[cut: \d+ bytes, full result not stored\]/);
    assert.ok(Buffer.byteLength(text(r)) < 33_000);
  } finally {
    await h.done();
  }
});

test("shell: timeout kills the whole tree, including a grandchild", async () => {
  const h = harness();
  try {
    fs.writeFileSync(
      path.join(h.ws, "parent.cjs"),
      [
        "const { spawn } = require('node:child_process');",
        "const fs = require('node:fs');",
        "const gc = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });",
        "fs.writeFileSync('gc.pid', String(gc.pid));",
        "fs.writeFileSync('p.pid', String(process.pid));",
        "setInterval(() => {}, 1000);",
      ].join("\n"),
    );
    const started = Date.now();
    const r = await h.call("shell", { command: node("parent.cjs"), timeout_ms: 1500 });
    assert.ok(Date.now() - started < 8000);
    assert.equal(r.isError, true);
    assert.match(text(r), /^E_TIMEOUT timed out after 1.5s; process tree killed/);
    const gc = Number(fs.readFileSync(path.join(h.ws, "gc.pid"), "utf8"));
    const p = Number(fs.readFileSync(path.join(h.ws, "p.pid"), "utf8"));
    assert.ok(gc > 0 && p > 0);
    assert.equal(await waitDead(p), true, "parent still alive");
    assert.equal(await waitDead(gc), true, "grandchild still alive");
  } finally {
    await h.done();
  }
});

test("shell: abort from the loop kills the tree", async () => {
  const h = harness();
  try {
    const ac = new AbortController();
    const p = h.reg.runTool("shell", { command: node(`-e "setInterval(() => {}, 1000)"`) }, { ...h.ctx, toolCallId: "x" }, ac.signal);
    setTimeout(() => ac.abort(), 300);
    const r = await p;
    assert.equal(r.isError, true);
    assert.match(text(r), /E_STOPPED/);
  } finally {
    await h.done();
  }
});

test("process: start, poll output and exit, list", async () => {
  const h = harness();
  try {
    const s = await h.call("process", { action: "start", command: node(`-e "console.log('hello-bg')"`) });
    assert.match(text(s), /^started p1 \(pid \d+\)/);
    const p = await h.call("process", { action: "poll", id: "p1", wait_ms: 10_000 });
    assert.match(text(p), /^p1 exited with code 0/);
    assert.match(text(p), /hello-bg/);
    const again = await h.call("process", { action: "poll", id: "p1" });
    assert.match(text(again), /\(no new output\)/);
    assert.match(text(await h.call("process", { action: "list" })), /p1 exited with code 0/);
    const missing = await h.call("process", { action: "poll", id: "p9" });
    assert.equal(missing.isError, true);
    assert.match(text(missing), /^E_NOT_FOUND no process p9/);
    assert.match(text(await h.call("process", { action: "start" })), /start needs command/);
  } finally {
    await h.done();
  }
});

test("process: kill stops a running tree; endSession kills the rest", async () => {
  const h = harness();
  try {
    const a = await h.call("process", { action: "start", command: node(`-e "setInterval(() => {}, 1000)"`) });
    const pidA = (a.details.data as { pid: number }).pid;
    const b = await h.call("process", { action: "start", command: node(`-e "setInterval(() => {}, 1000)"`) });
    const pidB = (b.details.data as { pid: number }).pid;
    const k = await h.call("process", { action: "kill", id: "p1" });
    assert.match(text(k), /^p1 (killed by|exited with code)/);
    assert.equal(await waitDead(pidA), true);
    assert.equal(alive(pidB), true);
    await h.reg.endSession(h.ctx.sessionId);
    assert.equal(await waitDead(pidB), true);
  } finally {
    await h.done();
  }
});
