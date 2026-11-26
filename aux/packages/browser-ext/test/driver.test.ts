import test from "node:test";
import assert from "node:assert/strict";
import { DebuggerTabDriver } from "../src/index.ts";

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

  const tabs = new Map<number, { id: number; title: string; url: string }>([
    [11, { id: 11, title: "App Login", url: "https://app.example.com/login" }],
    [12, { id: 12, title: "Other Tab", url: "https://secret.example.com/" }],
  ]);

  let axNodes: Array<Record<string, unknown>> = [
    {
      nodeId: "1",
      role: { value: "RootWebArea" },
      name: { value: "App Login" },
      childIds: ["2", "3", "4"],
    },
    {
      nodeId: "2",
      role: { value: "textbox" },
      name: { value: "Email" },
      backendDOMNodeId: 101,
      properties: [],
    },
    {
      nodeId: "3",
      role: { value: "textbox" },
      name: { value: "Password" },
      backendDOMNodeId: 102,
      properties: [{ name: "autocomplete", value: { value: "current-password" } }],
    },
    {
      nodeId: "4",
      role: { value: "button" },
      name: { value: "Sign in" },
      backendDOMNodeId: 103,
      properties: [],
    },
    {
      nodeId: "5",
      role: { value: "combobox" },
      name: { value: "Region" },
      backendDOMNodeId: 104,
      properties: [],
    },
  ];

  const debuggerApi = {
    async attach(target: { tabId: number }, _version: string) {
      attached.add(target.tabId);
    },
    async detach(target: { tabId: number }) {
      attached.delete(target.tabId);
    },
    async sendCommand(target: { tabId: number }, method: string, params?: Record<string, unknown>) {
      if (!attached.has(target.tabId)) {
        throw new Error("Debugger is not attached to the tab");
      }
      commands.push({ tabId: target.tabId, method, params });
      if (method === "Accessibility.getFullAXTree") {
        return { nodes: axNodes };
      }
      if (method === "Runtime.evaluate") {
        return {
          result: {
            value: {
              url: tabs.get(target.tabId)?.url ?? "",
              title: tabs.get(target.tabId)?.title ?? "",
              text: "Sign in to App",
              headings: [{ level: 1, name: "Welcome" }],
            },
          },
        };
      }
      if (method === "DOM.describeNode") {
        const bId = params?.backendNodeId;
        if (bId === 102) {
          return { node: { nodeName: "INPUT", attributes: ["type", "password", "name", "password"] } };
        }
        if (bId === 104) {
          return { node: { nodeName: "SELECT", attributes: ["name", "region"] } };
        }
        return { node: { nodeName: "INPUT", attributes: ["type", "text", "name", "email"] } };
      }
      if (method === "DOM.getBoxModel") {
        return { model: { content: [100, 200, 200, 200, 200, 240, 100, 240] } };
      }
      if (method === "DOM.resolveNode") {
        return { object: { objectId: `obj-${params?.backendNodeId}` } };
      }
      if (method === "Runtime.callFunctionOn") {
        return { result: { value: { ok: true, value: "us-east" } } };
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

  const tabsApi = {
    async get(tabId: number) {
      const t = tabs.get(tabId);
      if (!t) throw new Error("No tab with id");
      return t;
    },
    onRemoved: { addListener() {} },
    onUpdated: { addListener() {} },
  };

  return {
    chrome: { debugger: debuggerApi, tabs: tabsApi },
    attached,
    commands,
    setAxNodes(next: Array<Record<string, unknown>>) {
      axNodes = next;
    },
    emitEvent(tabId: number, method: string, params?: Record<string, unknown>) {
      for (const fn of onEventListeners) fn({ tabId }, method, params);
    },
    emitDetach(tabId: number, reason = "canceled_by_user") {
      attached.delete(tabId);
      for (const fn of onDetachListeners) fn({ tabId }, reason);
    },
  };
}

test("DebuggerTabDriver attaches only opted-in tabs, snapshots with 15k budget & sensitive masking, and refuses sensitive act", async () => {
  const fake = makeFakeChrome();
  const frames: Array<{ tab_id: number; jpeg_b64: string; w: number; h: number }> = [];
  const detachedEvents: number[] = [];
  let now = 1000;

  const driver = new DebuggerTabDriver({
    chrome: fake.chrome as never,
    now: () => now,
    onFrame: (f) => frames.push(f),
    onTabDetached: (tabId) => detachedEvents.push(tabId),
  });

  // Unattached tab 12 must fail with detached and never attach
  await assert.rejects(
    () => driver.snapshot(12, 15000),
    (e: Error & { code?: string }) => e.code === "detached",
  );
  assert.equal(fake.attached.has(12), false);

  // Attach tab 11
  const tab = await driver.attachTab(11);
  assert.equal(tab.tab_id, 11);
  assert.equal(fake.attached.has(11), true);
  assert.ok(fake.commands.some((c) => c.tabId === 11 && c.method === "Page.startScreencast"));

  // Screencast throttling: max 2 fps (>= 500ms)
  fake.emitEvent(11, "Page.screencastFrame", { data: "img1", sessionId: 1, metadata: { deviceWidth: 800, deviceHeight: 600 } });
  now = 1100;
  fake.emitEvent(11, "Page.screencastFrame", { data: "img2", sessionId: 2, metadata: { deviceWidth: 800, deviceHeight: 600 } });
  now = 1600;
  fake.emitEvent(11, "Page.screencastFrame", { data: "img3", sessionId: 3, metadata: { deviceWidth: 800, deviceHeight: 600 } });
  await Promise.resolve();
  assert.equal(frames.length, 2);
  assert.equal(frames[0].jpeg_b64, "img1");
  assert.equal(frames[1].jpeg_b64, "img3");

  // Snapshot tab 11
  const snap = await driver.snapshot(11, 15000);
  assert.ok(snap.text.length <= 15000);
  assert.ok(snap.text.includes("Email"));
  assert.ok(snap.text.includes("Sensitive field"));
  assert.ok(!snap.text.includes("current-password"));

  const emailRef = snap.refs.find((r) => r.name === "Email")!;
  const pwdRef = snap.refs.find((r) => r.sensitive === true)!;
  const btnRef = snap.refs.find((r) => r.name === "Sign in")!;
  assert.ok(emailRef && pwdRef && btnRef);

  // Sensitive-field refusal on type
  const cmdCountBefore = fake.commands.length;
  await assert.rejects(
    () => driver.act(11, { kind: "type", ref: pwdRef.ref, text: "hunter2" }),
    (e: Error & { code?: string }) => e.code === "approval_denied",
  );
  const typedIntoSecret = fake.commands.slice(cmdCountBefore).some((c) => c.method === "Input.insertText");
  assert.equal(typedIntoSecret, false);

  // Normal type & click & key & scroll & select
  await driver.act(11, { kind: "type", ref: emailRef.ref, text: "owner@example.com" });
  assert.ok(fake.commands.some((c) => c.method === "Input.insertText" && c.params?.text === "owner@example.com"));

  await driver.act(11, { kind: "click", ref: btnRef.ref });
  assert.ok(fake.commands.some((c) => c.method === "Input.dispatchMouseEvent" && c.params?.type === "mousePressed"));

  await driver.act(11, { kind: "key", key: "Enter" });
  assert.ok(fake.commands.some((c) => c.method === "Input.dispatchKeyEvent" && c.params?.key === "Enter"));

  await driver.act(11, { kind: "scroll", direction: "down" });
  assert.ok(fake.commands.some((c) => c.method === "Input.dispatchMouseEvent" && c.params?.type === "mouseWheel"));

  // Navigate blocks metadata IP
  await assert.rejects(
    () => driver.act(11, { kind: "navigate", url: "http://169.254.169.254/latest/meta-data/" }),
    (e: Error & { code?: string }) => e.code === "approval_denied",
  );

  // Stale ref fails with stale_ref
  await assert.rejects(
    () => driver.act(11, { kind: "click", ref: "@e999" }),
    (e: Error & { code?: string }) => e.code === "stale_ref",
  );

  // Detach removes debugger and emits tab_detached
  await driver.detachTab(11);
  assert.equal(fake.attached.has(11), false);
  assert.ok(fake.commands.some((c) => c.tabId === 11 && c.method === "Page.stopScreencast"));
  assert.deepEqual(detachedEvents, [11]);
});
