// D104 (Kheira v1.0.4, B8/B5), real add-on wiring: the REAL BrowserExtService over a fake socket that answers like the add-on.
// A tab attached while its title was still its address ('127.0.0.1:47811/late-title') must give its skills the page's real title
// when it arrives later, and never a bare address or URL when it never does.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createRunApprovals } from "../../mission/src/trust/run_approvals.ts";
import { BrowserExtService } from "../../mission/src/browserext/service.ts";
import { looksLikeAddress } from "../../mission/src/learn/app_name.ts";
import type { WsConn } from "../../mission/src/browserext/ws.ts";
import { createLearnWiring } from "./wire_learn.ts";

const tick = (ms = 5): Promise<void> => new Promise((r) => setTimeout(r, ms));
const URL0 = "http://127.0.0.1:47811/late-title";
const ADDRESS_TITLE = "127.0.0.1:47811/late-title";

async function rig(pageTitle: { now: string }) {
  const state = fs.mkdtempSync(path.join(os.tmpdir(), "learn-d104-"));
  const ext = new BrowserExtService({ nodeId: "node-1" });
  const { ticket } = ext.issueTicket();
  const { session_token } = ext.pair(ticket);
  let onMsg: (text: string) => void = () => {};
  let closed = false;
  const reply = (m: Record<string, unknown>): void => {
    const base = { req_id: m["req_id"], tab_id: m["tab_id"], ok: true };
    setImmediate(() => {
      switch (m["type"]) {
        case "snapshot":
          return onMsg(JSON.stringify({ ...base, type: "snapshot_result", result: { text: `Page: ${pageTitle.now}\nURL: ${URL0}\nViewport: 1280x800 CSS px (x and y clicks use these units)\n\nInteractive elements:\n[e1] button "Save note"`, url: URL0, title: pageTitle.now } }));
        case "act":
          return onMsg(JSON.stringify({ ...base, type: "act_result", result: "ok" }));
        case "learn_rec_start":
          return onMsg(JSON.stringify({ ...base, type: "learn_rec_start_result" }));
        case "learn_rec_stop":
          return onMsg(JSON.stringify({ ...base, type: "learn_rec_stop_result" }));
      }
    });
  };
  const ws: WsConn = {
    send(text: string) {
      if (closed) return false;
      reply(JSON.parse(text) as Record<string, unknown>);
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
  ext.connect(session_token, ws);
  const fromAddOn = (m: Record<string, unknown>): void => onMsg(JSON.stringify(m));
  fromAddOn({ type: "hello", ext_version: "1.0.4", browser: "edge", caps: ["shot", "learn"] });
  fromAddOn({ type: "tab_attached", tab: { tab_id: 7, title: ADDRESS_TITLE, url: URL0 } });
  const paneId = ext.list()[0]!.pane_id;
  const approvals = createRunApprovals();
  const w = createLearnWiring({ controller: null, browserExt: ext, stateDir: state, append: async () => {}, settleMs: 0, approvals, mode: () => "advisor", machine: () => "effibit01" })!;
  const watch = async (skillName: string, afterStart?: () => void): Promise<{ skill?: { title: string; app: { name: string; origin: string }; name: string } }> => {
    const h = ext.learnHandler()!;
    const rec = h.startRec(paneId, skillName);
    for (let i = 0; i < 100 && approvals.pending().length < 1; i++) await tick();
    assert.ok(approvals.decide(approvals.pending()[0]!.id, "approve", "owner"));
    await rec;
    afterStart?.();
    fromAddOn({ type: "learn_rec_event", tab_id: 7, event: { type: "down", x: 40, y: 20, button: "left", clicks: 1, vw: 1280, vh: 800, url: URL0, target: { role: "button", name: "Save note" } } });
    await tick(20);
    return (await h.stopRec(paneId, true)) as never;
  };
  return { ext, w, paneId, fromAddOn, watch };
}

test("D104 (B8): the page title arrives after the tab was attached -> the app name and the saved skill follow the real title", async () => {
  const page = { now: ADDRESS_TITLE };
  const r = await rig(page);
  try {
    assert.equal(r.ext.list()[0]!.title, ADDRESS_TITLE, "attached while the title was still the address");
    const res = await r.watch("Save a note", () => {
      page.now = "Kheira Late Title Notes";
      r.fromAddOn({ type: "tab_attached", tab: { tab_id: 7, title: page.now, url: URL0 } });
    });
    assert.equal(r.ext.list()[0]!.title, "Kheira Late Title Notes");
    assert.equal(res.skill?.app.name, "Kheira Late Title Notes", JSON.stringify(res.skill));
    assert.match(res.skill?.title ?? "", /^Kheira Late Title Notes: /);
    assert.ok(!/127\.0\.0\.1/.test(res.skill?.title ?? ""), "no address in the skill's title");
  } finally {
    r.w.close();
  }
});

test("D104 (B8/B5): a title that never arrives -> the app is named in words (never an address or URL)", async () => {
  const page = { now: ADDRESS_TITLE };
  const r = await rig(page);
  try {
    const res = await r.watch("Save a note");
    const name = res.skill?.app.name ?? "";
    assert.equal(name, "Local app on port 47811", JSON.stringify(res.skill));
    assert.equal(looksLikeAddress(name), false);
    assert.ok(!/^https?:/i.test(name) && !/127\.0\.0\.1/.test(res.skill?.title ?? ""), res.skill?.title);
  } finally {
    r.w.close();
  }
});
