// X2: a network capture that was started and never stopped (Kheira timed out and got no handle) must not block the next start
// on that tab. Fake chrome taken from test/learn_ext.test.ts (makeFakeChrome), plus hold(): keep one CDP command unanswered.
import test from "node:test";
import assert from "node:assert/strict";
import { DebuggerTabDriver } from "../src/index.ts";

const ORIGIN = "https://app.example.com";

interface Held {
  /** Resolves once the driver has sent the held command. */
  sent: Promise<void>;
  answer(value: Record<string, unknown>): void;
  fail(err: Error): void;
}

function makeFakeChrome() {
  const attached = new Set<number>();
  const commands: string[] = [];
  const onEventListeners: Array<(source: { tabId?: number }, method: string, params?: Record<string, unknown>) => void> = [];
  const holds = new Map<string, { arrived: () => void; reply: Promise<Record<string, unknown>> }>();

  const debuggerApi = {
    async attach(target: { tabId: number }, _version: string) {
      attached.add(target.tabId);
    },
    async detach(target: { tabId: number }) {
      attached.delete(target.tabId);
    },
    async sendCommand(target: { tabId: number }, method: string, _params?: Record<string, unknown>) {
      if (!attached.has(target.tabId)) throw new Error("Debugger is not attached to the tab");
      commands.push(method);
      const held = holds.get(method);
      if (held) {
        holds.delete(method);
        held.arrived();
        return held.reply;
      }
      if (method === "Page.addScriptToEvaluateOnNewDocument") return { identifier: "script-1" };
      if (method === "Network.getResponseBody") return { body: "{}" };
      return {};
    },
    onDetach: { addListener(_fn: (source: { tabId?: number }, reason: string) => void) {} },
    onEvent: {
      addListener(fn: (source: { tabId?: number }, method: string, params?: Record<string, unknown>) => void) {
        onEventListeners.push(fn);
      },
    },
  };

  const emit = (method: string, params: Record<string, unknown>) => {
    for (const fn of onEventListeners) fn({ tabId: 11 }, method, params);
  };

  return {
    chrome: {
      debugger: debuggerApi,
      tabs: {
        async get(tabId: number) {
          return { id: tabId, title: "App Home", url: `${ORIGIN}/home` };
        },
      },
    },
    commands,
    /** The next command with this name gets no answer until the test gives one. */
    hold(method: string): Held {
      let arrived!: () => void;
      let answer!: (value: Record<string, unknown>) => void;
      let fail!: (err: Error) => void;
      const sent = new Promise<void>((r) => (arrived = r));
      const reply = new Promise<Record<string, unknown>>((res, rej) => {
        answer = res;
        fail = rej;
      });
      holds.set(method, { arrived, reply });
      return { sent, answer, fail };
    },
    /** One whole same-site JSON fetch, as Chrome reports it. */
    emitCall(requestId: string, path: string) {
      emit("Network.requestWillBeSent", { requestId, type: "Fetch", request: { url: `${ORIGIN}${path}`, method: "GET", headers: {} } });
      emit("Network.responseReceived", { requestId, response: { status: 200, mimeType: "application/json", headers: {} } });
      emit("Network.loadingFinished", { requestId, encodedDataLength: 2 });
    },
  };
}

async function setup() {
  const fake = makeFakeChrome();
  const sent: string[] = [];
  const driver = new DebuggerTabDriver({ chrome: fake.chrome, onLearnApiCall: (_tabId, call) => sent.push(call.path) });
  await driver.attachTab(11);
  return { fake, driver, sent };
}

const settle = () => new Promise((r) => setTimeout(r, 50));

test("netcapture x2: a second start replaces an orphaned capture and each call is sent once", async () => {
  const { fake, driver, sent } = await setup();
  await driver.startNetCapture(11, ORIGIN);
  await driver.startNetCapture(11, ORIGIN);

  fake.emitCall("r-1", "/api/a");
  fake.emitCall("r-2", "/api/b");
  await settle();
  assert.ok(!fake.commands.includes("Network.disable"), "dropping the old capture must not turn Network off under the new one");

  const summary = await driver.stopNetCapture(11);
  assert.deepEqual([...sent].sort(), ["/api/a", "/api/b"]);
  assert.deepEqual(summary.calls.map((c) => c.path).sort(), ["/api/a", "/api/b"]);
});

test("netcapture x2: a call still being read by the replaced capture is never sent", async () => {
  const { fake, driver, sent } = await setup();
  await driver.startNetCapture(11, ORIGIN);
  const body = fake.hold("Network.getResponseBody");
  fake.emitCall("r-old", "/api/old");
  await body.sent;

  await driver.startNetCapture(11, ORIGIN);
  body.answer({ body: "{}" });
  await settle();
  fake.emitCall("r-new", "/api/new");
  await settle();

  const summary = await driver.stopNetCapture(11);
  assert.deepEqual(sent, ["/api/new"]);
  assert.deepEqual(summary.calls.map((c) => c.path), ["/api/new"]);
});

test("netcapture x2: the old start failing late does not remove the new capture", async () => {
  const { fake, driver, sent } = await setup();
  const enable = fake.hold("Network.enable");
  const first = driver.startNetCapture(11, ORIGIN).catch((e: unknown) => e);
  await enable.sent;

  await driver.startNetCapture(11, ORIGIN);
  enable.fail(new Error("Network.enable timed out"));
  await first;

  fake.emitCall("r-1", "/api/a");
  await settle();
  assert.deepEqual(sent, ["/api/a"]);
  const summary = await driver.stopNetCapture(11);
  assert.deepEqual(summary.calls.map((c) => c.path), ["/api/a"]);
});

test("netcapture x2: Watch me still refuses a second start", async () => {
  const { driver } = await setup();
  await driver.startWatchMe(11);
  await assert.rejects(driver.startWatchMe(11), /Watch me is already running on tab 11/);
});
