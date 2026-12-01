import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  DebuggerTabDriver,
  decideLearnApproval,
  fetchLearnStatus,
  formatLearnTimer,
  startLearnApi,
  startLearnRec,
  stopLearnApi,
  stopLearnRec,
} from "../src/index.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

interface RecordedCommand {
  tabId: number;
  method: string;
  params?: Record<string, unknown>;
}

function makeFakeChrome() {
  const attached = new Set<number>();
  const commands: RecordedCommand[] = [];
  const onDetachListeners: Array<(source: { tabId?: number }, reason: string) => void> = [];
  const onEventListeners: Array<(source: { tabId?: number }, method: string, params?: Record<string, unknown>) => void> = [];
  const bodies = new Map<string, { body: string; base64Encoded?: boolean }>();
  const postData = new Map<string, string>();

  const tabs = new Map<number, { id: number; title: string; url: string }>([
    [11, { id: 11, title: "App Home", url: "https://app.example.com/home" }],
  ]);

  const debuggerApi = {
    async attach(target: { tabId: number }, _version: string) {
      attached.add(target.tabId);
    },
    async detach(target: { tabId: number }) {
      attached.delete(target.tabId);
    },
    async sendCommand(target: { tabId: number }, method: string, params?: Record<string, unknown>) {
      if (!attached.has(target.tabId)) throw new Error("Debugger is not attached to the tab");
      commands.push({ tabId: target.tabId, method, params });
      if (method === "Page.addScriptToEvaluateOnNewDocument") {
        return { identifier: "script-1" };
      }
      if (method === "Network.getResponseBody") {
        const id = String(params?.requestId ?? "");
        return bodies.get(id) ?? { body: "{}" };
      }
      if (method === "Network.getRequestPostData") {
        const id = String(params?.requestId ?? "");
        return { postData: postData.get(id) ?? "" };
      }
      return {};
    },
    onDetach: {
      addListener(fn: (source: { tabId?: number }, reason: string) => void) {
        onDetachListeners.push(fn);
      },
    },
    onEvent: {
      addListener(fn: (source: { tabId?: number }, method: string, params?: Record<string, unknown>) => void) {
        onEventListeners.push(fn);
      },
    },
  };

  return {
    chrome: {
      debugger: debuggerApi,
      tabs: {
        async get(tabId: number) {
          const t = tabs.get(tabId);
          if (!t) throw new Error(`Unknown tab ${tabId}`);
          return t;
        },
      },
    },
    commands,
    bodies,
    postData,
    emitEvent(tabId: number, method: string, params?: Record<string, unknown>) {
      for (const fn of onEventListeners) fn({ tabId }, method, params);
    },
    emitDetach(tabId: number, reason = "canceled_by_user") {
      attached.delete(tabId);
      for (const fn of onDetachListeners) fn({ tabId }, reason);
    },
  };
}

test("learn_ext: Network events become masked ApiCall messages and Stop disables Network", async () => {
  const fake = makeFakeChrome();
  const calls: Array<{ tab_id: number; call: Record<string, unknown> }> = [];
  const driver = new DebuggerTabDriver({
    chrome: fake.chrome,
    now: () => 1_700_000_000_000,
    onLearnApiCall: (tabId, call) => calls.push({ tab_id: tabId, call: call as unknown as Record<string, unknown> }),
  });

  await driver.attachTab(11);
  await driver.startNetCapture(11, "https://app.example.com");
  assert.ok(fake.commands.some((c) => c.method === "Network.enable"));

  // Asset and cross-site requests should be dropped
  fake.emitEvent(11, "Network.requestWillBeSent", {
    requestId: "r-img",
    type: "Image",
    request: { url: "https://app.example.com/logo.png", method: "GET", headers: {} },
  });
  fake.emitEvent(11, "Network.requestWillBeSent", {
    requestId: "r-ext",
    type: "Fetch",
    request: { url: "https://other.example.org/data.json", method: "GET", headers: {} },
  });

  // Same-site JSON fetch with secrets in query, headers, request body, and response body
  fake.bodies.set("r-1", { body: JSON.stringify({ user: "alice", token: "secret-jwt-value-12345" }) });
  fake.emitEvent(11, "Network.requestWillBeSent", {
    requestId: "r-1",
    type: "Fetch",
    request: {
      url: "https://app.example.com/api/login?api_key=mysecret123",
      method: "POST",
      headers: { Authorization: "Bearer super-secret-token-value", "Content-Type": "application/json" },
      postData: JSON.stringify({ email: "alice@example.com", password: "hunter2password" }),
      hasPostData: true,
    },
  });
  fake.emitEvent(11, "Network.responseReceived", {
    requestId: "r-1",
    response: { status: 200, mimeType: "application/json", headers: { "set-cookie": "sid=abc" } },
  });
  fake.emitEvent(11, "Network.loadingFinished", { requestId: "r-1", encodedDataLength: 64 });

  const summary = await driver.stopNetCapture(11);
  assert.equal(calls.length, 1);
  const c = calls[0]!.call as Record<string, any>;
  assert.equal(c.n, 1);
  assert.equal(c.method, "POST");
  assert.equal(c.host, "app.example.com");
  assert.equal(c.path, "/api/login");
  assert.equal(c.write, true);
  assert.equal(c.status, 200);
  assert.ok(!String(c.url).includes("mysecret123"), "query secret must be masked");
  assert.equal(c.request.headers.authorization, "[masked]");
  assert.ok(!String(c.request.body).includes("hunter2password"), "password in request body must be masked");
  assert.ok(!String(c.response.body).includes("secret-jwt-value-12345"), "token in response body must be masked");
  assert.match(String(c.request.body_sha256), /^[a-f0-9]{64}$/);
  assert.match(String(c.response.sha256), /^[a-f0-9]{64}$/);

  assert.equal(summary.seen, 3);
  assert.equal(summary.calls.length, 1);
  assert.equal(summary.dropped.asset, 1);
  assert.equal(summary.dropped.cross_site, 1);
  assert.ok(fake.commands.some((c) => c.method === "Network.disable"));
});

test("learn_ext: Watch me injects binding + script, forwards events, never leaks password values, and Stop/detach ends it", async () => {
  const fake = makeFakeChrome();
  const events: Array<{ tab_id: number; event: Record<string, unknown> }> = [];
  const driver = new DebuggerTabDriver({
    chrome: fake.chrome,
    onLearnRecEvent: (tabId, event) => events.push({ tab_id: tabId, event: event as unknown as Record<string, unknown> }),
  });

  await driver.attachTab(11);
  await driver.startWatchMe(11);

  assert.ok(fake.commands.some((c) => c.method === "Runtime.addBinding" && c.params?.name === "__trellisLearnRec"));
  const addScript = fake.commands.find((c) => c.method === "Page.addScriptToEvaluateOnNewDocument");
  assert.ok(addScript, "must register Page.addScriptToEvaluateOnNewDocument");
  assert.ok(
    fake.commands.some((c) => c.method === "Runtime.evaluate" && typeof c.params?.expression === "string" && c.params.expression.includes("__trellisLearnRec")),
    "must run the listener script once on the current page",
  );

  // Simulate binding events from the page
  fake.emitEvent(11, "Runtime.bindingCalled", {
    name: "__trellisLearnRec",
    payload: JSON.stringify({
      type: "down",
      x: 120,
      y: 45,
      target: { role: "button", name: "Submit", box: { x: 100, y: 30, w: 80, h: 30 }, sensitive: false },
      vw: 1280,
      vh: 800,
      url: "https://app.example.com/home",
    }),
  });
  fake.emitEvent(11, "Runtime.bindingCalled", {
    name: "__trellisLearnRec",
    payload: JSON.stringify({
      type: "text",
      text: "",
      secret: true,
      chars: 8,
      target: { role: "textbox", name: "Password", box: { x: 100, y: 10, w: 200, h: 24 }, sensitive: true },
    }),
  });

  assert.equal(events.length, 2);
  assert.equal(events[0]!.event.type, "down");
  assert.equal((events[0]!.event.target as any).role, "button");
  assert.equal(events[1]!.event.secret, true);
  assert.equal(events[1]!.event.text, "");

  await driver.stopWatchMe(11);
  assert.ok(fake.commands.some((c) => c.method === "Page.removeScriptToEvaluateOnNewDocument" && c.params?.identifier === "script-1"));
  assert.ok(fake.commands.some((c) => c.method === "Runtime.removeBinding" && c.params?.name === "__trellisLearnRec"));

  // Start again and verify detach cleans up both Watch me and Network capture
  await driver.startNetCapture(11, "https://app.example.com");
  await driver.startWatchMe(11);
  fake.emitDetach(11, "canceled_by_user");

  // Subsequent events after detach are ignored
  fake.emitEvent(11, "Runtime.bindingCalled", {
    name: "__trellisLearnRec",
    payload: JSON.stringify({ type: "down", x: 1, y: 1 }),
  });
  assert.equal(events.length, 2);
});

test("learn_ext: sidepanel learn HTML controls, timer formatting, and API helpers", async () => {
  const html = fs.readFileSync(path.resolve(__dirname, "../static/sidepanel.html"), "utf8");
  assert.match(html, /id="learn-section"/);
  assert.match(html, /id="watch-learn-btn"/);
  assert.match(html, /id="learn-timer"/);
  assert.match(html, /id="learn-approvals"/);

  assert.equal(formatLearnTimer("2026-11-30T10:00:00.000Z", "2026-11-30T10:10:00.000Z", 600_000, Date.parse("2026-11-30T10:01:23.000Z")), "01:23 / 10:00");

  const seen: Array<{ url: string; method: string; body?: unknown }> = [];
  const fakeFetch = async (url: string | URL | Request, init?: RequestInit) => {
    seen.push({ url: String(url), method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : undefined });
    return new Response(JSON.stringify({ attached: true, mode: "advisor", api: { learning: false, session: null }, rec: { recording: false, session: null }, approvals: [], ok: true }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  const base = { nodeOrigin: "http://127.0.0.1:4480", sessionToken: "tok", tabId: 11 };
  await fetchLearnStatus(base, fakeFetch as typeof fetch);
  await startLearnRec({ ...base, name: "Check inbox" }, fakeFetch as typeof fetch);
  await stopLearnRec(base, fakeFetch as typeof fetch);
  await startLearnApi(base, fakeFetch as typeof fetch);
  await stopLearnApi(base, fakeFetch as typeof fetch);
  await decideLearnApproval({ nodeOrigin: base.nodeOrigin, sessionToken: base.sessionToken, id: "run:1", decision: "approve" }, fakeFetch as typeof fetch);

  assert.equal(seen[0]!.url, "http://127.0.0.1:4480/mission/api/browser/learn/status?tab_id=11");
  assert.equal(seen[1]!.url, "http://127.0.0.1:4480/mission/api/browser/learn/rec/start");
  assert.equal((seen[1]!.body as any).name, "Check inbox");
  assert.equal(seen[2]!.url, "http://127.0.0.1:4480/mission/api/browser/learn/rec/stop");
  assert.equal(seen[3]!.url, "http://127.0.0.1:4480/mission/api/browser/learn/api/start");
  assert.equal(seen[4]!.url, "http://127.0.0.1:4480/mission/api/browser/learn/api/stop");
  assert.equal(seen[5]!.url, "http://127.0.0.1:4480/mission/api/browser/learn/approve");
});
