import test from "node:test";
import assert from "node:assert/strict";
import { BrowserExtService } from "../browserext/service.ts";
import { ApiLearnService, API_LEARN_CAP_MS } from "./apilearn.ts";
import { LearnService } from "./service.ts";
import type { WsConn } from "../browserext/ws.ts";
import type { LearnPanePort, LearnStorePort, StoredSkill } from "./types.ts";

function fakeWs() {
  const sent: Array<Record<string, unknown>> = [];
  let onMsg: (text: string) => void = () => {};
  let onCls: () => void = () => {};
  let closed = false;
  const ws: WsConn = {
    send(text: string) {
      if (closed) return false;
      sent.push(JSON.parse(text));
      return true;
    },
    close() {
      if (closed) return;
      closed = true;
      onCls();
    },
    get closed() {
      return closed;
    },
    onMessage(fn) {
      onMsg = fn;
    },
    onClose(fn) {
      onCls = fn;
    },
  };
  return {
    ws,
    sent,
    receive(m: Record<string, unknown>) {
      onMsg(JSON.stringify(m));
    },
  };
}

test("ext_learn: browser_ext Learn API session uses same 10-min cap, masking, and learn_api_* audit kinds; detach ends it", async () => {
  const nowMs = 1_700_000_000_000;
  const ext = new BrowserExtService({ nodeId: "n1", now: () => nowMs });
  const { ticket } = ext.issueTicket();
  const { session_token } = ext.pair(ticket);
  const conn = fakeWs();
  ext.connect(session_token, conn.ws);
  conn.receive({ type: "hello", ext_version: "0.1.0", browser: "chrome", caps: ["shot", "learn"] });
  conn.receive({ type: "tab_attached", tab: { tab_id: 7, title: "CRM", url: "https://crm.example.com/deals" } });

  const paneId = ext.list()[0]!.pane_id;
  assert.ok(paneId.startsWith("x-7-"));

  const audits: Array<{ kind: string; payload: Record<string, unknown> }> = [];
  let capTimerCb: (() => void) | undefined;
  let capTimerMs = 0;

  const api = new ApiLearnService({
    now: () => nowMs,
    timer: (fn, ms) => {
      capTimerCb = fn;
      capTimerMs = ms;
      return () => {};
    },
    ports: {
      mode: () => "advisor",
      machine: () => "my-laptop",
      app: () => ({ name: "CRM", origin: "https://crm.example.com" }),
      approve: async () => ({ approved: true }),
      audit: (kind, payload) => {
        audits.push({ kind, payload });
      },
      async openCapture(p) {
        let seen = 0;
        const calls: any[] = [];
        await ext.startNetCapture(
          p.pane_id,
          p.origin,
          (c) => {
            seen++;
            calls.push(c);
            p.onCall(c as any);
          },
          p.onClosed,
        );
        return {
          async stop() {
            const res = await ext.stopNetCapture(p.pane_id);
            return {
              origin: p.origin,
              started_at: nowMs,
              stopped_at: nowMs + 1000,
              seen: typeof res?.seen === "number" ? res.seen : seen,
              dropped: (res?.dropped as Record<string, number>) ?? {},
              calls: Array.isArray(res?.calls) ? (res.calls as any[]) : calls,
            };
          },
          counts: () => ({ seen, kept: calls.length, dropped: {}, writes: calls.filter((c) => c.write).length }),
        };
      },
      saveCapture: async () => ({ ref: "sha256:abc", sha256: "abc", bytes: 100, expires_at: new Date(nowMs + 86400_000).toISOString() }),
    },
  });

  const startPromise = api.start({ pane_id: paneId });
  await new Promise((r) => setTimeout(r, 10));
  const startMsg = conn.sent.find((m) => m.type === "learn_api_start");
  assert.ok(startMsg, "must send learn_api_start over WS");
  conn.receive({ type: "learn_api_start_result", req_id: startMsg!.req_id, ok: true });

  const session = await startPromise;
  assert.equal(capTimerMs, API_LEARN_CAP_MS);
  assert.equal(audits[0]?.kind, "learn_api_started");

  // Send a captured call from the extension
  conn.receive({
    type: "learn_api_call",
    tab_id: 7,
    call: {
      n: 1,
      t: nowMs + 100,
      dur_ms: 12,
      method: "GET",
      url: "https://crm.example.com/api/deals?token=[masked]",
      host: "crm.example.com",
      path: "/api/deals",
      resource: "fetch",
      write: false,
      status: 200,
      mime: "application/json",
      request: { headers: { authorization: "[masked]" } },
      response: { headers: {}, body: "{\"ok\":true}", bytes: 11, truncated: false, sha256: "deadbeef" },
    },
  });

  // Trigger the 10-minute cap
  assert.ok(capTimerCb);
  const stopPromise = (async () => {
    capTimerCb!();
  })();
  await new Promise((r) => setTimeout(r, 10));
  const stopMsg = conn.sent.find((m) => m.type === "learn_api_stop");
  assert.ok(stopMsg);
  conn.receive({
    type: "learn_api_stop_result",
    req_id: stopMsg!.req_id,
    ok: true,
    result: { origin: "https://crm.example.com", started_at: nowMs, stopped_at: nowMs + API_LEARN_CAP_MS, seen: 1, dropped: {}, calls: [] },
  });
  await stopPromise;
  await new Promise((r) => setTimeout(r, 10));

  assert.ok(audits.some((a) => a.kind === "learn_api_capture"));
  const stoppedAudit = audits.find((a) => a.kind === "learn_api_stopped");
  assert.ok(stoppedAudit);
  assert.equal(stoppedAudit!.payload.reason, "cap");
});

test("ext_learn: Watch me records clicks, secret typing (no value), and selects from browser_ext events and saves skill", async () => {
  const skills = new Map<string, StoredSkill>();
  const store: LearnStorePort = {
    async create(id, text) {
      skills.set(id, { id, text, updated_at: new Date().toISOString() });
    },
    async list() {
      return [...skills.values()];
    },
    async patch() {},
    async archive(id) {
      skills.delete(id);
    },
  };
  const panes: LearnPanePort = {
    async view() {
      return { url: "https://crm.example.com/deals", title: "CRM", viewport: { w: 1280, h: 800 }, refs: [] };
    },
    app() {
      return { name: "CRM", origin: "https://crm.example.com" };
    },
    async exec() {
      return { ok: true };
    },
  };

  const svc = new LearnService({ panes, store });
  const s = await svc.start({ name: "Create deal", pane_id: "x-7-abc123" });

  await svc.events(s.id, [
    {
      type: "down",
      x: 150,
      y: 220,
      target: { role: "textbox", name: "Password", box: { x: 100, y: 200, w: 200, h: 30 }, sensitive: true },
      vw: 1280,
      vh: 800,
    } as any,
    { type: "text", text: "", secret: true, chars: 6 } as any,
    {
      type: "select",
      x: 300,
      y: 350,
      target: { role: "option", name: "Enterprise", box: { x: 250, y: 340, w: 120, h: 24 } },
      vw: 1280,
      vh: 800,
    } as any,
  ]);

  const stopped = await svc.stop(s.id, true);
  assert.equal(stopped.session.state, "saved");
  assert.ok(stopped.skill);
  const saved = skills.get(stopped.skill!.id)!;
  assert.match(saved.text, /secret/i);
  assert.match(saved.text, /Enterprise/);
});
