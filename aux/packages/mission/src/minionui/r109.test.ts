// R109 (Kheira v1.0.3): the minion page's chat says the agent is working. GET /mission/api/assist carries `working: true`
// while a message is being answered, so the shared Agent Chat panel (static/assist-panel.mjs) draws its "Thinking…" line
// there too: after a reload, in a second window, and in the browser add-on's side panel.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

import { createMinionUi, type MinionChat } from "./index.ts";

const dirs: string[] = [];
after(() => dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

async function start(chat: MinionChat) {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "minionui-r109-"));
  dirs.push(stateDir);
  const ui = createMinionUi({ stateDir, join: async () => ({ state: "joined" }), login: () => "sam", chat });
  const server = http.createServer((req, res) => void ui.handle(req, res).then((ok) => { if (!ok) res.writeHead(404).end(); }));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  const call = async (method: string, p: string, body?: unknown) => {
    const r = await fetch(`http://127.0.0.1:${port}${p}`, { method, headers: body === undefined ? {} : { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, body: (await r.json()) as any };
  };
  return { call, close: () => { server.closeAllConnections(); return new Promise<void>((r) => server.close(() => r())); } };
}

test("R109: GET /mission/api/assist says working while a message is being answered, and not before or after", async () => {
  let release: (s: string) => void = () => undefined;
  const s = await start({ history: () => [], ask: () => new Promise<string>((r) => { release = r; }) });
  try {
    assert.equal((await s.call("GET", "/mission/api/assist?screen=operate")).body.working, undefined, "idle: no working flag");
    const posting = s.call("POST", "/mission/api/assist", { screen: "operate", text: "status?" });
    for (let i = 0; i < 100 && (await s.call("GET", "/mission/api/assist?screen=operate")).body.working !== true; i++) await new Promise((r) => setTimeout(r, 10));
    assert.equal((await s.call("GET", "/mission/api/assist?screen=operate")).body.working, true, "working while the agent answers");
    release("all good");
    assert.equal((await posting).body.say, "all good");
    assert.equal((await s.call("GET", "/mission/api/assist?screen=operate")).body.working, undefined, "answered: no working flag");
  } finally {
    await s.close();
  }
});

test("R109: a message whose answer fails is not working any more either", async () => {
  const s = await start({ history: () => [], ask: async () => { throw new Error("no model"); } });
  try {
    await s.call("POST", "/mission/api/assist", { screen: "operate", text: "x" });
    assert.equal((await s.call("GET", "/mission/api/assist?screen=operate")).body.working, undefined);
  } finally {
    await s.close();
  }
});

test("R109: a chat that knows it is working by itself (a task from another window) is shown as working too", async () => {
  let on = true;
  const s = await start({ history: () => [], ask: async () => "ok", working: () => on });
  try {
    assert.equal((await s.call("GET", "/mission/api/assist?screen=operate")).body.working, true);
    on = false;
    assert.equal((await s.call("GET", "/mission/api/assist?screen=operate")).body.working, undefined);
  } finally {
    await s.close();
  }
});
