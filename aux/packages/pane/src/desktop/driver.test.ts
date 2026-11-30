// R75-8: the desktop op runner and the snapshot/act driver, with the trust gate and approvals, over the stub layer.
import { test } from "node:test";
import assert from "node:assert/strict";
import { FakeUia, FakeWindowState, fakeCalculator, fakeNotepad } from "./fake.ts";
import { DesktopDriver, DesktopOpRunner, isDesktopApp, type DesktopStep } from "./driver.ts";
import type { UiaOpLike } from "./replay.ts";

const calcRead: UiaOpLike = { name: "read_display", description: "Read the calculator display", params: {}, uia: { window: { name: "Calculator" }, steps: [{ verb: "readname", id: "CalculatorResults" }] } };
const padEcho: UiaOpLike = {
  name: "pad_echo",
  description: "Type a line into a scratch tab",
  params: { text: { type: "string", required: true } },
  uia: { window: { cls: "Notepad" }, scratch: { controlType: "TabItem" }, steps: [{ verb: "invoke", id: "AddButton", creates: true }, { verb: "setvalue", type: "Document", value: "{{text}}" }, { verb: "readvalue", type: "Document" }, { verb: "close_created" }] },
};
const sleep = async () => undefined;

function rig(mode: "allow" | "confirm" | "draft", approved = true) {
  const uia = new FakeUia();
  uia.addWindow(fakeCalculator());
  uia.addWindow(fakeNotepad());
  const steps: DesktopStep[] = [];
  const asked: string[] = [];
  const gates: boolean[] = [];
  const deps = {
    layer: () => uia,
    gate: (info: { state_changing: boolean }) => (gates.push(info.state_changing), { decision: mode, rule: `mode-${mode}`, mode: "operator" }),
    approve: async (q: { summary: string }) => (asked.push(q.summary), { approved }),
    record: (s: DesktopStep) => void steps.push(s),
    sleep,
  };
  return { uia, steps, asked, gates, deps, runner: new DesktopOpRunner({ ...deps, ops: (app) => (app === "desktop:calculator" ? [calcRead] : app === "desktop:notepad" ? [padEcho] : []) }) };
}

test("a desktop app is named desktop:<name>", () => {
  assert.equal(isDesktopApp("desktop:notepad"), true);
  assert.equal(isDesktopApp("https://x.test"), false);
});

test("list shows kind uia and the arguments; a call runs, tags the answer untrusted and records one UIA step", async () => {
  const t = rig("allow");
  assert.deepEqual(t.runner.list("desktop:notepad").map((o) => [o.name, o.kind]), [["pad_echo", "uia"]]);
  const r = await t.runner.call({ agentId: "a1", app: "desktop:calculator", op: "read_display" });
  assert.equal(r.ok, true, r.ok ? "" : r.message);
  if (r.ok) {
    assert.deepEqual([r.tagged.trust, r.tagged.source, r.tagged.kind, r.tagged.data], ["untrusted", "app-op", "uia", "Display is 0"]);
    assert.equal(r.step.tier, "UIA");
  }
  assert.equal(t.steps.length, 1);
  assert.equal(t.steps[0]!.result, "ok");
  assert.match(t.steps[0]!.args_sha256 ?? "", /^[0-9a-f]{64}$/);
  assert.equal(JSON.stringify(t.steps[0]).includes("Display is"), false); // hashes and counts only, no content
});

test("Apprentice asks for every run; denied means nothing was touched", async () => {
  const t = rig("confirm", false);
  const r = await t.runner.call({ agentId: "a1", app: "desktop:calculator", op: "read_display" });
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.code, "approval_denied");
  assert.equal(t.asked.length, 1);
  assert.match(t.asked[0]!, /Windows desktop/);
  assert.deepEqual(t.uia.calls, []);
  assert.equal(t.steps[0]!.result, "denied");
  const ok = rig("confirm", true);
  assert.equal((await ok.runner.call({ agentId: "a1", app: "desktop:calculator", op: "read_display" })).ok, true);
});

test("a drafted mode does not run the op", async () => {
  const t = rig("draft");
  const r = await t.runner.call({ agentId: "a1", app: "desktop:calculator", op: "read_display" });
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.code, "mode_drafted");
  assert.deepEqual(t.uia.calls, []);
});

test("an op that opens a scratch tab is a change to the gate; a plain read is not", async () => {
  const t = rig("allow");
  await t.runner.call({ agentId: "a1", app: "desktop:calculator", op: "read_display" });
  await t.runner.call({ agentId: "a1", app: "desktop:notepad", op: "pad_echo", args: { text: "hi" } });
  assert.deepEqual(t.gates, [false, true]);
});

test("unknown op, bad args, no desktop: plain codes, no approval asked", async () => {
  const t = rig("confirm");
  const a = await t.runner.call({ agentId: "a1", app: "desktop:notepad", op: "nope" });
  assert.equal(!a.ok && a.code, "op_not_found");
  const b = await t.runner.call({ agentId: "a1", app: "desktop:notepad", op: "pad_echo", args: {} });
  assert.equal(!b.ok && b.code, "op_bad_args");
  assert.equal(t.asked.length, 0);
  const none = new DesktopOpRunner({ layer: () => undefined, ops: () => [calcRead], sleep });
  const c = await none.call({ agentId: "a1", app: "desktop:calculator", op: "read_display" });
  assert.equal(!c.ok && c.code, "op_unavailable");
});

test("snapshot gives refs and redacts the owner's tabs; act by ref goes through the gate and the pattern", async () => {
  const t = rig("allow");
  const d = new DesktopDriver(t.deps);
  const s = await d.snapshot({ cls: "Notepad" });
  assert.match(s.text, /Button "Add New Tab" id=AddButton \[Invoke\]/);
  assert.equal(s.text.includes("owner-notes"), false);
  const ref = /(e\d+) Button "Add New Tab"/.exec(s.text)![1]!;
  const r = await d.act({ agentId: "a1", window: { cls: "Notepad" }, verb: "invoke", ref });
  assert.equal(r.ok, true, r.ok ? "" : r.message);
  assert.ok(t.uia.calls.some((c) => c.startsWith("act invoke")));
  assert.deepEqual(t.gates, [true]);
  // the snapshot the ref came from is spent
  const again = await d.act({ agentId: "a1", window: { cls: "Notepad" }, verb: "invoke", ref });
  assert.equal(again.ok, false);
  if (!again.ok) assert.equal(again.code, "uia_stale");
});

test("act by locator finds the control without a snapshot first, and Apprentice denial blocks it", async () => {
  const t = rig("confirm", false);
  const d = new DesktopDriver(t.deps);
  const r = await d.act({ agentId: "a1", window: { name: "Calculator" }, verb: "invoke", locator: { id: "num7Button" } });
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.code, "approval_denied");
  assert.equal(t.uia.calls.some((c) => c.startsWith("act")), false);
  const t2 = rig("allow");
  const ok = await new DesktopDriver(t2.deps).act({ agentId: "a1", window: { name: "Calculator" }, verb: "invoke", locator: { id: "num7Button" } });
  assert.equal(ok.ok, true, ok.ok ? "" : ok.message);
});

test("elevated apps: snapshot and act refuse with the plain reason", async () => {
  const t = rig("allow");
  const reg = new FakeWindowState({ handle: "300", title: "Registry Editor", className: "RegEdit_RegEdit", pid: 55, process: "regedit" });
  reg.elevated = true;
  t.uia.addWindow(reg);
  const d = new DesktopDriver(t.deps);
  await assert.rejects(d.snapshot({ cls: "RegEdit_RegEdit" }), /runs as administrator; Trellis cannot drive it/);
  const r = await d.act({ agentId: "a1", window: { cls: "RegEdit_RegEdit" }, verb: "invoke", locator: { name: "File" } });
  assert.equal(r.ok, false);
  if (!r.ok) {
    assert.equal(r.code, "uia_elevated");
    assert.match(r.message, /administrator/);
  }
});

test("a password field is never written by an agent", async () => {
  const t = rig("allow");
  const w = t.uia.wins[0]!;
  w.add({ controlType: "Edit", name: "Password", automationId: "pw", patterns: ["Value"], password: true });
  const r = await new DesktopDriver(t.deps).act({ agentId: "a1", window: { name: "Calculator" }, verb: "setvalue", locator: { id: "pw" }, value: "x" });
  assert.equal(r.ok, false);
  assert.equal(t.uia.calls.some((c) => c.startsWith("act setvalue")), false);
});

test("asAppOpHost: the runner as the app_op tool's host", async () => {
  const t = rig("allow");
  const h = t.runner.asAppOpHost();
  assert.equal(h.handles("desktop:calculator"), true);
  assert.equal(h.handles("https://a.test"), false);
  const ok = await h.call({ agentId: "a1", app: "desktop:calculator", op: "read_display", args: {} });
  assert.equal(ok.ok, true);
  if (ok.ok) assert.equal(ok.step.tier, "UIA");
  const bad = await h.call({ agentId: "a1", app: "desktop:calculator", op: "nope", args: {} });
  assert.equal(bad.ok, false);
});
