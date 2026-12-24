// The desktop op runner and the snapshot/act driver, with the trust gate and approvals, over the stub layer.
import { test } from "node:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { FakeUia, FakeWindowState, fakeCalculator, fakeNotepad } from "./fake.ts";
import { UiaError, type UiaRect, type UiaSnapshot, type UiaWindow } from "./types.ts";
import { DesktopDriver, DesktopOpRunner, isDesktopApp, type DesktopDeps, type DesktopStep } from "./driver.ts";
import type { UiaAppInfo } from "./consent.ts";
import type { UiaOpLike } from "./replay.ts";

const calcRead: UiaOpLike = { name: "read_display", description: "Read the calculator display", params: {}, uia: { window: { name: "Calculator" }, steps: [{ verb: "readname", id: "CalculatorResults" }] } };
const padEcho: UiaOpLike = {
  name: "pad_echo",
  description: "Type a line into a scratch tab",
  params: { text: { type: "string", required: true } },
  uia: { window: { cls: "Notepad" }, scratch: { controlType: "TabItem" }, steps: [{ verb: "invoke", id: "AddButton", creates: true }, { verb: "setvalue", type: "Document", value: "{{text}}" }, { verb: "readvalue", type: "Document" }, { verb: "close_created" }] },
};
const sleep = async () => undefined;
/** What the layer was asked beyond finding the window and its rights (the fixed refusals look at those first): nothing, when an act was stopped. */
const beyondLookup = (uia: FakeUia) => uia.calls.filter((c) => c !== "windows" && c !== "isElevated");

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
  assert.deepEqual(beyondLookup(t.uia), []);
  assert.equal(t.steps[0]!.result, "denied");
  const ok = rig("confirm", true);
  assert.equal((await ok.runner.call({ agentId: "a1", app: "desktop:calculator", op: "read_display" })).ok, true);
});

test("a drafted mode does not run the op", async () => {
  const t = rig("draft");
  const r = await t.runner.call({ agentId: "a1", app: "desktop:calculator", op: "read_display" });
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.code, "mode_drafted");
  assert.deepEqual(beyondLookup(t.uia), []);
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

// --- cu3: a desktop act on Delete / Buy / Send / Save / Upload is classed with the web panes' words (design 6.1, 13 cu3) -----------
// Since cu40 the class only goes to the gate and the audit row: an ask happens only when the gate answers "confirm", one per act.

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
const asksOf = (m: (typeof MODES)[number]): number => (m.decision === "confirm" ? 1 : 0);
/** The class the last step was recorded with. */
const lastClass = (t: { steps: DesktopStep[] }) => t.steps.at(-1)!.sensitive_class;
/** A no from the owner stops the act in a mode that confirms; in the others nobody is asked, so it runs. */
function checkNo(m: (typeof MODES)[number], r: { ok: boolean; code?: string }, no: ReturnType<typeof modeRig>) {
  assert.equal(r.ok ? "ran" : r.code, m.decision === "confirm" ? "approval_denied" : "ran");
  assert.equal(no.asked.length, asksOf(m));
  assert.equal(no.acts().length, m.decision === "confirm" ? 0 : 1);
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
    test(`${m.label}: invoke on a Button named ${word} ${m.decision === "confirm" ? "asks once, and a no stops it" : "runs without an ask"}, and the step keeps its class`, async () => {
      const t = modeRig(m, true, [{ name: word, id: "ctl1" }]);
      const r = await new DesktopDriver(t.deps).act({ agentId: "a1", window: { name: "Calculator" }, verb: "invoke", locator: { id: "ctl1" } });
      assert.equal(r.ok, true, r.ok ? "" : r.message);
      assert.equal(t.asked.length, asksOf(m), word);
      if (m.decision === "confirm") assert.match(t.asked[0]!, new RegExp(word));
      assert.notEqual(lastClass(t) ?? "none", "none");
      assert.equal(t.acts().length, 1);
      const no = modeRig(m, false, [{ name: word, id: "ctl1" }]);
      const d = await new DesktopDriver(no.deps).act({ agentId: "a1", window: { name: "Calculator" }, verb: "invoke", locator: { id: "ctl1" } });
      checkNo(m, d, no);
    });

    test(`${m.label}: a learned op whose step names ${word} ${m.decision === "confirm" ? "asks once" : "runs without an ask"}, and its step keeps the class`, async () => {
      const t = modeRig(m);
      const op: UiaOpLike = { name: "do_it", description: "Press a button", params: {}, uia: { window: { name: "Calculator" }, steps: [{ verb: "invoke", name: word, type: "Button" }] } };
      const uia = t.uia;
      uia.wins[0]!.add({ controlType: "Button", name: word, automationId: "ctl1", patterns: ["Invoke"] });
      const runner = new DesktopOpRunner({ ...t.deps, ops: () => [op] });
      const r = await runner.call({ agentId: "a1", app: "desktop:calculator", op: "do_it" });
      assert.equal(r.ok, true, r.ok ? "" : r.message);
      assert.equal(t.asked.length, asksOf(m));
      assert.notEqual(lastClass(t) ?? "none", "none");
      const no = modeRig(m, false);
      no.uia.wins[0]!.add({ controlType: "Button", name: word, automationId: "ctl1", patterns: ["Invoke"] });
      const d = await new DesktopOpRunner({ ...no.deps, ops: () => [op] }).call({ agentId: "a1", app: "desktop:calculator", op: "do_it" });
      checkNo(m, d, no);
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

  test(`${m.label}: a control with no name and no AutomationId counts as an unknown submit, for an act and for an op step`, async () => {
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
    assert.equal(t.asked.length - asked0, asksOf(m));
    assert.equal(lastClass(t), "submit_unknown_form");
    const op: UiaOpLike = { name: "blind", description: "Press a button", params: {}, uia: { window: { name: "Calculator" }, steps: [{ verb: "invoke", type: "Button" }] } };
    const t2 = modeRig(m);
    t2.uia.wins[0]!.add({ controlType: "Button", patterns: ["Invoke"] });
    await new DesktopOpRunner({ ...t2.deps, ops: () => [op] }).call({ agentId: "a1", app: "desktop:calculator", op: "blind" });
    assert.equal(t2.asked.length, asksOf(m));
    assert.equal(lastClass(t2), "submit_unknown_form");
  });
}

test("gate: every word the classifier lists reaches the step's class, for an act and for an op step, and nobody is asked", async () => {
  const words = classifierWords();
  for (const word of words) {
    for (const name of [word, `${word[0]!.toUpperCase()}${word.slice(1)}`]) {
      const t = modeRig(MODES[1], true, [{ name, id: "ctl1" }]);
      const r = await new DesktopDriver(t.deps).act({ agentId: "a1", window: { name: "Calculator" }, verb: "invoke", locator: { id: "ctl1" } });
      assert.equal(r.ok, true, r.ok ? "" : r.message);
      assert.notEqual(lastClass(t) ?? "none", "none", `act on a control named "${name}" has no class`);
      const t2 = modeRig(MODES[1], true, [{ name, id: "ctl1" }]);
      const op: UiaOpLike = { name: "do_it", description: "Press a button", params: {}, uia: { window: { name: "Calculator" }, steps: [{ verb: "invoke", name, type: "Button" }] } };
      await new DesktopOpRunner({ ...t2.deps, ops: () => [op] }).call({ agentId: "a1", app: "desktop:calculator", op: "do_it" });
      assert.notEqual(lastClass(t2) ?? "none", "none", `op step on a control named "${name}" has no class`);
      assert.deepEqual([...t.asked, ...t2.asked], []);
    }
  }
});

test("an AutomationId in camel case (DeleteButton) is read as words", async () => {
  const t = modeRig(MODES[1], true, [{ id: "DeleteButton" }, { name: "Delete", id: "ctl1" }]);
  const d = new DesktopDriver(t.deps);
  const classes: unknown[] = [];
  for (const id of ["DeleteButton", "ctl1"]) {
    const r = await d.act({ agentId: "a1", window: { name: "Calculator" }, verb: "invoke", locator: { id } });
    assert.equal(r.ok, true, r.ok ? "" : r.message);
    classes.push(lastClass(t));
  }
  assert.notEqual(classes[0] ?? "none", "none");
  assert.equal(classes[0], classes[1], "the same class as a control named Delete");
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

test("cu7: a click on Save under the point is sent without an ask and recorded as a send", async () => {
  const t = paintRig("allow", false);
  await t.d.snapshot(t.q, { picture: true });
  const r = await t.d.act({ agentId: "a1", window: t.q, verb: "click", point: { x: 110, y: 60 } });
  assert.equal(r.verdict, "delivered", r.ok ? "" : r.message);
  assert.deepEqual(t.asked, []);
  assert.deepEqual(t.inputs(), ["input click 220,120 left x1"]);
  assert.equal(lastClass(t), "send");
});

test("cu7: a pointer act with no named control under the point is recorded as an unknown submit, no ask: an unnamed pane, or only the window", async () => {
  const t = paintRig("allow", false);
  await t.d.snapshot(t.q, { picture: true });
  const onCanvas = await t.d.act({ agentId: "a1", window: t.q, verb: "click", point: { x: 640, y: 500 } });
  assert.equal(onCanvas.verdict, "delivered");
  assert.equal(lastClass(t), "submit_unknown_form", "the unnamed canvas pane");
  assert.match(t.d.lastAct("0x77")!.label, /unnamed/);
  await t.d.snapshot(t.q, { picture: true });
  const nowhere = await t.d.act({ agentId: "a1", window: t.q, verb: "scroll", point: { x: 1000, y: 200 }, dy: 3 });
  assert.equal(nowhere.verdict, "delivered");
  assert.equal(lastClass(t), "submit_unknown_form", "a point with only the window under it");
  assert.deepEqual(t.asked, []);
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

test("cu7: keys ctrl+s, alt+s, ctrl+enter and Enter are recorded as a submit; Enter in a search box and Tab are not; none asks", async () => {
  const t = paintRig("allow", false);
  for (const key of ["ctrl+s", "alt+s", "ctrl+Enter", "Enter"]) {
    const r = await t.d.act({ agentId: "a1", window: t.q, verb: "key", key });
    assert.equal(r.verdict, "delivered", `${key}: ${r.ok ? "" : r.message}`);
    assert.equal(lastClass(t), "submit_unknown_form", key);
  }
  const searchRef = /(e\d+)[^\n]*id=SearchBox/.exec((await t.d.snapshot(t.q)).text)![1]!;
  assert.equal((await t.d.act({ agentId: "a1", window: t.q, verb: "key", key: "Enter", ref: searchRef })).ok, true);
  assert.equal(lastClass(t), "none", "Enter in a search box");
  assert.equal((await t.d.act({ agentId: "a1", window: t.q, verb: "key", key: "Tab" })).ok, true);
  assert.equal(lastClass(t), "none", "Tab");
  assert.deepEqual(t.asked, []);
});

test("cu7: type with a new line counts as Enter; a password field is never typed into; plain text goes through", async () => {
  const t = paintRig("allow", false);
  const snap = await t.d.snapshot(t.q);
  const ref = (id: string) => new RegExp(`(e\\d+)[^\\n]*id=${id}\\b`).exec(snap.text)![1]!;
  assert.equal((await t.d.act({ agentId: "a1", window: t.q, verb: "type", text: "hello" })).ok, true);
  assert.equal(lastClass(t), "none");
  assert.equal((await t.d.act({ agentId: "a1", window: t.q, verb: "type", text: "hello\n" })).ok, true);
  assert.equal(lastClass(t), "submit_unknown_form", "a typed new line submits like Enter");
  assert.deepEqual(t.asked, []);
  await t.d.snapshot(t.q);
  const pw = await t.d.act({ agentId: "a1", window: t.q, verb: "type", text: "hunter2", ref: ref("Pwd") });
  assert.equal(pw.ok ? "" : pw.code, "uia_not_supported");
  assert.equal(t.inputs().length, 2, "nothing typed into the password field");
});

test("cu7: a window that refuses background input says route_refused", async () => {
  const t = paintRig();
  await t.d.snapshot(t.q, { picture: true });
  t.w.backgroundRefused = "this app ignores background clicks";
  const bg = await t.d.act({ agentId: "a1", window: t.q, verb: "click", point: { x: 410, y: 310 } });
  assert.equal(bg.ok ? "" : bg.code, "background_unavailable");
  assert.equal(bg.verdict, "route_refused");
  assert.deepEqual(t.inputs(), []);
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

// --- cu8: route foreground and the fixed refusals through the driver (design 6.3; 11b Q4, Q8; 13 cu8); the per-app ask went with cu40 ---

test("cu8: route foreground goes to the front; a background act after it stays in the background", async () => {
  const t = paintRig("allow", false);
  for (const route of ["foreground", "background"] as const) {
    await t.d.snapshot(t.q, { picture: true });
    assert.equal((await t.d.act({ agentId: "a1", window: t.q, verb: "click", point: { x: 410, y: 310 }, route })).verdict, "delivered", route);
    assert.equal(t.uia.calls.filter((x) => x.startsWith("front")).length, 1, route);
  }
  assert.deepEqual(t.inputs(), ["input click 820,620 left x1 system", "input click 820,620 left x1"]);
});

test("cu8: a pattern verb never takes route foreground", async () => {
  const t = paintRig("allow", false);
  const okRef = /(e\d+)[^\n]*id=OkButton/.exec((await t.d.snapshot(t.q)).text)![1]!;
  const pat = await t.d.act({ agentId: "a1", window: t.q, verb: "invoke", ref: okRef, route: "foreground" });
  assert.equal(pat.ok ? "" : pat.code, "uia_not_supported");
  assert.deepEqual(t.inputs(), []);
});

test("cu8: a shell, Kheira's own window and an elevated app are refused by the driver before the gate, even when the owner would say yes", async () => {
  const t = paintRig("confirm", true);
  const cmd = new FakeWindowState({ handle: "0x88", title: "Command Prompt", className: "ConsoleWindowClass", pid: 88, process: "cmd" });
  cmd.add({ controlType: "Button", name: "OK", automationId: "OkButton", patterns: ["Invoke"] });
  t.uia.addWindow(cmd);
  const own = new FakeWindowState({ handle: "0x89", title: "Kheira beta · Operation - Google Chrome", className: "Chrome_WidgetWin_1", pid: 89, process: "chrome" });
  own.add({ controlType: "Button", name: "Approve", automationId: "approve", patterns: ["Invoke"] });
  t.uia.addWindow(own);
  for (const q of [{ process: "cmd" }, { process: "chrome" }]) {
    const r = await t.d.act({ agentId: "a1", window: q, verb: "key", key: "Tab" });
    assert.equal(r.ok ? "" : r.code, "app_refused", q.process);
    assert.equal(r.verdict, "denied");
    assert.equal(t.steps.at(-1)!.rule, "fixed-refusal");
  }
  t.w.elevated = true;
  const el = await t.d.act({ agentId: "a1", window: t.q, verb: "key", key: "Tab" });
  assert.equal(el.ok ? "" : el.code, "uia_elevated");
  assert.deepEqual(t.asked, []);
  assert.deepEqual(t.inputs(), []);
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
  const t = paintRig("confirm", false, {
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

// --- v1.4.0 cu40: no owner ask before a desktop act (the trust gate and the fixed refusals stay) ----
// approve answers no in every rig here: an ask would stop the act and show in t.asked.

const cu40Rig = (extra: Partial<DesktopDeps> = {}, mode: "allow" | "confirm" = "allow") => {
  const t = paintRig(mode, false, extra);
  // Save is at picture 100,50 already; the others stand in a row at window 200,300 -> picture 100,150
  const at: Record<string, { x: number; y: number }> = { Save: { x: 110, y: 60 } };
  ["Delete", "Send", "Buy", "Upload"].forEach((name, i) => {
    const n = t.w.add({ controlType: "Button", name, automationId: `ctl${name}`, patterns: ["Invoke"] });
    t.uia.boxes.set(n.runtimeId, { x: 300 + i * 200, y: 350, w: 160, h: 60 });
    at[name] = { x: 110 + i * 100, y: 160 };
  });
  return { ...t, at };
};
type ActAnswer = Awaited<ReturnType<DesktopDriver["act"]>>;
const delivered = (r: ActAnswer, what = "") => assert.equal(r.verdict, "delivered", `${what} ${r.ok ? "" : `${r.code} ${r.message}`}`);
/** The step says what kind of act it was, and that nobody was asked. */
const auditedUnasked = (s: DesktopStep, what: string) => {
  assert.equal(s.result, "ok", what);
  assert.ok(s.sensitive_class && s.sensitive_class !== "none", `${what}: sensitive_class ${s.sensitive_class}`);
  assert.equal(s.approval_ticket_id, undefined, what);
};

for (const name of ["Save", "Delete", "Send", "Buy", "Upload"]) {
  test(`cu40: invoke and click on ${name} are sent without an ask and the step keeps its class`, async () => {
    const t = cu40Rig();
    delivered(await t.d.act({ agentId: "a1", window: t.q, verb: "invoke", locator: { name } }), `invoke ${name}`);
    auditedUnasked(t.steps.at(-1)!, `invoke ${name}`);
    await t.d.snapshot(t.q, { picture: true });
    delivered(await t.d.act({ agentId: "a1", window: t.q, verb: "click", point: t.at[name]! }), `click ${name}`);
    auditedUnasked(t.steps.at(-1)!, `click ${name}`);
    const rt = t.w.nodes.find((n) => n.name === name)!.runtimeId;
    assert.deepEqual(t.inputs(), [`act invoke ${rt}`, `input click ${t.at[name]!.x * 2},${t.at[name]!.y * 2} left x1`]);
    assert.deepEqual(t.asked, []);
  });
}

test("cu40: ctrl+s, alt+s, ctrl+Enter, Enter and a typed new line are sent without an ask", async () => {
  const t = cu40Rig();
  const acts = [...["ctrl+s", "alt+s", "ctrl+Enter", "Enter"].map((key) => ({ verb: "key" as const, key })), { verb: "type" as const, text: "hello\n" }];
  for (const a of acts) {
    delivered(await t.d.act({ agentId: "a1", window: t.q, ...a }), JSON.stringify(a));
    auditedUnasked(t.steps.at(-1)!, JSON.stringify(a));
  }
  assert.deepEqual(t.inputs(), ["input key 11+53", "input key 12+53", "input key 11+0d", "input key 0d", "input type 6"]);
  assert.deepEqual(t.asked, []);
});

test("cu40: a click on an unnamed pane is sent without an ask", async () => {
  const t = cu40Rig();
  await t.d.snapshot(t.q, { picture: true });
  delivered(await t.d.act({ agentId: "a1", window: t.q, verb: "click", point: { x: 640, y: 500 } }));
  auditedUnasked(t.steps.at(-1)!, "unnamed pane");
  assert.deepEqual(t.inputs(), ["input click 1280,1000 left x1"]);
  assert.deepEqual(t.asked, []);
});

const pressOp = (window: UiaOpLike["uia"]["window"], name: string): UiaOpLike => ({ name: "do_it", description: "Press a button", params: {}, uia: { window, steps: [{ verb: "invoke", name, type: "Button" }] } });

test("cu40: a learned op with a Send step runs without an ask and its step keeps the class", async () => {
  const t = modeRig(MODES[1], false, [{ name: "Send", id: "ctl1" }]);
  const runner = new DesktopOpRunner({ ...t.deps, ops: () => [pressOp({ name: "Calculator" }, "Send")] });
  const r = await runner.call({ agentId: "a1", app: "desktop:calculator", op: "do_it" });
  assert.equal(r.ok, true, r.ok ? "" : `${r.code} ${r.message}`);
  auditedUnasked(t.steps.at(-1)!, "op with a Send step");
  assert.equal(t.acts().length, 1);
  assert.deepEqual(t.asked, []);
});

test("cu40: route foreground without a consent dep goes to the front, no ask", async () => {
  const t = cu40Rig();
  await t.d.snapshot(t.q, { picture: true });
  delivered(await t.d.act({ agentId: "a1", window: t.q, verb: "click", point: { x: 410, y: 310 }, route: "foreground" }));
  assert.ok(t.uia.calls.includes("front 0x77"));
  assert.deepEqual(t.inputs(), ["input click 820,620 left x1 system"]);
  assert.deepEqual(t.asked, []);
});

test("cu40: a draft gate still drafts a Save click and sends nothing", async () => {
  const t = cu40Rig({ gate: () => ({ decision: "draft", rule: "mode-draft" }) });
  await t.d.snapshot(t.q, { picture: true });
  const r = await t.d.act({ agentId: "a1", window: t.q, verb: "click", point: t.at.Save! });
  assert.equal(r.ok ? "" : r.code, "mode_drafted");
  assert.equal(r.verdict, "drafted");
  assert.deepEqual(t.inputs(), []);
  assert.deepEqual(t.asked, []);
});

test("cu40: a confirm gate still asks once for a Save click, and a no sends nothing", async () => {
  const t = cu40Rig({}, "confirm");
  await t.d.snapshot(t.q, { picture: true });
  const r = await t.d.act({ agentId: "a1", window: t.q, verb: "click", point: t.at.Save! });
  assert.equal(r.ok ? "" : r.code, "approval_denied");
  assert.equal(t.asked.length, 1);
  assert.deepEqual(t.inputs(), []);
});

// The fixed refusals need no consent dep: the driver and the op runner refuse on their own, and nobody is asked.
for (const c of [
  { what: "a cmd window", code: "app_refused", win: { title: "Command Prompt", className: "ConsoleWindowClass", process: "cmd" } },
  { what: "Kheira's own page", code: "app_refused", win: { title: "Kheira beta · Operation - Google Chrome", className: "Chrome_WidgetWin_1", process: "chrome" } },
  { what: "an elevated window", code: "uia_elevated", win: { title: "Tool", className: "ToolWnd", process: "tool" }, elevated: true },
  { what: "a UAC prompt on the screen", code: "secure_desktop", win: { title: "Tool", className: "ToolWnd", process: "tool" }, uac: true },
]) {
  for (const by of ["driver", "op runner"]) {
    test(`cu40: without a consent dep the ${by} refuses ${c.what} with ${c.code}, nothing sent, no ask`, async () => {
      const t = modeRig(MODES[1], false);
      const w = t.uia.addWindow(new FakeWindowState({ handle: "0x88", pid: 88, ...c.win }));
      w.add({ controlType: "Button", name: "OK", automationId: "OkButton", patterns: ["Invoke"] });
      w.elevated = c.elevated === true;
      t.uia.consentPrompt = c.uac === true;
      const window = { process: c.win.process };
      const r =
        by === "driver"
          ? await new DesktopDriver(t.deps).act({ agentId: "a1", window, verb: "invoke", locator: { name: "OK" } })
          : await new DesktopOpRunner({ ...t.deps, ops: () => [pressOp(window, "OK")] }).call({ agentId: "a1", app: `desktop:${c.win.process}`, op: "do_it" });
      assert.equal(r.ok ? "ran" : r.code, c.code, r.ok ? "" : r.message);
      assert.deepEqual(t.uia.calls.filter((x) => /^(act|input|front)/.test(x)), []);
      assert.deepEqual(t.asked, []);
    });
  }
}

test("cu40: route foreground while the owner is at the keyboard answers user_active and sends nothing", async () => {
  const t = cu40Rig();
  await t.d.snapshot(t.q, { picture: true });
  t.uia.ownerIdleMs = 400;
  const r = await t.d.act({ agentId: "a1", window: t.q, verb: "click", point: { x: 410, y: 310 }, route: "foreground" });
  assert.equal(r.ok ? "" : r.code, "user_active");
  assert.deepEqual(t.uia.calls.filter((x) => /^(act|input|front)/.test(x)), []);
});

test("cu40: type and key into a password field are refused on route foreground too", async () => {
  const t = cu40Rig();
  const ref = /(e\d+)[^\n]*id=Pwd\b/.exec((await t.d.snapshot(t.q)).text)![1]!;
  for (const a of [{ verb: "type" as const, text: "hunter2" }, { verb: "key" as const, key: "a" }]) {
    const r = await t.d.act({ agentId: "a1", window: t.q, ref, route: "foreground", ...a });
    assert.equal(r.ok ? "" : r.code, "uia_not_supported", a.verb);
    assert.match(r.ok ? "" : r.message, /password/);
  }
  assert.deepEqual(t.uia.calls.filter((x) => /^(act|input|front)/.test(x)), []);
  assert.deepEqual(t.asked, []);
});

// Route foreground is the real mouse and keyboard (system input, level 1): it reaches a window that takes no background input.

const refOf = (text: string, id: string) => new RegExp(`(e\\d+)[^\\n]*id=${id}\\b`).exec(text)![1]!;
const sent = (uia: FakeUia) => uia.calls.filter((x) => /^(act|input|front)/.test(x));
const okPoint = { x: 410, y: 310 };
const searchPoint = { x: 510, y: 60 }; // window 1020,120
/** The act was system input, and the answer and the step both say so. */
const bySystem = (r: ActAnswer, what: string) => {
  delivered(r, what);
  assert.ok(r.ok);
  assert.deepEqual([r.route, r.step.route, r.step.level], ["system_input", "system_input", 1], what);
};

for (const c of [
  { act: { verb: "click", point: okPoint }, call: "input click 820,620 left x1" },
  { act: { verb: "double_click", point: okPoint }, call: "input click 820,620 left x2" },
  { act: { verb: "right_click", point: okPoint }, call: "input click 820,620 right x1" },
  { act: { verb: "scroll", point: okPoint, dy: 3 }, call: "input scroll 820,620 dy=3" },
  { act: { verb: "drag", point: { x: 400, y: 300 }, to: { x: 450, y: 320 } }, call: "input drag 800,600 -> 900,640" },
  { act: { verb: "type", text: "hello" }, call: "input type 5" },
  { act: { verb: "key", key: "Tab" }, call: "input key 09" },
] as const) {
  test(`cu40: ${c.act.verb} on a window that refuses background input: route_refused in the background, delivered as system input on route foreground`, async () => {
    const t = cu40Rig();
    t.w.backgroundRefused = "this app ignores background input";
    await t.d.snapshot(t.q, { picture: true });
    const bg = await t.d.act({ agentId: "a1", window: t.q, ...c.act });
    assert.equal(bg.verdict, "route_refused");
    assert.deepEqual(sent(t.uia), [], "nothing sent in the background, and not brought to the front");
    bySystem(await t.d.act({ agentId: "a1", window: t.q, ...c.act, route: "foreground" }), c.act.verb);
    assert.deepEqual(sent(t.uia), ["front 0x77", `${c.call} system`]);
    assert.equal(t.uia.held.size, 0);
    assert.deepEqual(t.asked, []);
  });
}

test("cu40: a foreground click on a ref is a real click, not the control's UIA pattern", async () => {
  const t = cu40Rig();
  const ref = refOf((await t.d.snapshot(t.q)).text, "OkButton");
  bySystem(await t.d.act({ agentId: "a1", window: t.q, verb: "click", ref, route: "foreground" }), "click on a ref");
  assert.deepEqual(t.inputs(), [`input click ${t.ok.runtimeId} left x1 system`]);
});

for (const a of [
  { verb: "type", text: "hello", call: "input type 5 system", log: [] },
  { verb: "key", key: "a", call: "input key 41 system", log: ["sendinput down vk41", "sendinput up vk41"] },
] as const) {
  const { call, log, ...act } = a;
  test(`cu40: foreground ${a.verb} at a ref or a point clicks that spot first; with neither it goes straight to the focused control`, async () => {
    for (const by of ["ref", "point", "focus"] as const) {
      const t = cu40Rig();
      t.w.backgroundRefused = "this app ignores background input";
      const ref = refOf((await t.d.snapshot(t.q, { picture: true })).text, "SearchBox");
      const at = by === "ref" ? { ref } : by === "point" ? { point: searchPoint } : {};
      bySystem(await t.d.act({ agentId: "a1", window: t.q, ...act, ...at, route: "foreground" }), by);
      const click = by === "focus" ? [] : [`input click ${by === "ref" ? t.search.runtimeId : "1020,120"} left x1 system`];
      assert.deepEqual(t.inputs(), [...click, call], by);
      assert.deepEqual(t.uia.inputLog, [...(click.length ? ["sendinput down left", "sendinput up left"] : []), ...log], by);
      assert.equal(t.steps.length, 1, `${by}: one act, one step`);
      assert.equal(t.steps[0]!.verb, a.verb, by);
      assert.equal(t.d.lastAct("0x77")!.verb, a.verb, by);
      assert.deepEqual(t.asked, []);
    }
  });
}

for (const c of [
  { what: "a Button with Invoke", controlType: "Button", patterns: ["Invoke"] },
  { what: "a CheckBox with Toggle", controlType: "CheckBox", patterns: ["Toggle"] },
  { what: "a Hyperlink with Invoke", controlType: "Hyperlink", patterns: ["Invoke"] },
  { what: "a Button with no pattern", controlType: "Button", patterns: [] },
]) {
  test(`cu40: foreground type and key on ${c.what} are refused, nothing sent; the background route is unchanged`, async () => {
    const t = cu40Rig();
    const n = t.w.add({ controlType: c.controlType, name: "Bold", automationId: "BoldCtl", patterns: c.patterns });
    t.uia.boxes.set(n.runtimeId, { x: 300, y: 450, w: 160, h: 60 }); // window 200,400 -> picture 100,200
    const ref = refOf((await t.d.snapshot(t.q, { picture: true })).text, "BoldCtl");
    for (const at of [{ ref }, { point: { x: 110, y: 210 } }]) {
      for (const a of [{ verb: "type" as const, text: "hello" }, { verb: "key" as const, key: "Tab" }]) {
        const what = `${a.verb} ${JSON.stringify(at)}`;
        const r = await t.d.act({ agentId: "a1", window: t.q, ...a, ...at, route: "foreground" });
        assert.equal(r.ok ? "delivered" : r.code, "uia_not_supported", what);
        assert.match(r.ok ? "" : r.message, /a click there would press it/, what);
      }
    }
    assert.deepEqual(sent(t.uia), [], "nothing sent, not brought to the front");
    assert.deepEqual(t.asked, []);
    delivered(await t.d.act({ agentId: "a1", window: t.q, verb: "type", text: "hello", ref }), "background");
    assert.deepEqual(sent(t.uia), ["input type 5"]);
  });
}

for (const a of [{ verb: "type", text: "hello" }, { verb: "key", key: "a" }] as const) {
  test(`cu40: foreground ${a.verb} that fails after its click keeps the error's code, says the spot was clicked and drops the picture and refs`, async () => {
    const t = cu40Rig();
    const ref = refOf((await t.d.snapshot(t.q, { picture: true })).text, "SearchBox");
    const fails = async (): Promise<never> => {
      throw new UiaError("user_active", "the window is no longer in front");
    };
    if (a.verb === "type") t.uia.typeText = fails;
    else t.uia.key = fails;
    const r = await t.d.act({ agentId: "a1", window: t.q, ...a, point: searchPoint, route: "foreground" });
    assert.equal(r.ok ? "delivered" : r.code, "user_active");
    assert.match(r.ok ? "" : r.message, /the spot was clicked/);
    assert.deepEqual(t.inputs(), ["input click 1020,120 left x1 system"]);
    assert.deepEqual([t.steps.length, t.steps[0]!.result, t.steps[0]!.code], [1, "failed", "user_active"]);
    const byPoint = await t.d.act({ agentId: "a1", window: t.q, verb: "click", point: okPoint });
    assert.equal(byPoint.ok ? "delivered" : byPoint.code, "screenshot_required");
    const byRef = await t.d.act({ agentId: "a1", window: t.q, verb: "click", ref });
    assert.equal(byRef.ok ? "delivered" : byRef.code, "uia_stale");
  });
}

test("cu40: foreground type or key at a spot is recorded with its own class, else with the class of the click on that control", async () => {
  const t = cu40Rig();
  const n = t.w.add({ controlType: "Edit", name: "Send to", automationId: "ToBox", patterns: ["Value"] });
  t.uia.boxes.set(n.runtimeId, { x: 300, y: 450, w: 160, h: 60 }); // window 200,400 -> picture 100,200
  const sendTo = { x: 110, y: 210 };
  const canvas = { x: 640, y: 500 };
  const tab = { verb: "key" as const, key: "Tab" };
  const words = { verb: "type" as const, text: "hello" };
  for (const c of [
    { act: { ...words, point: sendTo }, background: "none", foreground: "send" },
    { act: { ...tab, point: sendTo }, background: "none", foreground: "send" },
    { act: { verb: "key" as const, key: "ctrl+s", point: sendTo }, background: "submit_unknown_form", foreground: "submit_unknown_form" }, // its own class wins over the click's
    { act: { ...tab, point: canvas }, background: "none", foreground: "submit_unknown_form" }, // a click on an unnamed control
    { act: { ...words, point: searchPoint }, background: "none", foreground: "none" },
    { act: tab, background: "none", foreground: "none" }, // no spot, no click
  ]) {
    for (const route of ["background", "foreground"] as const) {
      await t.d.snapshot(t.q, { picture: true });
      delivered(await t.d.act({ agentId: "a1", window: t.q, ...c.act, route }), JSON.stringify(c.act));
      assert.equal(lastClass(t), c[route], `${route} ${JSON.stringify(c.act)}`);
    }
  }
  assert.deepEqual(t.asked, []);
});

test("cu41: type and key with no ref or point refuse when the focused control is a password field, and allow ordinary focused controls", async () => {
  const t = cu40Rig();
  const snap = await t.d.snapshot(t.q);
  const pwdNode = t.w.nodes.find((n) => n.password);
  const ordinaryNode = t.w.nodes.find((n) => !n.password && n.controlType === "Edit");
  assert.ok(pwdNode && ordinaryNode && snap.text);

  // 1. Focused password field: refused on both background and foreground, for type and key
  pwdNode.focused = true;
  for (const route of ["background", "foreground"] as const) {
    for (const a of [{ verb: "type" as const, text: "hunter2" }, { verb: "key" as const, key: "a" }]) {
      const r = await t.d.act({ agentId: "a1", window: t.q, route, ...a });
      assert.equal(r.ok ? "" : r.code, "uia_not_supported", `${route} ${a.verb}`);
      assert.match(r.ok ? "" : r.message, /a password field is never written by an agent; the owner types it/);
    }
  }
  assert.deepEqual(t.uia.calls.filter((x) => /^(act|input)/.test(x)), [], "nothing sent to focused password field");
  assert.deepEqual(t.asked, []);

  // 2. Click-then-type on foreground when focus lands in a password field: refused with uia_not_supported
  await t.d.snapshot(t.q, { picture: true });
  const rClickType = await t.d.act({ agentId: "a1", window: t.q, route: "foreground", verb: "type", point: searchPoint, text: "hunter2" });
  assert.equal(rClickType.ok ? "" : rClickType.code, "uia_not_supported", "foreground click-then-type into focused password");
  assert.match(rClickType.ok ? "" : rClickType.message, /a password field is never written by an agent; the owner types it/);
  assert.deepEqual(t.asked, []);

  // 3. Ordinary focused control: typing and key still work
  pwdNode.focused = false;
  ordinaryNode.focused = true;
  delivered(await t.d.act({ agentId: "a1", window: t.q, verb: "type", text: "hello" }), "ordinary focused type");
  delivered(await t.d.act({ agentId: "a1", window: t.q, verb: "key", key: "Tab" }), "ordinary focused key");
  assert.deepEqual(t.asked, []);
});

test("cu41: when the focused box cannot be read, type and key without a ref or point go out and the result carries the warning", async () => {
  const warning = "Kheira could not read which box had the focus, so this was sent without the password-box check.";
  const t = cu40Rig();
  t.uia.focusUnreadable = true;
  const warned = (r: ActAnswer, what: string) => {
    delivered(r, what);
    assert.equal(r.ok ? r.focusWarning : undefined, warning, what);
  };
  for (const route of ["background", "foreground"] as const) {
    warned(await t.d.act({ agentId: "a1", window: t.q, route, verb: "type", text: "hello" }), `${route} type`);
    warned(await t.d.act({ agentId: "a1", window: t.q, route, verb: "key", key: "Tab" }), `${route} key`);
  }
  await t.d.snapshot(t.q, { picture: true });
  warned(await t.d.act({ agentId: "a1", window: t.q, route: "foreground", verb: "type", point: searchPoint, text: "hello" }), "click then type");

  // a named control, and a pointer act, have nothing to warn about
  const ref = refOf((await t.d.snapshot(t.q)).text, "SearchBox");
  const named = await t.d.act({ agentId: "a1", window: t.q, verb: "type", text: "hello", ref });
  delivered(named, "type with a ref");
  assert.equal("focusWarning" in named, false);
  await t.d.snapshot(t.q, { picture: true });
  const click = await t.d.act({ agentId: "a1", window: t.q, verb: "click", point: searchPoint });
  delivered(click, "click");
  assert.equal("focusWarning" in click, false);

  t.uia.focusUnreadable = false;
  const read = await t.d.act({ agentId: "a1", window: t.q, verb: "type", text: "hello" });
  delivered(read, "readable focus");
  assert.equal("focusWarning" in read, false);
  assert.deepEqual(t.asked, []);
});

// --- v1.4.0 cu45: an app's own dialog (a top-level window owned by the app's window) counts as the app's window -------------

const dialogWindow = (handle: string, owner: string, title: string, pid = 9001, process = "Notepad") => new FakeWindowState({ handle, title, className: "#32770", pid, process, owner });

/** Notepad (200) with its Save as dialog (300), and an unrelated window (500). Every picture maps 1:1 onto its window. */
function dialogRig() {
  const uia = new FakeUia();
  uia.shotSize = { w: 800, h: 600 };
  const app = uia.addWindow(fakeNotepad());
  const dialog = uia.addWindow(dialogWindow("300", "200", "Save as"));
  const other = uia.addWindow(new FakeWindowState({ handle: "500", title: "Paint", className: "MSPaintApp", pid: 77, process: "mspaint" }));
  const deps = {
    layer: () => uia,
    gate: () => ({ decision: "allow" as const, rule: "mode-allow", mode: "operator" }),
    approve: async () => ({ approved: true }),
    record: () => undefined,
    sleep,
  };
  return { uia, app, dialog, other, d: new DesktopDriver(deps) };
}

test("cu45: with its Save as dialog open, a query for the app means the app's window; class, title and handle give the dialog", async () => {
  const t = dialogRig();
  assert.equal((await t.d.snapshot({ process: "notepad" })).window.handle, "200");
  const r = await t.d.act({ agentId: "a1", window: { process: "notepad" }, verb: "invoke", locator: { id: "AddButton" } });
  assert.equal(r.ok, true, r.ok ? "" : `${r.code} ${r.message}`);
  assert.ok(t.app.nodes.some((n) => n.name === "Untitled"), "the Notepad window took the act");
  for (const q of [{ cls: "#32770" }, { name: "save as" }, { handle: "300" }]) assert.equal((await t.d.snapshot(q)).window.handle, "300", JSON.stringify(q));
});

test("cu45: a dialog of the dialog counts with it, so a query both match gives the outer dialog", async () => {
  const t = dialogRig();
  t.uia.addWindow(dialogWindow("301", "300", "Confirm Save As"));
  assert.equal((await t.d.snapshot({ process: "notepad" })).window.handle, "200");
  assert.equal((await t.d.snapshot({ cls: "#32770" })).window.handle, "300");
  assert.equal((await t.d.snapshot({ name: "save as" })).window.handle, "300");
  assert.equal((await t.d.snapshot({ handle: "301" })).window.handle, "301");
});

test("cu45: two windows of one program that do not own each other, and the dialogs of two apps, are still ambiguous", async () => {
  const t = dialogRig();
  t.uia.addWindow(new FakeWindowState({ handle: "201", title: "owner-second.txt - Notepad", className: "Notepad", pid: 9001, process: "Notepad" }));
  await assert.rejects(t.d.snapshot({ process: "notepad" }), (e: UiaError) => e.code === "uia_ambiguous_window" && /handle 200\b/.test(e.message) && /handle 201\b/.test(e.message));

  const two = dialogRig();
  two.uia.addWindow(dialogWindow("400", "500", "owner-picture.png Save as", 77, "mspaint"));
  await assert.rejects(two.d.snapshot({ cls: "#32770" }), (e: UiaError) => {
    assert.equal(e.code, "uia_ambiguous_window");
    assert.match(e.message, /handle 300 \(Notepad, pid 9001, a dialog of window 200\)/);
    assert.match(e.message, /handle 400 \(mspaint, pid 77, a dialog of window 500\)/);
    assert.doesNotMatch(e.message, /owner-picture|Untitled|owner-notes/);
    return true;
  });
});

test("cu45: an act on the dialog drops the picture of the window that owns it, and an act on that window drops the dialog's; an unrelated picture stays", async () => {
  const t = dialogRig();
  const shoot = async (...handles: string[]) => {
    for (const handle of handles) await t.d.snapshot({ handle }, { picture: true });
  };
  const click = (handle: string) => t.d.act({ agentId: "a1", window: { handle }, verb: "click", point: { x: 10, y: 10 } });
  const key = async (handle: string) => delivered(await t.d.act({ agentId: "a1", window: { handle }, verb: "key", key: "Tab" }), `key on ${handle}`);
  for (const [acted, stale] of [["300", "200"], ["200", "300"]] as const) {
    await shoot("200", "300", "500");
    await key(acted);
    const r = await click(stale);
    assert.equal(!r.ok && r.code, "screenshot_required", `act on ${acted}, then a point on ${stale}`);
    delivered(await click("500"), `the unrelated window after an act on ${acted}`);
  }
});

test("cu45: setvalue on a File name box that has no Value pattern says to click and type with route foreground; a box with Value is still set", async () => {
  const t = dialogRig();
  t.dialog.add({ controlType: "Pane", name: "File name:", automationId: "FileName", className: "Edit" });
  const plain = t.dialog.add({ controlType: "Edit", name: "Tags", automationId: "Tags", patterns: ["Value"] });
  const set = (id: string) => t.d.act({ agentId: "a1", window: { handle: "300" }, verb: "setvalue", locator: { id }, value: "a.txt" });
  const r = await set("FileName");
  assert.equal(r.ok, false);
  if (!r.ok) {
    assert.equal(r.code, "background_unavailable");
    assert.equal(r.verdict, "route_refused");
    assert.match(r.message, /Click the box with route foreground, then type the text with route foreground/);
  }
  const ok = await set("Tags");
  assert.equal(ok.ok, true, ok.ok ? "" : `${ok.code} ${ok.message}`);
  assert.equal(plain.value, "a.txt");
});

test("cu45: foreground type at a classic button read as a Pane is refused with nothing sent; at a classic Edit read as a Pane it clicks and types", async () => {
  const t = dialogRig();
  t.dialog.add({ controlType: "Pane", name: "Save", automationId: "SaveButton", className: "Button" });
  const box = t.dialog.add({ controlType: "Pane", name: "File name:", automationId: "FileName", className: "Edit" });
  const text = (await t.d.snapshot({ handle: "300" })).text;
  const type = (id: string) => t.d.act({ agentId: "a1", window: { handle: "300" }, verb: "type", text: "a.txt", ref: refOf(text, id), route: "foreground" });
  const no = await type("SaveButton");
  assert.equal(!no.ok && no.code, "uia_not_supported");
  assert.deepEqual(sent(t.uia), []);
  delivered(await type("FileName"), "type into the File name box");
  assert.deepEqual(t.uia.calls.filter((c) => /^(act|input)/.test(c)), [`input click ${box.runtimeId} left x1 system`, "input type 5 system"]);
});

// --- v1.4.7 nc4: a click or typing whose answer got lost is looked at before it is tried again ----------------------------

function nc4DialogRig() {
  const uia = new FakeUia();
  uia.shotSize = { w: 800, h: 600 };
  const app = uia.addWindow(fakeNotepad());
  const dialog = uia.addWindow(dialogWindow("300", "200", "Save as"));
  const other = uia.addWindow(new FakeWindowState({ handle: "500", title: "Paint", className: "MSPaintApp", pid: 77, process: "mspaint" }));
  const steps: DesktopStep[] = [];
  const deps: DesktopDeps = {
    layer: () => uia,
    gate: () => ({ decision: "allow" as const, rule: "mode-allow", mode: "operator" }),
    approve: async () => ({ approved: true }),
    record: (s) => void steps.push(s),
    sleep,
  };
  return { uia, app, dialog, other, steps, deps, d: new DesktopDriver(deps) };
}

test("nc4: uia_outcome_unknown on act drops the window's kept picture and refs, returns verdict outcome_unknown, and records code uia_outcome_unknown", async () => {
  const lostMsg = "the link dropped; the action may have happened. Take a new desktop_snapshot and check the window before doing it again.";
  // 1. uia.click throws uia_outcome_unknown
  {
    const t = nc4DialogRig();
    const s200 = await t.d.snapshot({ handle: "200" }, { picture: true });
    await t.d.snapshot({ handle: "300" }, { picture: true });
    await t.d.snapshot({ handle: "500" }, { picture: true });
    const addRef = refOf(s200.text, "AddButton");

    const origClick = t.uia.click.bind(t.uia);
    t.uia.click = async () => {
      throw new UiaError("uia_outcome_unknown" as never, lostMsg);
    };
    const r = await t.d.act({ agentId: "a1", window: { handle: "200" }, verb: "click", point: { x: 10, y: 10 } });
    assert.equal(r.ok, false);
    assert.equal(r.verdict, "outcome_unknown");
    if (!r.ok) assert.equal(r.code, "uia_outcome_unknown");
    assert.equal(t.steps.at(-1)?.result, "failed");
    assert.equal(t.steps.at(-1)?.code, "uia_outcome_unknown");

    t.uia.click = origClick;
    const p200 = await t.d.act({ agentId: "a1", window: { handle: "200" }, verb: "click", point: { x: 10, y: 10 } });
    assert.equal(!p200.ok && p200.code, "screenshot_required");
    const r200 = await t.d.act({ agentId: "a1", window: { handle: "200" }, verb: "invoke", ref: addRef });
    assert.equal(!r200.ok && r200.code, "uia_stale");
    const p300 = await t.d.act({ agentId: "a1", window: { handle: "300" }, verb: "click", point: { x: 10, y: 10 } });
    assert.equal(!p300.ok && p300.code, "screenshot_required");
    delivered(await t.d.act({ agentId: "a1", window: { handle: "500" }, verb: "click", point: { x: 10, y: 10 } }), "unrelated window 500 stays usable");
  }
  // 2. uia.act (invoke by ref) throws uia_outcome_unknown
  {
    const t = nc4DialogRig();
    const s200 = await t.d.snapshot({ handle: "200" }, { picture: true });
    await t.d.snapshot({ handle: "300" }, { picture: true });
    await t.d.snapshot({ handle: "500" }, { picture: true });
    const addRef = refOf(s200.text, "AddButton");

    const origAct = t.uia.act.bind(t.uia);
    t.uia.act = async () => {
      throw new UiaError("uia_outcome_unknown" as never, lostMsg);
    };
    const r = await t.d.act({ agentId: "a1", window: { handle: "200" }, verb: "invoke", ref: addRef });
    assert.equal(r.ok, false);
    assert.equal(r.verdict, "outcome_unknown");
    if (!r.ok) assert.equal(r.code, "uia_outcome_unknown");
    assert.equal(t.steps.at(-1)?.result, "failed");
    assert.equal(t.steps.at(-1)?.code, "uia_outcome_unknown");

    t.uia.act = origAct;
    const p200 = await t.d.act({ agentId: "a1", window: { handle: "200" }, verb: "click", point: { x: 10, y: 10 } });
    assert.equal(!p200.ok && p200.code, "screenshot_required");
    const r200 = await t.d.act({ agentId: "a1", window: { handle: "200" }, verb: "invoke", ref: addRef });
    assert.equal(!r200.ok && r200.code, "uia_stale");
    const p300 = await t.d.act({ agentId: "a1", window: { handle: "300" }, verb: "click", point: { x: 10, y: 10 } });
    assert.equal(!p300.ok && p300.code, "screenshot_required");
    delivered(await t.d.act({ agentId: "a1", window: { handle: "500" }, verb: "click", point: { x: 10, y: 10 } }), "unrelated window 500 stays usable");
  }
});

test("nc4: uia_unavailable (refused before sending) keeps the window's picture and refs and returns verdict failed", async () => {
  const t = nc4DialogRig();
  await t.d.snapshot({ handle: "200" }, { picture: true });
  const origClick = t.uia.click.bind(t.uia);
  t.uia.click = async () => {
    throw new UiaError("uia_unavailable", "the UI Automation helper is not running");
  };
  const r = await t.d.act({ agentId: "a1", window: { handle: "200" }, verb: "click", point: { x: 10, y: 10 } });
  assert.equal(r.ok, false);
  assert.equal(r.verdict, "failed");
  if (!r.ok) assert.equal(r.code, "uia_unavailable");
  t.uia.click = origClick;
  delivered(await t.d.act({ agentId: "a1", window: { handle: "200" }, verb: "click", point: { x: 10, y: 10 } }), "picture was not dropped");

  const t2 = nc4DialogRig();
  const s200 = await t2.d.snapshot({ handle: "200" }, { picture: true });
  const addRef = refOf(s200.text, "AddButton");
  t2.uia.click = async () => {
    throw new UiaError("uia_unavailable", "the UI Automation helper is not running");
  };
  const r2 = await t2.d.act({ agentId: "a1", window: { handle: "200" }, verb: "click", point: { x: 10, y: 10 } });
  assert.equal(r2.ok, false);
  assert.equal(r2.verdict, "failed");
  delivered(await t2.d.act({ agentId: "a1", window: { handle: "200" }, verb: "invoke", ref: addRef }), "refs were not dropped");
});

test("nc4: a lost answer to snapshot stays a normal uia_timeout failure", async () => {
  const t = nc4DialogRig();
  t.uia.snapshot = async () => {
    throw new UiaError("uia_timeout", "timed out");
  };
  await assert.rejects(t.d.snapshot({ handle: "200" }), (e: unknown) => e instanceof UiaError && e.code === "uia_timeout");
});

test("nc4: DesktopOpRunner does not retry a state-changing op on uia_outcome_unknown, and keeps uia_timeout on read ops", async () => {
  const t = rig("allow");
  let actCalls = 0;
  t.uia.act = async () => {
    actCalls++;
    throw new UiaError("uia_outcome_unknown" as never, "lost answer");
  };
  const writeRes = await t.runner.call({ agentId: "a1", app: "desktop:notepad", op: "pad_echo", args: { text: "hi" } });
  assert.equal(writeRes.ok, false);
  if (!writeRes.ok) assert.equal(writeRes.code, "uia_outcome_unknown");
  assert.equal(actCalls, 1, "state-changing op must never be retried after uia_outcome_unknown");

  const t2 = rig("allow");
  t2.uia.read = async () => {
    throw new UiaError("uia_timeout", "timed out");
  };
  const readRes = await t2.runner.call({ agentId: "a1", app: "desktop:calculator", op: "read_display" });
  assert.equal(readRes.ok, false);
  if (!readRes.ok) assert.equal(readRes.code, "uia_timeout");
});

test("nc4: foreground type and key at a spot with uia_outcome_unknown do not say 'did not go through' and drop picture/refs", async () => {
  const lostMsg = "the link dropped; the action may have happened. Take a new desktop_snapshot and check the window before doing it again.";
  for (const verb of ["type", "key"] as const) {
    const t = nc4DialogRig();
    t.dialog.add({ controlType: "Pane", name: "File name:", automationId: "FileName", className: "Edit" });
    const snap = await t.d.snapshot({ handle: "300" }, { picture: true });
    const fileRef = refOf(snap.text, "FileName");
    const origTypeText = t.uia.typeText.bind(t.uia);
    const origKey = t.uia.key.bind(t.uia);
    if (verb === "type") {
      t.uia.typeText = async () => {
        throw new UiaError("uia_outcome_unknown", lostMsg);
      };
    } else {
      t.uia.key = async () => {
        throw new UiaError("uia_outcome_unknown", lostMsg);
      };
    }
    const r = await t.d.act({
      agentId: "a1",
      window: { handle: "300" },
      verb,
      ...(verb === "type" ? { text: "a.txt" } : { key: "Enter" }),
      ref: fileRef,
      route: "foreground",
    });
    assert.equal(r.ok, false, verb);
    assert.equal(r.verdict, "outcome_unknown", verb);
    if (!r.ok) {
      assert.equal(r.code, "uia_outcome_unknown", verb);
      assert.doesNotMatch(r.message, /did not go through/i, verb);
      assert.match(r.message, /outcome.*unknown/i, verb);
      assert.match(r.message, /may have happened/i, verb);
      assert.match(r.message, /desktop_snapshot/, verb);
    }
    t.uia.typeText = origTypeText;
    t.uia.key = origKey;
    const p300 = await t.d.act({ agentId: "a1", window: { handle: "300" }, verb: "click", point: { x: 10, y: 10 } });
    assert.equal(!p300.ok && p300.code, "screenshot_required", `${verb}: kept picture dropped`);
    const r300 = await t.d.act({ agentId: "a1", window: { handle: "300" }, verb: "invoke", ref: fileRef });
    assert.equal(!r300.ok && r300.code, "uia_stale", `${verb}: refs dropped`);
  }
});
