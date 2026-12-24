import test from "node:test";
import assert from "node:assert/strict";
import {
  parseConnectInput,
  pairWithNode,
  buildSessionWsUrl,
  BrowserSessionClient,
} from "../src/index.ts";

test("parseConnectInput supports separate fields and single-line pastes", () => {
  assert.deepEqual(parseConnectInput("https://ryzen:4443", "tkt-abc"), {
    nodeOrigin: "https://ryzen:4443",
    ticket: "tkt-abc",
  });

  assert.deepEqual(parseConnectInput("http://127.0.0.1:4443/mission tkt-xyz", ""), {
    nodeOrigin: "http://127.0.0.1:4443",
    ticket: "tkt-xyz",
  });

  assert.deepEqual(parseConnectInput("http://127.0.0.1:4480", "tkt-min"), {
    nodeOrigin: "http://127.0.0.1:4480",
    ticket: "tkt-min",
  });

  assert.deepEqual(parseConnectInput("http://localhost:4480", "tkt-loc"), {
    nodeOrigin: "http://localhost:4480",
    ticket: "tkt-loc",
  });

  assert.deepEqual(parseConnectInput("127.0.0.1:4480", "tkt-bare"), {
    nodeOrigin: "http://127.0.0.1:4480",
    ticket: "tkt-bare",
  });

  assert.deepEqual(parseConnectInput("tkt-xyz | https://ryzen.tail.ts.net:4443", ""), {
    nodeOrigin: "https://ryzen.tail.ts.net:4443",
    ticket: "tkt-xyz",
  });

  assert.deepEqual(
    parseConnectInput('{"node":"https://ryzen:4443","ticket":"tkt-json"}', ""),
    { nodeOrigin: "https://ryzen:4443", ticket: "tkt-json" },
  );

  assert.throws(() => parseConnectInput("", ""), /node|ticket/i);
  assert.throws(() => parseConnectInput("ftp://ryzen:4443", "tkt-1"), /http/i);
});

test("pairWithNode POSTs ticket in body (never URL query) and returns session", async () => {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fakeFetch = async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    return new Response(
      JSON.stringify({
        session_token: "sess_tok_123",
        node_id: "ryzen",
        expires_at: "2026-11-27T08:00:00Z",
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  };

  const res = await pairWithNode(
    { nodeOrigin: "https://ryzen:4443", ticket: "secret-ticket-99" },
    fakeFetch as typeof fetch,
  );

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://ryzen:4443/mission/api/browser/pair");
  assert.ok(!calls[0].url.includes("secret-ticket-99"), "ticket must never appear in URL");
  assert.equal(calls[0].init.method, "POST");
  assert.deepEqual(JSON.parse(String(calls[0].init.body)), { ticket: "secret-ticket-99" });
  assert.equal(res.session_token, "sess_tok_123");
  assert.equal(res.node_id, "ryzen");
});

test("pairWithNode surfaces {error:{code,message}} from server", async () => {
  const fakeFetch = async () =>
    new Response(JSON.stringify({ error: { code: "E_EXPIRED", message: "ticket expired" } }), {
      status: 401,
      headers: { "content-type": "application/json" },
    });

  await assert.rejects(
    () => pairWithNode({ nodeOrigin: "https://ryzen:4443", ticket: "old" }, fakeFetch as typeof fetch),
    (err: Error & { code?: string }) => err.code === "E_EXPIRED" && /ticket expired/.test(err.message),
  );
});

test("buildSessionWsUrl maps http->ws and https->wss without token in URL", () => {
  assert.equal(buildSessionWsUrl("https://ryzen:4443"), "wss://ryzen:4443/mission/api/browser/session");
  assert.equal(buildSessionWsUrl("http://127.0.0.1:4443"), "ws://127.0.0.1:4443/mission/api/browser/session");
});

class FakeWebSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;

  url: string;
  protocols: string | string[] | undefined;
  readyState = FakeWebSocket.CONNECTING;
  sent: string[] = [];
  onopen: ((ev: unknown) => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onclose: ((ev: { code: number; reason: string }) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;

  constructor(url: string, protocols?: string | string[]) {
    this.url = url;
    this.protocols = protocols;
  }

  send(data: string): void {
    this.sent.push(data);
  }

  close(code = 1000, reason = ""): void {
    this.readyState = FakeWebSocket.CLOSED;
    this.onclose?.({ code, reason });
  }

  triggerOpen(): void {
    this.readyState = FakeWebSocket.OPEN;
    this.onopen?.({});
  }

  triggerMessage(obj: unknown): void {
    this.onmessage?.({ data: JSON.stringify(obj) });
  }
}

test("BrowserSessionClient sends Sec-WebSocket-Protocol, hello, tab_attached, handles snapshot/act, and reconnects", async () => {
  const sockets: FakeWebSocket[] = [];
  const scheduled: Array<() => void> = [];

  const client = new BrowserSessionClient({
    nodeOrigin: "https://ryzen:4443",
    sessionToken: "tok_abc",
    extVersion: "0.1.0",
    createWebSocket: (url, protocols) => {
      const ws = new FakeWebSocket(url, protocols);
      sockets.push(ws);
      return ws as unknown as WebSocket;
    },
    setTimer: (fn) => {
      scheduled.push(fn);
      return scheduled.length as unknown as ReturnType<typeof setTimeout>;
    },
    clearTimer: () => {},
    getAttachedTabs: () => [{ tab_id: 7, title: "Inbox", url: "https://mail.example/" }],
    onSnapshot: async (req) => ({
      url: "https://mail.example/",
      title: "Inbox",
      text: "[@e1] button \"Compose\"",
      refs: [{ ref: "@e1", role: "button", name: "Compose" }],
      budget: req.budget,
    }),
    onAct: async (req) => ({ ok: true, kind: req.action.kind, ref: req.action.ref }),
  });

  client.connect();
  assert.equal(sockets.length, 1);
  assert.equal(sockets[0].url, "wss://ryzen:4443/mission/api/browser/session");
  assert.deepEqual(sockets[0].protocols, ["trellis-ext.tok_abc"]);

  sockets[0].triggerOpen();
  const sentOnOpen = sockets[0].sent.map((s) => JSON.parse(s));
  assert.equal(sentOnOpen[0].type, "hello");
  assert.equal(sentOnOpen[0].ext_version, "0.1.0");
  assert.equal(sentOnOpen[0].browser, "chrome");
  assert.deepEqual(sentOnOpen[1], {
    type: "tab_attached",
    tab: { tab_id: 7, title: "Inbox", url: "https://mail.example/" },
  });

  sockets[0].triggerMessage({ type: "snapshot", req_id: "r1", tab_id: 7, budget: 15000 });
  await new Promise((r) => setTimeout(r, 0));
  const snapReply = JSON.parse(sockets[0].sent[2]);
  assert.equal(snapReply.type, "snapshot_result");
  assert.equal(snapReply.req_id, "r1");
  assert.equal(snapReply.ok, true);
  assert.equal(snapReply.result.title, "Inbox");

  sockets[0].triggerMessage({ type: "act", req_id: "r2", tab_id: 7, action: { kind: "click", ref: "@e1" } });
  await new Promise((r) => setTimeout(r, 0));
  const actReply = JSON.parse(sockets[0].sent[3]);
  assert.equal(actReply.type, "act_result");
  assert.equal(actReply.req_id, "r2");
  assert.equal(actReply.ok, true);

  // Unexpected close schedules reconnect with backoff
  sockets[0].close(1006, "abnormal");
  assert.equal(scheduled.length, 1);
  scheduled[0]();
  assert.equal(sockets.length, 2);

  // Explicit disconnect stops reconnect
  client.disconnect();
  assert.equal(client.getStatus(), "disconnected");
});
