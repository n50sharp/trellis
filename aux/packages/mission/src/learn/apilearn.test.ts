// R75-2 Learn API session: Apprentice only, one approval, capture on, 10-minute cap, Stop ends it, ledger events carry
// counts and hashes only, the raw masked capture is stored, calls link to Watch-me steps by time.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ApiLearnService,
  LearnError,
  NEEDS_APPRENTICE_MESSAGE,
  type ApiCall,
  type ApiCaptureHandle,
  type ApiLearnApproval,
  type ApiLearnPorts,
  type ApiStepRef,
} from "./index.ts";

function call(n: number, t: number, path: string, o: Partial<ApiCall> = {}): ApiCall {
  return {
    n,
    t,
    method: "GET",
    url: `https://app.test${path}`,
    host: "app.test",
    path,
    write: false,
    status: 200,
    request: {},
    response: { sha256: `res${n}`.padEnd(64, "0"), bytes: 10 },
    ...o,
  };
}

function rig(opts: { mode?: string | undefined; approve?: (r: ApiLearnApproval) => Promise<{ approved: boolean; message?: string }>; saveFails?: boolean; steps?: ApiStepRef[] } = {}) {
  const st = {
    mode: "mode" in opts ? opts.mode : "advisor",
    approvals: [] as ApiLearnApproval[],
    opened: 0,
    stopped: 0,
    audit: [] as Array<{ kind: string; payload: Record<string, unknown> }>,
    saved: [] as Array<{ id: string; doc: { calls: Array<ApiCall & { step: unknown }>; steps: unknown[] } }>,
    kept: [] as ApiCall[],
    timerFn: undefined as (() => void) | undefined,
    timerCancelled: false,
    onCall: (_c: ApiCall) => {},
    onClosed: () => {},
    steps: opts.steps ?? ([] as ApiStepRef[]),
    now: 1500,
  };
  const handle: ApiCaptureHandle = {
    async stop() {
      st.stopped++;
      return { origin: "https://app.test", started_at: 1000, stopped_at: 2000, seen: st.kept.length + 4, dropped: { asset: 3, analytics: 1 }, calls: st.kept };
    },
    counts: () => ({ seen: st.kept.length + 4, kept: st.kept.length, dropped: { asset: 3, analytics: 1 }, writes: st.kept.filter((c) => c.write).length }),
  };
  const ports: ApiLearnPorts = {
    mode: () => st.mode,
    machine: () => "effibit01",
    app: (id) => (id === "p1" || id === "p2" ? { name: "Orders console", origin: "https://app.test" } : null),
    approve: async (r) => {
      st.approvals.push(r);
      return opts.approve ? opts.approve(r) : { approved: true };
    },
    openCapture: async (p) => {
      st.opened++;
      st.onCall = (c) => {
        st.kept.push(c);
        p.onCall(c);
      };
      st.onClosed = p.onClosed;
      return handle;
    },
    saveCapture: async (id, doc) => {
      if (opts.saveFails) throw new Error("disk full");
      st.saved.push({ id, doc: doc as never });
      return { ref: `sha256:${"a".repeat(64)}`, sha256: "a".repeat(64), bytes: 100, expires_at: "2026-12-07T00:00:00.000Z" };
    },
    audit: (kind, payload) => void st.audit.push({ kind, payload }),
    steps: () => st.steps,
  };
  const svc = new ApiLearnService({
    ports,
    now: () => st.now,
    newId: () => "la-1",
    timer: (fn) => {
      st.timerFn = fn;
      return () => void (st.timerCancelled = true);
    },
  });
  return { svc, st };
}

test("refused outside Apprentice: no approval card, nothing captured, the answer says what to do", async () => {
  for (const mode of ["operator", "supervisor", undefined]) {
    const { svc, st } = rig({ mode });
    await assert.rejects(svc.start({ pane_id: "p1" }), (e: LearnError) => e.code === "E_NEEDS_APPRENTICE" && e.message === NEEDS_APPRENTICE_MESSAGE);
    assert.equal(st.approvals.length, 0);
    assert.equal(st.opened, 0);
    assert.equal(svc.status().learning, false);
  }
});

test("Apprentice: one approval card with the plain-words text, then capture; 3 data calls; Stop ends it and stores the capture", async () => {
  const { svc, st } = rig();
  const s = await svc.start({ pane_id: "p1" });
  assert.equal(st.approvals.length, 1);
  assert.equal(st.approvals[0]!.what, "Record this app's data calls on Orders console, effibit01, for up to 10 minutes. Records the request addresses, their shape and sample answers, with secrets removed. Stop any time.");
  assert.equal(s.state, "learning");
  assert.equal(s.ends_at, new Date(1500 + 600_000).toISOString());
  assert.equal(st.opened, 1);
  assert.equal(st.audit[0]!.kind, "learn_api_started");

  st.onCall(call(1, 1100, "/api/orders", { url: "https://app.test/api/orders?status=open" }));
  st.onCall(call(2, 1200, "/api/orders"));
  st.onCall(call(3, 1300, "/api/customers", { method: "DELETE", write: true, request: { body_sha256: "b".repeat(64) } }));
  assert.equal(svc.status().sessions[0]!.calls, 3);
  assert.equal(svc.status("p1").learning, true);

  const out = await svc.stop();
  assert.equal(out.reason, "owner");
  assert.equal(out.session.state, "stopped");
  assert.equal(out.session.calls, 3);
  assert.equal(out.session.writes, 1);
  assert.deepEqual(out.endpoints.map((e) => `${e.method} ${e.path} x${e.count}${e.write ? " write" : ""}`), ["GET /api/orders x2", "DELETE /api/customers x1 write"]);
  assert.match(out.message, /3 data calls captured, 1 that change something \(seen, not saved\), 4 other requests dropped/);
  assert.equal(out.capture?.expires_at, "2026-12-07T00:00:00.000Z");
  assert.equal(st.stopped, 1);
  assert.equal(st.timerCancelled, true);
  assert.equal(svc.status().learning, false);
  assert.equal(st.saved.length, 1);
  assert.equal(st.saved[0]!.doc.calls.length, 3);

  const kinds = st.audit.map((a) => a.kind);
  assert.deepEqual(kinds, ["learn_api_started", "learn_api_capture", "learn_api_stopped"]);
  const stopped = st.audit[2]!.payload;
  assert.equal(stopped["calls"], 3);
  assert.equal(stopped["writes"], 1);
  assert.equal(stopped["reason"], "owner");
  assert.equal(stopped["capture_sha256"], "a".repeat(64));
  // counts and hashes only: no address path, no body
  const text = JSON.stringify(st.audit);
  assert.ok(!text.includes("/api/orders"));
  assert.ok(!text.includes("status=open"));
  assert.match(String((st.audit[1]!.payload["calls"] as Array<{ endpoint_sha256: string }>)[0]!.endpoint_sha256), /^[0-9a-f]{64}$/);

  // stopping again says so plainly
  await assert.rejects(svc.stop(), (e: LearnError) => e.code === "E_NOT_FOUND");
});

test("a denied card records nothing; a second start while one runs, or while the card is open, is a conflict", async () => {
  const denied = rig({ approve: async () => ({ approved: false, message: "the owner denied this" }) });
  await assert.rejects(denied.svc.start({ pane_id: "p1" }), (e: LearnError) => e.code === "E_DENIED" && /denied/.test(e.message));
  // v1.0.12: the capture is opened before the card (a dead tab costs no card); a "no" closes it again and keeps nothing
  assert.equal(denied.st.opened, 1);
  assert.equal(denied.st.stopped, 1);
  assert.equal(denied.st.audit.length, 0);
  assert.equal(denied.st.saved.length, 0);
  assert.equal(denied.svc.status().learning, false);

  let release: (v: { approved: boolean }) => void = () => {};
  const slow = rig({ approve: () => new Promise((r) => (release = r)) });
  const first = slow.svc.start({ pane_id: "p1" });
  await assert.rejects(slow.svc.start({ pane_id: "p1" }), (e: LearnError) => e.code === "E_CONFLICT");
  release({ approved: true });
  await first;
  await assert.rejects(slow.svc.start({ pane_id: "p1" }), (e: LearnError) => e.code === "E_CONFLICT");
  await assert.rejects(slow.svc.start({ pane_id: "nope" }), (e: LearnError) => e.code === "E_NOT_FOUND");
  await assert.rejects(slow.svc.start({ pane_id: "" }), (e: LearnError) => e.code === "E_BAD_REQUEST");
});

test("the owner leaving Apprentice while the card is open: nothing is captured", async () => {
  const r = rig({
    approve: async () => {
      r.st.mode = "operator";
      return { approved: true };
    },
  });
  await assert.rejects(r.svc.start({ pane_id: "p1" }), (e: LearnError) => e.code === "E_NEEDS_APPRENTICE");
  // v1.0.12: opened before the card, closed again: nothing kept
  assert.equal(r.st.opened, 1);
  assert.equal(r.st.stopped, 1);
  assert.equal(r.st.saved.length, 0);
  assert.equal(r.svc.status().learning, false);
});

test("v1.0.12: calls seen while the card is open are never kept; a capture that cannot open asks no card", async () => {
  let release: (v: { approved: boolean }) => void = () => {};
  const r = rig({ approve: () => new Promise((res) => (release = res)) });
  const p = r.svc.start({ pane_id: "p1" });
  for (let i = 0; i < 50 && r.st.approvals.length === 0; i++) await new Promise((res) => setImmediate(res));
  r.st.onCall(call(1, 1100, "/api/before-yes"));
  release({ approved: true });
  await p;
  r.st.onCall(call(2, 1200, "/api/after-yes"));
  assert.equal(r.svc.status().sessions[0]!.calls, 1);
});

test("the 10-minute cap ends the session by itself; so does a closed pane; Stop (node) ends all", async () => {
  const a = rig();
  await a.svc.start({ pane_id: "p1" });
  a.st.onCall(call(1, 1100, "/api/x"));
  a.st.timerFn!();
  await new Promise((r) => setImmediate(r));
  assert.equal(a.svc.status().learning, false);
  const stopped = a.st.audit.find((x) => x.kind === "learn_api_stopped")!;
  assert.equal(stopped.payload["reason"], "cap");
  assert.equal(a.st.saved.length, 1);

  const b = rig();
  await b.svc.start({ pane_id: "p1" });
  b.st.onClosed();
  await new Promise((r) => setImmediate(r));
  assert.equal(b.svc.status().learning, false);
  assert.equal(b.st.audit.find((x) => x.kind === "learn_api_stopped")!.payload["reason"], "pane_closed");

  const c = rig();
  await c.svc.start({ pane_id: "p1" });
  assert.equal(await c.svc.stopAll(), 1);
  assert.equal(c.svc.status().learning, false);
  assert.equal(c.st.audit.find((x) => x.kind === "learn_api_stopped")!.payload["reason"], "node_stop");
  assert.equal(await c.svc.stopAll(), 0);
});

test("calls link to the Watch-me step recorded just before them, by time", async () => {
  const steps: ApiStepRef[] = [
    { index: 0, kind: "click", at: 1050 },
    { index: 1, kind: "type", at: 1150 },
    { index: 2, kind: "key", at: 1250 },
  ];
  const { svc, st } = rig({ steps });
  await svc.start({ pane_id: "p1" });
  st.onCall(call(1, 1040, "/api/boot")); // before any step
  st.onCall(call(2, 1100, "/api/orders")); // after the click
  st.onCall(call(3, 1260, "/api/search")); // after the Enter key
  const out = await svc.stop("p1");
  assert.equal(out.linked, 2);
  const byN = new Map(st.saved[0]!.doc.calls.map((c) => [c.n, c.step]));
  assert.equal(byN.get(1), null);
  assert.deepEqual(byN.get(2), { index: 0, kind: "click", at: 1050 });
  assert.deepEqual(byN.get(3), { index: 2, kind: "key", at: 1250 });
  assert.equal(out.endpoints.find((e) => e.path === "/api/search")?.step, 2);
  assert.equal(st.saved[0]!.doc.steps.length, 3);
});

test("a capture that cannot be stored is said so; a failing ledger does not end the session", async () => {
  const r = rig({ saveFails: true });
  await r.svc.start({ pane_id: "p1" });
  const out = await r.svc.stop();
  assert.equal(out.capture, null);
  assert.match(out.warning ?? "", /could not be stored \(disk full\)/);
  assert.equal(r.st.audit.find((x) => x.kind === "learn_api_stopped")!.payload["capture_ref"], null);

  const svc = new ApiLearnService({
    ports: {
      mode: () => "advisor",
      app: () => ({ name: "A", origin: "https://a.test" }),
      approve: async () => ({ approved: true }),
      openCapture: async () => ({ stop: async () => ({ origin: "https://a.test", started_at: 0, stopped_at: 1, seen: 0, dropped: {}, calls: [] }), counts: () => ({ seen: 0, kept: 0, dropped: {}, writes: 0 }) }),
      saveCapture: async () => ({ ref: "r", sha256: "s", bytes: 1, expires_at: "e" }),
      audit: () => {
        throw new Error("ledger down");
      },
    },
  });
  await svc.start({ pane_id: "x" });
  assert.equal((await svc.stop()).session.state, "stopped");
});

test("R75-3: a stop hands the calls and the Watch-me steps (even after that recording ended) to the synthesis and says its answer; a node Stop saves nothing", async () => {
  const { svc, st } = rig({ steps: [{ index: 0, kind: "type", at: 1050, text: "ua123", words: 'Type "ua123"' }] });
  const got: Array<{ reason: string; calls: number; steps: ApiStepRef[]; ref: string | undefined }> = [];
  svc.setSynthesizer(async (e) => {
    got.push({ reason: e.reason, calls: e.calls.length, steps: e.steps, ref: e.capture?.ref });
    return { message: "I found 1 thing I can look up. Check the card in the chat.", review_id: "rv9" };
  });
  await svc.start({ pane_id: "p1" });
  st.onCall(call(1, 1100, "/api/orders"));
  st.steps = []; // the Watch-me recording is over before the owner says stop learning
  const out = await svc.stop();
  assert.equal(got.length, 1);
  assert.equal(got[0]!.calls, 1);
  assert.equal(got[0]!.steps[0]!.text, "ua123", "the last timeline seen is kept");
  assert.match(out.message, /I found 1 thing I can look up/);
  assert.equal(out.review_id, "rv9");
  assert.equal(JSON.stringify(st.saved[0]!.doc.steps).includes("ua123"), false, "the typed text is not in the stored capture");

  const b = rig();
  let called = 0;
  b.svc.setSynthesizer(async () => void called++);
  await b.svc.start({ pane_id: "p1" });
  b.st.onCall(call(1, 1100, "/api/orders"));
  await b.svc.stopAll("node_stop");
  assert.equal(called, 0, "Stop (node or fleet): nothing is proposed");

  const c = rig();
  c.svc.setSynthesizer(async () => {
    throw new Error("boom");
  });
  await c.svc.start({ pane_id: "p1" });
  c.st.onCall(call(1, 1100, "/api/orders"));
  const o3 = await c.svc.stop();
  assert.equal(o3.session.state, "stopped", "a failing synthesis never fails the stop");

  const d = rig();
  let none = 0;
  d.svc.setSynthesizer(async () => void none++);
  await d.svc.start({ pane_id: "p1" });
  await d.svc.stop();
  assert.equal(none, 0, "no calls: nothing to look at");
});

test("D97: calls made while the capture is held (a skill's test run) are not kept; the capture goes on after", async () => {
  const { svc, st } = rig({ steps: [{ index: 0, kind: "click", at: 1000 }] });
  await svc.start({ pane_id: "p1" });
  st.now = 1100;
  st.onCall(call(1, 1100, "/api/orders"));
  st.now = 1200;
  const release = svc.hold("p1");
  st.onCall(call(2, 1250, "/api/test-run-only"));
  st.now = 1300;
  release();
  release();
  st.onCall(call(3, 1400, "/api/after"));
  st.now = 1500;
  const r = await svc.stop("p1");
  assert.equal(r.session.calls, 2);
  const doc = st.saved[0]!.doc;
  assert.deepEqual(doc.calls.map((c) => c.path), ["/api/orders", "/api/after"]);
  assert.equal(svc.hold("p1").length, 0); // no capture left: nothing to hold
});

test("R142: the refusal says what to do instead: explore and use source code need no mode, or switch to Apprentice", () => {
  assert.match(NEEDS_APPRENTICE_MESSAGE, /need Apprentice mode/);
  assert.match(NEEDS_APPRENTICE_MESSAGE, /"explore <app>"/);
  assert.match(NEEDS_APPRENTICE_MESSAGE, /"use source code <folder>"/);
  assert.match(NEEDS_APPRENTICE_MESSAGE, /switch to Apprentice on the overlord/);
});

// R152 (Chief Engineer review F3): a step is recorded after its act returns, with its time at the START of the act; a call the page sends DURING
// the click arrives before the step exists. The call must still end up linked to that click, and its endpoint's later timer polls with it.
test("R152: a call made during a click is linked to that click once the step is recorded (same-origin poll and its later polls)", async () => {
  const { svc, st } = rig({ steps: [{ index: 0, kind: "click", at: 1000 }] });
  await svc.start({ pane_id: "p1" });
  // the page fetches while the second click (started at 1050) is still running: its step is not recorded yet
  st.onCall(call(1, 1100, "/api/orders"));
  st.steps = [{ index: 0, kind: "click", at: 1000 }, { index: 1, kind: "click", at: 1050 }]; // the act returned: the step lands
  st.onCall(call(2, 1300, "/api/orders")); // the timer keeps polling
  st.steps = [...st.steps, { index: 2, kind: "click", at: 1400 }]; // a later click
  st.onCall(call(3, 1500, "/api/orders"));
  const live = svc.snapshot("p1")!;
  assert.deepEqual(live.calls.map((c) => c.step?.index), [1, 1, 1], "the live view links from the whole timeline");
  const out = await svc.stop();
  assert.equal(st.saved.length, 1);
  assert.deepEqual(st.saved[0]!.doc.calls.map((c) => (c.step as { index: number } | null)?.index), [1, 1, 1], "so does the saved capture");
  assert.equal(out.linked, 3);
});

test("R152: a call with no step started before it stays unlinked; a call after typing links to the typing, not to the click before", async () => {
  const { svc, st } = rig({ steps: [] });
  await svc.start({ pane_id: "p1" });
  st.onCall(call(1, 900, "/api/early"));
  st.steps = [{ index: 0, kind: "click", at: 1000 }, { index: 1, kind: "type", at: 1200, text: "ua123", words: 'Type "ua123"' }];
  st.onCall(call(2, 1100, "/api/orders"));
  st.onCall(call(3, 1250, "/api/orders")); // right after typing: not inherited from the click
  const out = await svc.stop();
  assert.deepEqual(st.saved[0]!.doc.calls.map((c) => (c.step as { index: number } | null)?.index ?? null), [null, 0, 1]);
  assert.equal(out.linked, 2);
});
