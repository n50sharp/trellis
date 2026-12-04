// pane_* agent tools over a fake A10 host (card T093 item 4).
import assert from "node:assert/strict";
import { test } from "node:test";
import { Registry } from "./registry.ts";
import { paneTools, type PaneToolHost } from "./pane.ts";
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
  assert.deepEqual(av.hidden.map((h) => h.name).sort(), ["app_op", "canvas_show", "desktop_act", "desktop_snapshot", "pane_act", "pane_lease", "pane_list", "pane_open", "pane_snapshot", "run_skill"]);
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

// D17: pane_open takes canvas and lands in that slot; canvas_show moves an open pane into a slot.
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

// R108: the agent is told what an exploring session refuses, in the tool's own words.
test("R108: pane_act's description says an exploring session only allows looking around and names the refusal code", () => {
  const spec = paneTools(() => undefined as never).find((t) => t.name === "pane_act")!;
  assert.match(spec.description, /app_learn explore/);
  assert.match(spec.description, /E_EXPLORE_REFUSED/);
});

// D104 (B9): pane_open opens the page as a new tab of the owner's real browser when the add-on is paired (the node decides), and the agent can still ask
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
