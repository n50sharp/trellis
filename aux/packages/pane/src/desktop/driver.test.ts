// The desktop op runner and the snapshot/act driver, with the trust gate and approvals, over the stub layer.
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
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
  await assert.rejects(d.snapshot({ cls: "RegEdit_RegEdit" }), /runs as administrator; Kheira cannot drive it/);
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

// --- cu3: a desktop act on Delete / Buy / Send / Save / Upload always asks, never batched (design 6.1, 13 cu3) ------------------
// The web panes always ask on a sensitive act (K64 sf1/sf2, safety.ts isSensitiveAct); a Windows desktop act used to skip it.

const MODES = [
  { label: "Apprentice", decision: "confirm", mode: "apprentice" },
  { label: "Operator", decision: "allow", mode: "operator" },
  { label: "Supervisor", decision: "allow", mode: "supervisor" },
] as const;

function modeRig(m: (typeof MODES)[number], approved = true, controls: { name?: string; id?: string }[] = []) {
  const uia = new FakeUia();
  const calc = uia.addWindow(fakeCalculator());
  for (const c of controls) calc.add({ controlType: "Button", name: c.name ?? "", automationId: c.id ?? "", patterns: ["Invoke"] });
  const steps: DesktopStep[] = [];
  const asked: string[] = [];
  const deps = {
    layer: () => uia,
    gate: () => ({ decision: m.decision, rule: `mode-${m.mode}`, mode: m.mode }),
    approve: async (q: { summary: string }) => (asked.push(q.summary), { approved }),
    record: (s: DesktopStep) => void steps.push(s),
    sleep,
  };
  const acts = () => uia.calls.filter((c) => c.startsWith("act"));
  return { uia, steps, asked, deps, acts };
}

/** Every word the web classifier lists (safety.ts: pay, delete, accept-terms, send, save/upload, submit), read from its source so a new word is covered at once. */
function classifierWords(): string[] {
  const src = readFileSync(fileURLToPath(new URL("../driver/safety.ts", import.meta.url)), "utf8");
  const groups = ["PAY_RE", "DELETE_RE", "ACCEPT_TERMS_RE", "SEND_RE", "SAVE_UPLOAD_RE", "SUBMIT_FORM_RE"];
  const byHand: Record<string, string[]> = {
    "agree.?(?:and|to)": ["agree and", "agree to"],
    "accept.?(?:policy|agreement|eula|conditions)": ["accept policy", "accept agreement", "accept eula", "accept conditions"],
    "attach.?(?:a.?)?files?": ["attach file", "attach files", "attach a file"],
  };
  const words: string[] = [];
  for (const g of groups) {
    const m = new RegExp(`const ${g} =\\s*/\\\\b\\(\\?:(.*)\\)\\\\b/i;`).exec(src);
    assert.ok(m, `${g} not found in safety.ts: this gate must be updated with the classifier`);
    for (const alt of m![1]!.replace(/\(\?:a\.\?\)\?/g, "(?:a.?)?").split(/\|(?![^()]*\))/)) {
      if (byHand[alt]) words.push(...byHand[alt]!);
      else {
        assert.equal(/[()?*+\[\]\\]/.test(alt.replace(/\.\?/g, "")), false, `classifier word ${alt} needs an entry in byHand`);
        words.push(alt.replace(/\.\?/g, " "));
      }
    }
  }
  return words;
}

test("gate: the classifier word list is read from safety.ts and is not trivially small", () => {
  const w = classifierWords();
  for (const must of ["delete", "buy", "send", "save", "upload", "pay", "submit", "i agree"]) assert.ok(w.includes(must), `${must} missing from ${w.join(",")}`);
  assert.ok(w.length > 50);
});

for (const m of MODES) {
  for (const word of ["Delete", "Buy", "Send", "Save", "Upload"]) {
    test(`${m.label}: invoke on a Button named ${word} asks once, and a no stops it`, async () => {
      const t = modeRig(m, true, [{ name: word, id: "ctl1" }]);
      const r = await new DesktopDriver(t.deps).act({ agentId: "a1", window: { name: "Calculator" }, verb: "invoke", locator: { id: "ctl1" } });
      assert.equal(r.ok, true, r.ok ? "" : r.message);
      assert.equal(t.asked.length, 1, `one ask for ${word}`);
      assert.match(t.asked[0]!, new RegExp(word));
      assert.equal(t.acts().length, 1);
      const no = modeRig(m, false, [{ name: word, id: "ctl1" }]);
      const d = await new DesktopDriver(no.deps).act({ agentId: "a1", window: { name: "Calculator" }, verb: "invoke", locator: { id: "ctl1" } });
      assert.equal(!d.ok && d.code, "approval_denied");
      assert.equal(no.acts().length, 0);
    });

    test(`${m.label}: a learned op whose step names ${word} asks once`, async () => {
      const t = modeRig(m);
      const op: UiaOpLike = { name: "do_it", description: "Press a button", params: {}, uia: { window: { name: "Calculator" }, steps: [{ verb: "invoke", name: word, type: "Button" }] } };
      const uia = t.uia;
      uia.wins[0]!.add({ controlType: "Button", name: word, automationId: "ctl1", patterns: ["Invoke"] });
      const runner = new DesktopOpRunner({ ...t.deps, ops: () => [op] });
      const r = await runner.call({ agentId: "a1", app: "desktop:calculator", op: "do_it" });
      assert.equal(r.ok, true, r.ok ? "" : r.message);
      assert.equal(t.asked.length, 1);
      const no = modeRig(m, false);
      no.uia.wins[0]!.add({ controlType: "Button", name: word, automationId: "ctl1", patterns: ["Invoke"] });
      const d = await new DesktopOpRunner({ ...no.deps, ops: () => [op] }).call({ agentId: "a1", app: "desktop:calculator", op: "do_it" });
      assert.equal(!d.ok && d.code, "approval_denied");
      assert.equal(no.acts().length, 0);
    });
  }

  test(`${m.label}: a plain control (OK, Next) behaves as before: Apprentice asks, the others do not`, async () => {
    for (const name of ["OK", "Next"]) {
      const t = modeRig(m, true, [{ name, id: "ctl1" }]);
      const r = await new DesktopDriver(t.deps).act({ agentId: "a1", window: { name: "Calculator" }, verb: "invoke", locator: { id: "ctl1" } });
      assert.equal(r.ok, true, r.ok ? "" : r.message);
      assert.equal(t.asked.length, m.decision === "confirm" ? 1 : 0, name);
    }
  });

  test(`${m.label}: a control with no name and no AutomationId asks (fail closed), for an act and for an op step`, async () => {
    const t = modeRig(m);
    const w = t.uia.wins[0]!;
    w.add({ controlType: "Button", patterns: ["Invoke"] });
    const snap = new DesktopDriver(t.deps);
    const s = await snap.snapshot({ name: "Calculator" });
    const ref = new RegExp(`(e\\d+) Button(?! ")`).exec(s.text);
    assert.ok(ref, `unnamed button not in snapshot:\n${s.text}`);
    const asked0 = t.asked.length;
    const a = await snap.act({ agentId: "a1", window: { name: "Calculator" }, verb: "invoke", ref: ref![1]! });
    assert.equal(a.ok, true, a.ok ? "" : a.message);
    assert.equal(t.asked.length - asked0, 1);
    const op: UiaOpLike = { name: "blind", description: "Press a button", params: {}, uia: { window: { name: "Calculator" }, steps: [{ verb: "invoke", type: "Button" }] } };
    const t2 = modeRig(m);
    t2.uia.wins[0]!.add({ controlType: "Button", patterns: ["Invoke"] });
    await new DesktopOpRunner({ ...t2.deps, ops: () => [op] }).call({ agentId: "a1", app: "desktop:calculator", op: "blind" });
    assert.equal(t2.asked.length, 1);
  });
}

test("a sensitive act with batched:true sends nothing, asks nothing and answers sensitive_batched with the control's name", async () => {
  for (const m of MODES) {
    const t = modeRig(m, true, [{ name: "Delete", id: "ctl1" }]);
    const r = await new DesktopDriver(t.deps).act({ agentId: "a1", window: { name: "Calculator" }, verb: "invoke", locator: { id: "ctl1" }, batched: true });
    assert.equal(r.ok, false);
    if (!r.ok) {
      assert.equal(r.code, "sensitive_batched");
      assert.match(r.message, /"Delete"/);
      assert.equal(r.step?.code, "sensitive_batched");
    }
    assert.equal(t.asked.length, 0);
    assert.equal(t.acts().length, 0);
    assert.equal(t.steps.length, 1);
  }
});

test("batched:true on a plain control runs as today, and an unnamed control is stopped by name 'an unnamed control'", async () => {
  const t = modeRig(MODES[1], true, [{ name: "Next", id: "ctl1" }]);
  const r = await new DesktopDriver(t.deps).act({ agentId: "a1", window: { name: "Calculator" }, verb: "invoke", locator: { id: "ctl1" }, batched: true });
  assert.equal(r.ok, true, r.ok ? "" : r.message);
  assert.equal(t.asked.length, 0);
  const u = modeRig(MODES[1]);
  u.uia.wins[0]!.add({ controlType: "Button", patterns: ["Invoke"] });
  const d = new DesktopDriver(u.deps);
  const s = await d.snapshot({ name: "Calculator" });
  const ref = /(e\d+) Button(?! ")/.exec(s.text)![1]!;
  const b = await d.act({ agentId: "a1", window: { name: "Calculator" }, verb: "invoke", ref, batched: true });
  assert.equal(!b.ok && b.code, "sensitive_batched");
  if (!b.ok) assert.match(b.message, /unnamed control/);
  assert.equal(u.acts().length, 0);
});

test("a learned op with a sensitive step and batched:true sends nothing and answers sensitive_batched", async () => {
  const t = modeRig(MODES[1]);
  t.uia.wins[0]!.add({ controlType: "Button", name: "Send", automationId: "ctl1", patterns: ["Invoke"] });
  const op: UiaOpLike = { name: "do_it", description: "Press a button", params: {}, uia: { window: { name: "Calculator" }, steps: [{ verb: "invoke", name: "Send", type: "Button" }] } };
  const r = await new DesktopOpRunner({ ...t.deps, ops: () => [op] }).call({ agentId: "a1", app: "desktop:calculator", op: "do_it", batched: true });
  assert.equal(!r.ok && r.code, "sensitive_batched");
  if (!r.ok) assert.match(r.message, /"Send"/);
  assert.equal(t.asked.length, 0);
  assert.equal(t.acts().length, 0);
});

test("gate: every word the classifier lists reaches the ask, for an act and for an op step", async () => {
  const words = classifierWords();
  for (const word of words) {
    for (const name of [word, `${word[0]!.toUpperCase()}${word.slice(1)}`]) {
      const t = modeRig(MODES[1], true, [{ name, id: "ctl1" }]);
      const r = await new DesktopDriver(t.deps).act({ agentId: "a1", window: { name: "Calculator" }, verb: "invoke", locator: { id: "ctl1" } });
      assert.equal(r.ok, true, r.ok ? "" : r.message);
      assert.equal(t.asked.length, 1, `act on a control named "${name}" did not ask`);
      const t2 = modeRig(MODES[1], true, [{ name, id: "ctl1" }]);
      const op: UiaOpLike = { name: "do_it", description: "Press a button", params: {}, uia: { window: { name: "Calculator" }, steps: [{ verb: "invoke", name, type: "Button" }] } };
      await new DesktopOpRunner({ ...t2.deps, ops: () => [op] }).call({ agentId: "a1", app: "desktop:calculator", op: "do_it" });
      assert.equal(t2.asked.length, 1, `op step on a control named "${name}" did not ask`);
    }
  }
});

test("an AutomationId in camel case (DeleteButton) is read as words", async () => {
  const t = modeRig(MODES[1], true, [{ id: "DeleteButton" }]);
  const r = await new DesktopDriver(t.deps).act({ agentId: "a1", window: { name: "Calculator" }, verb: "invoke", locator: { id: "DeleteButton" } });
  assert.equal(r.ok, true, r.ok ? "" : r.message);
  assert.equal(t.asked.length, 1);
});
