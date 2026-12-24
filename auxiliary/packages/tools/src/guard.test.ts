// Loop guard tests (story E04-S04; docs/80-hermes-v10-reuse-for-kheira.md row 13 and section 4 K1).
// The guard is per turn and result-aware (ported from Hermes agent/tool_guardrails.py), see guard.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { obj } from "@earendil-works/pi-schema";
import { LoopGuard, canonicalJson, classifyTool, sameResultText, type GuardNotice } from "./guard.ts";
import { Registry, type ToolOutput, type ToolSpec } from "./registry.ts";
import { makeCtx, text } from "./testutil.ts";

function mk(name: string, replay: "safe" | "unsafe" | undefined, run: () => ToolOutput | Promise<ToolOutput>): ToolSpec {
  return {
    name,
    description: name,
    schema: obj({}, { open: true }), // any arguments: these tests are about the guard, not validation
    toolset: "t",
    available: () => true,
    timeoutMs: 1000,
    maxResultBytes: 10_000,
    parallelSafe: true,
    ...(replay ? { replay } : {}),
    run: async () => run(),
  };
}

function setup(...specs: ToolSpec[]) {
  const reg = new Registry();
  for (const s of specs) reg.register(s);
  const notices: GuardNotice[] = [];
  const ctx = makeCtx("/tmp", { onGuardNotice: (n) => notices.push(n) });
  let n = 0;
  const call = (tool: string, args: unknown = { q: "x" }, turnId = "turn-1") =>
    reg.runTool(tool, args, { ...ctx, turnId, toolCallId: `tc-${++n}` });
  return { reg, ctx, notices, call };
}

test("canonicalJson sorts keys at every level", () => {
  assert.equal(canonicalJson({ b: 1, a: { d: [1, { z: 1, y: 2 }], c: 2 } }), '{"a":{"c":2,"d":[1,{"y":2,"z":1}]},"b":1}');
  assert.equal(canonicalJson(undefined), "null");
});

test("classifyTool: screen drivers, pollers, runners, reads and side effects", () => {
  assert.equal(classifyTool("pane_act", {}, "unsafe"), "live_ui");
  assert.equal(classifyTool("pane_snapshot", {}, "safe"), "live_ui");
  assert.equal(classifyTool("desktop_act", {}, "unsafe"), "live_ui");
  assert.equal(classifyTool("mcp__web__browser_click", {}, undefined), "live_ui");
  assert.equal(classifyTool("escalation_status", {}, "safe"), "poller");
  assert.equal(classifyTool("job_wait", {}, undefined), "poller");
  assert.equal(classifyTool("x_get_result", {}, undefined), "poller");
  assert.equal(classifyTool("process", { action: "poll" }, "unsafe"), "poller");
  assert.equal(classifyTool("anything", { action: "wait" }, "unsafe"), "poller");
  assert.equal(classifyTool("shell", { command: "make" }, "unsafe"), "runner");
  assert.equal(classifyTool("execute_code", {}, "unsafe"), "runner");
  assert.equal(classifyTool("process", { action: "start" }, "unsafe"), "runner");
  assert.equal(classifyTool("list_dir", { path: "." }, "safe"), "read");
  assert.equal(classifyTool("trellis", { action: "status" }, "unsafe"), "read");
  assert.equal(classifyTool("notes_write", { text: "a" }, "unsafe"), "effect");
  assert.equal(classifyTool("remember", { text: "a" }, undefined), "effect");
});

test("5 identical pane_act scrolls whose results change are never refused or steered", async () => {
  let runs = 0;
  const s = setup(mk("pane_act", "unsafe", () => `Scrolled ${++runs}`));
  for (let i = 1; i <= 5; i++) {
    const r = await s.call("pane_act", { q: "scroll down" });
    assert.equal(r.isError ?? false, false, `call ${i}`);
    assert.equal(text(r), `Scrolled ${i}`);
  }
  assert.equal(runs, 5);
  assert.deepEqual(s.notices, []);
});

test("3 identical pane_snapshot calls with the same result: all run, the 3rd carries a steer with count 3", async () => {
  let runs = 0;
  const s = setup(mk("pane_snapshot", "safe", () => (runs++, "[e1] Same page")));
  const r1 = await s.call("pane_snapshot");
  const r2 = await s.call("pane_snapshot");
  assert.equal(text(r1), "[e1] Same page");
  assert.equal(text(r2), "[e1] Same page");
  assert.deepEqual(s.notices, []);
  const r3 = await s.call("pane_snapshot");
  assert.equal(runs, 3, "a screen driver is never refused");
  assert.equal(r3.isError ?? false, false);
  assert.match(text(r3), /^\[e1\] Same page\n\n\[Kheira note: you called pane_snapshot 3 times in a row with the same arguments and got the same result each time\./);
  assert.match(text(r3), /Change your approach .* or answer with what you have\.\]$/);
  assert.deepEqual(r3.details.steer, { count: 3 });
  assert.equal(s.notices.length, 1);
  assert.equal(s.notices[0]!.kind, "loop");
  assert.equal(s.notices[0]!.count, 3);
  assert.equal(s.notices[0]!.detail, "pane_snapshot returned the same result 3 times in a row with the same arguments; steered");
  // a 4th identical call still runs and the count rises
  const r4 = await s.call("pane_snapshot");
  assert.equal(runs, 4);
  assert.match(text(r4), /you called pane_snapshot 4 times in a row/);
  assert.equal(s.notices[1]!.count, 4);
});

test("a 3rd identical successful side-effect call (notes_write style) is refused as a duplicate", async () => {
  let runs = 0;
  // fresh ids and timestamps each run: Hermes _replay_result_hash drops identifier keys before comparing
  const s = setup(mk("notes_write", "unsafe", () => JSON.stringify({ ok: true, note_id: `n-${++runs}`, created_at: `2026-12-09T0${runs}:00Z`, words: 3 })));
  const args = { q: "buy milk", extra: { tags: ["a"] } };
  assert.equal((await s.call("notes_write", args)).isError ?? false, false);
  assert.equal((await s.call("notes_write", { extra: { tags: ["a"] }, q: "buy milk" })).isError ?? false, false);
  const third = await s.call("notes_write", args);
  assert.equal(runs, 2, "the duplicate does not run");
  assert.equal(third.isError, true);
  assert.equal(third.details.byRegistry, true);
  assert.equal(
    text(third),
    "E_CAP_REACHED notes_write called 3 times in a row with the same arguments and it already succeeded each time; call refused as a duplicate. The action is done: take the next step or answer.",
  );
  assert.deepEqual(s.notices, [
    { kind: "loop", count: 3, detail: "notes_write called 3 times in a row with the same arguments and it already succeeded each time; call refused as a duplicate" },
  ]);
  // a different call resets the streak
  assert.equal((await s.call("notes_write", { q: "other" })).isError ?? false, false);
  assert.equal((await s.call("notes_write", args)).isError ?? false, false);
  assert.equal(runs, 4);
});

test("side-effect calls that fail or whose results really differ are not duplicates", async () => {
  let runs = 0;
  const s = setup(mk("notes_write", "unsafe", () => {
    runs++;
    return { text: JSON.stringify({ ok: true, words: runs }) };
  }));
  for (let i = 0; i < 4; i++) assert.equal((await s.call("notes_write")).isError ?? false, false);
  assert.equal(runs, 4);
  assert.deepEqual(s.notices, []);
});

test("a read call with the same result twice is not run a 3rd time: steer with count, the turn goes on", async () => {
  let runs = 0;
  const s = setup(mk("list_dir", "safe", () => (runs++, "a.txt\nb.txt")));
  await s.call("list_dir");
  await s.call("list_dir");
  const third = await s.call("list_dir");
  assert.equal(runs, 2);
  assert.equal(third.isError, true, "not run: the model reads it as an unrun call");
  assert.equal(
    text(third),
    "Not run again: this is call 3 of list_dir with the same arguments, and every run returned the same result (it is above). Repeating it will not change the outcome. Change your approach (other arguments or another tool) or answer with what you have.",
  );
  assert.deepEqual(s.notices, [{ kind: "loop", count: 3, detail: "list_dir called 3 times in a row with the same arguments and the same result; not run again, steered" }]);
  const fourth = await s.call("list_dir");
  assert.match(text(fourth), /this is call 4 of list_dir/);
  assert.equal(s.notices[1]!.count, 4);
  assert.equal(runs, 2);
});

test("identical read calls whose results change are not a loop", async () => {
  let runs = 0;
  const s = setup(mk("read_file", "safe", () => `line ${++runs}`));
  for (let i = 1; i <= 5; i++) assert.equal(text(await s.call("read_file")), `line ${i}`);
  assert.deepEqual(s.notices, []);
});

test("an A-B-A-B-A-B cycle with identical arguments and results is steered on the 3rd lap", async () => {
  let runs = 0;
  const s = setup(mk("a_read", "safe", () => (runs++, "A")), mk("b_read", "safe", () => (runs++, "B")));
  const res = [];
  for (let i = 0; i < 3; i++) {
    res.push(await s.call("a_read"));
    res.push(await s.call("b_read"));
  }
  assert.equal(runs, 6, "every call of a cycle runs");
  for (const r of res.slice(0, 5)) assert.equal(r.isError ?? false, false);
  assert.deepEqual(s.notices.length, 1);
  assert.deepEqual(s.notices[0], {
    kind: "loop",
    count: 3,
    detail: "the same cycle of 2 tool calls (ending with b_read) repeated 3 times with the same arguments and results; steered",
  });
  assert.match(text(res[5]!), /^B\n\n\[Kheira note: you repeated the same cycle of 2 tool calls \(ending with b_read\) 3 times/);
  assert.deepEqual(res[5]!.details.steer, { count: 3 });
});

test("pollers are never refused or steered, however often the result stays the same", async () => {
  let runs = 0;
  const s = setup(mk("escalation_status", "safe", () => (runs++, "waiting for the owner")));
  for (let i = 0; i < 6; i++) assert.equal(text(await s.call("escalation_status")), "waiting for the owner");
  assert.equal(runs, 6);
  assert.deepEqual(s.notices, []);
});

test("a new turn resets every streak", async () => {
  let snaps = 0;
  let notes = 0;
  let reads = 0;
  const s = setup(
    mk("pane_snapshot", "safe", () => (snaps++, "same")),
    mk("notes_write", "unsafe", () => JSON.stringify({ ok: true, id: ++notes })),
    mk("list_dir", "safe", () => (reads++, "same")),
  );
  for (const tool of ["pane_snapshot", "notes_write", "list_dir"]) {
    await s.call(tool, { q: "x" }, "turn-1");
    await s.call(tool, { q: "x" }, "turn-1");
    const r = await s.call(tool, { q: "x" }, "turn-2");
    assert.equal(r.isError ?? false, false, `${tool} in a new turn`);
    assert.equal(r.details.steer, undefined);
  }
  assert.deepEqual([snaps, notes, reads], [3, 3, 3]);
  // cycle history is per turn too
  const g = new LoopGuard();
  g.startTurn("t1");
  for (const t of ["a", "b", "a", "b"]) g.after(t, {}, { text: t, isError: false }, "safe");
  g.startTurn("t2");
  assert.equal(g.after("a", {}, { text: "a", isError: false }, "safe").action, "allow");
  assert.equal(g.after("b", {}, { text: "b", isError: false }, "safe").action, "allow");
  assert.throws(() => new LoopGuard(1));
});

test("other sessions are independent", async () => {
  let runs = 0;
  const s = setup(mk("list_dir", "safe", () => (runs++, "same")));
  await s.call("list_dir");
  await s.call("list_dir");
  const other = await s.reg.runTool("list_dir", { q: "x" }, { ...s.ctx, sessionId: "other", turnId: "turn-1", toolCallId: "o1" });
  assert.equal(other.isError ?? false, false);
  assert.equal(runs, 3);
});

test("a throwing guard observer does not break the call", async () => {
  const r = new Registry().register(mk("list_dir", "safe", () => "ok"));
  const ctx = makeCtx("/tmp", { onGuardNotice: () => { throw new Error("observer"); } });
  await r.runTool("list_dir", { q: "x" }, ctx);
  await r.runTool("list_dir", { q: "x" }, ctx);
  const res = await r.runTool("list_dir", { q: "x" }, ctx);
  assert.equal(res.isError, true);
  assert.match(text(res), /^Not run again/);
});

// v1.2.0 K26: the real result shapes of pane.ts stepLine and page_view.ts (view header, clock, view ids).
const CLOCK = (n: number) => `10:15:${String(10 + n).padStart(2, "0")}`;
const pageChanges = (n: number, option = "option Blue") =>
  `page changes of p-1 since your last read, at ${CLOCK(n)} [view ab12cd-${n} after ab12cd-${n - 1}]\n<untrusted source="pane">\n+ ${option}\n+ option Red\n</untrusted>`;

test("sameResultText: step numbers, clocks and view ids become fixed tokens, nothing else", () => {
  assert.equal(sameResultText(`step 4 click: click failed\nerror E_UPSTREAM: Could not compute box model\n\n${pageChanges(1)}`), sameResultText(`step 9 click: click failed\nerror E_UPSTREAM: Could not compute box model\n\n${pageChanges(5)}`));
  assert.equal(sameResultText(`page view of p-1 at ${CLOCK(1)} [view ab12cd-1]\nbody`), sameResultText(`page view of p-1 at ${CLOCK(7)} [view ab12cd-7]\nbody`));
  assert.equal(sameResultText(`no change in p-1 since your last read (${CLOCK(1)})`), sameResultText(`no change in p-1 since your last read (${CLOCK(8)})`));
  // page content is never touched: a step number or a time written on the page still tells two pages apart
  assert.notEqual(sameResultText(`page view of p-1 at ${CLOCK(1)} [view ab12cd-1]\nStep 1 of 3\nstep 2 of 3`), sameResultText(`page view of p-1 at ${CLOCK(1)} [view ab12cd-1]\nStep 2 of 3\nstep 3 of 3`));
  assert.notEqual(sameResultText("Opens at 10:15:11 sharp"), sameResultText("Opens at 10:15:12 sharp"));
  assert.equal(sameResultText("[e1] Same page"), "[e1] Same page");
});

test("K26: a pane_snapshot 'page changes' with the same body but new step, clock and view ids is steered at the 3rd, and the model sees the original text", async () => {
  let n = 0;
  const s = setup(mk("pane_snapshot", "safe", () => `step ${3 + ++n} look: read\n${pageChanges(n)}`));
  const r1 = await s.call("pane_snapshot");
  const r2 = await s.call("pane_snapshot");
  assert.equal(text(r1), `step 4 look: read\n${pageChanges(1)}`);
  assert.equal(text(r2), `step 5 look: read\n${pageChanges(2)}`);
  assert.deepEqual(s.notices, []);
  const r3 = await s.call("pane_snapshot");
  assert.ok(text(r3).startsWith(`step 6 look: read\n${pageChanges(3)}\n\n[Kheira note: you called pane_snapshot 3 times in a row`));
  assert.deepEqual(r3.details.steer, { count: 3 });
  assert.equal(s.notices.length, 1);
  assert.equal(s.notices[0]!.kind, "loop");
});

test("K26: the same body with ONE changed option line is not a repeat", async () => {
  let n = 0;
  const s = setup(mk("pane_snapshot", "safe", () => (++n, pageChanges(n, n === 3 ? "option Green" : "option Blue"))));
  for (let i = 1; i <= 3; i++) assert.equal((await s.call("pane_snapshot")).details.steer, undefined, `call ${i}`);
  assert.deepEqual(s.notices, []);
});

test("K26: a pane_act failing the same way with new step numbers and clocks is steered at the 3rd", async () => {
  let n = 3;
  const s = setup(mk("pane_act", "unsafe", () => ({ text: `step ${++n} click: click failed\nerror E_UPSTREAM: Could not compute box model\n\nno change in p-1 since your last read (${CLOCK(n)})`, isError: true })));
  await s.call("pane_act", { kind: "click", ref: "e1" });
  await s.call("pane_act", { kind: "click", ref: "e1" });
  const r3 = await s.call("pane_act", { kind: "click", ref: "e1" });
  assert.deepEqual(r3.details.steer, { count: 3 });
});

test("cu14b: desktop_program is live UI like desktop_act: it always runs, the 3rd identical call is steered, never refused", () => {
  assert.equal(classifyTool("desktop_program", { code: "return 1" }, "unsafe"), "live_ui");
  assert.equal(classifyTool("desktop_act", { verb: "click" }, "unsafe"), "live_ui");
});
