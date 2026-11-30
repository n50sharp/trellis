// R75-8 end to end, offline: watch the owner use an app (UIA events) -> candidate op -> the real save-time gate
// (@trellis/skills validateAppOp) -> replay with new arguments through the desktop runner on the stub desktop.
// The cross-package imports are test-only: the packages themselves do not depend on each other.
import { test } from "node:test";
import assert from "node:assert/strict";
import { UiaRecorder, synthesizeUiaOp, type UiaRecEvent } from "../../../mission/src/learn/uia_record.ts";
import { validateAppOp, type AppOp } from "../../../skills/src/ops.ts";
import { FakeUia, fakeCalculator, fakeNotepad } from "./fake.ts";
import { DesktopOpRunner } from "./driver.ts";

let t = 1_000;
const ev = (e: Partial<UiaRecEvent> & Pick<UiaRecEvent, "kind">): UiaRecEvent => ({ t: (t += 25), controlType: "Button", automationId: "", name: "", className: "", ...e });
const gate = (raw: unknown) => {
  const r = validateAppOp(raw, { isOwnOrigin: () => false });
  return r.ok ? ({ ok: true } as const) : ({ ok: false, code: r.code, reason: r.reason } as const);
};
const noSleep = async () => undefined;

function runnerFor(ops: AppOp[], uia: FakeUia) {
  return new DesktopOpRunner({ layer: () => uia, ops: () => ops as never, sleep: noSleep });
}

test("learn Calculator 120 + 305 by watching, replay it as 7 + 8", async () => {
  const rec = new UiaRecorder();
  for (const id of ["clearButton", "num1Button", "num2Button", "num0Button", "plusButton", "num3Button", "num0Button", "num5Button", "equalButton"]) {
    rec.feed(ev({ kind: "invoke", automationId: id }));
    rec.feed(ev({ kind: "name", controlType: "Text", automationId: "CalculatorResults", name: "Display is x" }));
    rec.feed(ev({ kind: "focus" }));
  }
  const c = synthesizeUiaOp(rec.finish(), { name: "calc_add", description: "Add two whole numbers on the calculator", window: { cls: "ApplicationFrameWindow", name: "Calculator" }, slots: [{ param: "a", sample: 120 }, { param: "b", sample: 305 }] }, gate);
  assert.equal(c.ok, true, c.ok ? "" : `${c.reason}`);
  if (!c.ok) return;
  const v = validateAppOp(c.op, { isOwnOrigin: () => false });
  assert.equal(v.ok, true);
  if (!v.ok) return;
  const uia = new FakeUia();
  uia.addWindow(fakeCalculator());
  const r = await runnerFor([v.op], uia).call({ agentId: "a", app: "desktop:calculator", op: "calc_add", args: { a: 7, b: 8 } });
  assert.equal(r.ok, true, r.ok ? "" : r.message);
  if (r.ok) assert.equal(r.tagged.data, "Display is 15");
});

test("learn a Notepad op by watching, replay it with new text; the owner's tabs are left alone", async () => {
  const rec = new UiaRecorder();
  rec.prime(["owner-notes.txt", "draft.txt"]);
  rec.feed(ev({ kind: "invoke", automationId: "AddButton", name: "Add New Tab" }));
  rec.feed(ev({ kind: "select", controlType: "TabItem", name: "Untitled" }));
  t += 2000;
  for (const v of ["r", "re", "replayed op 42"]) rec.feed(ev({ kind: "value", controlType: "Document", name: "Text editor", className: "RichEditD2DPT", value: v }));
  const c = synthesizeUiaOp(rec.finish(), { name: "pad_echo", description: "Type a line into a new Notepad tab and read it back", window: { cls: "Notepad" }, slots: [{ param: "text", sample: "replayed op 42" }] }, gate);
  assert.equal(c.ok, true, c.ok ? "" : `${c.reason}`);
  if (!c.ok) return;
  const v = validateAppOp(c.op, { isOwnOrigin: () => false });
  assert.equal(v.ok, true, v.ok ? "" : v.reason);
  if (!v.ok) return;
  const uia = new FakeUia();
  const pad = uia.addWindow(fakeNotepad([{ title: "owner-notes.txt", text: "private owner text" }, { title: "draft.txt", text: "unsaved draft" }]));
  const before = pad.nodes.filter((n) => n.controlType === "TabItem").map((n) => n.name);
  const r = await runnerFor([v.op], uia).call({ agentId: "a", app: "desktop:notepad", op: "pad_echo", args: { text: "second run 7" } });
  assert.equal(r.ok, true, r.ok ? "" : r.message);
  if (r.ok) assert.equal(r.tagged.data, "second run 7");
  assert.deepEqual(pad.nodes.filter((n) => n.controlType === "TabItem").map((n) => n.name), before);
  assert.equal(pad.nodes.find((n) => n.controlType === "Document")!.value, "private owner text");
});

test("a recording that pressed Save is not saved as an op", () => {
  const rec = new UiaRecorder();
  rec.feed(ev({ kind: "invoke", automationId: "num1Button" }));
  rec.feed(ev({ kind: "invoke", name: "Save", automationId: "" }));
  const c = synthesizeUiaOp(rec.finish(), { name: "x", description: "d", window: { cls: "A" } }, gate);
  assert.equal(c.ok, false);
  if (!c.ok) assert.equal(c.code, "E_OP_WRITE");
});
