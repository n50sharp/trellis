// R134 SRC-4 (Kheira v1.0.8, docs/design/2026-12-06-r134-use-source-code.md section 6.1): the small "todo" app the SC cases test against.
// A real HTTP server with a real MCP-style endpoint (/mcp: initialize, tools/list, tools/call over JSON-RPC, the way
// mission/src/learn/tool_way.ts toolClient speaks it): one read command (list_todos) and one change command (add_todo).
// Every call is written to a call log the runner reads (GET /__calls) and the todo list can be counted (GET /__count), so
// SC3 can prove "never called while learning" and "declined = list unchanged". Canary values only; no real key anywhere.
// Reuse: none from Hermes or pi (a ten-line JSON-RPC server; Hermes tests mock at the function level, pi has no app server).
import http from "node:http";

export const TOOLS = [
  { name: "list_todos", title: "List the todos", description: "List every todo on the board, newest first.", inputSchema: { type: "object", properties: { limit: { type: "number", description: "how many", examples: [5] } } }, annotations: { readOnlyHint: true } },
  { name: "add_todo", title: "Add a todo", description: "Add one todo to the board.", inputSchema: { type: "object", properties: { text: { type: "string", description: "the todo", examples: ["buy milk"] } }, required: ["text"] }, annotations: { readOnlyHint: false } },
];

/** @returns {Promise<{port:number, url:string, calls:Array<{tool:string,args:any}>, items:string[], close():Promise<void>}>} */
export async function startFixtureApp({ port = 0, host = "127.0.0.1", title = "Todo Board" } = {}) {
  const calls = [];
  const items = ["write the report", "call the bank"];
  const send = (res, status, body, type = "application/json") => {
    res.writeHead(status, { "content-type": `${type}; charset=utf-8`, "cache-control": "no-store" });
    res.end(typeof body === "string" ? body : JSON.stringify(body));
  };
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || "/", "http://x");
    if (url.pathname === "/__calls") return send(res, 200, { calls });
    if (url.pathname === "/__count") return send(res, 200, { count: items.length, items });
    if (url.pathname === "/mcp" && req.method === "POST") {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      let msg = {};
      try { msg = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { return send(res, 400, { error: "bad json" }); }
      if (msg.method === "initialize") return send(res, 200, { jsonrpc: "2.0", id: msg.id, result: { protocolVersion: "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: "todo-board", version: "1" } } });
      if (msg.method === "notifications/initialized") return send(res, 202, "");
      if (msg.method === "tools/list") return send(res, 200, { jsonrpc: "2.0", id: msg.id, result: { tools: TOOLS } });
      if (msg.method === "tools/call") {
        const { name, arguments: args = {} } = msg.params ?? {};
        calls.push({ tool: name, args });
        if (name === "list_todos") return send(res, 200, { jsonrpc: "2.0", id: msg.id, result: { content: [{ type: "text", text: JSON.stringify({ todos: items.slice(0, Number(args.limit) || 50).map((text, i) => ({ id: i + 1, text })) }) }] } });
        if (name === "add_todo") { items.push(String(args.text ?? "")); return send(res, 200, { jsonrpc: "2.0", id: msg.id, result: { content: [{ type: "text", text: JSON.stringify({ added: true, count: items.length }) }] } }); }
        return send(res, 200, { jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "no such tool" } });
      }
      return send(res, 200, { jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "no such method" } });
    }
    send(res, 200, `<!doctype html><title>${title}</title><h1>${title}</h1><p>${items.length} todos</p>`, "text/html");
  });
  await new Promise((resolve, reject) => { server.once("error", reject); server.listen(port, host, resolve); });
  const addr = server.address();
  return { port: addr.port, url: `http://${host}:${addr.port}`, calls, items, close: () => new Promise((r) => { server.close(() => r()); server.closeAllConnections?.(); }) };
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  const i = process.argv.indexOf("--port");
  const app = await startFixtureApp({ port: i > 0 ? Number(process.argv[i + 1]) : 42043 });
  console.log(`todo fixture app on ${app.url}`);
}
