// Wiring + drift, through the real PaneController, PaneActor and OpRunner with the fake core and fake browser:
// an agent's learned-op call on a fixture pane returns the op's extract in ONE call (no clicks), raises the Apprentice card when the
// gate says confirm, records the timeline step with tier "API", and when the fixture changes shape the op goes stale and the call
// falls back to the page's snapshot (rung 2) with the "API (failed) -> page" step.
import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";

import { MemoryOpStaleStore, OpPacer, type OpFetch, type OpLike } from "../driver/op_call.ts";
import { opCalledPayload, recordOpEvents, resetOpEventProbe, setNodeLearnedOps, type AppOpAnswer, type LearnedOpsNode } from "./app_ops.ts";
import { fakeCore, type Decision } from "./fake.ts";
import { PaneController } from "./pane.ts";
import type { OverlayItem } from "./act.ts";

const AGENT = "coder";
const APP = "https://shop.example";
const COOKIE = "SESSION=s3cr3t-cookie-value-9f8e7d";

const ordersOp: OpLike = {
  kind: "http",
  name: "list_orders",
  description: "List the open shop orders by status",
  auth: "pane-profile",
  params: { status: { type: "string", default: "open" } },
  request: { method: "GET", url: "/api/orders", query: { status: "{{status}}" } },
  response: { extract: "$.orders[*].id", format: "json" },
  checks: [{ status: 200 }, { path: "$.orders", exists: true }],
  readOnly: true,
  untrusted: true,
};
const publicOp: OpLike = {
  kind: "http",
  name: "shop_status",
  description: "Public shop status",
  auth: "none",
  params: {},
  request: { method: "GET", url: "https://status.shop.example/v1/state" },
  response: { extract: "$.state" },
  checks: [],
  readOnly: true,
  untrusted: true,
};

interface Rig {
  core: ReturnType<typeof fakeCore>;
  ctl: PaneController;
  paneId: string;
  overlay: OverlayItem[];
  page: { status: number; type: string; text: string; headers: Record<string, string>; redirected: boolean; seen: string[] };
  stale: MemoryOpStaleStore;
  ops: { v: OpLike[] };
}

async function rig(o: { decision?: Decision; gate?: "allow" | "confirm"; egressFetch?: OpFetch; wrapApi?: (api: ReturnType<typeof fakeCore>["api"]) => ReturnType<typeof fakeCore>["api"] } = {}): Promise<Rig> {
  const core = fakeCore({ decision: o.decision ?? "approve" });
  const overlay: OverlayItem[] = [];
  const stale = new MemoryOpStaleStore();
  const ops = { v: [ordersOp, publicOp] };
  const node: LearnedOpsNode = {
    ops: (app) => (app === APP ? ops.v : []),
    stale,
    pacer: new OpPacer({ sleep: async () => {} }),
    ...(o.egressFetch ? { egressFetch: o.egressFetch } : {}),
  };
  const ctl = new PaneController({ api: o.wrapApi ? o.wrapApi(core.api) : core.api, learnedOps: node, onOverlay: (_id, item) => overlay.push(item as OverlayItem) });
  if (o.gate) ctl.setModeGate(() => ({ decision: o.gate!, rule: o.gate === "confirm" ? "apprentice_run" : "operator_read", mode: o.gate === "confirm" ? "advisor" : "operator" }));
  const opened = await ctl.open({ agentId: AGENT, url: `${APP}/orders` });
  const page = { status: 200, type: "application/json", text: JSON.stringify({ orders: [{ id: "1001" }, { id: "1002" }], cookie_len: COOKIE.length }), headers: {} as Record<string, string>, redirected: false, seen: [] as string[] };
  core.browser.setPageFetch((q) => {
    page.seen.push(q.url);
    return { status: page.status, type: page.type, text: page.text, headers: page.headers, redirected: page.redirected };
  });
  return { core, ctl, paneId: opened.pane.pane_id, overlay, page, stale, ops };
}

const call = (r: Rig, op = "list_orders", args: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) =>
  r.ctl.appOp({ action: "call", agentId: AGENT, app: APP, op, args, ...extra }) as Promise<AppOpAnswer>;

afterEach(() => {
  setNodeLearnedOps(null);
  resetOpEventProbe();
});

describe("app_op on a pane (R75-4 wiring)", () => {
  test("an agent's op call on a fixture pane returns the extract in one call: one Runtime.evaluate, no input, the page's own login", async () => {
    const r = await rig();
    const before = r.core.sink.log.length;
    const out = await call(r);
    assert.equal(out.ok, true);
    assert.deepEqual(out.ok && out.tagged, { trust: "untrusted", source: "app-op", op: "list_orders", kind: "http", data: ["1001", "1002"] });
    const cdp = r.core.sink.log.slice(before).filter((l) => l.startsWith("cdp:"));
    assert.deepEqual(cdp, ["cdp:Runtime.evaluate"], "one CDP call, no clicks or typing");
    assert.deepEqual(r.page.seen, [`${APP}/api/orders?status=open`]);
    assert.equal(out.ok && out.step.tier, "API");
    assert.equal(out.ok && out.step.via, "pane");
  });

  test("the timeline step: pane_action tier API (ledger) and the same item on the overlay with the same event id; no cookie, no argument value, no body", async () => {
    const r = await rig();
    const out = await call(r, "list_orders", { status: "private-status-words" });
    assert.equal(out.ok, true);
    const ev = r.core.sink.events.find((e) => e.kind === "pane_action" && e.payload.tier === "API");
    assert.ok(ev, "a pane_action with tier API");
    assert.equal(ev.payload.kind, "page_tool");
    assert.equal(ev.payload.result, "ok");
    assert.equal(ev.payload.label, "op:list_orders");
    assert.equal(ev.payload.irreversible, false);
    const item = r.overlay.find((i) => i.item === "action" && i.tier === "API");
    assert.ok(item, "an overlay action item with tier API");
    assert.equal(item.event_id, ev.event_id);
    assert.equal(out.ok && out.step.event_id, ev.event_id);
    const j = JSON.stringify([r.core.sink.events, r.overlay, r.core.calls]);
    assert.ok(!j.includes("s3cr3t"), "no login value anywhere in aux");
    assert.ok(!j.includes("private-status-words"), "no argument value in the ledger");
    assert.ok(!j.includes("1002"), "no response body in the ledger");
  });

  test("op_called is recorded when the core knows the kind, with counts and hashes only", async () => {
    const r = await rig();
    await call(r, "list_orders", { status: "x" });
    const e = r.core.sink.events.find((x) => x.kind === "op_called");
    assert.ok(e);
    assert.equal(e.payload.tier, "API");
    assert.equal(e.payload.op, "list_orders");
    assert.equal(e.payload.result, "ok");
    assert.match(String(e.payload.args_sha256), /^[0-9a-f]{64}$/);
    assert.match(String(e.payload.result_sha256), /^[0-9a-f]{64}$/);
    assert.equal(e.payload.app, APP);
  });

  test("a core that does not know the op_called kind: the call and its timeline step are unaffected, and the node stops asking", async () => {
    let tried = 0;
    const r = await rig({
      wrapApi: (api) => ({
        ...api,
        async call<T>(method: string, params?: unknown, opts?: { signal?: AbortSignal }) {
          const evs = (params as { events?: Array<{ kind: string }> } | undefined)?.events;
          if (method === "ledger.append" && evs?.some((e) => e.kind === "op_called" || e.kind === "op_stale")) {
            tried++;
            throw Object.assign(new Error("ledger.append: unknown event kind"), { code: "E_BAD_REQUEST" });
          }
          return api.call<T>(method, params, opts);
        },
      }),
    });
    assert.equal((await call(r)).ok, true);
    assert.equal((await call(r)).ok, true);
    assert.equal(tried, 1, "asked once, then never again");
    assert.equal(r.core.sink.events.filter((e) => e.kind === "pane_action" && e.payload.tier === "API").length, 2);
  });

  test("the gate says confirm (Apprentice): one approval card for the op, the call runs only after Approve", async () => {
    const r = await rig({ gate: "confirm", decision: "approve" });
    const out = await call(r, "list_orders", { status: "zz-card-value" });
    assert.equal(out.ok, true);
    const esc = r.core.calls.filter((c) => c.method === "escalate");
    assert.equal(esc.length, 1);
    const args = esc[0]!.params.args as Record<string, unknown>;
    assert.equal(args.confirm, true);
    assert.equal(args.label, "op:list_orders");
    assert.equal(args.origin, APP);
    assert.match(String(esc[0]!.params.justification), /list_orders/);
    assert.ok(!JSON.stringify(esc[0]).includes("zz-card-value"), "arg values stay off the card");
    assert.deepEqual(args.class, "none");
    const first = r.core.sink.events.filter((e) => e.kind === "pane_action" && e.payload.tier === "API");
    assert.deepEqual(first.map((e) => e.payload.result), ["waiting", "ok"], "waiting, then the update with the result");
    assert.ok(r.core.calls.some((c) => c.method === "escalation.consume"));
  });

  test("the owner denies: approval_denied, nothing was sent to the page, no stale mark", async () => {
    const r = await rig({ gate: "confirm", decision: "deny" });
    const out = await call(r);
    assert.equal(out.ok === false && out.code, "approval_denied");
    assert.equal(r.page.seen.length, 0, "the page's fetch was never run");
    assert.equal(r.stale.get(APP, "list_orders"), undefined);
    const upd = r.core.sink.events.filter((e) => e.kind === "pane_action" && e.payload.tier === "API").map((e) => e.payload.result);
    assert.deepEqual(upd, ["waiting", "denied"]);
  });

  test("operator or supervisor (the gate allows a read): no card", async () => {
    const r = await rig({ gate: "allow" });
    assert.equal((await call(r)).ok, true);
    assert.equal(r.core.calls.filter((c) => c.method === "escalate").length, 0);
  });

  test("list shows the app's ops; match picks the op a plain-words read fits", async () => {
    const r = await rig();
    const l = (await r.ctl.appOp({ action: "list", agentId: AGENT, app: `${APP}/orders` })) as Array<{ name: string }>;
    assert.deepEqual(l.map((o) => o.name), ["list_orders", "shop_status"]);
    const m = await r.ctl.appOp({ action: "match", agentId: AGENT, app: APP, text: "list the open shop orders" });
    assert.deepEqual(m, { name: "list_orders" });
    assert.equal(await r.ctl.appOp({ action: "match", agentId: AGENT, app: APP, text: "paint it blue" }), null);
  });

  test("another agent cannot call an op through this pane; a human holding the lease stops the call", async () => {
    const r = await rig();
    await assert.rejects(() => call(r, "list_orders", {}, { agentId: "other", paneId: r.paneId }), { code: "E_NOT_FOUND" });
    await r.ctl.yieldLease(r.paneId, AGENT);
    await assert.rejects(() => call(r), { code: "E_FORBIDDEN" });
    assert.equal(r.page.seen.length, 0);
  });

  test("a public op needs no pane: it goes through the node's egress fetch; with no egress it says so", async () => {
    const got: string[] = [];
    const egressFetch: OpFetch = async (url) => (got.push(url), { status: 200, headers: { get: () => "application/json" }, text: async () => '{"state":"open"}' });
    const r = await rig({ egressFetch });
    await r.ctl.close(r.paneId, "test");
    const out = await call(r, "shop_status");
    assert.equal(out.ok, true);
    assert.equal(out.ok && out.tagged.data, "open");
    assert.deepEqual(got, ["https://status.shop.example/v1/state"]);
    const bare = await rig();
    await bare.ctl.close(bare.paneId, "test");
    const none = await call(bare, "shop_status");
    assert.equal(none.ok === false && none.code, "op_no_egress");
  });

  test("a signed-in op with no open pane on the app: op_no_pane, nothing sent", async () => {
    const r = await rig();
    await r.ctl.close(r.paneId, "test");
    const out = await call(r);
    assert.equal(out.ok === false && out.code, "op_no_pane");
  });
});

describe("drift and fallback on a pane (R75-5)", () => {
  test("the fixture changes shape: the op goes stale, the answer carries the page's snapshot (rung 2), the step reads 'API (failed) -> page'", async () => {
    const r = await rig();
    r.page.text = JSON.stringify({ results: [{ order: "1001" }] }); // the site renamed the list
    const out = await call(r);
    assert.equal(out.ok, false);
    assert.equal(!out.ok && out.code, "op_check_failed");
    const msg = !out.ok ? out.message : "";
    assert.match(msg, /marked stale/);
    assert.match(msg, /Apprentice/);
    assert.match(msg, /\[page now, rung 2/);
    assert.match(msg, /Search orders/, "the snapshot of the page, with its refs, is right there");
    assert.match(msg, /\be\d+\b/);
    assert.equal(r.stale.get(APP, "list_orders")?.code, "op_check_failed");
    const ev = r.core.sink.events.filter((e) => e.kind === "pane_action" && e.payload.tier === "API");
    assert.equal(ev.at(-1)!.payload.result, "failed");
    assert.equal(ev.at(-1)!.payload.summary, "API list_orders (failed) -> page");
    const item = r.overlay.find((i) => i.item === "action" && i.tier === "API");
    assert.equal(item!.summary, "API list_orders (failed) -> page");
    assert.ok(r.core.sink.events.some((e) => e.kind === "op_stale" && e.payload.op === "list_orders"));
    assert.ok(r.core.sink.events.some((e) => e.kind === "pane_observed" && e.payload.kind === "snapshot"));
  });

  test("the agent carries on from the snapshot path: the refs in the fallback answer work with pane.act", async () => {
    const r = await rig();
    r.page.text = "{}";
    const out = await call(r);
    const ref = /\[(e\d+)\][^\n]*Search orders|(e\d+)[^\n]*searchbox/i.exec(!out.ok ? out.message : "");
    assert.ok(ref, "the snapshot names the search box");
    const act = await r.ctl.act(r.paneId, AGENT, { kind: "click", ref: (ref![1] ?? ref![2])! } as never);
    assert.equal(act.ok, true);
  });

  test("a stale op is not called again: no card, no request; the list marks it; a re-learned op (new request) works", async () => {
    const r = await rig({ gate: "confirm", decision: "approve" });
    r.page.text = "{}";
    await call(r);
    const cards = r.core.calls.filter((c) => c.method === "escalate").length;
    const fetches = r.page.seen.length;
    const again = await call(r);
    assert.equal(again.ok === false && again.code, "op_stale");
    assert.equal(r.core.calls.filter((c) => c.method === "escalate").length, cards, "no card for a call that cannot run");
    assert.equal(r.page.seen.length, fetches, "no second request");
    const l = (await r.ctl.appOp({ action: "list", agentId: AGENT, app: APP })) as Array<{ name: string; description: string }>;
    assert.match(l.find((o) => o.name === "list_orders")!.description, /\[stale/);
    r.ops.v = [{ ...ordersOp, request: { ...ordersOp.request!, url: "/api/v2/orders" } }, publicOp];
    r.page.text = JSON.stringify({ orders: [{ id: "7" }] });
    const fixed = await call(r);
    assert.equal(fixed.ok, true);
    assert.deepEqual(fixed.ok && fixed.tagged.data, ["7"]);
  });

  test("login expired: falls back to the page, the op is NOT stale, and it works again once the vault login has refreshed the pane", async () => {
    const r = await rig();
    r.page.status = 401;
    r.page.text = "{}";
    const a = await call(r);
    assert.equal(a.ok === false && a.code, "login_expired");
    assert.match(!a.ok ? a.message : "", /\[page now, rung 2/);
    assert.equal(r.stale.get(APP, "list_orders"), undefined);
    assert.ok(!r.core.sink.events.some((e) => e.kind === "op_stale"));
    r.page.status = 200;
    r.page.text = JSON.stringify({ orders: [{ id: "9" }] });
    const b = await call(r);
    assert.equal(b.ok, true);
    assert.deepEqual(b.ok && b.tagged.data, ["9"]);
  });

  test("a challenge page is not solved: the host cools down, no second request, the page (snapshot) is the way; never stale", async () => {
    const r = await rig();
    r.page.status = 403;
    r.page.type = "text/html";
    r.page.text = "<html><title>Just a moment...</title><div id='cf-chl-widget'></div></html>";
    const a = await call(r);
    assert.equal(a.ok === false && a.code, "op_challenged");
    assert.match(!a.ok ? a.message : "", /does not solve/);
    assert.equal(r.page.seen.length, 1);
    const b = await call(r);
    assert.equal(b.ok === false && b.code, "op_challenged");
    assert.equal(r.page.seen.length, 1, "cooling down: nothing sent");
    assert.equal(r.stale.get(APP, "list_orders"), undefined);
  });

  test("429 cools the host down (Retry-After) and falls back; no stale mark", async () => {
    const r = await rig();
    r.page.status = 429;
    r.page.text = "{}";
    r.page.headers = { "retry-after": "120" };
    const a = await call(r);
    assert.equal(a.ok === false && a.code, "rate_limited");
    const b = await call(r);
    assert.equal(b.ok === false && b.code, "rate_limited");
    assert.match(!b.ok ? b.message : "", /no request sent/);
    assert.equal(r.page.seen.length, 1);
    assert.equal(r.stale.get(APP, "list_orders"), undefined);
  });

  test("a failed op raises no second card for the fallback snapshot: the snapshot is the agent's own pane's, not an act", async () => {
    const r = await rig({ gate: "confirm", decision: "approve" });
    r.page.text = "{}";
    await call(r);
    assert.equal(r.core.calls.filter((c) => c.method === "escalate").length, 1);
  });
});

describe("desktop op_called payload (cu11)", () => {
  const targetHash = "a".repeat(64);
  const beforeHash = "b".repeat(64);
  const afterHash = "c".repeat(64);
  const baseDesktopStep = {
    kind: "desktop",
    tier: "UIA",
    app: "desktop:notepad",
    action: "type",
    verb: "type",
    app_id: "exe:c:\\windows\\notepad.exe",
    route: "window_message",
    level: 3,
    point: { x: 40, y: 20 },
    target_type: "Document",
    target_name_sha256: targetHash,
    sensitive_class: "none",
    approval_ticket_id: "tkt-7",
    before_shot_sha256: beforeHash,
    after_shot_sha256: afterHash,
    chars: 11,
    result: "ok",
    ms: 42,
    summary: "UIA type (window_message)",
    agent_id: "a1",
    at: "2026-12-20T12:00:00.000Z",
    text: "NEVER-STORE-THIS",
    value: "ALSO-NEVER-STORE",
  };

  test("opCalledPayload preserves tier UIA and all desktop audit fields, omits op/args_sha256, and drops raw text", () => {
    const p = opCalledPayload(baseDesktopStep as never, { app: "desktop:notepad" });
    assert.equal(p.tier, "UIA");
    assert.equal(p.app_id, "exe:c:\\windows\\notepad.exe");
    assert.equal(p.verb, "type");
    assert.equal(p.route, "window_message");
    assert.equal(p.level, 3);
    assert.deepEqual(p.point, { x: 40, y: 20 });
    assert.equal(p.target_type, "Document");
    assert.equal(p.target_name_sha256, targetHash);
    assert.equal(p.sensitive_class, "none");
    assert.equal(p.approval_ticket_id, "tkt-7");
    assert.equal(p.before_shot_sha256, beforeHash);
    assert.equal(p.after_shot_sha256, afterHash);
    assert.equal(p.chars, 11);
    assert.equal("op" in p, false, "desktop step without op must not emit op: undefined");
    assert.equal("args_sha256" in p, false, "desktop step without args_sha256 must not emit args_sha256: undefined");
    const j = JSON.stringify(p);
    assert.equal(j.includes("NEVER-STORE-THIS"), false);
    assert.equal(j.includes("ALSO-NEVER-STORE"), false);
  });

  test("recordOpEvents emits op_called with desktop audit fields without raw text, and ref step carries ref", async () => {
    const core = fakeCore({ decision: "approve" });
    await recordOpEvents(core.api, { agentId: "a1", stamp: { mission_id: "m1" } }, baseDesktopStep as never, { app: "desktop:notepad" });
    const ev = core.sink.events.find((e) => e.kind === "op_called");
    assert.ok(ev, "expected op_called event");
    assert.equal(ev.payload.tier, "UIA");
    assert.equal(ev.payload.app_id, "exe:c:\\windows\\notepad.exe");
    assert.equal(ev.payload.verb, "type");
    assert.equal(ev.payload.route, "window_message");
    assert.equal(ev.payload.level, 3);
    assert.deepEqual(ev.payload.point, { x: 40, y: 20 });
    assert.equal(ev.payload.target_type, "Document");
    assert.equal(ev.payload.target_name_sha256, targetHash);
    assert.equal(ev.payload.sensitive_class, "none");
    assert.equal(ev.payload.approval_ticket_id, "tkt-7");
    assert.equal(ev.payload.before_shot_sha256, beforeHash);
    assert.equal(ev.payload.after_shot_sha256, afterHash);
    assert.equal(ev.payload.chars, 11);
    assert.equal(JSON.stringify(ev).includes("NEVER-STORE-THIS"), false);
    assert.equal(JSON.stringify(ev).includes("ALSO-NEVER-STORE"), false);

    const refStep = { ...baseDesktopStep, point: undefined, ref: "e3" };
    await recordOpEvents(core.api, { agentId: "a1", stamp: { mission_id: "m1" } }, refStep as never, { app: "desktop:notepad" });
    const refEv = core.sink.events.filter((e) => e.kind === "op_called").at(-1);
    assert.ok(refEv);
    assert.equal(refEv.payload.ref, "e3");
  });
});
