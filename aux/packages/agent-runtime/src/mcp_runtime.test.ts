import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { Registry } from "@trellis/tools";
import { startMcp } from "./mcp_runtime.ts";

const SERVER = `
const rl = require("node:readline").createInterface({ input: process.stdin });
const send = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
rl.on("line", (l) => { const m = JSON.parse(l);
  if (m.method === "initialize") send({ jsonrpc: "2.0", id: m.id, result: { protocolVersion: "2025-03-26", capabilities: {} } });
  else if (m.method === "tools/list") send({ jsonrpc: "2.0", id: m.id, result: { tools: [{ name: "hello", description: "Say hello", inputSchema: { type: "object", properties: { who: { type: "string" } } } }, { name: "odd", inputSchema: { type: "object", properties: { x: { $ref: "#/nope/never" } } } }] } });
  else if (m.method === "tools/call") send({ jsonrpc: "2.0", id: m.id, result: { content: [{ type: "text", text: "hello " + m.params.arguments.who }] } });
});`;

test("startMcp registers the tools of the profile's servers on the registry and skips a dead one", async () => {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(process.env.TMPDIR ?? "/tmp"), "mcp-rt-"));
  const f = path.join(dir, "s.cjs");
  fs.writeFileSync(f, SERVER);
  const reg = new Registry();
  const warns: string[] = [];
  const h = startMcp(reg, [{ name: "dead", command: path.join(dir, "missing") }, { name: "ok", command: process.execPath, args: [f] }], { onWarn: (m) => warns.push(m) });
  try {
    assert.deepEqual(reg.list().map((t) => t.name), []); // nothing blocks the constructor; tools arrive after connect
    await h.ready;
    const names = reg.list().map((t) => t.name);
    assert.ok(names.includes("mcp__ok__hello") && names.includes("mcp__ok__odd") && names.includes("mcp_tool_search"), names.join());
    assert.equal(reg.get("mcp__ok__hello")!.toolset, "mcp");
    assert.equal(warns.filter((w) => w.includes('"dead"')).length, 1);
    const { available } = await reg.availability({ agentId: "a", sessionId: "s", workspace: dir }, ["mcp"]);
    assert.ok(available.length >= 3);
  } finally {
    await h.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("startMcp without servers does nothing", async () => {
  const reg = new Registry();
  assert.equal(await startMcp(reg, undefined).ready, null);
  assert.equal(await startMcp(reg, []).ready, null);
  assert.equal(reg.list().length, 0);
});
