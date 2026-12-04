// D85: POST /mission/api/assist returns the history row's msg_id when chat.ask appends to history.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

import { createMinionUi, type ChatMessage, type JoinInfo } from "./index.ts";

const dirs: string[] = [];
function tmp(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "minionui-d85-"));
  dirs.push(d);
  return d;
}
after(() => dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

async function start(stateDir: string, join: { cur: JoinInfo }, extra: Partial<Parameters<typeof createMinionUi>[0]> = {}) {
  const ui = createMinionUi({ stateDir, join: async () => join.cur, login: () => "sam", ...extra });
  const server = http.createServer((req, res) => {
    ui.handle(req, res).then((ok) => {
      if (!ok) res.writeHead(404).end();
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  const call = async (method: string, p: string, body?: unknown) => {
    const r = await fetch(`http://127.0.0.1:${port}${p}`, {
      method,
      headers: body === undefined ? {} : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: r.status, body: (await r.json()) as any };
  };
  return { ui, call, close: () => new Promise<void>((r) => server.close(() => r())) };
}

test("D85: POST /mission/api/assist returns msg_id equal to the history row's msg_id", async () => {
  const state = tmp();
  const rows: ChatMessage[] = [];
  const s = await start(state, { cur: { state: "joined" } }, {
    chat: {
      history: () => rows,
      ask: async (text) => {
        const reply = `Reply to: ${text}`;
        rows.push(
          { msg_id: "c0-998", role: "owner", text, at: "2026-12-03T10:00:00.000Z" },
          { msg_id: "c1-999", role: "agent", text: reply, at: "2026-12-03T10:00:01.000Z" },
        );
        return reply;
      },
    },
  });
  try {
    const res = await s.call("POST", "/mission/api/assist", { screen: "operate", text: "what app is open?" });
    assert.equal(res.status, 200);
    assert.equal(res.body.say, "Reply to: what app is open?");
    assert.equal(res.body.msg_id, "c1-999");
  } finally {
    await s.close();
  }
});
