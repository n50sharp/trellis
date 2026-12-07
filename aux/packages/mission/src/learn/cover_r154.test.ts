// R154 (Changi run, 7 Dec 16:50) reworked after the Chief Engineer's review (F1-F4): a dialog or first-run screen that really covers a
// click target (the pane's hit test says so) is closed with a control that only closes it; a commit-type control (Next, OK, Start ...) is
// never pressed; a cover that asks for a decision is left alone; page words never make a cover; a missing control is a hand-over, not "done".
import assert from "node:assert/strict";
import { test } from "node:test";
import { replaySkill } from "./replay.ts";
import { outcomeOfReplay } from "./skilltest.ts";
import { isDismissControl, safeControls } from "./blocker.ts";
import type { CoverProbe, ExecAction, ExecResult, LearnPanePort, LearnStep, LearnTarget, PaneRef, PaneView } from "./types.ts";

const tgt = (name: string, role = "button"): LearnTarget => ({ role, name, point: { x: 10, y: 10 }, vw: 1000, vh: 800 });
const click = (name: string): LearnStep => ({ kind: "click", target: tgt(name) });
const skill = (steps: LearnStep[], extra: { onboarding?: boolean } = {}) => ({ id: "s", title: "Flights: Turn on live flights", data: { v: 1 as const, app: { name: "x", origin: "http://x.test" }, name: "turn on live flights", start_url: "http://x.test/", steps, ...extra } });
const run = (p: LearnPanePort, steps: LearnStep[], extra: { onboarding?: boolean } = {}) => replaySkill(p, "p1", skill(steps, extra), { as: "agent", settleMs: 0, sleep: async () => {} });

type Ctl = { name: string; x: number; y: number };
const probe = (words: string, controls: Ctl[], more: Partial<CoverProbe> = {}): CoverProbe => ({ by: "Welcome card", words, text: `${words} text`, controls, names: controls.map((c) => c.name), ...more });

/** A page with a Live flights button that only reacts when nothing covers it. `cover` is what the pane's hit test sees on top. */
class Fake implements LearnPanePort {
  clicks: string[] = [];
  live = false;
  cover: CoverProbe | undefined;
  /** what pressing a control of the cover does: "close" puts the cover away; "stage" swaps the cover for another one */
  effects = new Map<string, "close" | "commit">();
  /** the first N hit tests answer "not covered" although the cover is there (it arrived late) */
  blindProbes = 0;
  probes = 0;
  /** a click on Live flights opens this legit dialog (the page changes with it) */
  opensOnClick?: PaneRef[];
  extraRefs: PaneRef[] = [];
  constructor(cover?: CoverProbe) {
    this.cover = cover;
    for (const c of cover?.controls ?? []) this.effects.set(c.name, /^(close|dismiss|skip|not now|×)$/i.test(c.name) ? "close" : "commit");
  }
  async view(): Promise<PaneView> {
    const refs: PaneRef[] = [{ ref: "e1", role: "button", name: "Live flights", box: { x: 20, y: 20, w: 100, h: 30 }, pressed: this.live }, ...this.extraRefs];
    for (const n of this.cover?.names ?? []) refs.push({ ref: "c-" + n, role: "button", name: n });
    return { url: "http://x.test/", title: "t", viewport: { w: 1000, h: 800 }, refs };
  }
  app() {
    return { name: "x", origin: "http://x.test" };
  }
  async covering(): Promise<CoverProbe | null> {
    this.probes++;
    if (this.probes <= this.blindProbes) return null;
    return this.cover ?? null;
  }
  async exec(_p: string, a: ExecAction): Promise<ExecResult> {
    if (a.kind !== "click") return { ok: true };
    if (a.ref === "e1") {
      this.clicks.push("Live flights");
      if (!this.cover) {
        this.live = !this.live;
        if (this.opensOnClick) this.extraRefs = this.opensOnClick;
      }
      return { ok: true };
    }
    const c = this.cover?.controls.find((x) => x.x === a.x && x.y === a.y);
    this.clicks.push(c?.name ?? `?${a.x},${a.y}`);
    if (c && this.effects.get(c.name) === "close") this.cover = undefined;
    return { ok: true };
  }
}

const close: Ctl = { name: "Close", x: 650, y: 310 };
const next: Ctl = { name: "NEXT", x: 500, y: 450 };
const enter: Ctl = { name: "Enter God mode", x: 600, y: 450 };

test("R154: a cover found by the pane's hit test is closed with its Close control only (never NEXT), then the click takes, said in the run's line", async () => {
  const p = new Fake(probe("Welcome", [next, close, enter]));
  const r = await run(p, [click("Live flights")]);
  assert.equal(r.status, "done", r.message);
  assert.deepEqual(p.clicks, ["Close", "Live flights"]);
  assert.equal(p.live, true);
  assert.deepEqual(r.cleared, ["Close"]);
  assert.match(r.message, /put away a screen that covered the page: pressed "Close"/);
});

test("R154 F1: a cover with only commit controls (Next, Enter ...) is handed over plainly: nothing is pressed, nothing is clicked under it", async () => {
  const p = new Fake(probe("Choose your mode", [next, enter]));
  const r = await run(p, [click("Live flights")]);
  assert.equal(r.status, "needs_agent");
  assert.deepEqual(p.clicks, []);
  assert.equal(p.live, false);
  assert.match(r.message, /Live flights is under the "Choose your mode" screen, and none of its controls only closes it \("NEXT", "Enter God mode"\), so I clicked nothing under it/);
});

test("R154 F2: an alertdialog (Unsaved changes: OK / Keep editing) is never pressed", async () => {
  const p = new Fake(probe("Unsaved changes", [{ name: "OK", x: 1, y: 1 }, { name: "Keep editing", x: 2, y: 2 }, close], { alert: true }));
  const r = await run(p, [click("Live flights")]);
  assert.notEqual(r.status, "done");
  assert.deepEqual(p.clicks, []);
  assert.match(r.message, /alert asking for a decision/);
});

test("R154 F2: a dialog whose words ask for a decision (unsaved, discard, delete, payment) is never pressed, even its Close", async () => {
  for (const words of ["Discard your draft?", "Delete this project", "Confirm payment", "Unsaved changes", "Complete your purchase", "Checkout"]) {
    const p = new Fake(probe(words, [close, { name: "Cancel", x: 3, y: 3 }]));
    const r = await run(p, [click("Live flights")]);
    assert.notEqual(r.status, "done", words);
    assert.deepEqual(p.clicks, [], words);
    assert.match(r.message, /it asks for a decision/, words);
  }
});

test("R154 F1/F3: no cover from the pane means nothing is pressed whatever the page says (Welcome back, Stories, Continue to payment)", async () => {
  const p = new Fake();
  p.extraRefs = [{ ref: "n", role: "button", name: "Next" }, { ref: "c", role: "button", name: "Continue to payment" }, { ref: "k", role: "button", name: "Close" }];
  const r = await run(p, [click("Live flights")]);
  assert.equal(r.status, "done", r.message);
  assert.deepEqual(p.clicks, ["Live flights"]);
  assert.equal(r.cleared, undefined);
});

test("R154: a port that cannot hit-test never assumes a cover: the click runs as before", async () => {
  const p = new Fake(probe("Welcome", [close]));
  (p as unknown as { covering?: unknown }).covering = undefined;
  const r = await run(p, [click("Live flights")]);
  assert.deepEqual(p.clicks, ["Live flights"]);
  assert.equal(r.cleared, undefined);
});

test("R154: a cover that arrives after the look swallows the click: it is closed and the click repeated, never reported done in between", async () => {
  const p = new Fake(probe("Tips", [close]));
  p.blindProbes = 1; // the hit test before the click saw nothing; the one after the click sees the cover
  const r = await run(p, [click("Live flights")]);
  assert.equal(r.status, "done", r.message);
  assert.deepEqual(p.clicks, ["Live flights", "Close", "Live flights"]);
  assert.equal(p.live, true);
});

test("R154: a late cover that only offers commit controls: the swallowed click is not reported done", async () => {
  const p = new Fake(probe("Choose your mode", [next, enter]));
  p.blindProbes = 1;
  const r = await run(p, [click("Live flights")]);
  assert.notEqual(r.status, "done");
  assert.equal(p.live, false);
  assert.deepEqual(p.clicks, ["Live flights"]);
  assert.match(r.message, /I clicked Live flights, but the "Choose your mode" screen covered it, so the click did not take/);
});

test("R154: a click that opens a legit dialog over the target (the page changed with it) is done; nothing is pressed", async () => {
  const p = new Fake();
  p.opensOnClick = [{ ref: "d", role: "heading", name: "Flight options" }, { ref: "f", role: "textbox", name: "Callsign" }];
  const real = p.covering.bind(p);
  p.covering = async () => (p.clicks.length > 0 ? probe("Flight options", [close]) : real());
  const r = await run(p, [click("Live flights")]);
  assert.equal(r.status, "done", r.message);
  assert.deepEqual(p.clicks, ["Live flights"]);
});

test("R154 F4: a missing control is a hand-over, never done, however it is named (Start, Continue, OK, Launch, Explore, Close)", async () => {
  for (const name of ["Start", "Continue", "OK", "Launch", "Explore", "Close", "NEXT"]) {
    const p = new Fake();
    const r = await run(p, [click(name)]);
    assert.equal(r.status, "needs_agent", name);
    assert.equal(r.already_past, undefined, name);
  }
});

test("R154 F4: a skill that exploring saved as onboarding (the explicit flag) whose first control is gone is 'already past this', untested, not a failure", async () => {
  const p = new Fake();
  const steps = [click("NEXT"), click("Enter God mode")];
  const r = await run(p, steps, { onboarding: true });
  assert.equal(r.status, "done", r.message);
  assert.equal(r.already_past, true);
  assert.match(r.message, /^Nothing to do, already past this: NEXT is not on the page/);
  assert.deepEqual(p.clicks, []);
  const t = outcomeOfReplay(r, skill(steps, { onboarding: true }).data, "now");
  assert.equal(t.status, "untested");
  assert.match(t.reason ?? "", /already past this first-run screen/);
});

test("R154: an onboarding-flagged skill runs its own controls when they are there, and never probes for a cover over them", async () => {
  const p = new Fake();
  p.extraRefs = [{ ref: "n", role: "button", name: "NEXT" }];
  const r = await run(p, [click("NEXT")], { onboarding: true });
  assert.equal(r.status, "done", r.message);
  assert.equal(p.probes, 0);
});

test("R154: isDismissControl accepts only controls that just close; every commit-type name is refused", () => {
  for (const ok of ["Close", "close", "×", "x", "✕", "Dismiss", "Skip", "SKIP · ESC", "Not now", "No thanks", "Maybe later", "Got it", "Close dialog", "Skip tour"]) assert.equal(isDismissControl(ok), true, ok);
  for (const no of ["Next", "NEXT", "Continue", "Continue to payment", "OK", "Done", "Finish", "Proceed", "Start", "Start free trial", "Enter God mode", "Launch instance", "Explore", "Explore manually", "Submit", "Save", "Confirm", "Yes", "Delete", "Discard", "Skip and continue", "Close and discard", "Accept", ""]) assert.equal(isDismissControl(no), false, no);
});

test("R154: safeControls refuses an alert and a decision text before looking at any control", () => {
  assert.ok("why" in safeControls(probe("Tips", [close], { alert: true })));
  assert.ok("why" in safeControls(probe("Tips", [close], { text: "Your draft has unsaved changes" })));
  assert.deepEqual("controls" in safeControls(probe("Tips", [close, next])) ? (safeControls(probe("Tips", [close, next])) as { controls: Ctl[] }).controls.map((c) => c.name) : [], ["Close"]);
});
