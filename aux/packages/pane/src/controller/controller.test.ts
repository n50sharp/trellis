// A10 controller tests (card T093): fake core, driver over recorded fixtures. Event order ledger-before-CDP,
// approvals approve/deny/expire, consume once, lease transitions, refs invalid after take over, BLOCKED password.
import assert from "node:assert/strict";
import { describe, mock, test } from "node:test";
import { PaneController } from "./pane.ts";
import { Lease } from "./lease.ts";
import { type Decision, fakeCore } from "./fake.ts";

const AGENT = "agent-a";

async function opened(decision: Decision = "approve", extra: { approvalWaitMs?: number; idleMs?: number } = {}) {
  const core = fakeCore({ decision });
  const overlay: Array<Record<string, unknown>> = [];
  const ctl = new PaneController({ api: core.api, onOverlay: (_id, item) => overlay.push(item as Record<string, unknown>), ...extra });
  const res = await ctl.open({ agentId: AGENT, sessionId: "s-1", url: "https://shop.example/orders" });
  const id = res.pane.pane_id;
  const refOf = async (name: string) => {
    const snap = await ctl.get(id)!.actor.driver.snapshot();
    const r = snap.refs.find((x) => x.name === name || (name === "Account Password" && x.sensitive));
    assert.ok(r, `ref for ${name}`);
    return r.ref;
  };
  return { core, ctl, id, refOf, overlay, res };
}

const human = (pane_id: string, op: string, extra: Record<string, unknown> = {}) =>
  ({ pane_id, op, login: "owner@x", role: "owner", ...extra }) as never;

describe("A10 pane controller", () => {
  test("open with a stamp: every pane_action of the pane carries it (mission canvas, spec 009 decision 9)", async () => {
    const core = fakeCore({ decision: "approve" });
    const ctl = new PaneController({ api: core.api });
    const res = await ctl.open({ agentId: AGENT, sessionId: "s-1", url: "https://shop.example/orders", stamp: { mission_id: "m-1", task_id: "t-1" } });
    const id = res.pane.pane_id;
    const snap = await ctl.get(id)!.actor.driver.snapshot();
    const ref = snap.refs.find((x) => x.name === "View order")!.ref;
    const out = await ctl.act(id, AGENT, { kind: "click", ref }, { intent: "Open order 1042" });
    assert.equal(out.ok, true, JSON.stringify(out));
    const acts = core.sink.events.filter((e) => e.kind === "pane_action");
    assert.ok(acts.length > 0);
    for (const a of acts) assert.deepEqual([a.payload.mission_id, a.payload.task_id], ["m-1", "t-1"], JSON.stringify(a.payload));
    const openedEv = core.sink.events.find((e) => e.kind === "pane_opened")!;
    assert.deepEqual([openedEv.payload.mission_id, openedEv.payload.task_id], ["m-1", "t-1"], "pane_opened is stamped too (spec 012)");
    await ctl.closeAll("stop");
  });

  test("list carries the open stamp: title, source, opened_by, opened_at and in_canvas (owner Open app labels)", async () => {
    const core = fakeCore({ decision: "approve" });
    const ctl = new PaneController({ api: core.api });
    const owner = await ctl.open({ agentId: AGENT, url: "https://shop.example/orders", stamp: { source: "owner_open_app", title: "Shop orders", url: "https://shop.example/orders", opened_by: "human:ana" } });
    const task = await ctl.open({ agentId: AGENT, url: "https://shop.example/orders", stamp: { mission_id: "m-1", task_id: "t-1" } });
    ctl.setCanvas({ main: owner.pane.pane_id });
    const list = ctl.list(AGENT);
    const o = list.find((p) => p.pane_id === owner.pane.pane_id)!;
    assert.deepEqual([o.title, o.source, o.opened_by, o.in_canvas], ["Shop orders", "owner_open_app", "human:ana", "main"]);
    assert.match(o.opened_at, /^\d{4}-\d\d-\d\dT/);
    assert.equal(o.url, "https://shop.example/orders");
    const t = list.find((p) => p.pane_id === task.pane.pane_id)!;
    assert.deepEqual([t.source, t.opened_by, t.in_canvas], ["mission_task", "", "none"]);
    assert.ok(t.title.length > 0, "a pane without a stamp title still has a title (its host)");
    ctl.setCanvas({ second: task.pane.pane_id });
    const again = ctl.list(AGENT);
    assert.deepEqual([again.find((p) => p.pane_id === owner.pane.pane_id)!.in_canvas, again.find((p) => p.pane_id === task.pane.pane_id)!.in_canvas], ["none", "second"]);
    await ctl.closeAll("stop");
  });

  test("open stamp in_canvas puts the pane in that canvas with no pane.canvas call; a later open displaces it", async () => {
    const core = fakeCore({ decision: "approve" });
    const ctl = new PaneController({ api: core.api });
    const a = await ctl.open({ agentId: AGENT, url: "https://shop.example/a", stamp: { source: "owner_open_app", in_canvas: "main" } });
    const b = await ctl.open({ agentId: AGENT, url: "https://shop.example/b", stamp: { source: "owner_open_app", in_canvas: "second" } });
    const slot = (id: string) => ctl.list(AGENT).find((p) => p.pane_id === id)!.in_canvas;
    assert.deepEqual([slot(a.pane.pane_id), slot(b.pane.pane_id)], ["main", "second"]);
    const c = await ctl.open({ agentId: AGENT, url: "https://shop.example/c", stamp: { source: "owner_open_app", in_canvas: "main" } });
    assert.deepEqual([slot(a.pane.pane_id), slot(b.pane.pane_id), slot(c.pane.pane_id)], ["none", "second", "main"]);
    await ctl.closeAll("stop");
  });

  test("open: a failed Page.navigate (errorText) answers a clear error naming host and machine, keeps the pane, marks it failed", async () => {
    const core = fakeCore();
    core.browser.failNavigate("net::ERR_NAME_NOT_RESOLVED");
    const overlay: Array<Record<string, unknown>> = [];
    const ctl = new PaneController({ api: core.api, minion: "trellis-m-trellis-demo-mn", onOverlay: (_id, item) => overlay.push(item as Record<string, unknown>) });
    await assert.rejects(
      ctl.open({ agentId: AGENT, url: "https://ngom-virtualbox.taile6e66b.ts.net:51763/" }),
      (e: Error & { code?: string; paneId?: string }) => {
        assert.equal(e.code, "E_UNREACHABLE");
        assert.equal(e.message, "trellis-m-trellis-demo-mn could not reach ngom-virtualbox.taile6e66b.ts.net:51763 (the name does not resolve on that machine)");
        assert.match(e.paneId ?? "", /^p-/);
        return true;
      },
    );
    const [info] = ctl.list(AGENT);
    assert.ok(info, "the pane stays open so the owner can fix the network and reload");
    assert.equal(info.nav_error?.code, "E_UNREACHABLE");
    assert.match(info.nav_error?.message ?? "", /ngom-virtualbox/);
    assert.ok(overlay.some((i) => i.item === "nav_error" && /could not reach/.test(String(i.message))));
    await ctl.closeAll("stop");
  });

  test("open: connection refused and timeouts read plainly; a good URL clears nothing and opens as before", async () => {
    for (const [text, want] of [["net::ERR_CONNECTION_REFUSED", /connection was refused/], ["net::ERR_ADDRESS_UNREACHABLE", /unreachable from that machine/], ["net::ERR_CONNECTION_TIMED_OUT", /did not answer in time/], ["net::ERR_SOMETHING_NEW", /ERR_SOMETHING_NEW/]] as const) {
      const core = fakeCore();
      core.browser.failNavigate(text);
      const ctl = new PaneController({ api: core.api });
      await assert.rejects(ctl.open({ agentId: AGENT, url: "http://trellis-overlord-ryzen:4443/" }), (e: Error) => want.test(e.message) && /trellis-overlord-ryzen:4443/.test(e.message));
      await ctl.closeAll("stop");
    }
    const ok = await opened();
    assert.equal(ok.ctl.list(AGENT)[0]!.nav_error, undefined);
    assert.ok(!ok.overlay.some((i) => i.item === "nav_error"));
    await ok.ctl.closeAll("stop");
  });

  test("a later navigation that lands on the browser error page raises nav_error; a good one clears it", async () => {
    const { core, ctl, id, overlay } = await opened();
    core.browser.emit("Page.frameNavigated", { frame: { id: "main", url: "chrome-error://chromewebdata/", unreachableUrl: "http://gone.example:9/x" } });
    await new Promise((r) => setTimeout(r, 10));
    const failed = overlay.find((i) => i.item === "nav_error");
    assert.ok(failed, JSON.stringify(overlay));
    assert.match(String(failed.message), /could not reach gone\.example:9/);
    assert.equal(ctl.list(AGENT).find((p) => p.pane_id === id)!.nav_error?.code, "E_UNREACHABLE");
    core.browser.emit("Page.frameNavigated", { frame: { id: "main", url: "https://shop.example/orders" } });
    await new Promise((r) => setTimeout(r, 10));
    assert.ok(overlay.some((i) => i.item === "nav_ok"));
    assert.equal(ctl.list(AGENT).find((p) => p.pane_id === id)!.nav_error, undefined);
    await ctl.closeAll("stop");
  });

  test("open: proc.launch kind pane, pane.cdp, proxy auth with the token, pane_opened; close writes pane_closed", async () => {
    const { core, ctl, id, res } = await opened();
    const launch = core.calls.find((c) => c.method === "proc.launch")!;
    assert.deepEqual(launch.params, { kind: "pane", owner_agent: AGENT, app_origin: "https://shop.example", viewport: { w: 1280, h: 720 } });
    assert.ok(core.sink.log.includes("api:pane.cdp"));
    assert.ok(core.sink.log.includes("cdp:Fetch.enable"));
    const po = core.sink.events.find((e) => e.kind === "pane_opened")!;
    assert.deepEqual(po.payload, { pane_id: id, agent_id: AGENT, app: "https://shop.example", source: "cdp" });
    assert.match(res.snapshot ?? "", /View order/);
    assert.equal(ctl.list(AGENT).length, 1);
    assert.equal(ctl.list("other").length, 0);

    // The proxy challenge is answered with the pane token; other challenges are cancelled.
    const before = core.sink.log.length;
    core.browser.emit("Fetch.authRequired", { requestId: "r1", authChallenge: { source: "Proxy" } });
    await new Promise((r) => setTimeout(r, 20));
    assert.ok(core.sink.log.slice(before).includes("cdp:Fetch.continueWithAuth"));

    await ctl.close(id, "stop");
    const closed = core.sink.events.find((e) => e.kind === "pane_closed")!;
    assert.equal(closed.payload.reason, "stop");
    assert.ok(core.calls.some((c) => c.method === "proc.signal" && c.params.signal === "kill"));
    assert.equal(ctl.list().length, 0);
  });

  test("SAFE click: pane_action is ledgered before the first CDP input; update carries after_hash", async () => {
    const { core, ctl, id, refOf, overlay } = await opened();
    const ref = await refOf("View order");
    const start = core.sink.log.length;
    const out = await ctl.act(id, AGENT, { kind: "click", ref }, { intent: "Open order 1042" });
    assert.equal(out.ok, true, JSON.stringify(out));
    const log = core.sink.log.slice(start);
    const firstAction = log.indexOf("ledger:pane_action");
    const firstInput = log.findIndex((l) => l.startsWith("cdp:Input."));
    assert.ok(firstAction >= 0 && firstInput > firstAction, log.join(" "));
    assert.ok(log.indexOf("cdp:Page.captureScreenshot") < firstAction, "before frame first");
    const acts = core.sink.events.filter((e) => e.kind === "pane_action");
    assert.equal(acts.length, 2);
    const [a, u] = acts;
    assert.equal(a!.payload.result, "ok");
    assert.equal(a!.payload.tier, "ax");
    assert.equal(a!.payload.actor, "agent");
    assert.equal(a!.payload.step, 1);
    assert.equal(a!.payload.summary, "Open order 1042");
    assert.match(String(a!.payload.before_hash), /^sha256:[0-9a-f]{64}$/);
    assert.equal(u!.payload.update_of, a!.event_id);
    assert.match(String(u!.payload.after_hash), /^sha256:/);
    assert.notEqual(u!.payload.after_hash, a!.payload.before_hash);
    assert.equal(out.event_id, a!.event_id);
    assert.equal(overlay.find((o) => o.item === "action")!.event_id, a!.event_id);
    assert.ok(out.snapshot, "fresh snapshot after a mutating action");
  });

  test("BLOCKED: agent typing into a password field is refused before any CDP input or ledger event", async () => {
    const { core, ctl, id, refOf } = await opened();
    const ref = await refOf("Account Password");
    const start = core.sink.log.length;
    const out = await ctl.act(id, AGENT, { kind: "type", ref, text: "hunter2" });
    assert.equal(out.ok, false);
    assert.equal(out.error?.code, "action_blocked");
    const log = core.sink.log.slice(start);
    assert.ok(!log.some((l) => l.startsWith("cdp:Input.")), log.join(" "));
    assert.ok(!log.includes("ledger:pane_action"));
  });

  test("APPROVAL approved: waiting event with approval_request_id, consume once, then the click runs once", async () => {
    const { core, ctl, id, refOf } = await opened("approve");
    const ref = await refOf("Delete order");
    const start = core.sink.log.length;
    const out = await ctl.act(id, AGENT, { kind: "click", ref });
    assert.equal(out.ok, true, JSON.stringify(out));
    assert.equal(out.approval_state, "approved");
    const log = core.sink.log.slice(start);
    const iWait = log.indexOf("ledger:pane_action");
    const iConsume = log.indexOf("api:escalation.consume");
    const iPress = log.indexOf("cdp:Input.dispatchMouseEvent:mousePressed");
    assert.ok(log.indexOf("api:escalate") < iWait && iWait < iConsume && iConsume < iPress, log.join(" "));
    assert.equal(log.filter((l) => l === "cdp:Input.dispatchMouseEvent:mousePressed").length, 1);
    assert.equal(log.filter((l) => l === "api:escalation.consume").length, 1);
    const esc = core.calls.find((c) => c.method === "escalate")!;
    assert.equal(esc.params.op, "app.act");
    const args = esc.params.args as Record<string, unknown>;
    assert.equal(args.class, "delete");
    assert.equal(args.pane_id, id);
    assert.equal(args.origin, "https://shop.example");
    const consume = core.calls.find((c) => c.method === "escalation.consume")!;
    assert.equal(consume.params.digest, args.digest);
    const [w, u] = core.sink.events.filter((e) => e.kind === "pane_action");
    assert.equal(w!.payload.result, "waiting");
    assert.equal(w!.payload.irreversible, true);
    assert.equal(w!.payload.approval_request_id, "req-1");
    assert.equal(u!.payload.update_of, w!.event_id);
    assert.equal(u!.payload.approval_state, "approved");
    assert.equal(u!.payload.result, "ok");
    // A second consume of the same approval is refused by the core.
    await assert.rejects(core.api.call("escalation.consume", { escalation_id: "esc-1", digest: args.digest }), { code: "E_CONFLICT" });
  });

  test("APPROVAL denied and expired: no click reaches the page; result denied with the approval state", async () => {
    for (const [decision, state, code] of [["deny", "denied", "approval_denied"], ["expire", "expired", "approval_expired"]] as const) {
      const { core, ctl, id, refOf } = await opened(decision);
      const ref = await refOf("Delete order");
      const start = core.sink.log.length;
      const out = await ctl.act(id, AGENT, { kind: "click", ref });
      assert.equal(out.ok, false);
      assert.equal(out.error?.code, code);
      assert.equal(out.result, "denied");
      assert.equal(out.approval_state, state);
      const log = core.sink.log.slice(start);
      assert.ok(!log.some((l) => l.startsWith("cdp:Input.")), log.join(" "));
      assert.ok(!log.includes("api:escalation.consume"));
      const u = core.sink.events.filter((e) => e.kind === "pane_action")[1]!;
      assert.equal(u.payload.result, "denied");
      assert.equal(u.payload.approval_state, state);
    }
  });

  test("APPROVAL with no decision in the wait window: approval_timeout, recorded as expired, never approved", async () => {
    const { core, ctl, id, refOf } = await opened("never", { approvalWaitMs: 150 });
    const ref = await refOf("Delete order");
    const out = await ctl.act(id, AGENT, { kind: "click", ref });
    assert.equal(out.error?.code, "approval_timeout");
    assert.equal(out.approval_state, "expired");
    assert.ok(!core.sink.log.includes("cdp:Input.dispatchMouseEvent:mousePressed"));
  });

  test("take over: agent act refused naming the holder, old refs stale after hand back, note on next snapshot", async () => {
    const { core, ctl, id, refOf, overlay } = await opened();
    const ref = await refOf("View order");
    const r = await ctl.applyLease(human(id, "take_over"));
    assert.equal(r.ok, true);
    const lc = core.sink.events.find((e) => e.kind === "lease_change")!;
    assert.deepEqual([lc.payload.from, lc.payload.to, lc.payload.by], ["agent", "human", "human:owner@x"]);
    assert.ok(overlay.some((o) => o.item === "lease" && o.state === "human"));
    await assert.rejects(ctl.act(id, AGENT, { kind: "click", ref }), (e: { code?: string; message?: string }) => e.code === "E_FORBIDDEN" && /held by the owner, owner@x, who pressed Take over/.test(e.message ?? ""));
    await assert.rejects(ctl.snapshot(id, AGENT), { code: "E_FORBIDDEN" });
    const back = await ctl.applyLease(human(id, "hand_back", { note: "order 1042 is fixed", lease_id: r.ok ? r.lease_id : "" }));
    assert.equal(back.ok, true);
    // R25: the old ref is re-found by role and name instead of failing, and says so.
    const healed = await ctl.act(id, AGENT, { kind: "click", ref });
    assert.equal(healed.ok, true, JSON.stringify(healed.error));
    assert.match(healed.summary, /was stale/);
    const s1 = await ctl.snapshot(id, AGENT);
    assert.equal(s1.note, "order 1042 is fixed");
    const s2 = await ctl.snapshot(id, AGENT);
    assert.equal(s2.note, undefined);
  });

  test("a lease change ends a running batch with controller_paused", async () => {
    const { ctl, id, refOf } = await opened();
    const ref = await refOf("View order");
    const run = ctl.act(id, AGENT, { kind: "batch", actions: [{ kind: "wait", ms: 2_000, timeoutMs: 5_000 }, { kind: "click", ref }] });
    await new Promise((r) => setTimeout(r, 60));
    await ctl.applyLease(human(id, "take_over"));
    const out = await run;
    assert.equal(out.ok, false);
    assert.equal(out.error?.code, "controller_paused");
    assert.equal(out.steps?.length, 1);
  });

  test("e2e008 S03: a ref taken before the page navigated fails with stale_ref; the ref from the new snapshot works", async () => {
    const { core, ctl, id, refOf } = await opened();
    const search = await refOf("Search orders");
    const typed = await ctl.act(id, AGENT, { kind: "type", ref: search, text: "1042" });
    assert.equal(typed.ok, true, JSON.stringify(typed.error));
    const view = await refOf("View order");
    assert.equal((await ctl.act(id, AGENT, { kind: "click", ref: view })).ok, true);
    // The click followed an order link: the main frame navigates to a new document.
    core.browser.emit("Page.frameNavigated", { frame: { id: "main", url: "https://shop.example/orders/1042" } });
    await new Promise((r) => setTimeout(r, 20));
    // The new document no longer has the search box (R25: an element that is still there would heal instead).
    core.browser.removeNode(101);
    await ctl.snapshot(id, AGENT);
    const start = core.sink.log.length;
    const stale = await ctl.act(id, AGENT, { kind: "click", ref: search });
    assert.equal(stale.ok, false);
    assert.equal(stale.error?.code, "stale_ref");
    assert.ok(!core.sink.log.slice(start).some((l) => l.startsWith("cdp:Input.")), "no input dispatched");
    const fresh = await refOf("View order");
    assert.notEqual(fresh, view);
    const ok = await ctl.act(id, AGENT, { kind: "click", ref: fresh });
    assert.equal(ok.ok, true, JSON.stringify(ok.error));
    // The old view ref from before the navigation heals onto the same-named button of the new document.
    const healed = await ctl.act(id, AGENT, { kind: "click", ref: view });
    assert.equal(healed.ok, true, JSON.stringify(healed.error));
    assert.match(healed.summary, /was stale/);
  });

  test("B2 + R25: every ref spelling works, a click by text works, an unknown or ambiguous text names the elements", async () => {
    const { core, ctl, id, refOf } = await opened();
    const ref = await refOf("View order");
    for (const spelling of [ref, `@${ref}`, `[${ref}]`]) {
      const out = await ctl.act(id, AGENT, { kind: "click", ref: spelling });
      assert.equal(out.ok, true, `${spelling}: ${JSON.stringify(out.error)}`);
    }
    const byText = await ctl.act(id, AGENT, { kind: "click", text: "view order" });
    assert.equal(byText.ok, true, JSON.stringify(byText.error));
    const none = await ctl.act(id, AGENT, { kind: "click", text: "Teleport" });
    assert.equal(none.error?.code, "target_not_found");
    const start = core.sink.log.length;
    const many = await ctl.act(id, AGENT, { kind: "click", text: "order" });
    assert.equal(many.error?.code, "ambiguous_target");
    assert.match(many.error?.message ?? "", /View order/);
    assert.ok(!core.sink.log.slice(start).some((l) => l.startsWith("cdp:Input.")), "an ambiguous text clicks nothing");
  });

  test("a node gone since the snapshot fails with stale_ref and a fresh snapshot, never a click at old coordinates", async () => {
    const { core, ctl, id, refOf } = await opened();
    const ref = await refOf("View order");
    core.browser.removeNode(102);
    const start = core.sink.log.length;
    const out = await ctl.act(id, AGENT, { kind: "click", ref });
    assert.equal(out.error?.code, "stale_ref");
    assert.ok(out.snapshot && !/View order/.test(out.snapshot.text));
    assert.ok(!core.sink.log.slice(start).some((l) => l.startsWith("cdp:Input.")));
  });

  test("a node with no live box (display:none) fails with stale_ref, never the snapshot-time box", async () => {
    const { core, ctl, id, refOf } = await opened();
    const ref = await refOf("View order");
    core.browser.hideBox(102);
    const start = core.sink.log.length;
    const out = await ctl.act(id, AGENT, { kind: "click", ref });
    assert.equal(out.error?.code, "stale_ref");
    assert.ok(!core.sink.log.slice(start).some((l) => l.startsWith("cdp:Input.")));
  });

  test("agent yield goes to paused; only a human resume returns the pane to the agent", async () => {
    const { ctl, id } = await opened();
    const l = await ctl.yieldLease(id, AGENT);
    assert.equal(l.state, "paused");
    await assert.rejects(ctl.act(id, AGENT, { kind: "wait", ms: 1 }), { code: "E_FORBIDDEN" });
    const r = await ctl.applyLease(human(id, "resume_agent"));
    assert.equal(r.ok && r.state, "agent");
  });

  test("navigate with path/query token reaches CDP so tunnel decides, while metadata URLs refuse before connect", async () => {
    const { core, ctl, id } = await opened();
    const start = core.sink.log.length;
    const blockedHost = await ctl.act(id, AGENT, {
      kind: "navigate",
      // R177: not a .invalid host any more (a navigate there is refused as a placeholder address before CDP); .test reaches CDP the same way
      url: "http://blocked.test:8443/secret/path?token=leaked-query",
    });
    assert.equal(blockedHost.ok, true, JSON.stringify(blockedHost));
    assert.ok(core.sink.log.slice(start).includes("cdp:Page.navigate"), "navigate must reach CDP/tunnel");
    const navAction = core.sink.events.filter((e) => e.kind === "pane_action");
    assert.ok(navAction.length >= 1);
    for (const ev of navAction) {
      const raw = JSON.stringify(ev.payload);
      assert.equal(raw.includes("/secret/path"), false, `pane_action leaked path: ${raw}`);
      assert.equal(raw.includes("leaked-query"), false, `pane_action leaked query: ${raw}`);
    }

    for (const metaUrl of [
      "http://169.254.169.254/latest/meta-data/",
      "http://0xa9fea9fe/latest/meta-data/",
      "http://0251.0376.0251.0376/latest/meta-data/",
      "http://[::ffff:169.254.169.254]/latest/meta-data/",
      "http://metadata.google.internal/computeMetadata/v1/",
      "http://169.254.169.254/latest/?token=leaked-query",
      "file:///etc/passwd",
    ]) {
      const mStart = core.sink.log.length;
      const out = await ctl.act(id, AGENT, { kind: "navigate", url: metaUrl });
      assert.equal(out.ok, false, `${metaUrl} must fail`);
      assert.equal(out.error?.code, "url_blocked", `${metaUrl} code`);
      assert.equal(core.sink.log.slice(mStart).includes("cdp:Page.navigate"), false, `${metaUrl} must not reach CDP`);
    }

    await assert.rejects(
      ctl.open({ agentId: AGENT, sessionId: "s-1", url: "http://169.254.169.254/?token=x" }),
      { code: "url_blocked" },
    );
  });
});

describe("lease state machine (architecture A10 lease table, design 10.5)", () => {
  const mk = (idleMs?: number) => {
    const rec: Array<Record<string, unknown>> = [];
    const lease = new Lease({ paneId: "p-1", idleMs, record: async (p) => (rec.push(p), `ev-${rec.length}`) });
    return { lease, rec };
  };

  test("transitions table", async () => {
    const { lease, rec } = mk();
    const L = (op: string, extra: Record<string, unknown> = {}) => lease.apply(human("p-1", op, extra));
    assert.deepEqual(await lease.apply(human("p-2", "take_over")), { ok: false, error: "E_NOT_FOUND" });
    assert.deepEqual(await lease.apply({ ...human("p-1", "take_over"), role: "viewer" } as never), { ok: false, error: "E_FORBIDDEN" });
    const cases: Array<[string, string | null, Record<string, unknown>?]> = [
      ["resume_agent", null], // agent: not paused
      ["hand_back", null], // agent: not human
      ["take_over", "human"],
      ["take_over", "human"], // same login: idempotent
      ["resume_human", null],
      ["pause", "paused"],
      ["take_over", null], // paused: only resume
      ["hand_back", null],
      ["resume_human", "human"],
      ["hand_back", "agent"],
      ["pause", "paused"],
      ["resume_agent", "agent"],
    ];
    for (const [op, want] of cases) {
      const r = await L(op);
      if (want === null) assert.equal(r.ok, false, `${op} should fail`);
      else assert.equal(r.ok && r.state, want, `${op} -> ${want}`);
    }
    assert.deepEqual(rec.map((r) => `${r.from}>${r.to}`), ["agent>human", "human>paused", "paused>human", "human>agent", "agent>paused", "paused>agent"]);
  });

  test("another human gets E_CONFLICT naming the holder; a stale lease_id gets E_EXPIRED", async () => {
    const { lease } = mk();
    const r = await lease.apply(human("p-1", "take_over"));
    const other = await lease.apply({ ...human("p-1", "take_over"), login: "bob" } as never);
    assert.deepEqual(other, { ok: false, error: "E_CONFLICT", holder: "human:owner@x" });
    const stale = await lease.apply(human("p-1", "hand_back", { lease_id: "01OLD" }));
    assert.equal(stale.ok === false && stale.error, "E_EXPIRED");
    assert.equal(r.ok, true);
  });

  test("a silent human lease goes to paused, never to agent", async () => {
    // D85 follow-up: the flaky one ("pane: pass 312 fail 1" twice in the merge checks). It slept real 250/250/600 ms around a 400 ms
    // silence timer, so a loaded machine could overshoot the 150 ms slack and see "paused" too early. The timer is now a mock one:
    // the clock moves only when the test says so.
    mock.timers.enable({ apis: ["setTimeout"] });
    try {
      const { lease, rec } = mk(400);
      await lease.apply(human("p-1", "take_over"));
      mock.timers.tick(250);
      lease.humanInput(); // input restarts the timer
      mock.timers.tick(250);
      assert.equal(lease.state().state, "human", "500 ms after take-over but 250 ms after the last input: still human");
      mock.timers.tick(149);
      assert.equal(lease.state().state, "human", "1 ms short of the silence limit");
      mock.timers.tick(1);
      for (let i = 0; i < 20 && lease.state().state !== "paused"; i++) await new Promise<void>((r) => setImmediate(r));
      assert.equal(lease.state().state, "paused");
      assert.equal(rec[rec.length - 1]!.by, "a10:input_silent");
      lease.close();
    } finally {
      mock.timers.reset();
    }
  });

  test("every change mints a new lease_id", async () => {
    const { lease } = mk();
    const a = lease.state().leaseId;
    await lease.apply(human("p-1", "take_over"));
    const b = lease.state().leaseId;
    await lease.yieldToPaused("agent", "x");
    assert.notEqual(a, b);
    assert.notEqual(b, lease.state().leaseId);
    assert.match(String(b), /^[0-9A-HJKMNP-TV-Z]{26}$/);
  });

  test("package entry and ./controller export re-export the A10 controller", async () => {
    const root = await import("@trellis/pane");
    const sub = await import("@trellis/pane/controller");
    assert.equal(root.PaneController, PaneController);
    assert.equal(root.Lease, Lease);
    assert.equal(sub.PaneController, PaneController);
    assert.equal(typeof root.PaneActor, "function");
    assert.equal(typeof root.PaneControlError, "function");
  });
});

describe("open waits for the page load", () => {
  test("first snapshot comes after Page.loadEventFired", async () => {
    const core = fakeCore({ decision: "approve" });
    core.browser.holdLoad(true);
    const ctl = new PaneController({ api: core.api });
    let done = false;
    const p = ctl.open({ agentId: "a", url: "https://shop.example.test/orders" }).then((r) => { done = true; return r; });
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(done, false);
    assert.equal(core.sink.log.includes("cdp:Accessibility.getFullAXTree"), false);
    core.browser.releaseLoad();
    const r = await p;
    assert.match(r.snapshot ?? "", /Search orders/);
    await ctl.closeAll("stop");
  });

  test("closeForTask closes task panes but not owner panes", async () => {
    const core = fakeCore({ decision: "approve" });
    const ctl = new PaneController({ api: core.api });
    const a = await ctl.open({ agentId: "a", url: "https://shop.example.test/", stamp: { task_id: "t1" } });
    const o = await ctl.open({ agentId: "a", url: "https://shop.example.test/", stamp: { task_id: "t1", source: "owner_open_app" } });
    const other = await ctl.open({ agentId: "a", url: "https://shop.example.test/", stamp: { task_id: "t2" } });
    assert.deepEqual(await ctl.closeForTask("t1", "task_end"), [a.pane.pane_id]);
    assert.deepEqual(ctl.list().map((x) => x.pane_id).sort(), [o.pane.pane_id, other.pane.pane_id].sort());
    await ctl.closeAll("stop");
  });

  test("closeForTask also closes a pane the agent opened itself in the task's turn (no stamp, same session); other sessions and owner panes stay", async () => {
    const core = fakeCore({ decision: "approve" });
    const ctl = new PaneController({ api: core.api });
    const runnerPane = await ctl.open({ agentId: "a", sessionId: "s1", url: "https://shop.example.test/", stamp: { task_id: "t1", mission_id: "m1" } });
    const stray = await ctl.open({ agentId: "a", sessionId: "s1", url: "https://shop.example.test/orders" }); // the agent's own pane_open
    const otherSession = await ctl.open({ agentId: "a", sessionId: "s2", url: "https://shop.example.test/other" });
    const otherAgent = await ctl.open({ agentId: "b", sessionId: "s1", url: "https://shop.example.test/b" });
    const owner = await ctl.open({ agentId: "a", sessionId: "s1", url: "https://shop.example.test/o", stamp: { source: "owner_open_app" } });
    const closed = await ctl.closeForTask("t1", "task_end");
    assert.deepEqual(closed.sort(), [runnerPane.pane.pane_id, stray.pane.pane_id].sort());
    assert.deepEqual(ctl.list().map((x) => x.pane_id).sort(), [otherSession.pane.pane_id, otherAgent.pane.pane_id, owner.pane.pane_id].sort());
    await ctl.closeAll("stop");
  });

  test("a pane the agent opens in a task's session inherits the task stamp (the trust-mode gate finds the mission); owner panes and other sessions do not", async () => {
    const core = fakeCore({ decision: "approve" });
    const ctl = new PaneController({ api: core.api });
    await ctl.open({ agentId: "a", sessionId: "s1", url: "https://shop.example.test/", stamp: { task_id: "t1", mission_id: "m1" } });
    const own = await ctl.open({ agentId: "a", sessionId: "s1", url: "https://shop.example.test/orders" });
    const owner = await ctl.open({ agentId: "a", sessionId: "s1", url: "https://shop.example.test/o", stamp: { source: "owner_open_app" } });
    const other = await ctl.open({ agentId: "a", sessionId: "s2", url: "https://shop.example.test/x" });
    assert.deepEqual(ctl.get(own.pane.pane_id)!.ev.stamp, { task_id: "t1", mission_id: "m1" });
    assert.equal(ctl.get(owner.pane.pane_id)!.ev.stamp?.task_id, undefined);
    assert.equal(ctl.get(other.pane.pane_id)!.ev.stamp, undefined);
    await ctl.closeAll("stop");
  });
});
