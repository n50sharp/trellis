// The desktop op runner and the snapshot/act driver, with the trust gate and approvals, over the stub layer.
import { test } from "node:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { FakeUia, FakeWindowState, fakeCalculator, fakeNotepad } from "./fake.ts";
import type { UiaRect, UiaSnapshot, UiaWindow } from "./types.ts";
import { DesktopDriver, DesktopOpRunner, isDesktopApp, type DesktopDeps, type DesktopStep } from "./driver.ts";
import { DesktopConsent, memoryConsentStore, type ConsentAsk, type ConsentChoice, type UiaAppInfo } from "./consent.ts";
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

// --- cu7: the picture with element boxes, pointer and key verbs, route, stale picture, last act (design 4, 5, 6.1; 13 cu7) --------
// A window 2560 px wide: the helper's picture is 1280 wide, so a picture point is doubled into window pixels. The window's
// frame starts at screen 100,50 (UIA boxes are screen pixels).

class RectUia extends FakeUia {
  /** runtimeId -> screen box; "42.0" is the window itself. */
  readonly boxes = new Map<string, UiaRect>();
  /** cu8: the program of each window, as the newer helper reports it (handle -> identity). */
  readonly info = new Map<string, UiaAppInfo>();
  async appInfo(win: UiaWindow): Promise<UiaAppInfo | undefined> {
    return this.info.get(win.handle);
  }
  override async snapshot(win: UiaWindow, opts: { maxNodes?: number } = {}): Promise<UiaSnapshot> {
    const s = await super.snapshot(win, opts);
    for (const n of s.nodes) {
      const b = this.boxes.get(n.runtimeId);
      if (b) n.rect = { ...b };
    }
    return s;
  }
}

function paintRig(mode: "allow" | "confirm" = "allow", approved = true, extra: Partial<DesktopDeps> = {}) {
  const uia = new RectUia();
  const w = new FakeWindowState({ handle: "0x77", title: "Paint - owner-holiday.png", className: "MSPaintApp", pid: 77, process: "mspaint" });
  w.rect = { w: 2560, h: 1440 };
  uia.shotSize = { w: 2560, h: 1440 };
  const save = w.add({ controlType: "Button", name: "Save", automationId: "SaveButton", patterns: ["Invoke"] });
  const ok = w.add({ controlType: "Button", name: "OK", automationId: "OkButton", patterns: ["Invoke"] });
  const search = w.add({ controlType: "Edit", name: "Search", automationId: "SearchBox", patterns: ["Value"] });
  const pwd = w.add({ controlType: "Edit", name: "Password", automationId: "Pwd", patterns: ["Value"], password: true });
  const canvas = w.add({ controlType: "Pane", className: "CanvasHost" });
  uia.addWindow(w);
  uia.boxes.set("42.0", { x: 100, y: 50, w: 2560, h: 1440 });
  uia.boxes.set(save.runtimeId, { x: 300, y: 150, w: 160, h: 60 }); // window 200,100 -> picture 100,50 80x30
  uia.boxes.set(ok.runtimeId, { x: 900, y: 650, w: 200, h: 80 }); // window 800,600 -> picture 400,300 100x40
  uia.boxes.set(search.runtimeId, { x: 1100, y: 150, w: 400, h: 60 }); // window 1000,100 -> picture 500,50
  uia.boxes.set(pwd.runtimeId, { x: 1100, y: 250, w: 400, h: 60 }); // window 1000,200 -> picture 500,100
  uia.boxes.set(canvas.runtimeId, { x: 100, y: 850, w: 2560, h: 640 }); // window 0,800 -> picture 0,400
  const asked: string[] = [];
  const steps: DesktopStep[] = [];
  const deps = {
    layer: () => uia,
    gate: () => ({ decision: mode, rule: `mode-${mode}`, mode: "operator" }),
    approve: async (q: { summary: string }) => (asked.push(q.summary), { approved }),
    record: (s: DesktopStep) => void steps.push(s),
    sleep,
    ...extra,
  };
  uia.info.set(w.win.handle, { exePath: "C:\\Windows\\System32\\mspaint.exe", name: "Paint" });
  const d = new DesktopDriver(deps);
  const q = { process: "mspaint" };
  const inputs = () => uia.calls.filter((c) => c.startsWith("input") || c.startsWith("act "));
  return { uia, w, d, q, asked, steps, inputs, save, ok, search, pwd, canvas };
}

test("cu7: snapshot with picture gives the text, one picture and every box in picture pixels; without it, today's answer", async () => {
  const t = paintRig();
  const plain = await t.d.snapshot(t.q);
  assert.equal("picture" in plain, false, "no picture unless asked");
  assert.equal("rects" in plain, false);
  assert.equal(t.uia.calls.some((c) => c.startsWith("capture")), false, "no picture taken for a plain snapshot");
  const s = await t.d.snapshot(t.q, { picture: true });
  assert.ok(s.picture, "one picture");
  assert.equal(s.picture!.w, 1280);
  assert.equal(s.picture!.h, 720);
  assert.equal(typeof s.picture!.jpeg, "string");
  assert.equal(t.uia.calls.filter((c) => c.startsWith("capture")).length, 1);
  const lineRef = (id: string) => new RegExp(`(e\\d+)[^\\n]*id=${id}\\b`).exec(s.text)?.[1];
  assert.deepEqual(s.rects![lineRef("SaveButton")!], { x: 100, y: 50, w: 80, h: 30 });
  assert.deepEqual(s.rects![lineRef("OkButton")!], { x: 400, y: 300, w: 100, h: 40 });
  assert.equal(s.rects!["e1"], undefined, "the window itself has no box in the list");
});

test("cu7: a click at a picture point lands at window pixels (x2), goes through the gate, and is the window's last act", async () => {
  const t = paintRig();
  await t.d.snapshot(t.q, { picture: true });
  const r = await t.d.act({ agentId: "a1", window: t.q, verb: "click", point: { x: 410, y: 310 } });
  assert.equal(r.ok, true, r.ok ? "" : `${r.code} ${r.message}`);
  assert.equal(r.verdict, "delivered");
  assert.deepEqual(t.inputs(), ["input click 820,620 left x1"]);
  assert.equal(t.asked.length, 0, "OK is not sensitive; Operator allows");
  const last = t.d.lastAct("0x77");
  assert.ok(last);
  assert.equal(last!.verb, "click");
  assert.deepEqual(last!.point, { x: 820, y: 620 });
  assert.deepEqual(last!.rect, { x: 800, y: 600, w: 200, h: 80 }, "the box of the control under the point, window pixels");
  assert.match(last!.label, /click/);
  assert.match(last!.label, /OK/);
  assert.ok(!Number.isNaN(Date.parse(last!.at)));
  assert.equal(t.steps.at(-1)!.result, "ok");
});

test("cu7: a click on Save under the point asks the owner in every mode; a no sends nothing", async () => {
  const t = paintRig("allow", false);
  await t.d.snapshot(t.q, { picture: true });
  const r = await t.d.act({ agentId: "a1", window: t.q, verb: "click", point: { x: 110, y: 60 } });
  assert.equal(r.ok, false);
  assert.equal(r.ok ? "" : r.code, "approval_denied");
  assert.equal(r.verdict, "denied");
  assert.equal(t.asked.length, 1);
  assert.match(t.asked[0]!, /Save/);
  assert.deepEqual(t.inputs(), [], "nothing was sent");
});

test("cu7: a pointer act with no named control under the point asks (fail closed): an unnamed pane, or only the window", async () => {
  const t = paintRig("allow", true);
  await t.d.snapshot(t.q, { picture: true });
  const onCanvas = await t.d.act({ agentId: "a1", window: t.q, verb: "click", point: { x: 640, y: 500 } });
  assert.equal(onCanvas.ok, true);
  assert.equal(t.asked.length, 1, "the unnamed canvas pane asks");
  assert.match(t.asked[0]!, /unnamed/);
  await t.d.snapshot(t.q, { picture: true });
  const nowhere = await t.d.act({ agentId: "a1", window: t.q, verb: "scroll", point: { x: 1000, y: 200 }, dy: 3 });
  assert.equal(nowhere.ok, true);
  assert.equal(t.asked.length, 2, "a point with only the window under it asks too");
  assert.deepEqual(t.inputs(), ["input click 1280,1000 left x1", "input scroll 2000,400 dy=3"]);
});

test("cu7: a point act with no picture, after another act, or after the window was resized answers screenshot_required", async () => {
  const t = paintRig();
  const none = await t.d.act({ agentId: "a1", window: t.q, verb: "click", point: { x: 410, y: 310 } });
  assert.equal(none.ok ? "" : none.code, "screenshot_required");
  assert.equal(none.verdict, "screenshot_required");
  await t.d.snapshot(t.q, { picture: true });
  assert.equal((await t.d.act({ agentId: "a1", window: t.q, verb: "click", point: { x: 410, y: 310 } })).ok, true);
  const again = await t.d.act({ agentId: "a1", window: t.q, verb: "click", point: { x: 410, y: 310 } });
  assert.equal(again.ok ? "" : again.code, "screenshot_required", "the last act may have changed the window");
  // capture_after brings a fresh picture with the answer: the next point act may use it
  await t.d.snapshot(t.q, { picture: true });
  const withPic = await t.d.act({ agentId: "a1", window: t.q, verb: "click", point: { x: 410, y: 310 }, captureAfter: true });
  assert.equal(withPic.ok, true);
  assert.ok(withPic.ok && withPic.picture, "capture_after returns the picture");
  assert.equal((await t.d.act({ agentId: "a1", window: t.q, verb: "double_click", point: { x: 410, y: 310 } })).ok, true);
  // the owner resized the window: the old picture no longer maps onto it
  await t.d.snapshot(t.q, { picture: true });
  t.uia.boxes.set("42.0", { x: 100, y: 50, w: 2000, h: 1440 });
  const resized = await t.d.act({ agentId: "a1", window: t.q, verb: "click", point: { x: 410, y: 310 } });
  assert.equal(resized.ok ? "" : resized.code, "screenshot_required");
  assert.deepEqual(t.inputs(), ["input click 820,620 left x1", "input click 820,620 left x1", "input click 820,620 left x2"]);
});

test("cu7: keys ctrl+s, alt+s, ctrl+enter and Enter count as Save/Send and ask; Enter in a search box and Tab do not", async () => {
  const t = paintRig("allow", true);
  for (const key of ["ctrl+s", "alt+s", "ctrl+Enter", "Enter"]) {
    const before = t.asked.length;
    const r = await t.d.act({ agentId: "a1", window: t.q, verb: "key", key });
    assert.equal(r.ok, true, `${key}: ${r.ok ? "" : r.message}`);
    assert.equal(t.asked.length, before + 1, `${key} asks`);
  }
  const searchRef = /(e\d+)[^\n]*id=SearchBox/.exec((await t.d.snapshot(t.q)).text)![1]!;
  const n = t.asked.length;
  assert.equal((await t.d.act({ agentId: "a1", window: t.q, verb: "key", key: "Enter", ref: searchRef })).ok, true);
  assert.equal((await t.d.act({ agentId: "a1", window: t.q, verb: "key", key: "Tab" })).ok, true);
  assert.equal(t.asked.length, n, "Enter in a search box and Tab do not ask");
  const batched = await t.d.act({ agentId: "a1", window: t.q, verb: "key", key: "ctrl+s", batched: true });
  assert.equal(batched.ok ? "" : batched.code, "sensitive_batched");
  assert.equal(batched.verdict, "stopped");
  assert.equal(t.asked.length, n, "a batched Save asks nothing");
});

test("cu7: type with a new line counts as Enter; a password field is never typed into; plain text goes through", async () => {
  const t = paintRig("allow", true);
  const snap = await t.d.snapshot(t.q);
  const ref = (id: string) => new RegExp(`(e\\d+)[^\\n]*id=${id}\\b`).exec(snap.text)![1]!;
  assert.equal((await t.d.act({ agentId: "a1", window: t.q, verb: "type", text: "hello" })).ok, true);
  assert.equal(t.asked.length, 0);
  assert.equal((await t.d.act({ agentId: "a1", window: t.q, verb: "type", text: "hello\n" })).ok, true);
  assert.equal(t.asked.length, 1, "a typed new line submits like Enter");
  await t.d.snapshot(t.q);
  const pw = await t.d.act({ agentId: "a1", window: t.q, verb: "type", text: "hunter2", ref: ref("Pwd") });
  assert.equal(pw.ok ? "" : pw.code, "uia_not_supported");
  assert.equal(t.inputs().length, 2, "nothing typed into the password field");
});

test("cu7: route foreground is not offered without the owner's yes; a window that refuses background input says route_refused", async () => {
  const t = paintRig();
  await t.d.snapshot(t.q, { picture: true });
  const fg = await t.d.act({ agentId: "a1", window: t.q, verb: "click", point: { x: 410, y: 310 }, route: "foreground" });
  assert.equal(fg.ok ? "" : fg.code, "foreground_needs_consent");
  assert.equal(fg.verdict, "needs_consent");
  assert.deepEqual(t.inputs(), []);
  t.w.backgroundRefused = "this app ignores background clicks";
  const bg = await t.d.act({ agentId: "a1", window: t.q, verb: "click", point: { x: 410, y: 310 } });
  assert.equal(bg.ok ? "" : bg.code, "background_unavailable");
  assert.equal(bg.verdict, "route_refused");
});

test("cu7: a ref target is sent as the element; drag goes from a point to a point; scroll and right click reach the layer", async () => {
  const t = paintRig("allow", true);
  const snap = await t.d.snapshot(t.q, { picture: true });
  const okRef = /(e\d+)[^\n]*id=OkButton/.exec(snap.text)![1]!;
  const byRef = await t.d.act({ agentId: "a1", window: t.q, verb: "click", ref: okRef });
  assert.equal(byRef.ok, true);
  assert.equal(byRef.ok && byRef.route, "uia_pattern", "an element with Invoke is clicked through its pattern");
  assert.deepEqual(t.d.lastAct("0x77")!.rect, { x: 800, y: 600, w: 200, h: 80 });
  await t.d.snapshot(t.q, { picture: true });
  assert.equal((await t.d.act({ agentId: "a1", window: t.q, verb: "drag", point: { x: 400, y: 300 }, to: { x: 450, y: 320 } })).ok, true);
  await t.d.snapshot(t.q, { picture: true });
  assert.equal((await t.d.act({ agentId: "a1", window: t.q, verb: "right_click", point: { x: 410, y: 310 } })).ok, true);
  assert.deepEqual(t.inputs(), [`input click ${t.ok.runtimeId} left x1`, `act invoke ${t.ok.runtimeId}`, "input drag 800,600 -> 900,640", "input click 820,620 right x1"]);
  assert.equal(t.uia.held.size, 0);
});

test("cu7: a pattern verb answers verdict delivered and is the last act too", async () => {
  const t = paintRig();
  const snap = await t.d.snapshot(t.q);
  const okRef = /(e\d+)[^\n]*id=OkButton/.exec(snap.text)![1]!;
  const r = await t.d.act({ agentId: "a1", window: t.q, verb: "invoke", ref: okRef });
  assert.equal(r.ok, true);
  assert.equal(r.verdict, "delivered");
  assert.equal(t.d.lastAct("0x77")!.verb, "invoke");
});

// --- cu8: the per-app approval and the separate foreground yes, through the driver (design 6.2; 11b Q4, Q8; 13 cu8) -----------

function consentRig(answers: ConsentChoice[] = []) {
  const asks: ConsentAsk[] = [];
  const queue = [...answers];
  const consent = new DesktopConsent({ store: memoryConsentStore(), ask: async (q) => (asks.push(q), { choice: queue.shift() ?? "mission" }), missionOf: (a) => (a === "a1" ? "m1" : a === "a2" ? "m2" : undefined) });
  return { asks, consent };
}

test("cu8: the first act of a mission on an app asks 'Let Kheira use Paint?' once; the next act and the act's own asks are unchanged", async () => {
  const c = consentRig();
  const t = paintRig("allow", true, { consent: c.consent });
  const snap = await t.d.snapshot(t.q);
  assert.equal(c.asks.length, 0, "a snapshot is not an act: no ask");
  const okRef = /(e\d+)[^\n]*id=OkButton/.exec(snap.text)![1]!;
  assert.equal((await t.d.act({ agentId: "a1", window: t.q, verb: "invoke", ref: okRef })).ok, true);
  assert.deepEqual(c.asks.map((a) => a.question), ["Let Kheira use Paint?"]);
  assert.equal((await t.d.act({ agentId: "a1", window: t.q, verb: "key", key: "Tab" })).ok, true);
  assert.equal(c.asks.length, 1, "the same mission does not ask again");
  assert.equal(t.asked.length, 0, "OK and Tab are not sensitive: no act ask either");
  assert.equal((await t.d.act({ agentId: "a1", window: t.q, verb: "key", key: "ctrl+s" })).ok, true);
  assert.equal(t.asked.length, 1, "Save still asks on its own: the app yes does not cover a sensitive act");
  assert.equal((await t.d.act({ agentId: "a2", window: t.q, verb: "key", key: "Tab" })).ok, true);
  assert.equal(c.asks.length, 2, "another mission asks");
});

test("cu8: a no to the app sends nothing and answers denied; the next act asks again", async () => {
  const c = consentRig(["no", "mission"]);
  const t = paintRig("allow", true, { consent: c.consent });
  const r = await t.d.act({ agentId: "a1", window: t.q, verb: "key", key: "Tab" });
  assert.equal(r.ok, false);
  assert.equal(r.ok ? "" : r.code, "approval_denied");
  assert.equal(r.verdict, "denied");
  assert.deepEqual(t.inputs(), [], "nothing was sent");
  assert.equal(t.steps.at(-1)!.result, "denied");
  assert.equal((await t.d.act({ agentId: "a1", window: t.q, verb: "key", key: "Tab" })).ok, true);
  assert.equal(c.asks.length, 2);
});

test("cu8: route foreground asks a second, separate yes per mission per app and then goes to the front", async () => {
  const c = consentRig();
  const t = paintRig("allow", true, { consent: c.consent });
  await t.d.snapshot(t.q, { picture: true });
  const fg = await t.d.act({ agentId: "a1", window: t.q, verb: "click", point: { x: 410, y: 310 }, route: "foreground" });
  assert.equal(fg.ok, true, fg.ok ? "" : `${fg.code} ${fg.message}`);
  assert.deepEqual(c.asks.map((a) => a.kind), ["use", "foreground"]);
  assert.ok(t.uia.calls.includes("front 0x77"), "the layer was asked for the foreground route");
  await t.d.snapshot(t.q, { picture: true });
  assert.equal((await t.d.act({ agentId: "a1", window: t.q, verb: "click", point: { x: 410, y: 310 }, route: "foreground" })).ok, true);
  assert.equal(c.asks.length, 2, "once per mission per app");
  await t.d.snapshot(t.q, { picture: true });
  assert.equal((await t.d.act({ agentId: "a1", window: t.q, verb: "click", point: { x: 410, y: 310 } })).ok, true);
  assert.equal(t.uia.calls.filter((x) => x.startsWith("front")).length, 2, "a background act stays in the background");
});

test("cu8: a no to foreground sends nothing; a pattern verb never takes route foreground", async () => {
  const c = consentRig(["mission", "no"]);
  const t = paintRig("allow", true, { consent: c.consent });
  await t.d.snapshot(t.q, { picture: true });
  const fg = await t.d.act({ agentId: "a1", window: t.q, verb: "click", point: { x: 410, y: 310 }, route: "foreground" });
  assert.equal(fg.ok ? "" : fg.code, "approval_denied");
  assert.deepEqual(t.inputs(), []);
  const snap = await t.d.snapshot(t.q);
  const okRef = /(e\d+)[^\n]*id=OkButton/.exec(snap.text)![1]!;
  const pat = await t.d.act({ agentId: "a1", window: t.q, verb: "invoke", ref: okRef, route: "foreground" });
  assert.equal(pat.ok ? "" : pat.code, "uia_not_supported");
  assert.equal(c.asks.length, 2, "no ask for a pattern verb on route foreground");
});

test("cu8: a shell, Kheira's own window and an elevated app are refused by the driver before any ask", async () => {
  const c = consentRig(["always", "always", "always"]);
  const t = paintRig("allow", true, { consent: c.consent });
  const cmd = new FakeWindowState({ handle: "0x88", title: "Command Prompt", className: "ConsoleWindowClass", pid: 88, process: "cmd" });
  cmd.add({ controlType: "Button", name: "OK", automationId: "OkButton", patterns: ["Invoke"] });
  t.uia.addWindow(cmd);
  const own = new FakeWindowState({ handle: "0x89", title: "Kheira beta · Operation - Google Chrome", className: "Chrome_WidgetWin_1", pid: 89, process: "chrome" });
  own.add({ controlType: "Button", name: "Approve", automationId: "approve", patterns: ["Invoke"] });
  t.uia.addWindow(own);
  for (const q of [{ process: "cmd" }, { process: "chrome" }]) {
    const r = await t.d.act({ agentId: "a1", window: q, verb: "key", key: "Tab" });
    assert.equal(r.ok ? "" : r.code, "app_refused", q.process);
  }
  t.w.elevated = true;
  const el = await t.d.act({ agentId: "a1", window: t.q, verb: "key", key: "Tab" });
  assert.equal(el.ok ? "" : el.code, "uia_elevated");
  assert.equal(c.asks.length, 0);
  assert.deepEqual(t.inputs(), []);
});

test("cu8: without a consent the driver keeps refusing foreground (needs_consent), as before cu8", async () => {
  const t = paintRig();
  await t.d.snapshot(t.q, { picture: true });
  const fg = await t.d.act({ agentId: "a1", window: t.q, verb: "click", point: { x: 410, y: 310 }, route: "foreground" });
  assert.equal(fg.ok ? "" : fg.code, "foreground_needs_consent");
});

test("cu8: a learned op is an act on its app: the first run of a mission asks once, a no runs nothing", async () => {
  const c = consentRig(["no", "mission"]);
  const t = rig("allow");
  const pad = t.uia.wins.find((w) => w.win.process === "Notepad")!;
  (t.uia as FakeUia & { appInfo?: unknown }).appInfo = async (w: UiaWindow) => (w.handle === pad.win.handle ? { aumid: "Microsoft.WindowsNotepad_8wekyb3d8bbwe!App", name: "Notepad" } : undefined);
  const runner = new DesktopOpRunner({ ...t.deps, consent: c.consent, ops: () => [padEcho] });
  const no = await runner.call({ agentId: "a1", app: "desktop:notepad", op: "pad_echo", args: { text: "hi" } });
  assert.equal(no.ok ? "" : no.code, "approval_denied");
  assert.equal(t.uia.calls.some((x) => x.startsWith("act ")), false, "nothing ran");
  assert.equal((await runner.call({ agentId: "a1", app: "desktop:notepad", op: "pad_echo", args: { text: "hi" } })).ok, true);
  assert.equal((await runner.call({ agentId: "a1", app: "desktop:notepad", op: "pad_echo", args: { text: "again" } })).ok, true);
  assert.deepEqual(c.asks.map((a) => a.question), ["Let Kheira use Notepad?", "Let Kheira use Notepad?"], "asked after the no, then not again");
});

// --- cu11: audit fields on desktop steps (design 6.1, 13 cu11) -----------------------------------------------------------

const sha256Hex = (data: string | Buffer): string => createHash("sha256").update(data).digest("hex");

test("cu11: click by picture point with captureAfter records app_id, verb, route, level, point, hashes, sensitive_class and ticket without plaintext target name", async () => {
  const t = paintRig("confirm", true, {
    approve: (async () => ({ approved: true, ticket_id: "tkt-42" })) as DesktopDeps["approve"],
  });
  const zoom = t.w.add({ controlType: "Button", name: "Zoom Canvas", automationId: "ZoomBtn", patterns: ["Invoke"] });
  t.uia.boxes.set(zoom.runtimeId, { x: 500, y: 350, w: 200, h: 80 }); // window 400,300 -> picture 200,150
  t.uia.info.set(t.w.win.handle, { aumid: "Microsoft.WindowsCalculator_8wekyb3d8bbwe!App", name: "Calculator" });

  const snap = await t.d.snapshot(t.q, { picture: true });
  assert.ok(snap.picture);
  const r = await t.d.act({ agentId: "a1", window: t.q, verb: "click", point: { x: 210, y: 160 }, captureAfter: true });
  assert.equal(r.ok, true, r.ok ? "" : `${r.code} ${r.message}`);
  assert.ok(r.ok && r.picture);

  const step = r.step as unknown as Record<string, unknown>;
  const json = JSON.stringify(step);
  assert.equal(step.app_id, "aumid:microsoft.windowscalculator_8wekyb3d8bbwe!app");
  assert.equal(step.verb, "click");
  assert.equal(step.route, "window_message");
  assert.equal(step.level, 3);
  assert.deepEqual(step.point, { x: 420, y: 320 });
  assert.equal(step.target_type, "Button");
  assert.equal(step.target_name_sha256, sha256Hex("Zoom Canvas"));
  assert.equal(json.includes("Zoom Canvas"), false, "plaintext target name must not be stored in step");
  assert.equal(step.sensitive_class, "none");
  assert.equal(step.approval_ticket_id, "tkt-42");
  assert.equal(step.before_shot_sha256, sha256Hex(Buffer.from(snap.picture!.jpeg, "base64")));
  assert.equal(step.after_shot_sha256, sha256Hex(Buffer.from(r.picture!.jpeg, "base64")));
});

test("cu11: type act by ref records ref and chars count, never the typed text", async () => {
  const t = paintRig("allow", true);
  const snap = await t.d.snapshot(t.q);
  const searchRef = /(e\d+)[^\n]*id=SearchBox/.exec(snap.text)![1]!;
  const secret = "super-secret-typed-text-99";
  const r = await t.d.act({ agentId: "a1", window: t.q, verb: "type", ref: searchRef, text: secret });
  assert.equal(r.ok, true, r.ok ? "" : `${r.code} ${r.message}`);

  const step = r.step as unknown as Record<string, unknown>;
  assert.equal(step.app_id, "exe:c:\\windows\\system32\\mspaint.exe");
  assert.equal(step.verb, "type");
  assert.equal(step.ref, searchRef);
  assert.equal(step.chars, 26);
  assert.equal(JSON.stringify(step).includes(secret), false, "raw typed text must never appear in step");
});

test("cu11: denied sensitive control records sensitive_class and approval_ticket_id without plaintext control name", async () => {
  const t = paintRig("allow", false, {
    approve: (async () => ({ approved: false, ticket_id: "tkt-del-1" })) as DesktopDeps["approve"],
  });
  const del = t.w.add({ controlType: "Button", name: "Delete", automationId: "DelBtn", patterns: ["Invoke"] });
  t.uia.boxes.set(del.runtimeId, { x: 700, y: 150, w: 160, h: 60 }); // window 600,100 -> picture 300,50
  await t.d.snapshot(t.q, { picture: true });

  const r = await t.d.act({ agentId: "a1", window: t.q, verb: "click", point: { x: 310, y: 60 } });
  assert.equal(r.ok, false);
  const step = (r as { step?: DesktopStep }).step as unknown as Record<string, unknown>;
  assert.ok(step);
  assert.equal(step.result, "denied");
  assert.equal(typeof step.sensitive_class, "string");
  assert.notEqual(step.sensitive_class, "none");
  assert.equal(step.approval_ticket_id, "tkt-del-1");
  assert.equal(JSON.stringify(step).includes("Delete"), false, "plaintext control name must not appear in step");
});

test("cu11: DesktopOpRunner.call records app_id, approval_ticket_id, sensitive_class, route and level on the step", async () => {
  const t = rig("confirm", true);
  const pad = t.uia.wins.find((w) => w.win.process === "Notepad")!;
  (t.uia as FakeUia & { appInfo?: unknown }).appInfo = async (w: UiaWindow) =>
    w.handle === pad.win.handle ? { exePath: "C:\\Windows\\notepad.exe", name: "Notepad" } : undefined;
  const runner = new DesktopOpRunner({
    ...t.deps,
    approve: (async () => ({ approved: true, ticket_id: "tkt-op-9" })) as DesktopDeps["approve"],
    ops: () => [padEcho],
  });
  const r = await runner.call({ agentId: "a1", app: "desktop:notepad", op: "pad_echo", args: { text: "op-secret-text" } });
  assert.equal(r.ok, true, r.ok ? "" : `${r.code} ${r.message}`);

  const step = r.step as unknown as Record<string, unknown>;
  assert.equal(step.app_id, "exe:c:\\windows\\notepad.exe");
  assert.equal(step.approval_ticket_id, "tkt-op-9");
  assert.equal(step.sensitive_class, "none");
  assert.equal(step.route, "uia_pattern");
  assert.equal(step.level, 4);
  assert.equal(JSON.stringify(step).includes("op-secret-text"), false);
});

// --- v1.4.0 cu27: one exact window (Hermes's target rule) ---------------------------------------------------------------
// docs/v1.4.0/cu26-hermes-vs-kheira-computer-use.md E2 "Two matching windows"; cu20 B2: two Calculators, one title, one pid.

/** Two Calculators as on Ryzen (cu20 B2): the same title and the same pid, two handles. The title carries owner text. */
function twoCalculators() {
  const uia = new FakeUia();
  const a = uia.addWindow(fakeCalculator());
  const b = uia.addWindow(fakeCalculator());
  a.win = { ...a.win, handle: "6620954", title: "Calculator - owner-tax-2026" };
  b.win = { ...b.win, handle: "1313890", title: "Calculator - owner-tax-2026" };
  uia.addWindow(fakeNotepad());
  const gates: boolean[] = [];
  const deps = {
    layer: () => uia,
    gate: (info: { state_changing: boolean }) => (gates.push(info.state_changing), { decision: "allow" as const, rule: "mode-allow", mode: "operator" }),
    approve: async () => ({ approved: true }),
    record: () => undefined,
    sleep,
  };
  const display = (w: FakeWindowState) => w.nodes.find((n) => n.automationId === "CalculatorResults")!.name;
  return { uia, a, b, gates, deps, display };
}

test("cu27 (1): desktop_snapshot's answer carries the window handle", async () => {
  const t = rig("allow");
  const s = await new DesktopDriver(t.deps).snapshot({ cls: "Notepad" });
  assert.equal(s.window.handle, "200");
  assert.match(s.text.split("\n")[0]!, /handle 200\b/, "the first line names the handle the model passes back");
});

test("cu27 (2): window {handle} matches only that window, even when another has the same title and pid", async () => {
  const t = twoCalculators();
  const d = new DesktopDriver(t.deps);
  const s = await d.snapshot({ handle: "1313890" });
  assert.equal(s.window.handle, "1313890");
  const r = await d.act({ agentId: "a1", window: { handle: "1313890" }, verb: "invoke", locator: { id: "num7Button" } });
  assert.equal(r.ok, true, r.ok ? "" : r.message);
  assert.equal(t.display(t.b), "Display is 7", "the named window changed");
  assert.equal(t.display(t.a), "Display is 0", "the other one did not");
  // a handle with a name that also fits both still means only that handle
  const r2 = await d.act({ agentId: "a1", window: { handle: "6620954", name: "Calculator" }, verb: "invoke", locator: { id: "num3Button" } });
  assert.equal(r2.ok, true, r2.ok ? "" : r2.message);
  assert.equal(t.display(t.a), "Display is 3");
  assert.equal(t.display(t.b), "Display is 7");
  // a handle no window has: no window, nothing sent
  const gone = await d.act({ agentId: "a1", window: { handle: "999" }, verb: "invoke", locator: { id: "num1Button" } });
  assert.equal(gone.ok, false);
  if (!gone.ok) assert.equal(gone.code, "uia_no_window");
});

test("cu27 (3): a query matching two windows answers uia_ambiguous_window with both handles and processes, titles hidden, and acts on neither", async () => {
  const t = twoCalculators();
  const d = new DesktopDriver(t.deps);
  const r = await d.act({ agentId: "a1", window: { name: "Calculator" }, verb: "invoke", locator: { id: "num7Button" } });
  assert.equal(r.ok, false);
  if (!r.ok) {
    assert.equal(r.code, "uia_ambiguous_window");
    assert.equal(r.verdict, "failed");
    assert.match(r.message, /6620954/);
    assert.match(r.message, /1313890/);
    assert.match(r.message, /ApplicationFrameHost/);
    assert.equal(r.message.includes("owner-tax-2026"), false, "window titles are the owner's: hidden");
  }
  assert.equal(t.uia.calls.some((c) => c.startsWith("act")), false, "nothing sent");
  assert.deepEqual([t.display(t.a), t.display(t.b)], ["Display is 0", "Display is 0"]);
  assert.deepEqual(t.gates, [], "nothing asked");
  await assert.rejects(d.snapshot({ process: "ApplicationFrameHost" }), (e: unknown) => {
    const x = e as { code?: string; message?: string };
    return x.code === "uia_ambiguous_window" && /6620954/.test(x.message ?? "") && /1313890/.test(x.message ?? "") && !(x.message ?? "").includes("owner-tax-2026");
  });
});

test("cu27 (4): a query matching one window works as today", async () => {
  const t = rig("allow");
  const d = new DesktopDriver(t.deps);
  const s = await d.snapshot({ name: "Calculator" });
  assert.equal(s.window.handle, "100");
  const r = await d.act({ agentId: "a1", window: { name: "Calculator" }, verb: "invoke", locator: { id: "num7Button" } });
  assert.equal(r.ok, true, r.ok ? "" : r.message);
  assert.ok(t.uia.calls.some((c) => c.startsWith("act invoke")));
});
