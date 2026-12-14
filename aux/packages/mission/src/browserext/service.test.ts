import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { BrowserExtService, type ExtPeer } from "./service.ts";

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
