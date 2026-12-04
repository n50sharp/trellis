// D80 D83 D86 (Kheira v1.0.4): opening a page never loops (D80); a failing add-on call ends the step plainly (D83); the link to the
// core logs one line when it goes down and one when it is back, never one per failed frame (D86). Real sockets, no network.
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { scopePanesToMission } from "../../mission/src/browserext/index.ts";
import { createBrowserExt } from "./browser_ext.ts";
import { withDesktopPanes } from "./panes.ts";

const quietCore = { call: async () => [{ event_id: "e1" }] as never };
const okPublisher = { publish: async () => ({}) } as never;

type OpenFn = (p: Record<string, unknown>) => Promise<unknown>;

test("D80: wire_learn's guard (ctl.open = guarded(rawOpen)) set on the merged pane object opens exactly one pane and never recurses", async () => {
  const ext = createBrowserExt({ nodeId: () => "minion", core: quietCore, publisher: okPublisher, desktop: () => null });
  let opened = 0;
  const base = { open: async () => (opened++, { pane: { pane_id: `p-${opened}` } }), list: () => [] };
  // the same stack panes.ts builds for the node: extension proxy, then mission scope, then the desktop list
  const ctl = withDesktopPanes(scopePanesToMission(ext.panes(base), { missionOfAgent: () => undefined, isExtId: () => false }), { known: () => [] } as never) as unknown as { open: OpenFn };
  try {
    const rawOpen = ctl.open;
    let guarded = 0;
    ctl.open = async function guardedOpen(params) {
      guarded++;
      return rawOpen.call(ctl, params);
    };
    const r = (await ctl.open({ agentId: "a", url: "https://example.com/" })) as { pane: { pane_id: string } };
    assert.equal(r.pane.pane_id, "p-1");
    assert.equal(opened, 1, "the real opener ran once");
    assert.equal(guarded, 1, "the guard ran once");
    // taking the guard off puts the plain open back
    delete (ctl as { open?: unknown }).open;
    await ctl.open({ agentId: "a", url: "https://example.com/" });
    assert.equal(opened, 2);
    assert.equal(guarded, 1);
  } finally {
    ext.service.close();
  }
});

test("D80: even if something puts a function that calls the proxy's open straight on the base, one open opens one pane", async () => {
  const ext = createBrowserExt({ nodeId: () => "minion", core: quietCore, publisher: okPublisher, desktop: () => null });
  let opened = 0;
  const base: { open: OpenFn; list: () => unknown[] } = { open: async () => (opened++, { pane: { pane_id: `p-${opened}` } }), list: () => [] };
  const panes = ext.panes(base);
  try {
    const mine = (panes as unknown as { open: OpenFn }).open;
    base.open = async (p) => mine(p); // the old bug: the base's open points back at the proxy's open
    await panes.open({ agentId: "a", url: "https://example.com/" });
    assert.equal(opened, 1, "the opener the base had when it was wrapped ran once; the loop is cut");
  } catch (err) {
    assert.fail(`must not loop or throw: ${String(err)}`);
  } finally {
    ext.service.close();
  }
});

test("D80: wrapping the pane object twice still opens one pane", async () => {
  const ext = createBrowserExt({ nodeId: () => "minion", core: quietCore, publisher: okPublisher, desktop: () => null });
  let opened = 0;
  const base = { open: async () => (opened++, { pane: { pane_id: `p-${opened}` } }), list: () => [] };
  try {
    const twice = ext.panes(ext.panes(base));
    await twice.open({ agentId: "a", url: "https://example.com/" });
    assert.equal(opened, 1);
  } finally {
    ext.service.close();
  }
});

test("D80: pane_open of a real browser with the add-on paired but gone falls back to the Trellis pane within 10 s", async () => {
  const ext = createBrowserExt({
    nodeId: () => "minion",
    core: quietCore,
    publisher: okPublisher,
    desktop: () => ({ launch: async () => ({}) }),
    openTabWaitMs: 60_000, // the owner's Open app may wait long; the agent's open must not
    requestTimeoutMs: 1000,
  });
  ext.service.pair(ext.service.issueTicket().ticket);
  assert.equal(ext.paired(), true);
  let opened = 0;
  const base = { open: async () => (opened++, { pane: { pane_id: "p-1" }, snapshot: "[e1] link Home" }), list: () => [] };
  const panes = ext.panes(base);
  try {
    const t0 = Date.now();
    const r = (await panes.open({ agentId: "a", url: "https://example.com/", real_browser: true })) as { snapshot?: string };
    assert.ok(Date.now() - t0 < 10_000, `took ${Date.now() - t0} ms`);
    assert.equal(opened, 1);
    assert.match(r.snapshot ?? "", /Home/);
  } finally {
    ext.service.close();
  }
});

test("D80: pane_open with no add-on at all returns at once (also through a doubled wrap)", async () => {
  const ext = createBrowserExt({ nodeId: () => "minion", core: quietCore, publisher: okPublisher, desktop: () => null });
  let opened = 0;
  const base = { open: async () => (opened++, { pane: { pane_id: "p-1" } }), list: () => [] };
  try {
    const t0 = Date.now();
    await ext.panes(ext.panes(base)).open({ agentId: "a", url: "https://example.com/", real_browser: true });
    assert.ok(Date.now() - t0 < 10_000);
    assert.equal(opened, 1);
  } finally {
    ext.service.close();
  }
});

// ---- D83: an add-on that closes in the middle of a call ----
async function addonRig(over: Partial<Parameters<typeof createBrowserExt>[0]> = {}) {
  const ext = createBrowserExt({ nodeId: () => "minion", core: quietCore, publisher: okPublisher, desktop: () => null, requestTimeoutMs: 3000, ...over });
  const server = http.createServer((req, res) => {
    void ext.http.handle(req, res).then((done) => {
      if (!done) {
        res.writeHead(404);
        res.end();
      }
    });
  });
  server.on("upgrade", (req, socket, head) => {
    if (!ext.http.upgrade(req, socket, head)) socket.destroy();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const post = async (p: string, body?: unknown) => (await fetch(base + p, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body ?? {}) })).json() as Promise<any>;
  const t = await post("/mission/api/browser/ticket");
  const paired = await post("/mission/api/browser/pair", { ticket: t.ticket });
  const ws = new WebSocket(`${base.replace("http", "ws")}/mission/api/browser/session`, [`trellis-ext.${paired.session_token}`]);
  await new Promise<void>((res, rej) => {
    ws.onopen = () => res();
    ws.onerror = () => rej(new Error("ws failed"));
  });
  ws.send(JSON.stringify({ type: "hello", ext_version: "0.1.0", browser: "Chrome 140", caps: [] }));
  ws.send(JSON.stringify({ type: "tab_attached", tab: { tab_id: 7, title: "God's Eye View", url: "http://127.0.0.1:42003/" } }));
  for (let i = 0; i < 100 && ext.service.list().length === 0; i++) await new Promise((x) => setTimeout(x, 10));
  return {
    ext,
    ws,
    paneId: ext.service.list()[0]!.pane_id,
    async close() {
      ws.close();
      ext.service.close();
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
    },
  };
}

test("D83: an add-on that closes in the middle of an act: the act ends at once with a plain error, never a raw socket message", async () => {
  const r = await addonRig();
  try {
    r.ws.onmessage = (e) => {
      if (JSON.parse(String(e.data)).type === "act") r.ws.close();
    };
    const panes = r.ext.panes(null) as { act(p: string, a: string, q: Record<string, unknown>): Promise<{ ok: boolean; error?: { message: string } }> };
    const t0 = Date.now();
    const out = await panes.act(r.paneId, "agent", { kind: "click", ref: "e1" });
    assert.ok(Date.now() - t0 < 2500, `ended in ${Date.now() - t0} ms, well inside the 3 s timeout`);
    assert.equal(out.ok, false);
    assert.ok(out.error && !/EPIPE|ECONNRESET/.test(out.error.message), out.error?.message);
    assert.match(out.error!.message, /browser|tab|detached/i);
  } finally {
    await r.close();
  }
});

test("D83: an add-on that never answers: the act ends with a plain timeout inside the request timeout", async () => {
  const r = await addonRig({ requestTimeoutMs: 400 });
  try {
    const panes = r.ext.panes(null) as { act(p: string, a: string, q: Record<string, unknown>): Promise<{ ok: boolean; error?: { code: string; message: string } }> };
    const t0 = Date.now();
    const out = await panes.act(r.paneId, "agent", { kind: "click", ref: "e1" });
    assert.ok(Date.now() - t0 < 2000);
    assert.equal(out.ok, false);
    assert.equal(out.error?.code, "timeout");
  } finally {
    await r.close();
  }
});

test("D83: a core that never answers the act's ledger row does not hold the act: it still returns, inside the ledger timeout", async () => {
  const r = await addonRig({ core: { call: () => new Promise(() => {}) } as never, ledgerTimeoutMs: 300 });
  try {
    r.ws.onmessage = (e) => {
      const m = JSON.parse(String(e.data));
      if (m.type === "act") r.ws.send(JSON.stringify({ type: "act_result", req_id: m.req_id, ok: true, result: "clicked" }));
    };
    const panes = r.ext.panes(null) as { act(p: string, a: string, q: Record<string, unknown>): Promise<{ ok: boolean }> };
    const t0 = Date.now();
    const out = await panes.act(r.paneId, "agent", { kind: "click", ref: "e1" });
    assert.ok(Date.now() - t0 < 2000, `took ${Date.now() - t0} ms`);
    assert.equal(out.ok, true);
  } finally {
    await r.close();
  }
});

// ---- D86: the link to the core logs once when it goes down and once when it is back ----
test("D86: 30 failed frames and nav/action items log one line (link down), and the first good one logs one line (link back)", async () => {
  const lines: string[] = [];
  let down = true;
  let calls = 0;
  const publisher = {
    publish: async () => {
      calls++;
      if (down) throw Object.assign(new Error("read EPIPE"), { code: "EPIPE" });
      return {};
    },
  };
  // D98: the service lets one picture of a tab through per 500 ms of its clock, and the link is down after 3 failures in a row
  let skew = 0;
  const r = await addonRig({ publisher: publisher as never, linkProbeMs: 50, now: () => Date.now() + skew, onError: (e: unknown) => { const m = e instanceof Error ? e.message : String(e); if (m.startsWith("browser extension:")) lines.push(m); } });
  try {
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString("base64");
    for (let i = 0; i < 30; i++) {
      skew += 600;
      r.ws.send(JSON.stringify({ type: "frame", tab_id: 7, jpeg_b64: jpeg, w: 100, h: 100 }));
      await new Promise((x) => setTimeout(x, 10));
    }
    for (let i = 0; i < 100 && calls < 3; i++) await new Promise((x) => setTimeout(x, 10));
    await new Promise((x) => setTimeout(x, 100));
    const downLines = lines.filter((l) => /link/i.test(l));
    assert.equal(downLines.length, 1, lines.join(" | "));
    assert.ok(!lines.some((l) => /frame: read EPIPE/.test(l) && !/link to Trellis/.test(l)), "no line per frame (the one link line may name the part that failed)");
    assert.ok(!/EPIPE/.test(downLines[0]!) || /link/i.test(downLines[0]!));
    down = false;
    await new Promise((x) => setTimeout(x, 60)); // past the probe wait
    skew += 600;
    r.ws.send(JSON.stringify({ type: "frame", tab_id: 7, jpeg_b64: jpeg, w: 100, h: 100 }));
    for (let i = 0; i < 100 && !lines.some((l) => /back/i.test(l)); i++) await new Promise((x) => setTimeout(x, 10));
    assert.equal(lines.filter((l) => /back/i.test(l)).length, 1, lines.join(" | "));
    skew += 600;
    r.ws.send(JSON.stringify({ type: "frame", tab_id: 7, jpeg_b64: jpeg, w: 100, h: 100 }));
    await new Promise((x) => setTimeout(x, 100));
    assert.equal(lines.filter((l) => /back/i.test(l)).length, 1, "back is said once");
    assert.equal(lines.length, 2, lines.join(" | "));
  } finally {
    await r.close();
  }
});

// ---- D88: panes.close detaches an attached add-on tab via releasePane and forwards non-ext panes to base ----
test("D88: panes.close releases an attached browser_ext tab (sends detach_tab and drops it) and forwards non-ext ids to base.close", async () => {
  const r = await addonRig();
  try {
    const sent: Array<{ type?: string; tab_id?: unknown }> = [];
    r.ws.onmessage = (e) => {
      sent.push(JSON.parse(String(e.data)));
    };
    const baseClosed: Array<{ paneId: string; reason?: string }> = [];
    const base = {
      list: () => [],
      close: async (paneId: string, reason?: string) => {
        baseClosed.push({ paneId, reason });
      },
    };
    const panes = r.ext.panes(base) as {
      list(): unknown[];
      close(paneId: string, reason?: string): Promise<void>;
    };
    assert.equal(panes.list().length, 1);

    await panes.close(r.paneId, "owner_close");
    assert.equal(panes.list().length, 0, "attached tab is dropped from panes.list()");
    assert.equal(r.ext.service.list().length, 0, "attached tab is dropped from BrowserExtService");
    assert.equal(baseClosed.length, 0, "base.close is not called for ext id");
    for (let i = 0; i < 50 && !sent.some((m) => m.type === "detach_tab"); i++) {
      await new Promise((x) => setTimeout(x, 10));
    }
    assert.ok(sent.some((m) => m.type === "detach_tab" && m.tab_id === 7), `expected detach_tab for tab 7, got ${JSON.stringify(sent)}`);

    await panes.close("p-cdp-1", "owner_close");
    assert.deepEqual(baseClosed, [{ paneId: "p-cdp-1", reason: "owner_close" }]);
  } finally {
    await r.close();
  }
});
