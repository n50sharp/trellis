// R75-8: the Watch me recorder for desktop apps and op synthesis. Events are the shapes the spike measured on effibit01
// (spikes/r75-uia/samples/*-events*.txt): Calculator = Invoke + Name changes; Notepad = Value per keystroke, selected, focus.
import { test } from "node:test";
import assert from "node:assert/strict";
import { UiaRecorder, synthesizeUiaOp, type UiaRecEvent } from "./uia_record.ts";

let t = 1_000;
const ev = (e: Partial<UiaRecEvent> & Pick<UiaRecEvent, "kind">): UiaRecEvent => ({ t: (t += 30), controlType: "Button", automationId: "", name: "", className: "", ...e });
const invoke = (id: string, name = id) => ev({ kind: "invoke", automationId: id, name });
const accept = { ok: true as const };
const strictValidate = (raw: unknown) => (typeof raw === "object" && raw ? accept : { ok: false as const, reason: "bad" });

function calcRecording(rec = new UiaRecorder()) {
  for (const id of ["clearButton", "num1Button", "num2Button", "num0Button", "plusButton", "num3Button", "num0Button", "num5Button", "equalButton"]) {
    rec.feed(invoke(id));
    // Name changes follow every press: on the result Text, and on buttons and labels (noise)
    rec.feed(ev({ kind: "name", controlType: "Text", automationId: "CalculatorResults", name: `Display is ${id}` }));
    rec.feed(ev({ kind: "name", controlType: "Text", automationId: "", name: "Expression is" }));
    rec.feed(ev({ kind: "focus", controlType: "Button", automationId: id }));
  }
  rec.feed(ev({ kind: "name", controlType: "Text", automationId: "CalculatorResults", name: "Display is 425" }));
  return rec.finish();
}

test("Calculator: Name noise and focus are dropped; invokes are keyed by AutomationId; the result control is the read", () => {
  const r = calcRecording();
  assert.deepEqual(r.steps.map((s) => s.verb + ":" + s.id), ["invoke:clearButton", "invoke:num1Button", "invoke:num2Button", "invoke:num0Button", "invoke:plusButton", "invoke:num3Button", "invoke:num0Button", "invoke:num5Button", "invoke:equalButton"]);
  assert.deepEqual(r.result, { id: "CalculatorResults", type: "Text", name: "Display is 425" });
  assert.ok(r.dropped.name > 5);
  assert.equal(r.dropped.focus, 9);
});

test("slot detection by value: the digits the owner pressed become foreach_char steps of two arguments", () => {
  const r = calcRecording();
  const c = synthesizeUiaOp(r, { name: "calc_add", description: "Add two numbers on the calculator", window: { cls: "ApplicationFrameWindow", name: "Calculator" }, slots: [{ param: "a", sample: 120 }, { param: "b", sample: 305 }] }, strictValidate);
  assert.equal(c.ok, true, c.ok ? "" : c.reason);
  if (!c.ok) return;
  const uia = c.op["uia"] as { steps: { verb: string; id?: string; foreach_char?: string }[]; window: Record<string, string> };
  assert.deepEqual(uia.steps.map((s) => (s.foreach_char ? `${s.verb}:${s.id}*${s.foreach_char}` : `${s.verb}:${s.id}`)), [
    "invoke:clearButton",
    "invoke:num{c}Button*a",
    "invoke:plusButton",
    "invoke:num{c}Button*b",
    "invoke:equalButton",
    "readname:CalculatorResults",
  ]);
  assert.deepEqual(c.example_args, { a: 120, b: 305 });
  assert.deepEqual((c.op["params"] as Record<string, { type: string }>)["a"]!.type, "integer");
});

function notepadRecording(typed = "replayed op 42") {
  const rec = new UiaRecorder();
  rec.prime(["owner-notes.txt", "draft.txt"]);
  rec.feed(invoke("AddButton", "Add New Tab"));
  rec.feed(ev({ kind: "select", controlType: "TabItem", name: "Untitled" }));
  rec.feed(ev({ kind: "focus", controlType: "Document" }));
  t += 2000; // the owner starts typing a moment later (content swapped in by the tab switch is not typing)
  // a Value event per keystroke, the way the spike saw them
  for (let i = 1; i <= typed.length; i++) rec.feed(ev({ kind: "value", controlType: "Document", name: "Text editor", className: "RichEditD2DPT", value: typed.slice(0, i) }));
  for (let i = 0; i < 6; i++) rec.feed(ev({ kind: "textchanged", controlType: "Document" }));
  return rec.finish();
}

test("Notepad: one setvalue per burst of keystrokes; the new tab is the scratch element; owner tabs are not steps", () => {
  const r = notepadRecording();
  assert.deepEqual(r.steps.map((s) => s.verb), ["invoke", "setvalue"]);
  assert.equal((r.steps[0] as { creates?: boolean }).creates, true);
  assert.equal((r.steps[1] as { value?: string }).value, "replayed op 42");
  assert.equal(r.scratch, "TabItem");
  assert.equal(r.dropped.textchanged, 6);
  const c = synthesizeUiaOp(r, { name: "pad_echo", description: "Type a line into a new Notepad tab and read it back", window: { cls: "Notepad" }, slots: [{ param: "text", sample: "replayed op 42" }] }, strictValidate);
  assert.equal(c.ok, true, c.ok ? "" : c.reason);
  if (!c.ok) return;
  const uia = c.op["uia"] as { steps: { verb: string; value?: string; type?: string }[]; scratch: { controlType: string } };
  assert.deepEqual(uia.steps.map((s) => s.verb), ["invoke", "setvalue", "readvalue", "close_created"]);
  assert.equal(uia.steps[1]!.value, "{{text}}");
  assert.deepEqual(uia.scratch, { controlType: "TabItem" });
  assert.deepEqual(c.example_args, { text: "replayed op 42" });
});

test("owner's own tabs: selecting one is dropped and its name is never kept; a restored tab is not mistaken for a new one", () => {
  const rec = new UiaRecorder();
  rec.prime(["owner-notes.txt"]);
  rec.feed(ev({ kind: "select", controlType: "TabItem", name: "owner-notes.txt" }));
  rec.feed(invoke("someButton"));
  rec.feed(ev({ kind: "select", controlType: "TabItem", name: "owner-notes.txt" })); // right after an invoke, but it is the owner's
  const r = rec.finish();
  assert.deepEqual(r.steps.map((s) => s.verb), ["invoke"]);
  assert.equal((r.steps[0] as { creates?: boolean }).creates, undefined);
  assert.equal(r.dropped.owner_content, 2);
  assert.equal(JSON.stringify(r).includes("owner-notes"), false);
});

test("typing into the owner's own document is not saved as an op", () => {
  const rec = new UiaRecorder();
  rec.feed(ev({ kind: "value", controlType: "Document", name: "Text editor", value: "hello" }));
  const c = synthesizeUiaOp(rec.finish(), { name: "x", description: "d", window: { cls: "Notepad" } }, strictValidate);
  assert.equal(c.ok, false);
  if (!c.ok) assert.match(c.reason, /never writes into the owner's own document/);
});

test("a password is never kept, not even in memory, and nothing is saved from such a recording", () => {
  const rec = new UiaRecorder();
  rec.feed(ev({ kind: "value", controlType: "Edit", automationId: "pw", name: "Password", value: "hunter2", password: true }));
  rec.feed(invoke("signIn", "Sign in"));
  const r = rec.finish();
  assert.equal(JSON.stringify(r).includes("hunter2"), false);
  assert.equal(r.dropped.secrets, 1);
  const c = synthesizeUiaOp(r, { name: "x", description: "d", window: { cls: "App" } }, strictValidate);
  assert.equal(c.ok, false);
  if (!c.ok) assert.match(c.reason, /password or secret/);
});

test("text that looks like a secret is dropped like in R72", () => {
  const rec = new UiaRecorder();
  rec.feed(ev({ kind: "value", controlType: "Edit", automationId: "key", value: "ghp_" + "a".repeat(30) }));
  const r = rec.finish();
  assert.equal(JSON.stringify(r).includes("ghp_"), false);
  assert.equal(r.dropped.secrets, 1);
});

test("a refusal from the save-time gate comes back as the reason, nothing is hidden", () => {
  const c = synthesizeUiaOp(calcRecording(), { name: "calc", description: "d", window: { cls: "ApplicationFrameWindow" } }, () => ({ ok: false, code: "E_OP_WRITE", reason: "Save changes the owner's data" }));
  assert.equal(c.ok, false);
  if (!c.ok) assert.deepEqual([c.code, c.reason], ["E_OP_WRITE", "Save changes the owner's data"]);
});

test("an empty recording says so; a sample that never appeared is reported, not guessed", () => {
  assert.equal(synthesizeUiaOp(new UiaRecorder().finish(), { name: "x", description: "d", window: { cls: "A" } }, strictValidate).ok, false);
  const c = synthesizeUiaOp(calcRecording(), { name: "calc", description: "d", window: { cls: "A" }, slots: [{ param: "z", sample: 999 }] }, strictValidate);
  assert.equal(c.ok, true);
  if (c.ok) {
    assert.match(c.notes.join("\n"), /z \(999\) was not seen/);
    assert.deepEqual(Object.keys(c.op["params"] as object), []);
  }
});

test("Notepad on a real desktop: content swapped in by a tab switch is not typing, and the tab title is not a result", () => {
  const rec = new UiaRecorder();
  rec.prime(["owner-notes.txt"]);
  rec.feed(invoke("AddButton", "Add New Tab"));
  const swap = t + 10;
  // the app swaps the editor content as the new tab opens (the owner's first tab text shows up in a Value event)
  rec.feed({ t: swap, kind: "value", controlType: "Document", automationId: "", name: "Text editor", className: "RichEditD2DPT", value: "gi OWNER TEXT" });
  rec.feed({ t: swap + 5, kind: "select", controlType: "TabItem", automationId: "", name: "Untitled", className: "ListViewItem" });
  rec.feed({ t: swap + 6, kind: "name", controlType: "Text", automationId: "ContentTextBlock", name: "owner-notes.txt", className: "TextBlock" });
  // later the owner types; the editor element is a different one (new RuntimeId) but the same control
  t += 3000;
  rec.feed(ev({ kind: "value", controlType: "Document", name: "Text editor", className: "RichEditD2DPT", runtimeId: "42.9.1", value: "re" }));
  rec.feed(ev({ kind: "value", controlType: "Document", name: "Text editor", className: "RichEditD2DPT", runtimeId: "42.9.2", value: "replayed op 42" }));
  rec.feed(ev({ kind: "name", controlType: "Text", automationId: "ContentTextBlock", name: "replayed op 42", className: "TextBlock" }));
  const r = rec.finish();
  assert.deepEqual(r.steps.map((s) => s.verb), ["invoke", "setvalue"]);
  assert.equal((r.steps[1] as { value?: string }).value, "replayed op 42");
  assert.equal(JSON.stringify(r).includes("OWNER TEXT"), false);
  assert.equal(r.result, undefined);
});
