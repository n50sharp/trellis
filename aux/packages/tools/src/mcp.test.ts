import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { Registry } from "./registry.ts";
import { connectMcpServers, mcpToolName, scrubSecrets, MCP_LAZY_THRESHOLD, type McpServerConfig } from "./mcp.ts";
import { makeCtx, permitCore, tempDir, rmrf, text } from "./testutil.ts";

// A tiny MCP server over stdio: initialize, tools/list (two pages), tools/call. TOOLS env sets how many tools.
const SERVER = `
const rl = require("node:readline").createInterface({ input: process.stdin });
const n = Number(process.env.TOOLS || 2);
const all = Array.from({ length: n }, (_, i) => ({
  name: i === 0 ? "echo" : i === 1 ? "Fail Tool" : "extra" + i,
  description: i === 0 ? "Echo the text back. Extra detail that should not be in the short form." : "Tool number " + i,
  inputSchema: { type: "object", properties: { text: { type: "string" } }, required: i === 0 ? ["text"] : [] },
}));
const send = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
rl.on("line", (line) => {
  const m = JSON.parse(line);
  if (m.method === "initialize") return send({ jsonrpc: "2.0", id: m.id, result: { protocolVersion: "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: "t", version: "1" } } });
  if (m.method === "tools/list") {
    const cur = m.params && m.params.cursor ? Number(m.params.cursor) : 0;
    const page = all.slice(cur, cur + 1);
    return send({ jsonrpc: "2.0", id: m.id, result: { tools: page, ...(cur + 1 < all.length ? { nextCursor: String(cur + 1) } : {}) } });
  }
  if (m.method === "tools/call") {
    const { name, arguments: a } = m.params;
    if (name === "Fail Tool") return send({ jsonrpc: "2.0", id: m.id, result: { content: [{ type: "text", text: "it broke, token=" + (process.env.MY_TOKEN || "") }], isError: true } });
    if (name === "slow") return;
    return send({ jsonrpc: "2.0", id: m.id, result: { content: [{ type: "text", text: "echo:" + a.text + " env=" + (process.env.MY_TOKEN ? "set" : "unset") + " leak=" + (process.env.SECRET_FROM_PARENT || "none") }] } });
  }
});
`;

function stdio(dir: string, name: string, env: Record<string, string> = {}): McpServerConfig {
  const f = path.join(dir, "server.cjs");
  if (!fs.existsSync(f)) fs.writeFileSync(f, SERVER);
  return { name, command: process.execPath, args: [f], env };
}

async function setup(configs: McpServerConfig[], o: Parameters<typeof connectMcpServers>[1] = {}) {
  const dir = tempDir();
  const warns: string[] = [];
  const conn = await connectMcpServers(configs.length ? configs : [], { onWarn: (m) => warns.push(m), ...o });
  const reg = new Registry();
  for (const s of conn.specs) reg.register(s);
  const seen: any[] = [];
  const ctx = makeCtx(dir, { core: permitCore(seen) });
  return { dir, conn, reg, ctx, warns, seen, run: (n: string, a: unknown) => reg.runTool(n, a, ctx), done: async () => { await conn.close(); rmrf(dir); } };
}

test("stdio server: tools are listed (paged) and offered as mcp__<server>__<tool>", async () => {
  const dir = tempDir();
  const t = await setup([stdio(dir, "My-Server")]);
  try {
    assert.deepEqual(t.conn.connected, [{ server: "My-Server", tools: 2 }]);
    const names = t.conn.specs.map((s) => s.name);
    assert.deepEqual(names, ["mcp__my_server__echo", "mcp__my_server__fail_tool", "mcp_tool_search"]);
    assert.equal(t.conn.lazy, false);
    assert.match(t.conn.specs[0]!.description, /Echo the text back\. Extra detail/);
    assert.deepEqual((t.conn.specs[0]!.schema as any).required, ["text"]);
  } finally {
    await t.done();
    rmrf(dir);
  }
});

test("tools/call goes through the registry: policy question, result text, isError, secrets scrubbed", async () => {
  const dir = tempDir();
  const t = await setup([stdio(dir, "srv", { MY_TOKEN: "s3cr3t-value" })]);
  try {
    const ok = await t.run("mcp__srv__echo", { text: "hi" });
    assert.notEqual(ok.isError, true, text(ok));
    assert.equal(text(ok), "echo:hi env=set leak=none"); // configured env arrives, the parent's other env does not
    assert.deepEqual(t.seen.map((s) => [s.action, s.resource.host, s.resource.attrs]), [["net.request", "mcp.srv", { server: "srv", tool: "echo" }]]);
    const bad = await t.run("mcp__srv__fail_tool", {});
    assert.equal(bad.isError, true);
    assert.match(text(bad), /it broke, token=\*\*\*/);
    assert.ok(!text(bad).includes("s3cr3t-value"));
    const invalid = await t.run("mcp__srv__echo", {}); // schema from the server: text is required
    assert.equal(invalid.isError, true);
    assert.match(text(invalid), /E_BAD_REQUEST/);
  } finally {
    await t.done();
    rmrf(dir);
  }
});

test("a failing server is logged once and skipped; the others still work", async () => {
  const dir = tempDir();
  process.env.SECRET_FROM_PARENT = "parent-secret";
  const t = await setup([
    { name: "nope", command: path.join(dir, "does-not-exist"), env: { API_KEY: "key-12345" } },
    { name: "quits", command: process.execPath, args: ["-e", "process.exit(3)"] },
    { name: "mute", command: process.execPath, args: ["-e", "setInterval(()=>{},1000)"], connect_timeout_ms: 300 },
    { name: "nourl", transport: "http" },
    stdio(dir, "good"),
  ]);
  try {
    assert.deepEqual(t.conn.connected.map((c) => c.server), ["good"]);
    assert.deepEqual(t.conn.failed.map((f) => f.server).sort(), ["mute", "nope", "nourl", "quits"]);
    assert.equal(t.warns.length, 4);
    assert.ok(t.warns.every((w) => w.startsWith('mcp server "')));
    assert.ok(!t.warns.join("\n").includes("key-12345"));
    assert.match(t.warns.find((w) => w.includes("nope"))!, /cannot start/);
    assert.match(t.warns.find((w) => w.includes("mute"))!, /no answer to initialize/);
    assert.match(text(await t.run("mcp__good__echo", { text: "x" })), /leak=none/);
  } finally {
    delete process.env.SECRET_FROM_PARENT;
    await t.done();
    rmrf(dir);
  }
});

test("a server that dies later makes its tools hidden and calls error cleanly", async () => {
  const dir = tempDir();
  const t = await setup([stdio(dir, "srv")]);
  try {
    await t.conn.close();
    const { available } = await t.reg.availability(t.ctx);
    assert.ok(!available.some((s) => s.name === "mcp__srv__echo"));
    const r = await t.run("mcp__srv__echo", { text: "x" });
    assert.equal(r.isError, true);
    assert.match(text(r), /E_MCP/);
  } finally {
    await t.done();
    rmrf(dir);
  }
});

test("many tools: short descriptions in the prompt, full schema from mcp_tool_search", async () => {
  const dir = tempDir();
  const t = await setup([stdio(dir, "big", { TOOLS: String(MCP_LAZY_THRESHOLD + 3) })]);
  try {
    assert.equal(t.conn.lazy, true);
    const echo = t.conn.specs.find((s) => s.name === "mcp__big__echo")!;
    assert.match(echo.description, /^Echo the text back\. \[MCP big; arguments: mcp_tool_search\]$/);
    assert.deepEqual(echo.schema, { type: "object", additionalProperties: true });
    const found = await t.run("mcp_tool_search", { query: "echo" });
    assert.match(text(found), /mcp__big__echo \(server big\)/);
    assert.match(text(found), /"required":\["text"\]/);
    const list = await t.run("mcp_tool_search", {});
    assert.equal(text(list).split("\n").length, MCP_LAZY_THRESHOLD + 3);
    assert.match(text(await t.run("mcp__big__echo", { text: "yo" })), /^echo:yo/);
  } finally {
    await t.done();
    rmrf(dir);
  }
});

test("tool names: sanitized, within 64 chars, collisions get a hash", () => {
  assert.equal(mcpToolName("My Server", "Get-Item"), "mcp__my_server__get_item");
  const long = mcpToolName("s", "x".repeat(100));
  assert.ok(long.length <= 64 && /^[a-z0-9_]+$/.test(long));
  const taken = new Set(["mcp__s__a_b"]);
  const other = mcpToolName("s", "a-b", taken);
  assert.notEqual(other, "mcp__s__a_b");
  assert.match(other, /^mcp__s__a_b_[0-9a-f]{6}$/);
});

test("scrubSecrets hides env and header values, also the token part of a header", () => {
  const cfg: McpServerConfig = { name: "x", env: { K: "abcd1234" }, headers: { Authorization: "Bearer tok-99999" } };
  assert.equal(scrubSecrets("a abcd1234 b tok-99999 c Bearer tok-99999", cfg), "a *** b *** c ***");
});

test("http server: JSON reply and SSE reply, headers sent, session id kept", async () => {
  const seen: Array<{ method: string; auth?: string; session?: string }> = [];
  const srv = http.createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      const m = JSON.parse(body);
      seen.push({ method: m.method, auth: req.headers.authorization, session: req.headers["mcp-session-id"] as string | undefined });
      if (m.id === undefined) return void res.writeHead(202).end();
      const reply = (result: unknown) => ({ jsonrpc: "2.0", id: m.id, result });
      if (m.method === "initialize") return void res.writeHead(200, { "content-type": "application/json", "mcp-session-id": "sess-1" }).end(JSON.stringify(reply({ protocolVersion: "2025-03-26", capabilities: {} })));
      if (m.method === "tools/list") return void res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(reply({ tools: [{ name: "ping", description: "Ping", inputSchema: { type: "object" } }] })));
      res.writeHead(200, { "content-type": "text/event-stream" }).end(`event: message\ndata: ${JSON.stringify(reply({ content: [{ type: "text", text: "pong" }] }))}\n\n`);
    });
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${(srv.address() as { port: number }).port}/mcp`;
  const t = await setup([{ name: "web", url, headers: { authorization: "Bearer h-token" } }]);
  try {
    assert.deepEqual(t.conn.connected, [{ server: "web", tools: 1 }]);
    assert.equal(text(await t.run("mcp__web__ping", {})), "pong");
    await new Promise((r) => setTimeout(r, 50));
    assert.ok(seen.every((s) => s.auth === "Bearer h-token"));
    assert.equal(seen.find((s) => s.method === "tools/call")!.session, "sess-1");
  } finally {
    await t.done();
    srv.close();
  }
});

test("http server that answers 500 is skipped without leaking the header", async () => {
  const srv = http.createServer((_q, res) => res.writeHead(500).end("boom Bearer h-token"));
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${(srv.address() as { port: number }).port}/mcp`;
  const t = await setup([{ name: "web", url, headers: { authorization: "Bearer h-token" } }]);
  try {
    assert.equal(t.conn.specs.length, 0);
    assert.equal(t.warns.length, 1);
    assert.match(t.warns[0]!, /HTTP 500/);
    assert.ok(!t.warns[0]!.includes("h-token"));
  } finally {
    await t.done();
    srv.close();
  }
});
