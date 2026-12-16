import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { BrowserExtService, type ExtPeer } from "./service.ts";
import type { WsConn } from "./ws.ts";

function fakePeer(sent: Array<Record<string, unknown>>): ExtPeer & { emit: (msg: Record<string, unknown>) => void } {
  let onMsg: ((text: string) => void) | undefined;
  return {
    send(text: string) {
      const m = JSON.parse(text) as Record<string, unknown>;
      sent.push(m);
      if (m.type === "act") {
        queueMicrotask(() => onMsg?.(JSON.stringify({ type: "act_result", req_id: m.req_id, ok: true, summary: "clicked" })));
      }
    },
    close() {},
    onMessage(cb) {
      onMsg = cb;
    },
    onClose() {},
    emit(msg) {
      onMsg?.(JSON.stringify(msg));
    },
  };
}

test("BrowserExtService applyLease: take_over pauses agent, hand_back delivers note, unknown is E_NOT_FOUND", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ext-lease-"));
  const svc = new BrowserExtService({ stateDir: dir, now: () => 1_700_000_000_000 });
  const sent: Array<Record<string, unknown>> = [];
  try {
    const { session_token: token } = svc.pair(svc.issueTicket().ticket);
    const peer = fakePeer(sent);
    svc.connect(token, peer);
    peer.emit({ type: "hello", ext_version: "1.0.0", browser: "Edge" });
    peer.emit({ type: "tab_attached", tab: { tab_id: 7, url: "https://app.example/home", title: "Home" } });

    const panes = svc.list();
    assert.equal(panes.length, 1);
    const paneId = panes[0]!.pane_id;
    assert.equal(panes[0]!.lease.state, "agent");

    const take = await svc.applyLease({ pane_id: paneId, op: "take_over", login: "cheng", role: "owner" });
    assert.equal(take.ok, true);
    if (take.ok) {
      assert.equal(take.state, "human");
      assert.equal(take.holder, "cheng");
    }
    assert.equal(svc.list()[0]!.lease.state, "human");

    const refused = await svc.act(paneId, "ag-1", { kind: "click", ref: "e1" });
    assert.equal(refused.ok, false);
    assert.match(refused.error?.message ?? "", /This is a tab of your own browser: use it directly; the agent is paused/);
    assert.equal(sent.filter((m) => m.type === "act").length, 0);

    const back = await svc.applyLease({ pane_id: paneId, op: "hand_back", login: "cheng", role: "owner", note: "logged in now" });
    assert.equal(back.ok, true);
    if (back.ok) assert.equal(back.state, "agent");
    assert.equal(svc.list()[0]!.lease.state, "agent");

    const okAct = await svc.act(paneId, "ag-1", { kind: "wait", ms: 1 });
    assert.equal(okAct.ok, true);
    assert.match(okAct.summary, /logged in now/);

    const paused = await svc.applyLease({ pane_id: paneId, op: "pause", login: "cheng", role: "owner" });
    assert.equal(paused.ok, true);
    if (paused.ok) assert.equal(paused.state, "paused");
    const refusedPaused = await svc.act(paneId, "ag-1", { kind: "click", ref: "e1" });
    assert.equal(refusedPaused.ok, false);

    const resumed = await svc.applyLease({ pane_id: paneId, op: "resume_agent", login: "cheng", role: "owner" });
    assert.equal(resumed.ok, true);
    if (resumed.ok) assert.equal(resumed.state, "agent");

    const missing = await svc.applyLease({ pane_id: "ext-999-999", op: "take_over", login: "cheng", role: "owner" });
    assert.deepEqual(missing, { ok: false, error: "E_NOT_FOUND" });
  } finally {
    svc.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// sf2 (K64 fix 4, docs/v1.3.0/k64-card-safety-holes.md section 5): on a tab of the owner's own browser a Delete, Buy, Send,
// Save or Upload asks the owner first; a deny never sends the act; a plain click, a link, a search, a scroll does not ask (R73).
const SNAP = [
  '[e1] button "Delete"',
  '[e2] button "Save"',
  '[e3] button "Buy now"',
  '[e4] button "Upload"',
  '[e6] link "Docs"',
  '[e7] button "Search"',
  '[e8] searchbox "Search mail"',
  '[e9] textbox "Message"',
  '[e10] button "Delete" (focused)',
].join("\n");

type Asked = { pane_id: string; agent_id: string; kind: string; label: string; class: string; origin: string; summary: string };

async function askRig(approve?: (req: Asked) => Promise<{ approved: boolean; message?: string }>, snapshot: Record<string, unknown> = { text: SNAP }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ext-ask-"));
  const asked: Asked[] = [];
  const audits: Array<Record<string, unknown>> = [];
  const svc = new BrowserExtService({
    stateDir: dir,
    audit: async (_a, p) => (audits.push(p), "evt-1"),
    ...(approve ? { approve: async (req: Asked & { signal?: AbortSignal }) => { const { signal: _s, ...rest } = req; asked.push(rest); return approve(rest); } } : {}),
  });
  const sent: Array<Record<string, unknown>> = [];
  let onMsg: ((text: string) => void) | undefined;
  const peer: WsConn = {
    closed: false,
    send(text: string) {
      const m = JSON.parse(text) as Record<string, unknown>;
      sent.push(m);
      if (m.type === "act") queueMicrotask(() => onMsg?.(JSON.stringify({ type: "act_result", req_id: m.req_id, ok: true, result: "done" })));
      if (m.type === "snapshot") queueMicrotask(() => onMsg?.(JSON.stringify({ type: "snapshot_result", req_id: m.req_id, ok: true, result: { url: "https://app.example/inbox", title: "Inbox", ...snapshot } })));
      return true;
    },
    close() {},
    onMessage(cb) {
      onMsg = cb;
    },
    onClose() {},
  };
  const { session_token: token } = svc.pair(svc.issueTicket().ticket);
  svc.connect(token, peer);
  onMsg?.(JSON.stringify({ type: "hello", ext_version: "1.0.0", browser: "Chrome" }));
  onMsg?.(JSON.stringify({ type: "tab_attached", tab: { tab_id: 7, url: "https://app.example/inbox", title: "Inbox" } }));
  const paneId = svc.list()[0]!.pane_id;
  await svc.snapshot(paneId);
  const acts = () => sent.filter((m) => m.type === "act").map((m) => m.action);
  const close = () => {
    svc.close();
    fs.rmSync(dir, { recursive: true, force: true });
  };
  return { svc, paneId, asked, audits, acts, close };
}

test("sf2: a click on button \"Delete\" asks the owner; deny sends nothing, approve sends it once", async () => {
  const no = await askRig(async () => ({ approved: false, message: "the owner denied this action; it was not done." }));
  try {
    const res = await no.svc.act(no.paneId, "ag-1", { kind: "click", ref: "e1" });
    assert.equal(res.ok, false);
    assert.equal(res.result, "denied");
    assert.equal(res.error?.code, "approval_denied");
    assert.deepEqual(no.acts(), []);
    assert.equal(no.asked.length, 1);
    const a = no.asked[0]!;
    assert.equal(a.pane_id, no.paneId);
    assert.equal(a.agent_id, "ag-1");
    assert.equal(a.kind, "click");
    assert.equal(a.class, "delete");
    assert.equal(a.origin, "https://app.example");
    assert.match(a.label, /Delete/);
    assert.match(a.summary, /Delete/);
    assert.equal(no.audits[0]!.result, "denied");
    assert.equal(no.audits[0]!.irreversible, true);
  } finally {
    no.close();
  }
  const yes = await askRig(async () => ({ approved: true }));
  try {
    const res = await yes.svc.act(yes.paneId, "ag-1", { kind: "click", ref: "@e1" });
    assert.equal(res.ok, true);
    assert.deepEqual(yes.acts(), [{ kind: "click", ref: "e1" }]);
    assert.equal(yes.asked.length, 1);
  } finally {
    yes.close();
  }
});

test("sf2: Save, Buy now and Upload ask; a link and a Search button do not", async () => {
  const r = await askRig(async () => ({ approved: true }));
  try {
    for (const ref of ["e2", "e3", "e4"]) assert.equal((await r.svc.act(r.paneId, "ag-1", { kind: "click", ref })).ok, true);
    assert.deepEqual(r.asked.map((a) => a.class), ["send", "pay", "send"]);
    for (const ref of ["e6", "e7"]) assert.equal((await r.svc.act(r.paneId, "ag-1", { kind: "click", ref })).ok, true);
    assert.equal(r.asked.length, 3);
    assert.equal(r.acts().length, 5);
  } finally {
    r.close();
  }
});

test("sf2: Enter after typing in a searchbox does not ask; in a \"Message\" box it does", async () => {
  const r = await askRig(async () => ({ approved: true }));
  try {
    assert.equal((await r.svc.act(r.paneId, "ag-1", { kind: "type", ref: "e8", text: "invoices" })).ok, true);
    assert.equal((await r.svc.act(r.paneId, "ag-1", { kind: "key", key: "Enter" })).ok, true);
    assert.equal(r.asked.length, 0);
    assert.equal((await r.svc.act(r.paneId, "ag-1", { kind: "type", ref: "e9", text: "hello" })).ok, true);
    assert.equal(r.asked.length, 0);
    assert.equal((await r.svc.act(r.paneId, "ag-1", { kind: "key", key: "Enter" })).ok, true);
    assert.equal(r.asked.length, 1);
    assert.equal(r.asked[0]!.kind, "key");
    assert.match(r.asked[0]!.summary, /Message/);
    assert.equal((await r.svc.act(r.paneId, "ag-1", { kind: "type", ref: "e9", text: "hi", submit: true })).ok, true);
    assert.equal(r.asked.length, 2);
    assert.equal((await r.svc.act(r.paneId, "ag-1", { kind: "type", ref: "e8", text: "x", submit: true })).ok, true);
    assert.equal(r.asked.length, 2);
  } finally {
    r.close();
  }
});

test("sf2: two Deletes in a batch ask twice; a deny stops the batch with nothing sent", async () => {
  const r = await askRig(async () => ({ approved: true }));
  try {
    const out = await r.svc.act(r.paneId, "ag-1", { kind: "batch", actions: [{ kind: "click", ref: "e1" }, { kind: "click", ref: "e10" }] });
    assert.equal(out.ok, true);
    assert.equal(r.asked.length, 2);
    assert.equal(r.acts().length, 2);
  } finally {
    r.close();
  }
  const d = await askRig(async () => ({ approved: false }));
  try {
    const out = await d.svc.act(d.paneId, "ag-1", { kind: "batch", actions: [{ kind: "click", ref: "e6" }, { kind: "click", ref: "e1" }, { kind: "click", ref: "e10" }] });
    assert.equal(out.ok, false);
    assert.equal(out.error?.code, "approval_denied");
    assert.equal(d.asked.length, 1);
    assert.deepEqual(d.acts(), [{ kind: "click", ref: "e6" }]);
  } finally {
    d.close();
  }
});

test("sf2: with no way to ask the owner a sensitive act is refused (fail closed); plain clicks, x/y clicks and scrolls still run (R73)", async () => {
  const r = await askRig();
  try {
    const res = await r.svc.act(r.paneId, "ag-1", { kind: "click", ref: "e1" });
    assert.equal(res.ok, false);
    assert.equal(res.result, "denied");
    assert.match(res.error?.message ?? "", /owner/);
    const byText = await r.svc.act(r.paneId, "ag-1", { kind: "click", text: "Delete" });
    assert.equal(byText.ok, false);
    assert.deepEqual(r.acts(), []);
    for (const q of [{ kind: "click", ref: "e6" }, { kind: "click", x: 10, y: 20 }, { kind: "scroll", direction: "down" }]) assert.equal((await r.svc.act(r.paneId, "ag-1", q)).ok, true);
    assert.equal(r.acts().length, 3);
  } finally {
    r.close();
  }
});

test("sf2: a ref's role and name also come from the snapshot's refs list", async () => {
  const r = await askRig(async () => ({ approved: false }), { text: "[e20] button", refs: [{ ref: "e20", role: "button", name: "Send" }] });
  try {
    const res = await r.svc.act(r.paneId, "ag-1", { kind: "click", ref: "e20" });
    assert.equal(res.ok, false);
    assert.equal(r.asked[0]!.class, "send");
    assert.deepEqual(r.acts(), []);
  } finally {
    r.close();
  }
});
