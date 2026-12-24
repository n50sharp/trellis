// The request id a fleet-port caller names in params must reach the core unchanged (e2e009 U5): term.run records its
// ledger result under it, so the owner's terminal_requested / terminal_decided / terminal_result join on one id.
import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { createTerminalHandler, type TerminalOutPayload } from "../../fleet/src/minion/terminal.ts";
import { socketFleetCore } from "./fleet.ts";

test("socketFleetCore keeps the caller's params.request_id and adds a transport id of its own", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-rpc-id-"));
  const sock = path.join(dir, "core.sock");
  const seen: Array<{ method: string; request_id?: string; params: Record<string, unknown> }> = [];
  const server = net.createServer((c) => {
    let buf = "";
    c.on("data", (d) => {
      buf += d.toString("utf8");
      const nl = buf.indexOf("\n");
      if (nl < 0) return;
      const req = JSON.parse(buf.slice(0, nl));
      seen.push({ method: req.method, request_id: req.request_id, params: req.params });
      c.write(`${JSON.stringify({ jsonrpc: "2.0", id: req.id, result: { exit_code: 0, output: "ok", decision: "ask_approved" } })}\n`);
    });
  });
  await new Promise<void>((r) => server.listen(sock, r));
  try {
    const port = socketFleetCore({ endpoint: sock, hello: async () => ({ role: "minion" }) } as never);
    const outs: TerminalOutPayload[] = [];
    const handler = createTerminalHandler({
      core: (method, params) => port.call(method, params),
      send: async (_k, p) => void outs.push(p),
      agentName: "a1",
      onError: (e) => assert.fail(String(e)),
    });
    await handler.handle({ kind: "terminal.run", payload: { request_id: "t-OWNER1", command: "echo hi", approved_by: "human:o@x" } });

    assert.equal(seen.length, 1);
    assert.equal(seen[0]!.method, "term.run");
    assert.equal(seen[0]!.params.request_id, "t-OWNER1", "the owner's id survives to term.run params");
    assert.ok(seen[0]!.request_id && seen[0]!.request_id !== "t-OWNER1", "the transport idempotency key stays a fresh id");
    assert.equal(outs[0]!.request_id, "t-OWNER1");

    await port.call("anything", {});
    assert.ok(typeof seen[1]!.params.request_id === "string" && seen[1]!.params.request_id !== "", "a call naming no id still gets one");
  } finally {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("socketFleetCore.hello keeps the core's node_id: the overlord uses it as the main machine's dispatch node (selfId)", async () => {
  const port = socketFleetCore({ endpoint: "unused", hello: async () => ({ role: "overlord", node_id: "n-local" }) } as never);
  assert.deepEqual(await port.hello(), { role: "overlord", node_id: "n-local" });
  const none = socketFleetCore({ endpoint: "unused", hello: async () => ({ role: "" }) } as never);
  assert.deepEqual(await none.hello(), { role: "minion" });
});
