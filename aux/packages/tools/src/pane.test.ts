// pane_* agent tools over a fake A10 host.
import assert from "node:assert/strict";
import { test } from "node:test";
import { Registry } from "./registry.ts";
import { PageViews } from "./page_view.ts";
import { paneTools, type PaneToolHost, type PaneView } from "./pane.ts";
import { makeCtx, rmrf, tempDir, text } from "./testutil.ts";

function fakeHost() {
  const calls: Array<{ m: string; args: unknown[] }> = [];
  let state: "agent" | "human" | "paused" = "agent";
  let note: string | undefined;
  const host: PaneToolHost = {
    async open(p) {
      calls.push({ m: "open", args: [p] });
      return { pane: { pane_id: "p-1", app: "https://shop.example", url: p.url, lease: { state, holder: "agent" } }, snapshot: "[e1] button \"View order\"" };
    },
    async snapshot(id, agent) {
      calls.push({ m: "snapshot", args: [id, agent] });
      const n = note;
      note = undefined;
      return { text: "[e2] button \"Save\"", url: "https://shop.example/o/1", ...(n ? { note: n } : {}) };
    },
    async act(id, agent, request, opts) {
      calls.push({ m: "act", args: [id, agent, request, opts] });
      if (state !== "agent") throw Object.assign(new Error("pane p-1 is held by human:owner@x (lease human)"), { code: "E_FORBIDDEN" });
      if (request.kind === "batch") return { ok: true, step: 2, kind: "batch", summary: "Batch completed: 2/2 steps", steps: [{ ok: true, step: 1, kind: "click", summary: "Clicked" }, { ok: true, step: 2, kind: "wait", summary: "Waited" }] };
      return { ok: false, step: 1, kind: String(request.kind), summary: "Clicked Delete", result: "denied", approval_state: "denied", error: { code: "approval_denied", message: "approval denied" } };
    },
    async yieldLease(id) {
      calls.push({ m: "yield", args: [id] });
      state = "paused";
      return { state, holder: "none" };
    },
    async canvasShow(id, agent, canvas) {
      calls.push({ m: "canvasShow", args: [id, agent, canvas] });
      return { pane_id: id, canvas };
    },
    list(agent) {
      return agent === "agent-test" ? [{ pane_id: "p-1", app: "https://shop.example", url: "https://shop.example/", lease: { state, holder: state === "agent" ? "agent" : "none" } }] : [];
    },
  };
  return { host, calls, setState: (s: typeof state) => (state = s), setNote: (n: string) => (note = n) };
}

function setup(withHost = true) {
  const f = fakeHost();
  const reg = new Registry();
  for (const t of paneTools(() => (withHost ? f.host : undefined))) reg.register(t);
  const ws = tempDir();
  const ctx = makeCtx(ws);
  let i = 0;
  return { f, reg, ctx, call: (n: string, a: unknown) => reg.runTool(n, a, { ...ctx, toolCallId: `tc-${++i}` }), done: () => rmrf(ws) };
}

test("pane tools are offered only with a pane controller", async () => {
  const off = setup(false);
  const av = await off.reg.availability(off.ctx);
  assert.equal(av.available.length, 0);
  assert.deepEqual(av.hidden.map((h) => h.name).sort(), ["app_op", "canvas_show", "desktop_act", "desktop_program", "desktop_snapshot", "pane_act", "pane_lease", "pane_list", "pane_open", "pane_snapshot", "run_skill"]);
  off.done();
  const on = setup();
  assert.equal((await on.reg.availability(on.ctx)).available.length, 6, "run_skill is not offered while no skill was taught, app_op not while the host has no learned ops");
  on.done();
});

test("pane_open passes the agent and returns the pane id and first snapshot", async () => {
  const s = setup();
  const r = await s.call("pane_open", { url: "https://shop.example/orders" });
  assert.match(text(r), /pane p-1 open on https:\/\/shop\.example/);
  assert.match(text(r), /View order/);
  assert.deepEqual(s.f.calls[0]!.args[0], { agentId: "agent-test", sessionId: s.ctx.sessionId, url: "https://shop.example/orders" });
  s.done();
});

test("pane_act sends the action with the intent and reports the step; errors are tool errors", async () => {
  const s = setup();
  const r = await s.call("pane_act", { pane_id: "p-1", kind: "click", ref: "e4", intent: "Delete the duplicate order" });
  assert.equal(r.details.isError, true);
  assert.match(text(r), /step 1 click: Clicked Delete \(result denied, approval denied\)/);
  assert.match(text(r), /error approval_denied/);
  const [id, agent, req, opts] = s.f.calls.find((c) => c.m === "act")!.args;
  assert.deepEqual([id, agent, req, opts && (opts as { intent?: string }).intent], ["p-1", "agent-test", { kind: "click", ref: "e4" }, "Delete the duplicate order"]);

  const b = await s.call("pane_act", { pane_id: "p-1", kind: "batch", actions: [{ kind: "click", ref: "e1" }, { kind: "wait", ms: 10 }] });
  assert.equal(b.details.isError, false);
  assert.match(text(b), /Batch completed: 2\/2 steps\nstep 1 click/);

  const long = await s.call("pane_act", { pane_id: "p-1", kind: "click", ref: "e1", intent: "x".repeat(121) });
  assert.equal(long.details.isError, true);

  s.f.setState("human");
  const held = await s.call("pane_act", { pane_id: "p-1", kind: "click", ref: "e1" });
  assert.equal(held.details.isError, true);
  assert.match(text(held), /E_FORBIDDEN/);
  assert.match(text(held), /human:owner@x/);
  s.done();
});

test("pane_act: a step kind with no target of its own and its real step in actions runs as one batch (K40)", async () => {
  const s = setup();
  const acts = () => s.f.calls.filter((c) => c.m === "act").map((c) => c.args[2]);
  // the shape the model sent 39 times on effibit01: a skill name in op, the real click inside actions, no ref
  const r = await s.call("pane_act", { pane_id: "p-1", kind: "click", label: "Focus Search places box", op: "osiris-type-and-enter", args: {}, actions: [{ kind: "click", ref: "e2061" }] });
  assert.equal(r.details.isError, false);
  assert.deepEqual(acts(), [{ kind: "batch", actions: [{ kind: "click", ref: "e2061" }] }]);
  const t = await s.call("pane_act", { pane_id: "p-1", kind: "type", actions: [{ kind: "type", ref: "e3", text: "Tokyo" }] });
  assert.equal(t.details.isError, false);
  assert.deepEqual(acts()[1], { kind: "batch", actions: [{ kind: "type", ref: "e3", text: "Tokyo" }] });
  s.done();
});

test("pane_act: a click with a ref, a read with an op and a batch with actions are not rewritten", async () => {
  const s = setup();
  const acts = () => s.f.calls.filter((c) => c.m === "act").map((c) => c.args[2]);
  await s.call("pane_act", { pane_id: "p-1", kind: "click", ref: "e4", actions: [{ kind: "click", ref: "e9" }] });
  await s.call("pane_act", { pane_id: "p-1", kind: "click", text: "Layers", actions: [{ kind: "click", ref: "e9" }] });
  await s.call("pane_act", { pane_id: "p-1", kind: "batch", actions: [{ kind: "click", ref: "e1" }] });
  assert.deepEqual(acts(), [
    { kind: "click", ref: "e4", actions: [{ kind: "click", ref: "e9" }] },
    { kind: "click", text: "Layers", actions: [{ kind: "click", ref: "e9" }] },
    { kind: "batch", actions: [{ kind: "click", ref: "e1" }] },
  ]);
  // kind read stays a read: no step goes to the pane
  await s.call("pane_act", { pane_id: "p-1", kind: "read", op: "list-orders", args: {}, actions: [{ kind: "click", ref: "e9" }] });
  assert.equal(acts().length, 3);
  s.done();
});

test("pane_act: a click with nothing to click fails with a plain message before the pane host is called", async () => {
  const s = setup();
  for (const a of [{ kind: "click" }, { kind: "click", ref: "" }, { kind: "click", op: "x", actions: [] }]) {
    const r = await s.call("pane_act", { pane_id: "p-1", ...a });
    assert.equal(r.details.isError, true);
    assert.match(text(r), /E_BAD_REQUEST/);
    assert.match(text(r), /click needs a ref \(from the last page read\) or text/);
  }
  assert.equal(s.f.calls.filter((c) => c.m === "act").length, 0);
  // a click at a point is a target of its own
  await s.call("pane_act", { pane_id: "p-1", kind: "click", x: 0, y: 40 });
  assert.equal(s.f.calls.filter((c) => c.m === "act").length, 1);
  s.done();
});

test("pane_lease yields only; pane_list shows the holder; the snapshot after hand back carries the note once", async () => {
  const s = setup();
  const bad = await s.call("pane_lease", { pane_id: "p-1", op: "take_over" });
  assert.equal(bad.details.isError, true);
  const y = await s.call("pane_lease", { pane_id: "p-1", op: "yield" });
  assert.match(text(y), /lease paused/);
  assert.match(text(await s.call("pane_list", {})), /p-1 https:\/\/shop\.example .*lease paused/);

  s.f.setState("agent");
  s.f.setNote("Fixed the address, carry on");
  const first = await s.call("pane_snapshot", { pane_id: "p-1" });
  assert.match(text(first), /^The owner handed control back with this note:\nFixed the address, carry on\n\n\[e2\]/);
  const second = await s.call("pane_snapshot", { pane_id: "p-1" });
  assert.doesNotMatch(text(second), /handed control back/);
  s.done();
});

test("pane_act: a host rejection that is a plain {code, message} object or has no message still names code and message (e2e008 S06)", async () => {
  const s = setup();
  const reject = (e: unknown) => {
    s.f.host.act = async () => {
      throw e;
    };
  };
  reject({ code: "E_FORBIDDEN", message: "pane p-1 is held by human:owner@x (lease human)" });
  assert.equal(text(await s.call("pane_act", { pane_id: "p-1", kind: "click", ref: "e1" })), "E_FORBIDDEN pane p-1 is held by human:owner@x (lease human)");
  reject({ code: -32000, message: "", data: { code: "E_FORBIDDEN", message: "pane p-1 is held by human:owner@x" } });
  assert.equal(text(await s.call("pane_act", { pane_id: "p-1", kind: "click", ref: "e2" })), "E_FORBIDDEN pane p-1 is held by human:owner@x");
  reject(Object.assign(new Error(""), { code: "E_FORBIDDEN" }));
  const bare = text(await s.call("pane_act", { pane_id: "p-1", kind: "click", ref: "e3" }));
  assert.match(bare, /^E_FORBIDDEN \S/, "never an empty message");
  s.done();
});

test("pane_list returns pane_id, title, url, source, opened_by, opened_at, and in_canvas for every pane", async () => {
  const s = setup();
  s.f.host.list = () => [
    {
      pane_id: "p-owner",
      app: "http://wiki.lan:3000",
      url: "http://wiki.lan:3000/agents",
      title: "Mission Control",
      source: "owner_open_app",
      opened_by: "alice",
      opened_at: "2026-11-27T01:00:00.000Z",
      in_canvas: "main",
      lease: { state: "agent", holder: "agent" },
    },
    {
      pane_id: "p-task",
      app: "https://shop.example",
      url: "https://shop.example/orders",
      opened_at: "2026-11-27T01:05:00.000Z",
      stamp: { opened_by: "agent-test" },
      lease: { state: "paused", holder: "none" },
    },
  ];
  const r = await s.call("pane_list", {});
  assert.equal(r.details.isError, false);
  const panes = (r.details.data as { panes: Array<Record<string, unknown>> }).panes;
  assert.equal(panes.length, 2);
  assert.deepEqual(panes[0], {
    pane_id: "p-owner",
    app: "http://wiki.lan:3000",
    title: "Mission Control",
    url: "http://wiki.lan:3000/agents",
    source: "owner_open_app",
    opened_by: "alice",
    opened_at: "2026-11-27T01:00:00.000Z",
    in_canvas: "main",
    lease: { state: "agent", holder: "agent" },
  });
  assert.deepEqual(panes[1], {
    pane_id: "p-task",
    app: "https://shop.example",
    title: "https://shop.example",
    url: "https://shop.example/orders",
    source: "mission_task",
    opened_by: "agent-test",
    opened_at: "2026-11-27T01:05:00.000Z",
    in_canvas: "none",
    lease: { state: "paused", holder: "none" },
  });
  const out = text(r);
  assert.match(out, /p-owner .*title="Mission Control" .*source=owner_open_app opened_by=alice opened_at=2026-11-27T01:00:00\.000Z in_canvas=main/);
  assert.match(out, /p-task .*source=mission_task opened_by=agent-test opened_at=2026-11-27T01:05:00\.000Z in_canvas=none/);
  s.done();
});

test("pane_list keeps source browser_ext for a tab the owner attached from his own Chrome", async () => {
  const s = setup();
  s.f.host.list = () => [
    {
      pane_id: "x-42-abc123",
      app: "mail.example.com",
      url: "https://mail.example.com/inbox",
      title: "Inbox",
      source: "browser_ext",
      opened_by: "owner",
      opened_at: "2026-11-27T02:00:00.000Z",
      in_canvas: "second",
      lease: { state: "agent", holder: "agent" },
    },
  ];
  const r = await s.call("pane_list", {});
  const panes = (r.details.data as { panes: Array<Record<string, unknown>> }).panes;
  assert.equal(panes[0]!.source, "browser_ext");
  assert.equal(panes[0]!.in_canvas, "second");
  assert.match(text(r), /x-42-abc123 mail\.example\.com .*title="Inbox" source=browser_ext opened_by=owner/);
  s.done();
});

test("D85: pane_list marks a tab of the reconnecting add-on as reconnecting, in the text and the details, and never calls it gone", async () => {
  const s = setup();
  s.f.host.list = () => [
    { pane_id: "x-7-abcdef", app: "127.0.0.1", url: "http://127.0.0.1:42003/", title: "God's Eye View", source: "browser_ext", opened_by: "owner", link: "reconnecting", lease: { state: "human", holder: "owner" } },
    { pane_id: "p1", app: "http://box", url: "http://box/", title: "Box", source: "owner_open_app", lease: { state: "agent", holder: "agent" } },
  ] as never;
  const r = await s.call("pane_list", {});
  const panes = (r.details.data as { panes: Array<Record<string, unknown>> }).panes;
  assert.equal(panes[0]!.link, "reconnecting");
  assert.equal(panes[1]!.link, undefined);
  const lines = text(r).split("\n");
  assert.match(lines[0]!, /x-7-abcdef .*reconnecting/i);
  assert.doesNotMatch(lines[1]!, /reconnecting/);
  assert.doesNotMatch(text(r), /\bgone\b/i);
  s.done();
});

test("R25: pane_act takes a click by text and by x/y, and the description tells the agent how", async () => {
  const t = setup();
  const act = t.reg.get?.("pane_act") ?? paneTools(() => t.f.host).find((x) => x.name === "pane_act")!;
  assert.match(String(act.description), /visible text/);
  assert.match(String(act.description), /x\/y in CSS px/);
  await t.call("pane_act", { pane_id: "p-1", kind: "click", text: "Layers" });
  await t.call("pane_act", { pane_id: "p-1", kind: "click", x: 612, y: 345 });
  await t.call("pane_act", { pane_id: "p-1", kind: "click", ref: "@e12" });
  const sent = t.f.calls.filter((c) => c.m === "act").map((c) => c.args[2]);
  assert.deepEqual(sent, [{ kind: "click", text: "Layers" }, { kind: "click", x: 612, y: 345 }, { kind: "click", ref: "@e12" }]);
  t.done();
});

// pane_open takes canvas and lands in that slot; canvas_show moves an open pane into a slot.
test("pane_open with canvas passes the slot to the host; canvas_show swaps a slot; a bad slot is refused", async () => {
  const t = setup();
  const r = await t.call("pane_open", { url: "https://shop.example", canvas: "canvas2" });
  assert.match(text(r), /open on https:\/\/shop\.example in Canvas 2/);
  assert.equal((t.f.calls[0]!.args[0] as { canvas?: string }).canvas, "canvas2");
  await t.call("pane_open", { url: "https://shop.example" });
  assert.equal("canvas" in (t.f.calls[1]!.args[0] as object), false, "no canvas key when none is asked");
  const s = await t.call("canvas_show", { pane_id: "p-1", canvas: "main" });
  assert.match(text(s), /pane p-1 now shows in Main canvas/);
  assert.deepEqual(t.f.calls.at(-1), { m: "canvasShow", args: ["p-1", t.ctx.agentId, "main"] });
  const bad = await t.call("canvas_show", { pane_id: "p-1", canvas: "third" });
  assert.equal((bad as { isError?: boolean }).isError, true);
  t.done();
});

test("desktop tools (R75-8b): offered next to the pane tools when the host has a desktop, hidden when it has none", async () => {
  const f = fakeHost();
  const seen: unknown[] = [];
  const withDesktop = { ...f.host, desktop: { async snapshot(w: unknown, o: unknown) { seen.push([w, o]); return { text: "[e1] Edit", nodes: 1, truncated: false }; }, async act() { return { ok: true as const }; } } };
  const reg = new Registry();
  for (const t of paneTools(() => withDesktop)) reg.register(t);
  const ws = tempDir();
  const ctx = makeCtx(ws);
  const names = (await reg.availability(ctx)).available.map((t) => t.name);
  assert.ok(names.includes("desktop_snapshot") && names.includes("desktop_act"), names.join(","));
  const r = await reg.runTool("desktop_snapshot", { window: { cls: "Notepad" } }, { ...ctx, toolCallId: "tc-d1" });
  assert.match(text(r), /\[e1\] Edit/);
  assert.deepEqual(seen, [[{ cls: "Notepad" }, { agentId: ctx.agentId }]]);
  const off = setup();
  const av = await off.reg.availability(off.ctx);
  assert.ok(!av.available.some((t) => t.name.startsWith("desktop_")), "a host without desktop does not offer them");
  assert.ok(av.hidden.some((t) => t.name === "desktop_act"));
  off.done();
  rmrf(ws);
});

// The agent is told what an exploring session refuses, in the tool's own words.
test("R108: pane_act's description says an exploring session only allows looking around and names the refusal code", () => {
  const spec = paneTools(() => undefined as never).find((t) => t.name === "pane_act")!;
  assert.match(spec.description, /app_learn explore/);
  assert.match(spec.description, /E_EXPLORE_REFUSED/);
});

// pane_open opens the page as a new tab of the owner's real browser when the add-on is paired (the node decides), and the agent can still ask
// for Kheira's own browser with real_browser false; the tool's own words say the page opens as a NEW tab and pane_act navigate moves the current one.
test("D104: pane_open hands real_browser on only when the agent sets it, and says it opens a new tab; pane_act navigate says it moves the current page", async () => {
  const t = setup();
  await t.call("pane_open", { url: "https://example.org/" });
  assert.equal("real_browser" in (t.f.calls[0]!.args[0] as object), false, "no real_browser key when none is asked");
  await t.call("pane_open", { url: "https://example.org/", real_browser: false });
  assert.equal((t.f.calls[1]!.args[0] as { real_browser?: boolean }).real_browser, false);
  const specs = paneTools(() => undefined);
  assert.match(specs.find((x) => x.name === "pane_open")!.description, /new tab/i);
  assert.match(specs.find((x) => x.name === "pane_act")!.description, /navigate moves the page this pane already shows/i);
  t.done();
});

test("K50: pane_open's description says canvas only picks where the page shows, and when to pass real_browser false", () => {
  const spec = paneTools(() => undefined).find((t) => t.name === "pane_open")!;
  const want = "canvas only picks where the page shows; while the owner's add-on is paired the page is still a tab in the owner's Edge. When the owner says in the canvas, in Kheira or not in my browser, pass real_browser false.";
  assert.ok(spec.description.includes(want), spec.description);
});

// The mission agent's pane calls
// failed three ways although its app pane p-01M9965BJK9P7AK4GCHF0RNWKQ was open and named in its prompt:
//   pane_act {"intent":"Type Changi airport in the map search","kind":"type","ref":"e8",...}  -> Validation failed: pane_id: missing
//   pane_snapshot {"pane_id":"p_placeholder","full":true}                                     -> E_NOT_FOUND no open pane p_placeholder
//   pane_snapshot {"full":true,"pane_id":"01M9965BQ"}                                          -> E_NOT_FOUND no open pane 01M9965BQ
// Now the pane it meant is used (the only pane its id starts like, else the mission's app pane, else its only open pane) and the result
// says which. Real tools and registry; a fake pane controller (A10) at the edge that, like the real one, knows only open panes.
const REAL = "p-01M9965BJK9P7AK4GCHF0RNWKQ";
const APP = "http://127.0.0.1:42003";
const view = (pane_id: string): PaneView => ({ pane_id, app: APP, url: `${APP}/`, lease: { state: "agent", holder: "agent" } });

function host(open: string[]) {
  const seen: Array<{ m: string; id: string }> = [];
  const known = (id: string) => {
    if (!open.includes(id)) throw Object.assign(new Error(`no open pane ${id}`), { code: "E_NOT_FOUND" });
  };
  const h: PaneToolHost = {
    async open() {
      throw new Error("not used");
    },
    async snapshot(id) {
      known(id);
      seen.push({ m: "snapshot", id });
      return { text: `[e8] combobox "Search places, layers and things on the map, or ask GEV"\n[e43] button "Live Flights: ON"`, url: `${APP}/` };
    },
    async act(id, _agent, request) {
      known(id);
      seen.push({ m: "act", id });
      return { ok: true, step: 1, kind: String(request["kind"]), summary: "Typed and submitted" };
    },
    async yieldLease() {
      return { state: "paused", holder: "none" };
    },
    async canvasShow(id, _a, canvas) {
      return { pane_id: id, canvas };
    },
    list: () => open.map(view),
  };
  return { h, seen };
}

function setup_id(open: string[], mission?: { pane_id?: string }) {
  const f = host(open);
  const reg = new Registry();
  for (const t of paneTools(() => f.h, { settleMs: [] })) reg.register(t);
  const ws = tempDir();
  const ctx = makeCtx(ws, mission ? { mission: { mission_id: "m-01M9964DHRTMYF9JDVVPTCYV5H", task_id: "t-1", ...mission } } : {});
  let i = 0;
  return { seen: f.seen, call: (n: string, a: unknown) => reg.runTool(n, a, { ...ctx, toolCallId: `tc-${++i}` }), done: () => rmrf(ws) };
}

test("R178: pane_act with no pane_id runs in the mission's app pane and says so (run: 'the call was not valid: pane_id: missing')", async () => {
  const s = setup_id([REAL, "p-OTHERAPP000000000000000000"], { pane_id: REAL });
  const r = await s.call("pane_act", { intent: "Type Changi airport in the map search", kind: "type", ref: "e8", text: "Singapore Changi Airport", clear: true, submit: true });
  assert.equal(r.details.isError, false, text(r));
  assert.deepEqual(s.seen, [{ m: "act", id: REAL }]);
  assert.match(text(r), new RegExp(`no pane_id was given: used pane ${REAL}, this mission's app pane`));
  s.done();
});

test("R178: pane_snapshot 'p_placeholder' reads the mission's app pane; with no mission, the only open pane", async () => {
  const s = setup_id([REAL], { pane_id: REAL });
  const r = await s.call("pane_snapshot", { pane_id: "p_placeholder", full: true });
  assert.equal(r.details.isError, false, text(r));
  assert.match(text(r), /Live Flights: ON/);
  assert.match(text(r), new RegExp(`pane "p_placeholder" is not open: used pane ${REAL}, this mission's app pane`));
  s.done();
  const solo = setup_id([REAL]);
  const r2 = await solo.call("pane_snapshot", { pane_id: "p_placeholder", full: true });
  assert.equal(r2.details.isError, false, text(r2));
  assert.match(text(r2), new RegExp(`used pane ${REAL}, your only open pane`));
  solo.done();
});

test("R178: pane_snapshot '01M9965BQ' (a cut-down real id) reads the one pane whose id starts like it, among several", async () => {
  const s = setup_id(["p-01M99AAAAAAAAAAAAAAAAAAAAA", REAL, "p-7ZZZZZZZZZZZZZZZZZZZZZZZZZ"]);
  const r = await s.call("pane_snapshot", { full: true, pane_id: "01M9965BQ" });
  assert.equal(r.details.isError, false, text(r));
  assert.deepEqual(s.seen.map((x) => x.id), [REAL]);
  assert.match(text(r), new RegExp(`pane "01M9965BQ" is not open: used pane ${REAL}, the only open pane whose id starts like "01M9965BQ"`));
  // its end, or the id without its p- head, works too
  assert.equal((await s.call("pane_snapshot", { pane_id: "RNWKQ" })).details.isError, false);
  assert.equal((await s.call("pane_act", { pane_id: "01M9965BJK9P7AK4GCHF0RNWKQ", kind: "click", ref: "e43" })).details.isError, false);
  assert.deepEqual(s.seen.slice(1).map((x) => x.id), [REAL, REAL]);
  s.done();
});

test("R178: a pane that is open by its own id is used as named, with no note; no guess when several panes fit nothing", async () => {
  const s = setup_id([REAL, "p-7ZZZZZZZZZZZZZZZZZZZZZZZZZ"]);
  const ok = await s.call("pane_snapshot", { pane_id: REAL });
  assert.ok(!/is not open|used pane/.test(text(ok)), text(ok));
  const none = await s.call("pane_snapshot", { pane_id: "p_placeholder" });
  assert.equal(none.details.isError, true);
  assert.match(text(none), /E_NOT_FOUND no open pane p_placeholder; see pane_list/);
  const missing = await s.call("pane_act", { kind: "click", ref: "e1" });
  assert.equal(missing.details.isError, true);
  assert.match(text(missing), /pane_id is missing and no single open pane fits/);
  assert.deepEqual(s.seen, [{ m: "snapshot", id: REAL }], "nothing ran on a guessed pane");
  s.done();
});

// pane_act and pane_snapshot hand the agent's chat session id to the pane host.
test("pane_act and pane_snapshot pass ctx.sessionId to the host", async () => {
  const seen: Array<{ m: string; opts: Record<string, unknown> | undefined }> = [];
  const host = {
    async snapshot(_id: string, _a: string, opts?: Record<string, unknown>) {
      seen.push({ m: "snapshot", opts });
      return { text: "[e1] button Go", url: "https://shop.example/" };
    },
    async act(_id: string, _a: string, _req: unknown, opts?: Record<string, unknown>) {
      seen.push({ m: "act", opts });
      return { ok: true, step: 1, kind: "click", summary: "Clicked" };
    },
    list: () => [],
  } as unknown as PaneToolHost;
  const reg = new Registry();
  for (const t of paneTools(() => host)) reg.register(t);
  const ws = tempDir();
  try {
    const ctx = makeCtx(ws);
    await reg.runTool("pane_act", { pane_id: "p-1", kind: "click", ref: "e1" }, { ...ctx, toolCallId: "tc-1" });
    await reg.runTool("pane_snapshot", { pane_id: "p-1" }, { ...ctx, toolCallId: "tc-2" });
    assert.equal(seen.find((s) => s.m === "act")?.opts?.["sessionId"], ctx.sessionId);
    assert.equal(seen.find((s) => s.m === "snapshot")?.opts?.["sessionId"], ctx.sessionId);
  } finally {
    rmrf(ws);
  }
});

test("K29: pane_act type reports field value changes in PageViews and drops the stale caveat when truly unchanged", async () => {
  const rest = '[e2] button "Layers"\n[e3] button "Help"';
  let snapText = `[e1] combobox "Search places" (focused)\n${rest}`;
  const host: PaneToolHost = {
    async open() {
      throw new Error("not used");
    },
    async snapshot() {
      return { text: snapText, url: "https://maps.example/" };
    },
    async act(_id, _agent, req) {
      if (req["text"] === "Japan") {
        snapText = `[e1] combobox "Search places" (focused, value "Japan")\n${rest}`;
      }
      return { ok: true, step: 1, kind: "type", summary: `Typed ${String(req["text"] ?? "")}`, snapshot: { text: snapText, url: "https://maps.example/" } };
    },
    async yieldLease() {
      return { state: "paused", holder: "none" };
    },
    async canvasShow(id, _a, canvas) {
      return { pane_id: id, canvas };
    },
    list: () => [{ pane_id: "p-1", app: "https://maps.example", url: "https://maps.example/", lease: { state: "agent", holder: "agent" } }],
  };
  const reg = new Registry();
  for (const t of paneTools(() => host, { settleMs: [] })) reg.register(t);
  const ws = tempDir();
  try {
    const ctx = makeCtx(ws, { pageViews: new PageViews() });
    let i = 0;
    const call = (n: string, a: unknown) => reg.runTool(n, a, { ...ctx, toolCallId: `tc-k29-${++i}` });

    await call("pane_snapshot", { pane_id: "p-1" });

    const typed = text(await call("pane_act", { pane_id: "p-1", kind: "type", ref: "e1", text: "Japan" }));
    assert.ok(
      typed.includes('~ [e1] combobox "Search places" (focused, value "Japan") (was: [e1] combobox "Search places" (focused))'),
      `expected ~ change line in:\n${typed}`,
    );
    assert.ok(!typed.includes("nothing happened"), typed);
    assert.ok(!typed.includes("what is typed in a field does not show here"), typed);

    const same = text(await call("pane_act", { pane_id: "p-1", kind: "type", ref: "e1", text: "Japan" }));
    assert.ok(same.includes("nothing happened: the page of p-1 looks the same as before this type"), same);
    assert.ok(!same.includes("what is typed in a field does not show here"), same);
  } finally {
    rmrf(ws);
  }
});

test("pane_act tool text tells the model to press Enter and then click the list item; submit has a description", async () => {
  const s = setup();
  try {
    const av = await s.reg.availability(s.ctx);
    const paneAct = av.available.find((t) => t.name === "pane_act");
    assert.ok(paneAct, "pane_act should be available");
    assert.match(paneAct.description, /suggestions|place or address/i);
    assert.match(paneAct.description, /submit: true/);
    assert.match(paneAct.description, /Enter/);
    assert.match(paneAct.description, /click the item in the list/i);
    assert.match(paneAct.description, /submit.*flag.*Enter/i);
    const props = (paneAct.schema as { properties?: Record<string, { description?: string }> }).properties;
    assert.equal(props?.submit?.description, "press Enter after typing");
  } finally {
    s.done();
  }
});

test("cu7: paneTools' desktop tools carry the computer_use variant (picture + pointer verbs) and the registered ones stay today's", async () => {
  const f = fakeHost();
  const seen: unknown[] = [];
  const desktop = {
    async snapshot(w: unknown, o: unknown) {
      seen.push([w, o]);
      return { text: "[e1] Edit", nodes: 1, truncated: false, picture: { jpeg: "/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=", w: 640, h: 480 }, rects: { e1: { x: 1, y: 2, w: 3, h: 4 } } };
    },
    async act() {
      return { ok: true as const };
    },
  };
  const specs = paneTools(() => ({ ...f.host, desktop }));
  const act = specs.find((t) => t.name === "desktop_act")! as { schema: { properties: Record<string, { enum?: string[] }> }; computerUse?: { schema: { properties: Record<string, { enum?: string[] }> } } };
  assert.deepEqual(act.schema.properties.verb!.enum, ["invoke", "select", "toggle", "expand", "collapse", "focus", "setvalue"], "today's verbs for every other model");
  assert.ok(act.computerUse, "the computer_use variant rides on the spec");
  for (const v of ["click", "double_click", "right_click", "type", "key", "scroll", "drag"]) assert.ok(act.computerUse!.schema.properties.verb!.enum!.includes(v), v);
  for (const p of ["point", "to", "text", "key", "dy", "dx", "route", "capture_after", "batched"]) assert.ok(p in act.computerUse!.schema.properties, p);
  assert.deepEqual(act.computerUse!.schema.properties.route!.enum, ["background", "foreground"]);
  const snapCu = (specs.find((t) => t.name === "desktop_snapshot") as { computerUse?: Parameters<Registry["register"]>[0] }).computerUse!;
  const reg = new Registry().register(snapCu);
  const ws = tempDir();
  const ctx = makeCtx(ws);
  const r = await reg.runTool("desktop_snapshot", { window: { cls: "Notepad" } }, { ...ctx, toolCallId: "tc-cu1" });
  assert.equal(r.content.filter((c) => c.type === "image").length, 1);
  assert.match(text(r), /e1 1,2 3x4/);
  assert.deepEqual(seen, [[{ cls: "Notepad" }, { agentId: ctx.agentId, picture: true }]]);
  rmrf(ws);
});
