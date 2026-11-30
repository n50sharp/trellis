// R75-8: uia op replay, snapshot and elevated refusal, over the stub UIA layer (no Windows needed).
import { test } from "node:test";
import assert from "node:assert/strict";
import { FakeUia, FakeWindowState, fakeCalculator, fakeNotepad } from "./fake.ts";
import { runUiaOp, expandSteps, checkArgs, planOf, type UiaOpLike } from "./replay.ts";
import { formatSnapshot, redactSnapshot, looksElevated, matchWindow } from "./snapshot.ts";
import { locateIn } from "./locate.ts";

const calcAdd: UiaOpLike = {
  name: "calc_add",
  description: "Add two whole numbers and read the display",
  params: { a: { type: "integer", required: true }, b: { type: "integer", required: true } },
  uia: {
    window: { name: "Calculator", cls: "ApplicationFrameWindow" },
    steps: [
      { verb: "invoke", id: "clearButton" },
      { verb: "invoke", foreach_char: "a", id: "num{c}Button" },
      { verb: "invoke", id: "plusButton" },
      { verb: "invoke", foreach_char: "b", id: "num{c}Button" },
      { verb: "invoke", id: "equalButton", settle: 400 },
      { verb: "readname", id: "CalculatorResults" },
    ],
  },
};

const padEcho: UiaOpLike = {
  name: "pad_echo",
  description: "Type a line into a new scratch tab and read it back",
  params: { text: { type: "string", required: true } },
  uia: {
    window: { cls: "Notepad" },
    scratch: { controlType: "TabItem" },
    steps: [
      { verb: "invoke", id: "AddButton", creates: true },
      { verb: "setvalue", type: "Document", value: "{{text}}" },
      { verb: "readvalue", type: "Document", expect: "{{text}}" },
      { verb: "close_created" },
    ],
  },
};

const noSleep = () => {
  const waits: number[] = [];
  return { waits, sleep: async (ms: number) => void waits.push(ms) };
};

test("calc_add replays: foreach_char presses each digit, 350 ms between steps, the display is read back", async () => {
  const uia = new FakeUia();
  uia.addWindow(fakeCalculator());
  const s = noSleep();
  const r = await runUiaOp({ layer: uia, sleep: s.sleep }, calcAdd, { a: 120, b: 305 });
  assert.equal(r.ok, true, r.ok ? "" : r.message);
  if (r.ok) assert.equal(r.data, "Display is 425");
  // 1 clear + 3 digits + plus + 3 digits + equals = 9 acts; every step settles, equals with its own 400
  assert.equal(uia.calls.filter((c) => c.startsWith("act")).length, 9);
  assert.equal(s.waits.filter((w) => w === 350).length, 9); // 8 acts at the default settle + the read
  assert.ok(s.waits.includes(400));
  // one snapshot only: the controls are found in the cached tree, not re-walked per step
  assert.equal(uia.calls.filter((c) => c === "snapshot").length, 1);
});

test("a control that vanished is healed once: re-snapshot, find by name, carry on", async () => {
  const uia = new FakeUia();
  uia.addWindow(fakeCalculator());
  uia.staleActs = 1; // the first act (clear) finds its element gone
  const r = await runUiaOp({ layer: uia, sleep: noSleep().sleep }, calcAdd, { a: 7, b: 8 });
  assert.equal(r.ok, true, r.ok ? "" : r.message);
  if (r.ok) {
    assert.equal(r.data, "Display is 15");
    assert.equal(r.healed, 1);
  }
});

test("a control that is not there is reported stale with the step, never guessed", async () => {
  const uia = new FakeUia();
  const w = fakeCalculator();
  w.remove(w.byId("plusButton")!.runtimeId);
  uia.addWindow(w);
  const r = await runUiaOp({ layer: uia, sleep: noSleep().sleep }, calcAdd, { a: 1, b: 2 });
  assert.equal(r.ok, false);
  if (!r.ok) {
    assert.equal(r.code, "uia_stale");
    assert.match(r.message, /plusButton/);
    assert.equal(typeof r.step, "number");
  }
});

test("a read-back check that does not hold fails the op", async () => {
  const uia = new FakeUia();
  uia.addWindow(fakeCalculator());
  const op: UiaOpLike = { ...calcAdd, uia: { ...calcAdd.uia, steps: [...calcAdd.uia.steps!.slice(0, -1), { verb: "readname", id: "CalculatorResults", expect: "Display is 99" }] } };
  const r = await runUiaOp({ layer: uia, sleep: noSleep().sleep }, op, { a: 1, b: 2 });
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.code, "op_check_failed");
});

test("bad arguments are refused before the desktop is touched", async () => {
  const uia = new FakeUia();
  uia.addWindow(fakeCalculator());
  const r = await runUiaOp({ layer: uia, sleep: noSleep().sleep }, calcAdd, { a: "x", b: 2 });
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.code, "op_bad_args");
  assert.deepEqual(uia.calls, []);
  assert.throws(() => checkArgs(calcAdd, {}), /missing argument a/);
});

test("no window: a plain reason that says to open the app", async () => {
  const uia = new FakeUia();
  const r = await runUiaOp({ layer: uia, sleep: noSleep().sleep }, calcAdd, { a: 1, b: 2 });
  assert.equal(r.ok, false);
  if (!r.ok) {
    assert.equal(r.code, "uia_no_window");
    assert.match(r.message, /Open the app/);
  }
});

test("Notepad: a scratch tab is opened, written, read back and closed; the owner's tabs and text are untouched", async () => {
  const uia = new FakeUia();
  const pad = uia.addWindow(fakeNotepad([{ title: "owner-notes.txt", text: "private owner text" }, { title: "draft.txt", text: "unsaved draft" }]));
  const tabsBefore = pad.nodes.filter((n) => n.controlType === "TabItem").map((n) => n.name);
  const r = await runUiaOp({ layer: uia, sleep: noSleep().sleep }, padEcho, { text: "replayed op 42" });
  assert.equal(r.ok, true, r.ok ? "" : r.message);
  if (r.ok) assert.equal(r.data, "replayed op 42");
  assert.deepEqual(pad.nodes.filter((n) => n.controlType === "TabItem").map((n) => n.name), tabsBefore);
  assert.equal(pad.nodes.find((n) => n.controlType === "Document")!.value, "private owner text");
  assert.ok(uia.calls.some((c) => c.startsWith("closeCreated")));
});

test("Notepad: a failure after the scratch tab was opened still closes it", async () => {
  const uia = new FakeUia();
  const pad = uia.addWindow(fakeNotepad());
  const op: UiaOpLike = { ...padEcho, uia: { ...padEcho.uia, steps: [padEcho.uia.steps![0]!, { verb: "invoke", id: "NoSuchButton" }] } };
  const r = await runUiaOp({ layer: uia, sleep: noSleep().sleep }, op, { text: "x" });
  assert.equal(r.ok, false);
  assert.equal(pad.nodes.filter((n) => n.controlType === "TabItem").length, 1);
});

test("setvalue is refused when the op has opened nothing of its own, and the owner's text survives", async () => {
  const uia = new FakeUia();
  const pad = uia.addWindow(fakeNotepad());
  const op: UiaOpLike = { ...padEcho, uia: { ...padEcho.uia, steps: [padEcho.uia.steps![1]!] } };
  const r = await runUiaOp({ layer: uia, sleep: noSleep().sleep }, op, { text: "overwrite" });
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.code, "uia_scratch_failed");
  assert.equal(pad.nodes.find((n) => n.controlType === "Document")!.value, "private owner text");
  assert.equal(uia.calls.some((c) => c.startsWith("act setvalue")), false);
});

test("setvalue never overwrites text: a non-empty target aborts before the write", async () => {
  const uia = new FakeUia();
  const pad = fakeNotepad();
  // a Notepad whose new tab opens with text in it (a restored draft)
  const orig = pad.onAct!;
  pad.onAct = (s, n, v, val) => {
    orig(s, n, v, val);
    if (n.automationId === "AddButton") s.nodes.find((x) => x.controlType === "Document")!.value = "restored text";
  };
  uia.addWindow(pad);
  const r = await runUiaOp({ layer: uia, sleep: noSleep().sleep }, padEcho, { text: "x" });
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.code, "uia_target_not_empty");
  assert.equal(uia.calls.some((c) => c.startsWith("act setvalue")), false);
});

test("an elevated app is refused with a plain reason, before any snapshot or act", async () => {
  const uia = new FakeUia();
  const reg = new FakeWindowState({ handle: "300", title: "Registry Editor", className: "RegEdit_RegEdit", pid: 55, process: "regedit" });
  reg.elevated = true;
  reg.add({ controlType: "Pane", className: "SysTreeView32" });
  uia.addWindow(reg);
  const op: UiaOpLike = { name: "reg", description: "d", params: {}, uia: { window: { cls: "RegEdit_RegEdit" }, steps: [{ verb: "readname", name: "File" }] } };
  const r = await runUiaOp({ layer: uia, sleep: noSleep().sleep }, op, {});
  assert.equal(r.ok, false);
  if (!r.ok) {
    assert.equal(r.code, "uia_elevated");
    assert.match(r.message, /runs as administrator; Trellis cannot drive it/);
  }
  assert.equal(uia.calls.includes("snapshot"), false);
});

test("when the helper cannot read the token, a tree of nameless panes is taken for an elevated app", async () => {
  const uia = new FakeUia();
  uia.tokenKnown = false;
  const reg = new FakeWindowState({ handle: "300", title: "Registry Editor", className: "RegEdit_RegEdit", pid: 55, process: "regedit" });
  for (const c of ["SysTreeView32", "SysListView32", "SysHeader32", "Edit"]) reg.add({ controlType: "Pane", className: c });
  uia.addWindow(reg);
  const op: UiaOpLike = { name: "reg", description: "d", params: {}, uia: { window: { cls: "RegEdit_RegEdit" }, steps: [{ verb: "readname", name: "File" }] } };
  const r = await runUiaOp({ layer: uia, sleep: noSleep().sleep }, op, {});
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.code, "uia_elevated");
});

test("the older path + read form runs as one read step", async () => {
  const uia = new FakeUia();
  uia.addWindow(fakeCalculator());
  const op: UiaOpLike = { name: "read_display", description: "d", params: {}, uia: { path: [{ controlType: "Window", name: "Calculator" }, { automationId: "CalculatorResults" }], read: "Name" } };
  assert.equal(planOf(op).steps[0]!.verb, "readname");
  const r = await runUiaOp({ layer: uia, sleep: noSleep().sleep }, op, {});
  assert.equal(r.ok, true, r.ok ? "" : r.message);
  if (r.ok) assert.equal(r.data, "Display is 0");
});

test("expandSteps: foreach_char and {{slot}}", () => {
  const out = expandSteps([{ verb: "invoke", foreach_char: "n", id: "num{c}Button" }, { verb: "setvalue", type: "Document", value: "hi {{who}}" }], { n: 407, who: "Ann" });
  assert.deepEqual(out.map((s) => s.id ?? s.value), ["num4Button", "num0Button", "num7Button", "hi Ann"]);
});

test("locator ladder: id, then exact name, then a containing name only when loose", () => {
  const nodes = [
    { ref: "e1", runtimeId: "1", depth: 0, controlType: "Window", name: "W", automationId: "", className: "C", enabled: true, offscreen: false, patterns: [] },
    { ref: "e2", runtimeId: "2", parent: "e1", depth: 1, controlType: "Text", name: "Display is 15", automationId: "R", className: "", enabled: true, offscreen: false, patterns: [] },
  ];
  assert.equal(locateIn(nodes, { id: "R" })?.via, "id");
  assert.equal(locateIn(nodes, { name: "display is 15" })?.via, "name");
  assert.equal(locateIn(nodes, { name: "Display is" }, false), undefined);
  assert.equal(locateIn(nodes, { name: "Display is" }, true)?.via, "name~");
  assert.equal(locateIn(nodes, { id: "gone", name: "Display is 15" })?.via, "name");
});

test("snapshot: refs with type, name, id and patterns; the owner's tabs, title and status are redacted", async () => {
  const uia = new FakeUia();
  const pad = fakeNotepad([{ title: "tax-return-2026.txt", text: "secret" }]);
  pad.add({ controlType: "StatusBar", name: "Ln 3, Col 9" });
  uia.addWindow(pad);
  const wins = await uia.windows();
  const snap = await uia.snapshot(wins[0]!);
  const text = formatSnapshot(snap);
  assert.match(text, /e\d+ Button "Add New Tab" id=AddButton \[Invoke\]/);
  assert.match(text, /Document/);
  assert.equal(text.includes("tax-return-2026"), false);
  assert.equal(text.includes("Ln 3, Col 9"), false);
  assert.equal(text.includes("secret"), false);
  assert.match(formatSnapshot(snap, { redact: false }), /tax-return-2026/);
  assert.equal(redactSnapshot(snap).nodes[0]!.name, "[redacted]");
  // the live nodes are unchanged by redaction
  assert.equal(snap.nodes.find((n) => n.controlType === "TabItem")!.name, "tax-return-2026.txt");
});

test("matchWindow and looksElevated", () => {
  const wins = [
    { handle: "1", title: "Calculator", className: "ApplicationFrameWindow", pid: 1, process: "ApplicationFrameHost" },
    { handle: "2", title: "x - Notepad", className: "Notepad", pid: 2, process: "Notepad" },
  ];
  assert.equal(matchWindow(wins, { name: "calc" }).length, 1);
  assert.equal(matchWindow(wins, { process: "notepad.exe" })[0]!.handle, "2");
  assert.equal(matchWindow(wins, { cls: "Nope" }).length, 0);
  assert.equal(looksElevated({ window: wins[0]!, truncated: false, nodes: [{ ref: "e1", runtimeId: "1", depth: 0, controlType: "Window", name: "R", automationId: "", className: "", enabled: true, offscreen: false, patterns: [] }] }), false);
});
