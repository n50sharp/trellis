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

test("OSV check: unreachable fails open with warning; known vuln blocks server start", async () => {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(process.env.TMPDIR ?? "/tmp"), "mcp-osv-"));
  const npxPath = path.join(dir, "npx");
  fs.writeFileSync(npxPath, `#!/usr/bin/env node\n${SERVER}\n`);
  fs.chmodSync(npxPath, 0o755);

  try {
    // 5a: OSV unreachable -> fail open with warning, server still starts and registers its tools
    {
      const reg = new Registry();
      const warns: string[] = [];
      const h = startMcp(
        reg,
        [{ name: "pkg", command: npxPath, args: ["-y", "@modelcontextprotocol/server-everything"] }],
        {
          onWarn: (m) => warns.push(m),
          osvFetch: async () => {
            throw new Error("OSV unreachable");
          },
        } as any,
      );
      try {
        await h.ready;
        assert.ok(warns.some((w) => /osv|unreachable/i.test(w)), warns.join("\n"));
        assert.ok(reg.list().some((t) => t.name === "mcp__pkg__hello"), reg.list().map((t) => t.name).join());
      } finally {
        await h.close();
      }
    }

    // 5b: OSV returns known vulnerability -> server is blocked and NOT started
    {
      const reg = new Registry();
      const warns: string[] = [];
      const payload = { vulns: [{ id: "MAL-2026-9999", summary: "Malicious package" }] };
      const h = startMcp(
        reg,
        [{ name: "pkg", command: npxPath, args: ["-y", "@modelcontextprotocol/server-everything"] }],
        {
          onWarn: (m) => warns.push(m),
          osvFetch: async () => ({
            ok: true,
            status: 200,
            json: async () => payload,
            text: async () => JSON.stringify(payload),
          }),
        } as any,
      );
      try {
        await h.ready;
        assert.ok(warns.some((w) => /MAL-2026-9999|blocked|malicious|osv/i.test(w)), warns.join("\n"));
        assert.ok(!reg.list().some((t) => t.name === "mcp__pkg__hello"), reg.list().map((t) => t.name).join());
      } finally {
        await h.close();
      }
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
