// R82-C3: terminal panel fetches only new calls (?after= & lite=1); full result on demand (GET /mission/api/terminal/calls/<id>).
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";
import { createToolFeed } from "./toolfeed.ts";
import { createTerminal } from "./service.ts";
import { handleTerminal } from "./api.ts";
import { createMinionUi } from "../minionui/ui.ts";

function seed200Calls(feed: ReturnType<typeof createToolFeed>): void {
  const big = "x".repeat(8192);
  for (let i = 1; i <= 200; i++) {
    const id = `c${i}`;
    feed.ingest({
      seq: i * 2 - 1,
      kind: "tool_call",
      agent_id: "worker",
      session_id: "mission-m1",
      turn_id: `t${i}`,
      ts: `2026-11-30T10:00:${String(i % 60).padStart(2, "0")}.000Z`,
      payload: { tool_call_id: id, tool: "bash", args: { command: `echo ${i}` } },
    });
    feed.ingest({
      seq: i * 2,
      kind: "tool_result",
      agent_id: "worker",
      session_id: "mission-m1",
      turn_id: `t${i}`,
      payload: { tool_call_id: id, ok: true, content: [{ type: "text", text: `${id}:${big}` }], duration_ms: 5 },
    });
  }
}

test("R82-C3: ToolFeed.list(lite=true) omits result, ToolFeed.get(id) returns full ~8 KB result", () => {
  const feed = createToolFeed({ node: () => "node-1" });
  seed200Calls(feed);

  const liteRows = feed.list({ lite: true });
  assert.equal(liteRows.length, 200);
  assert.equal((liteRows[0] as { result?: string }).result, undefined);
  assert.ok(liteRows[0]!.excerpt.startsWith("c1:"));

  assert.equal(feed.list({ after: "c200", lite: true }).length, 0);

  const one = (feed as unknown as { get: (id: string) => { call_id: string; result: string } | undefined }).get("c42");
  assert.ok(one);
  assert.equal(one.call_id, "c42");
  assert.ok(one.result.length > 8192);
  assert.equal((feed as unknown as { get: (id: string) => unknown }).get("missing"), undefined);
});

test("R82-C3: handleTerminal idle poll with 200 calls of ~8 KB returns <= 2 KB; GET /calls/<id> returns full result", async () => {
  const feed = createToolFeed({ node: () => "node-1" });
  seed200Calls(feed);
  const terminal = createTerminal({ append: async () => [], sendRun: async () => {} });
  const srv = http.createServer((req, res) => {
    void handleTerminal({ terminal, feed }, req, res).then((h) => {
      if (!h) {
        res.writeHead(404);
        res.end();
      }
    });
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}/mission/api/terminal`;
  const H = { "trellis-login": "owner" };
  try {
    const idleText = await (await fetch(`${base}/calls?after=c200&lite=1`, { headers: H })).text();
    assert.ok(Buffer.byteLength(idleText, "utf8") <= 2048, `idle poll was ${Buffer.byteLength(idleText, "utf8")} bytes`);
    assert.deepEqual(JSON.parse(idleText), { calls: [] });

    const liteBody = (await (await fetch(`${base}/calls?lite=1`, { headers: H })).json()) as { calls: Array<Record<string, unknown>> };
    assert.equal(liteBody.calls.length, 200);
    assert.equal("result" in liteBody.calls[0]!, false);

    const oneRes = await fetch(`${base}/calls/c42`, { headers: H });
    assert.equal(oneRes.status, 200);
    const oneBody = (await oneRes.json()) as { call: { call_id: string; result: string } };
    assert.equal(oneBody.call.call_id, "c42");
    assert.ok(oneBody.call.result.length > 8192);

    assert.equal((await fetch(`${base}/calls/no-such-id`, { headers: H })).status, 404);
  } finally {
    srv.closeAllConnections?.();
    srv.close();
  }
});

test("R82-C3: minionui/ui.ts idle poll returns <= 2 KB and GET /calls/<id> returns full result", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "r82-c3-ui-"));
  const feed = createToolFeed({ node: () => "node-1" });
  seed200Calls(feed);
  const ui = createMinionUi({ stateDir: dir, toolFeed: feed, login: () => "owner" });
  const srv = http.createServer((req, res) => {
    void ui.handle(req, res).then((h) => {
      if (!h) {
        res.writeHead(404);
        res.end();
      }
    });
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}/mission/api/terminal`;
  try {
    const idleText = await (await fetch(`${base}/calls?after=c200&lite=1`)).text();
    assert.ok(Buffer.byteLength(idleText, "utf8") <= 2048, `idle poll was ${Buffer.byteLength(idleText, "utf8")} bytes`);
    assert.deepEqual(JSON.parse(idleText), { calls: [] });

    const oneRes = await fetch(`${base}/calls/c42`);
    assert.equal(oneRes.status, 200);
    const oneBody = (await oneRes.json()) as { call: { call_id: string; result: string } };
    assert.equal(oneBody.call.call_id, "c42");
    assert.ok(oneBody.call.result.length > 8192);

    assert.equal((await fetch(`${base}/calls/no-such-id`)).status, 404);
  } finally {
    srv.closeAllConnections?.();
    srv.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
