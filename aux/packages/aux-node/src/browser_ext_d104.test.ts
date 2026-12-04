// D104 (Kheira v1.0.4, B9): "open <url>" while the add-on is paired opens a NEW tab in the owner's Edge through the add-on, attaches it,
// and never moves a tab the owner attached. An add-on that cannot open tabs gets a plain refusal, never a success the page did not earn.
// Real createBrowserExt wiring and the real BrowserExtService; only the add-on's socket is a fake that answers like the add-on.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { WsConn } from "../../mission/src/browserext/ws.ts";
import { createBrowserExt } from "./browser_ext.ts";

const OWNER_URL = "https://owner.example/inbox";

function rig(caps: string[], o: { openAnswer?: "ok" | "error"; offline?: boolean } = {}) {
  const launched: Array<{ name: string; args?: string[] }> = [];
  // offline: paired, but the add-on's socket never connects; Windows with Edge present, so the browser starts ON the address (D67)
  const offlineOpts = o.offline
    ? { desktop: () => ({ launch: async (name: string, opts?: { args?: string[] }) => (launched.push({ name, ...(opts?.args ? { args: opts.args } : {}) }), {}) }) as never, launchEnv: { platform: "win32", env: { ProgramFiles: "C:\\Program Files" }, exists: () => true } }
    : { desktop: () => null };
  const ext = createBrowserExt({ nodeId: () => "effibit01", core: { call: async () => [] as never }, publisher: { publish: async () => ({}) } as never, ...offlineOpts, requestTimeoutMs: 1500, openTabWaitMs: 100, agentOpenWaitMs: 100 });
  const { ticket } = ext.service.issueTicket();
  const { session_token } = ext.service.pair(ticket);
  const sent: Array<Record<string, unknown>> = [];
  let onMsg: (text: string) => void = () => {};
  let closed = false;
  const ws: WsConn = {
    send(text: string) {
      if (closed) return false;
      const m = JSON.parse(text) as Record<string, unknown>;
      sent.push(m);
      setImmediate(() => {
        if (m["type"] === "open_tab") {
          if (o.openAnswer === "error") return onMsg(JSON.stringify({ type: "open_tab_result", req_id: m["req_id"], ok: false, error: { code: "E_INTERNAL", message: "the browser did not open the tab" } }));
          const tab = { tab_id: 88, title: "Example Domain", url: String(m["url"]) };
          onMsg(JSON.stringify({ type: "tab_attached", tab }));
          onMsg(JSON.stringify({ type: "open_tab_result", req_id: m["req_id"], ok: true, tab }));
        } else if (m["type"] === "snapshot") {
          onMsg(JSON.stringify({ type: "snapshot_result", req_id: m["req_id"], ok: true, result: { text: "Page: Example Domain\n[e1] link More information", url: "https://example.org/", title: "Example Domain" } }));
        }
      });
      return true;
    },
    close() {
      closed = true;
    },
    get closed() {
      return closed;
    },
    onMessage(fn) {
      onMsg = fn;
    },
    onClose() {},
  };
  if (o.offline) return { ext, sent, opened: [] as Array<Record<string, unknown>>, launched, panes: ext.panes<any>({ open: async () => ({}), list: () => [] } as never), close: () => ext.service.close() };
  ext.service.connect(session_token, ws);
  onMsg(JSON.stringify({ type: "hello", ext_version: "1.0.4", browser: "Edge 140", caps }));
  onMsg(JSON.stringify({ type: "tab_attached", tab: { tab_id: 7, title: "Inbox", url: OWNER_URL } }));
  const opened: Array<Record<string, unknown>> = [];
  const base = { open: async (p: Record<string, unknown>) => (opened.push(p), { pane: { pane_id: "p-1", app: "example.org", url: String(p["url"]), lease: { state: "agent", holder: "ag" } } }), list: () => [] };
  return { ext, sent, opened, launched, panes: ext.panes<any>(base as never), close: () => ext.service.close() };
}

test("D104 (B9): open <url> while paired opens ONE new tab through the add-on and attaches it; the owner's attached tab keeps its address", async () => {
  const r = rig(["open_tab", "shot"]);
  try {
    const before = r.ext.service.list().map((p) => p.pane_id);
    assert.equal(before.length, 1);
    const out = await r.panes.open({ agentId: "ag", url: "https://example.org/" });
    const asked = r.sent.filter((m) => m["type"] === "open_tab");
    assert.equal(asked.length, 1, "the add-on was asked to open one tab");
    assert.equal(asked[0]!["url"], "https://example.org/");
    assert.equal(r.opened.length, 0, "no hidden Trellis pane instead");
    assert.match(out.pane.pane_id, /^x-88-/);
    const listed = r.panes.list("ag").map((p: { pane_id: string }) => p.pane_id);
    assert.ok(listed.includes(out.pane.pane_id), "the new tab is listed");
    assert.equal(r.ext.service.list().length, 2, "exactly one new tab");
    const owner = r.ext.service.list().find((p) => p.pane_id === before[0])!;
    assert.equal(owner.url, OWNER_URL, "the owner's attached tab was not navigated away");
    assert.equal(r.sent.filter((m) => m["type"] === "act").length, 0, "nothing was done on any tab");
  } finally {
    r.close();
  }
});

test("D104 (B9): real_browser false still means Kheira's own browser", async () => {
  const r = rig(["open_tab"]);
  try {
    const out = await r.panes.open({ agentId: "ag", url: "https://example.org/", real_browser: false });
    assert.equal(r.sent.filter((m) => m["type"] === "open_tab").length, 0);
    assert.equal(r.opened.length, 1);
    assert.equal(out.pane.pane_id, "p-1");
    assert.equal(r.opened[0]!["real_browser"], undefined, "the marker is not handed on");
  } finally {
    r.close();
  }
});

test("D104 (B9): an add-on that cannot open tabs -> a plain refusal that says nothing was opened (no pane, no success)", async () => {
  const r = rig(["shot"]); // an older add-on: no open_tab in its hello
  try {
    await assert.rejects(
      r.panes.open({ agentId: "ag", url: "https://example.org/" }),
      (e: Error) => /could not open|cannot open|nothing was opened/i.test(e.message) && /add-on/i.test(e.message) && !/\bdone\b/i.test(e.message),
    );
    assert.equal(r.opened.length, 0, "no Trellis pane was opened in its place");
    assert.equal(r.ext.service.list().length, 1, "no new tab");
  } finally {
    r.close();
  }
});

test("D104 (B9): an add-on that answers the open with an error -> refusal in plain words, nothing listed", async () => {
  const r = rig(["open_tab"], { openAnswer: "error" });
  try {
    await assert.rejects(r.panes.open({ agentId: "ag", url: "https://example.org/" }), /nothing was opened/i);
    assert.equal(r.opened.length, 0);
    assert.equal(r.ext.service.list().length, 1);
  } finally {
    r.close();
  }
});

test("D104 (B9): a page that is not a web address is not an add-on job (goes to the pane controller as before)", async () => {
  const r = rig(["open_tab"]);
  try {
    await r.panes.open({ agentId: "ag", url: "about:blank" });
    assert.equal(r.sent.filter((m) => m["type"] === "open_tab").length, 0);
    assert.equal(r.opened.length, 1);
  } finally {
    r.close();
  }
});

test("D104 (B9): the open the pane.open RPC sends (canvas as stamp.in_canvas) still opens a new Edge tab and shows it in that slot", async () => {
  for (const [slot, want] of [["main", "main"], ["second", "second"]] as const) {
    const r = rig(["open_tab", "shot"]);
    try {
      // exactly what aux/packages/aux-node/src/panes.ts pane.open hands the controller
      const out = await r.panes.open({ agentId: "ag", sessionId: "s1", url: "https://example.org/", stamp: { in_canvas: slot } });
      assert.equal(r.sent.filter((m) => m["type"] === "open_tab").length, 1, "the add-on was asked to open one tab");
      assert.equal(r.opened.length, 0, "no Trellis pane instead");
      assert.match(out.pane.pane_id, /^x-88-/);
      assert.equal(out.pane.in_canvas, want);
      assert.equal(r.ext.service.list().find((p) => p.pane_id === out.pane.pane_id)?.in_canvas, want, "the tab is really in that canvas slot");
    } finally {
      r.close();
    }
  }
});

test("D104 (B9): an open that carries another caller's stamp (not just a canvas slot) is not the agent's page open", async () => {
  const r = rig(["open_tab"]);
  try {
    await r.panes.open({ agentId: "ag", url: "https://example.org/", stamp: { source: "mission_task", in_canvas: "main" } });
    assert.equal(r.sent.filter((m) => m["type"] === "open_tab").length, 0);
    assert.equal(r.opened.length, 1);
  } finally {
    r.close();
  }
});

test("D104 (B9): Edge started on the address but the add-on never connected -> says the page IS open and Kheira cannot use it; never 'nothing was opened'", async () => {
  const r = rig(["open_tab"], { offline: true });
  try {
    await assert.rejects(
      r.panes.open({ agentId: "ag", url: "https://example.org/" }),
      (e: Error) => /page is open in your browser/i.test(e.message) && /add-on did not connect/i.test(e.message) && !/nothing was opened|no page to show|\bdone\b/i.test(e.message),
    );
    assert.equal(r.launched.length, 1, "Edge was started once, on the address");
    assert.deepEqual(r.launched[0]!.args, ["https://example.org/"]);
  } finally {
    r.close();
  }
});
