// The node started the browser ON an address; the add-on attaches THAT tab (found by its address)
// instead of opening a second one. Fakes only: a fake chrome (tabs.query, tabs.get) and a fake driver; no live browser.
import assert from "node:assert/strict";
import { test } from "node:test";

import { attachExistingTab } from "./open_tab.ts";

type FakeTab = { id: number; url?: string; pendingUrl?: string; title?: string; status?: string };

function rig(looks: FakeTab[][], opts: { gets?: Record<number, FakeTab> } = {}) {
  let n = 0;
  const created: unknown[] = [];
  const attached: number[] = [];
  const chrome = {
    tabs: {
      async query() { return (looks[Math.min(n++, looks.length - 1)] ?? []).map((t) => ({ ...t })); },
      async get(id: number) { const t = opts.gets?.[id] ?? looks.flat().find((x) => x.id === id)!; return { ...t, status: "complete" }; },
      async create(p: unknown) { created.push(p); return { id: 999 }; },
    },
  };
  const driver = { async attachTab(id: number) { attached.push(id); return { tab_id: id, title: "T", url: "u" }; } };
  return { chrome: chrome as never, driver, created, attached, looks: () => n };
}
const noSleep = async (): Promise<void> => {};

test("D67: attachExistingTab attaches the tab whose address is the one asked for, and creates no tab", async () => {
  const r = rig([[{ id: 1, url: "https://mail.example.com/" }, { id: 2, url: "https://accounts.example.com/signin", status: "complete" }, { id: 3, url: "edge://newtab/" }]]);
  const tab = await attachExistingTab(r.chrome, r.driver, "https://accounts.example.com/signin", { sleep: noSleep });
  assert.deepEqual(r.attached, [2]);
  assert.equal(tab.tab_id, 2);
  assert.deepEqual(r.created, [], "no second tab");
});

test("D67: an address matches ignoring a trailing slash and #fragment, and by the tab's pending address while it loads", async () => {
  const a = rig([[{ id: 4, url: "https://x.example.com/page/#top" }]]);
  await attachExistingTab(a.chrome, a.driver, "https://x.example.com/page", { sleep: noSleep });
  assert.deepEqual(a.attached, [4]);
  const b = rig([[{ id: 5, url: "", pendingUrl: "https://x.example.com/p?q=1" }]]);
  await attachExistingTab(b.chrome, b.driver, "https://x.example.com/p?q=1", { sleep: noSleep });
  assert.deepEqual(b.attached, [5]);
});

test("D67: with two tabs on that address the newest one (highest id) is the one the browser started", async () => {
  const r = rig([[{ id: 8, url: "https://x.example.com/" }, { id: 12, url: "https://x.example.com/" }]]);
  await attachExistingTab(r.chrome, r.driver, "https://x.example.com/", { sleep: noSleep });
  assert.deepEqual(r.attached, [12]);
});

test("D67: the tab is not there on the first look (the browser is still starting): it looks again", async () => {
  const r = rig([[], [{ id: 1, url: "edge://newtab/" }], [{ id: 1, url: "https://x.example.com/" }]]);
  await attachExistingTab(r.chrome, r.driver, "https://x.example.com/", { sleep: noSleep });
  assert.equal(r.looks(), 3);
  assert.deepEqual(r.attached, [1]);
});

test("D67: the page redirected (another path on the same site): after the looks run out the newest tab of that site is attached", async () => {
  const r = rig([[{ id: 3, url: "https://www.example.com/login?next=1" }, { id: 9, url: "https://other.example.org/" }]]);
  await attachExistingTab(r.chrome, r.driver, "https://example.com/start", { sleep: noSleep, findTimeoutMs: 300, pollMs: 100 });
  assert.deepEqual(r.attached, [3]);
});

test("D67: no tab on that address or site: E_NOT_FOUND (the node then opens it the old way), nothing attached or created", async () => {
  const r = rig([[{ id: 1, url: "https://mail.example.com/" }]]);
  await assert.rejects(attachExistingTab(r.chrome, r.driver, "https://accounts.example.com/signin", { sleep: noSleep, findTimeoutMs: 300, pollMs: 100 }), (e: Error & { code?: string }) => e.code === "E_NOT_FOUND");
  assert.deepEqual(r.attached, []);
  assert.deepEqual(r.created, []);
});

test("D67: only http and https addresses are looked for", async () => {
  const r = rig([[{ id: 1, url: "ftp://x.example.com/" }]]);
  await assert.rejects(attachExistingTab(r.chrome, r.driver, "ftp://x.example.com/", { sleep: noSleep }), (e: Error & { code?: string }) => typeof e.code === "string");
  assert.deepEqual(r.attached, []);
});

test("D67: a browser that cannot list tabs answers a plain error", async () => {
  const chrome = { tabs: { async get() { return {}; } } } as never;
  await assert.rejects(attachExistingTab(chrome, { async attachTab() { return { tab_id: 1, title: "", url: "" }; } }, "https://x.example.com/", { sleep: noSleep }), (e: Error & { code?: string }) => e.code === "E_BAD_REQUEST");
});

// ---- Attach the app window an installed Edge/Chrome app opened after the node started it ----
import { APP_WINDOW_HOST, attachAppWindow, parseAppWindowRequest } from "./open_tab.ts";

type AppTab = { id: number; url?: string; status?: string };

function appRig(byType: Record<string, AppTab[][]>) {
  const looks: Record<string, number> = {};
  const attached: number[] = [];
  const queries: Array<Record<string, unknown>> = [];
  const chrome = {
    tabs: {
      async query(q: { windowType?: string }) {
        queries.push(q);
        const t = q.windowType ?? "";
        const seq = byType[t] ?? [[]];
        const n = looks[t] ?? 0;
        looks[t] = n + 1;
        return (seq[Math.min(n, seq.length - 1)] ?? []).map((x) => ({ ...x }));
      },
      async get(id: number) { return { id, status: "complete" }; },
    },
  };
  const driver = { async attachTab(id: number) { attached.push(id); return { tab_id: id, title: "App", url: "https://app.example/" }; } };
  return { chrome: chrome as never, driver, attached, queries };
}
const MARK = `https://${APP_WINDOW_HOST}/attach?since=5000&app=abc`;
const MARK_START = `${MARK}&start=${encodeURIComponent("https://app.example/start")}`;

test("R107: the marker address is read as 'attach the app window opened since 5000'; a normal address is not a marker", () => {
  assert.deepEqual(parseAppWindowRequest(MARK), { since: 5000, appId: "abc", startUrl: null });
  assert.deepEqual(parseAppWindowRequest(MARK_START), { since: 5000, appId: "abc", startUrl: "https://app.example/start" });
  // A start address that is not http(s) is ignored
  assert.equal(parseAppWindowRequest(`https://${APP_WINDOW_HOST}/attach?since=5000&start=${encodeURIComponent("file:///etc/passwd")}`)!.startUrl, null);
  assert.equal(parseAppWindowRequest("https://example.com/"), null);
  assert.equal(parseAppWindowRequest("not a url"), null);
});

test("R107: the newest app-window tab created after the launch is attached; no tab is created", async () => {
  const r = appRig({ app: [[{ id: 4, url: "https://old.example/" }, { id: 11, url: "https://app.example/" }]] });
  const created = new Map<number, number>([[4, 1000], [11, 6000]]);
  const tab = await attachAppWindow(r.chrome, r.driver, MARK, { sleep: async () => {}, createdAt: (id) => created.get(id) });
  assert.deepEqual(r.attached, [11]);
  assert.equal(tab.tab_id, 11);
  assert.equal(r.queries[0]!.windowType, "app");
});

test("R107: the window is not there on the first look (the browser is still showing it): it looks again", async () => {
  const r = appRig({ app: [[], [], [{ id: 9, url: "https://app.example/" }]] });
  await attachAppWindow(r.chrome, r.driver, MARK, { sleep: async () => {}, createdAt: () => 7000 });
  assert.deepEqual(r.attached, [9]);
});

test("D72: no start address and no new window (the app was already open) -> E_NOT_FOUND, nothing attached (it could be any app's)", async () => {
  const r = appRig({ app: [[{ id: 3, url: "https://app.example/" }, { id: 6, url: "https://other.example/" }]] });
  await assert.rejects(
    attachAppWindow(r.chrome, r.driver, MARK, { sleep: async () => {}, findTimeoutMs: 300, pollMs: 100, createdAt: () => 1000 }),
    (e: { code?: string }) => e.code === "E_NOT_FOUND",
  );
  assert.deepEqual(r.attached, []);
});

test("D72: no start address and two new windows -> E_NOT_FOUND, nothing attached", async () => {
  const r = appRig({ app: [[{ id: 5, url: "https://a.example/" }, { id: 7, url: "https://b.example/" }]] });
  await assert.rejects(
    attachAppWindow(r.chrome, r.driver, MARK, { sleep: async () => {}, findTimeoutMs: 300, pollMs: 100, createdAt: () => 7000 }),
    (e: { code?: string }) => e.code === "E_NOT_FOUND",
  );
  assert.deepEqual(r.attached, []);
});

test("D72: two app windows open (different sites): the started app is picked by its start address, not the newest", async () => {
  const r = appRig({ app: [[{ id: 5, url: "https://app.example/inbox" }, { id: 9, url: "https://other.example/" }]] });
  await attachAppWindow(r.chrome, r.driver, MARK_START, { sleep: async () => {}, findTimeoutMs: 300, pollMs: 100, createdAt: () => 7000 });
  assert.deepEqual(r.attached, [5]);
});

test("D72: the started app was already open (not new): its own same-site window is attached, never the other app's newer one", async () => {
  const r = appRig({ app: [[{ id: 3, url: "https://app.example/" }, { id: 12, url: "https://other.example/" }]] });
  await attachAppWindow(r.chrome, r.driver, MARK_START, { sleep: async () => {}, findTimeoutMs: 300, pollMs: 100, createdAt: () => 1000 });
  assert.deepEqual(r.attached, [3]);
});

test("D72: a new window of ANOTHER site is not the started app's: the old same-site window wins", async () => {
  const r = appRig({ app: [[{ id: 3, url: "https://app.example/" }, { id: 12, url: "https://other.example/" }]] });
  await attachAppWindow(r.chrome, r.driver, MARK_START, { sleep: async () => {}, findTimeoutMs: 300, pollMs: 100, createdAt: (id) => (id === 12 ? 7000 : 1000) });
  assert.deepEqual(r.attached, [3]);
});

test("D72: no window of the start address's site -> E_NOT_FOUND and the driver is never asked to attach", async () => {
  const r = appRig({ app: [[{ id: 3, url: "https://other.example/" }, { id: 12, url: "https://third.example/" }]], popup: [[]] });
  await assert.rejects(
    attachAppWindow(r.chrome, r.driver, MARK_START, { sleep: async () => {}, findTimeoutMs: 300, pollMs: 100, createdAt: () => 7000 }),
    (e: { code?: string }) => e.code === "E_NOT_FOUND",
  );
  assert.deepEqual(r.attached, []);
});

test("R107: no app window at all -> E_NOT_FOUND (the node then says Kheira cannot reach the app)", async () => {
  const r = appRig({ app: [[]], popup: [[]] });
  await assert.rejects(attachAppWindow(r.chrome, r.driver, MARK, { sleep: async () => {}, findTimeoutMs: 300, pollMs: 100 }), (e: { code?: string }) => e.code === "E_NOT_FOUND");
  assert.deepEqual(r.attached, []);
});

test("R107: a popup-type window opened after the launch counts too (some browsers type an app window as popup), but only if new", async () => {
  const r = appRig({ app: [[]], popup: [[{ id: 8, url: "https://app.example/" }, { id: 2, url: "https://old.example/" }]] });
  await attachAppWindow(r.chrome, r.driver, MARK, { sleep: async () => {}, findTimeoutMs: 300, pollMs: 100, createdAt: (id) => (id === 8 ? 9000 : 100) });
  assert.deepEqual(r.attached, [8]);
});

// ---- V13C: Kheira closes a tab it opened itself, never one the owner attached ----
import { DebuggerTabDriver } from "./debugger_driver.ts";
import { openRealTab } from "./open_tab.ts";

function driverRig() {
  let nextTabId = 100;
  const tabs = new Map<number, { id: number; title: string; url: string; status: string }>();
  const dbgAttached = new Set<number>();
  const created: number[] = [];
  const detached: number[] = [];
  const removed: number[] = [];
  const onRemovedListeners: Array<(tabId: number) => void> = [];
  let removeShouldReject = false;

  const fireRemoved = (tabId: number): void => {
    tabs.delete(tabId);
    dbgAttached.delete(tabId);
    for (const fn of onRemovedListeners) fn(tabId);
  };

  const chrome = {
    debugger: {
      async attach(target: { tabId: number }) {
        if (!tabs.has(target.tabId)) throw new Error(`No tab with id: ${target.tabId}`);
        dbgAttached.add(target.tabId);
      },
      async detach(target: { tabId: number }) {
        dbgAttached.delete(target.tabId);
        detached.push(target.tabId);
      },
      async sendCommand(target: { tabId: number }, _method: string) {
        if (!dbgAttached.has(target.tabId)) throw new Error("Debugger is not attached to the tab");
        return {};
      },
      onDetach: { addListener() {} },
      onEvent: { addListener() {} },
    },
    tabs: {
      async get(tabId: number) {
        const t = tabs.get(tabId);
        if (!t) throw new Error(`No tab with id: ${tabId}`);
        return { ...t };
      },
      async query() {
        return Array.from(tabs.values()).map((t) => ({ ...t }));
      },
      async create(props: { url: string; active?: boolean }) {
        const id = ++nextTabId;
        const row = { id, title: "New Tab", url: props.url, status: "complete" };
        tabs.set(id, row);
        created.push(id);
        return { ...row };
      },
      async remove(tabId: number) {
        if (removeShouldReject || !tabs.has(tabId)) {
          throw new Error(`No tab with id: ${tabId}`);
        }
        removed.push(tabId);
        fireRemoved(tabId);
      },
      onRemoved: {
        addListener(fn: (tabId: number) => void) {
          onRemovedListeners.push(fn);
        },
      },
      onUpdated: { addListener() {} },
    },
  };

  const driver = new DebuggerTabDriver({
    chrome: chrome as never,
    recompress: async (b) => b,
  });

  return {
    chrome: chrome as never,
    driver,
    created,
    detached,
    removed,
    seedTab(tab: { id: number; url: string; title?: string; status?: string }) {
      tabs.set(tab.id, { id: tab.id, title: tab.title ?? "T", url: tab.url, status: tab.status ?? "complete" });
    },
    setRemoveShouldReject(v: boolean) {
      removeShouldReject = v;
    },
    fireRemoved,
  };
}

test("V13C: openRealTab then releaseTab detaches the debugger and closes the tab with chrome.tabs.remove", async () => {
  const r = driverRig();
  const tab = await openRealTab(r.chrome, r.driver, "https://example.com/");
  assert.equal(r.driver.isAttached(tab.tab_id), true);

  await r.driver.releaseTab(tab.tab_id, "node_released");
  assert.equal(r.driver.isAttached(tab.tab_id), false);
  assert.deepEqual(r.detached, [tab.tab_id]);
  assert.deepEqual(r.removed, [tab.tab_id]);
});

test("V13C: owner-attached tab (attachTab) then releaseTab detaches only and never calls chrome.tabs.remove", async () => {
  const r = driverRig();
  r.seedTab({ id: 7, url: "https://owner.example/", title: "Owner" });
  await r.driver.attachTab(7);
  assert.equal(r.driver.isAttached(7), true);

  await r.driver.releaseTab(7, "node_released");
  assert.equal(r.driver.isAttached(7), false);
  assert.deepEqual(r.detached, [7]);
  assert.deepEqual(r.removed, []);
});

test("V13C: attachExistingTab then releaseTab detaches only and never calls chrome.tabs.remove", async () => {
  const r = driverRig();
  r.seedTab({ id: 15, url: "https://existing.example/app", title: "App" });
  const tab = await attachExistingTab(r.chrome, r.driver, "https://existing.example/app", { sleep: noSleep });
  assert.equal(tab.tab_id, 15);
  assert.equal(r.driver.isAttached(15), true);

  await r.driver.releaseTab(15, "node_released");
  assert.equal(r.driver.isAttached(15), false);
  assert.deepEqual(r.detached, [15]);
  assert.deepEqual(r.removed, []);
});

test("V13C: manual detach after openRealTab clears opened-by-node so re-attach + releaseTab does not close the tab", async () => {
  const r = driverRig();
  const tab = await openRealTab(r.chrome, r.driver, "https://example.com/");
  await r.driver.detachTab(tab.tab_id, "user_detached");
  assert.equal(r.driver.isAttached(tab.tab_id), false);
  assert.deepEqual(r.removed, []);

  await r.driver.attachTab(tab.tab_id);
  assert.equal(r.driver.isAttached(tab.tab_id), true);

  await r.driver.releaseTab(tab.tab_id, "node_released");
  assert.equal(r.driver.isAttached(tab.tab_id), false);
  assert.deepEqual(r.removed, []);
});

test("V13C: releaseTab on unknown tab id or already-closed tab resolves without throwing", async () => {
  const r = driverRig();
  await r.driver.releaseTab(999, "node_released");
  assert.deepEqual(r.removed, []);

  const tab1 = await openRealTab(r.chrome, r.driver, "https://example.com/1");
  r.setRemoveShouldReject(true);
  await r.driver.releaseTab(tab1.tab_id, "node_released");
  assert.equal(r.driver.isAttached(tab1.tab_id), false);

  r.setRemoveShouldReject(false);
  const tab2 = await openRealTab(r.chrome, r.driver, "https://example.com/2");
  r.fireRemoved(tab2.tab_id);
  await new Promise((x) => setTimeout(x, 10));
  await r.driver.releaseTab(tab2.tab_id, "node_released");
  assert.equal(r.driver.isAttached(tab2.tab_id), false);
  assert.deepEqual(r.removed, []);
});
