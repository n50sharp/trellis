// T201: terminal handler on a minion (fake core, fake port).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createTerminalHandler } from "./terminal.ts";

function setup(core: (m: string, p?: unknown) => Promise<unknown>) {
  const sent: { kind: string; payload: Record<string, unknown> }[] = [];
  const calls: unknown[] = [];
  const errs: unknown[] = [];
  const h = createTerminalHandler({
    core: async (m, p) => { calls.push({ m, p }); return core(m, p); },
    send: async (kind, payload) => { sent.push({ kind, payload: payload as unknown as Record<string, unknown> }); },
    agentName: "min-1",
    onError: (e) => errs.push(e),
  });
  return { h, sent, calls, errs };
}
const run = (id: string) => ({ kind: "terminal.run", payload: { request_id: id, command: "echo hi", approved_by: "human:owner.test", timeout_s: 5 } });

test("permitted command is answered with terminal.out; approved_by passed through", async () => {
  const { h, sent, calls } = setup(async () => ({ exit_code: 0, output: "hi\n", truncated: false, decision: "ask_approved" }));
  await h.handle(run("r1"));
  assert.deepEqual(calls, [{ m: "term.run", p: { request_id: "r1", command: "echo hi", approved_by: "human:owner.test", agent: "min-1", timeout_s: 5 } }]);
  assert.equal(sent.length, 1);
  assert.equal(sent[0]!.kind, "terminal.out");
  assert.deepEqual(sent[0]!.payload, { request_id: "r1", exit_code: 0, output: "hi\n", truncated: false, decision: "ask_approved" });
});

test("core error is answered as terminal.out exit -1, not thrown, not retried", async () => {
  const { h, sent, calls, errs } = setup(async () => { throw Object.assign(new Error("down"), { code: "E_UNAVAILABLE" }); });
  await h.handle(run("r2"));
  assert.equal(calls.length, 1);
  assert.equal(errs.length, 1);
  assert.equal(sent[0]!.payload["exit_code"], -1);
  assert.equal(sent[0]!.payload["error"], "E_UNAVAILABLE");
});

test("duplicate request_id answered once", async () => {
  const { h, sent, calls } = setup(async () => ({ exit_code: 0, output: "", truncated: false, decision: "permit" }));
  await h.handle(run("r3"));
  await h.handle(run("r3"));
  assert.equal(calls.length, 1);
  assert.equal(sent.length, 1);
});

test("terminal.ts never imports child_process", () => {
  const src = fs.readFileSync(new URL("./terminal.ts", import.meta.url), "utf8");
  assert.ok(!/child_process/.test(src));
});
