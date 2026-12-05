// R123 (Kheira v1.0.7): chat commands in the side panel's API layer (sidepanel.ts itself needs a browser: chrome.* and a real DOM at load).
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import {
  buildChatItems,
  CHAT_COMMANDS,
  commandUsage,
  parseChatCommand,
  sendChatCommand,
  slashMatches,
} from "./sidepanel_api.ts";

test("CHAT_COMMANDS: new, stop, steer, btw, verbose, each with a plain line", () => {
  assert.deepEqual(CHAT_COMMANDS.map((c) => c.name), ["new", "stop", "steer", "btw", "verbose"]);
  for (const c of CHAT_COMMANDS) {
    assert.ok(c.usage.startsWith(`/${c.name}`));
    assert.ok(c.line.length > 10);
  }
});

test("parseChatCommand", () => {
  assert.deepEqual(parseChatCommand("/stop"), { name: "stop", arg: "" });
  assert.deepEqual(parseChatCommand("/STEER use blue"), { name: "steer", arg: "use blue" });
  assert.deepEqual(parseChatCommand("/btw what now?"), { name: "btw", arg: "what now?" });
  assert.deepEqual(parseChatCommand("/new"), { name: "new", arg: "" });
  assert.equal(parseChatCommand("/foo bar"), null);
  assert.equal(parseChatCommand("hello /stop"), null);
  assert.equal(parseChatCommand(""), null);
});

test("slashMatches", () => {
  assert.deepEqual(slashMatches("/").map((c) => c.name), ["new", "stop", "steer", "btw", "verbose"]);
  assert.deepEqual(slashMatches("/s").map((c) => c.name), ["stop", "steer"]);
  assert.deepEqual(slashMatches("/x"), []);
  assert.deepEqual(slashMatches("hi"), []);
  assert.deepEqual(slashMatches("/stop now"), []);
});

test("commandUsage", () => {
  assert.match(commandUsage("steer"), /^Type \/steer and then/);
  assert.match(commandUsage("btw"), /^Type \/btw and then/);
});

async function withServer(
  handler: (body: Record<string, unknown>, req: http.IncomingMessage, send: (status: number, data: unknown) => void) => void,
  run: (origin: string) => Promise<void>,
) {
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const body = chunks.length ? (JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>) : {};
      handler(body, req, (status, data) => {
        res.writeHead(status, { "Content-Type": "application/json" });
        res.end(JSON.stringify(data));
      });
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  try {
    await run(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  } finally {
    server.closeAllConnections?.();
    await new Promise<void>((r) => server.close(() => r()));
  }
}

test("sendChatCommand posts to /mission/api/assist/command with the browser screen, token and ids", async () => {
  const seen: Array<{ url?: string; method?: string; auth?: string; body: Record<string, unknown> }> = [];
  await withServer(
    (body, req, send) => {
      seen.push({ url: req.url, method: req.method, auth: req.headers.authorization, body });
      send(200, { msg_id: "c-1", say: "side answer", side: true });
    },
    async (origin) => {
      const r = await sendChatCommand({ nodeOrigin: origin, sessionToken: "tok-1", command: "btw", text: "how far?", missionId: "m1", sessionId: "s1" });
      assert.deepEqual(r, { msg_id: "c-1", say: "side answer", side: true });
      assert.equal(seen[0]!.url, "/mission/api/assist/command");
      assert.equal(seen[0]!.method, "POST");
      assert.match(seen[0]!.auth ?? "", /tok-1/);
      assert.deepEqual(seen[0]!.body, { screen: "browser", command: "btw", text: "how far?", mission_id: "m1", session_id: "s1" });
    },
  );
});

test("sendChatCommand leaves out mission_id and session_id when none, and side when the answer is not a side note", async () => {
  let got: Record<string, unknown> = {};
  await withServer(
    (body, _req, send) => {
      got = body;
      send(200, { msg_id: "c-2", say: "Stopped." });
    },
    async (origin) => {
      const r = await sendChatCommand({ nodeOrigin: origin, command: "stop", text: "" });
      assert.deepEqual(r, { msg_id: "c-2", say: "Stopped." });
      assert.deepEqual(got, { screen: "browser", command: "stop", text: "" });
    },
  );
});

test("sendChatCommand throws the server's message on an error", async () => {
  await withServer(
    (_b, _r, send) => send(409, { error: { code: "E_BUSY", message: "nothing is running" } }),
    async (origin) => {
      await assert.rejects(
        sendChatCommand({ nodeOrigin: origin, command: "steer", text: "x" }),
        (e: unknown) => e instanceof Error && e.message === "nothing is running" && (e as { code?: string }).code === "E_BUSY",
      );
    },
  );
});

test("buildChatItems keeps side: true on a side message", () => {
  const items = buildChatItems(
    [
      { msg_id: "o1", role: "owner", text: "/btw hi", side: true, at: "2026-12-05T10:00:00.000Z" },
      { msg_id: "a1", role: "agent", text: "side answer", side: true, at: "2026-12-05T10:00:01.000Z" },
      { msg_id: "a2", role: "agent", text: "plain", at: "2026-12-05T10:00:02.000Z" },
    ],
    { thinking: false },
  );
  assert.equal(items[0]!.side, true);
  assert.equal(items[1]!.side, true);
  assert.equal(items[2]!.side, undefined);
});
