// R154 (Changi run, 7 Dec 16:50): a learned click skill ran under the app's first-run "Welcome / Choose your mode" screen, the click did not take,
// and the run said "done". Fake page: a first-run screen (Next -> Explore manually -> Enter -> Not now) or a dialog over a Live flights switch.
import assert from "node:assert/strict";
import { test } from "node:test";
import { replaySkill } from "./replay.ts";
import { outcomeOfReplay } from "./skilltest.ts";
import { findBlocker, onboardingOnly } from "./blocker.ts";
import type { ExecAction, ExecResult, LearnPanePort, LearnStep, LearnTarget, PaneRef, PaneView } from "./types.ts";

const tgt = (name: string, role = "button"): LearnTarget => ({ role, name, point: { x: 10, y: 10 }, vw: 1000, vh: 800 });
const click = (name: string): LearnStep => ({ kind: "click", target: tgt(name) });
const skill = (steps: LearnStep[], name = "turn on live flights") => ({ id: "s", title: "Flights: Turn on live flights", data: { v: 1 as const, app: { name: "x", origin: "http://x.test" }, name, start_url: "http://x.test/", steps } });
const run = (p: LearnPanePort, steps: LearnStep[]) => replaySkill(p, "p1", skill(steps), { as: "agent", settleMs: 0, sleep: async () => {} });

/** A page with a Live flights button that only reacts when nothing covers it; the cover is a first-run flow or a dialog. */
class Fake implements LearnPanePort {
  clicks: string[] = [];
  live = false;
  /** first-run flow: 0 = Next screen, 1 = choose start screen, 2 = Enter screen, 3 = Stories prompt (Not now), -1 = gone */
  stage: number;
  /** "flow" = first-run words + buttons; "dialog" = a dialog role with a box; "none" = a first-run screen with no control at all */
  kind: "flow" | "dialog" | "bare";
  hasClose: boolean;
  constructor(stage: number, kind: "flow" | "dialog" | "bare" = "flow", hasClose = true) {
    this.stage = stage;
    this.kind = kind;
    this.hasClose = hasClose;
  }
  async view(): Promise<PaneView> {
    const refs: PaneRef[] = [{ ref: "e1", role: "button", name: "Live flights", box: { x: 20, y: 20, w: 100, h: 30 }, pressed: this.live }];
    let text = "God's Eye View map";
    if (this.stage >= 0 && this.kind === "flow") {
      text = "Welcome Choose your mode";
      if (this.stage === 0) refs.push({ ref: "e20", role: "button", name: "NEXT" });
      if (this.stage === 1) refs.push({ ref: "e21", role: "button", name: "EXPLORE MANUALLY Begin with a clean globe" }, { ref: "e22", role: "button", name: "Space missions" });
      if (this.stage === 2) refs.push({ ref: "e23", role: "button", name: "Enter God mode" });
      if (this.stage === 3) refs.push({ ref: "e24", role: "button", name: "Not now" });
    }
    if (this.stage >= 0 && this.kind === "dialog") {
      refs.push({ ref: "e30", role: "dialog", name: "Tips", box: { x: 400, y: 300, w: 300, h: 200 } });
      if (this.hasClose) refs.push({ ref: "e31", role: "button", name: "Close", box: { x: 650, y: 310, w: 30, h: 20 } });
    }
    if (this.stage >= 0 && this.kind === "bare") text = "Welcome to the app";
    return { url: "http://x.test/", title: "t", viewport: { w: 1000, h: 800 }, refs, text };
  }
  app() {
    return { name: "x", origin: "http://x.test" };
  }
  async exec(_p: string, a: ExecAction): Promise<ExecResult> {
    if (a.kind !== "click") return { ok: true };
    this.clicks.push(a.text ?? "?");
    const covered = this.stage >= 0;
    if (a.ref === "e1") {
      if (!covered) this.live = !this.live; // under the cover the click is swallowed and the pane still says ok
      return { ok: true };
    }
    if (a.ref === "e20") this.stage = 1;
    else if (a.ref === "e21") this.stage = 2;
    else if (a.ref === "e23") this.stage = 3;
    else if (a.ref === "e24" || a.ref === "e31") this.stage = -1;
    return { ok: true };
  }
}

test("R154: a first-run screen over the page is put away (Next, Explore manually, Enter, Not now), said in the run's line, then the click takes", async () => {
  const p = new Fake(0);
  const r = await run(p, [click("Live flights")]);
  assert.equal(r.status, "done", r.message);
  assert.deepEqual(p.clicks, ["NEXT", "EXPLORE MANUALLY Begin with a clean globe", "Enter God mode", "Not now", "Live flights"]);
  assert.equal(p.live, true);
  assert.deepEqual(r.cleared, ["NEXT", "EXPLORE MANUALLY Begin with a clean globe", "Enter God mode", "Not now"]);
  assert.match(r.message, /put away a screen that covered the page: pressed "NEXT", then "EXPLORE MANUALLY/);
});

test("R154: a dialog over the target is closed with its Close control, then the click takes", async () => {
  const p = new Fake(0, "dialog");
  const r = await run(p, [click("Live flights")]);
  assert.equal(r.status, "done", r.message);
  assert.deepEqual(p.clicks, ["Close", "Live flights"]);
  assert.equal(p.live, true);
});

test("R154: a page with nothing over it is left alone: no extra clicks", async () => {
  const p = new Fake(-1);
  const r = await run(p, [click("Live flights")]);
  assert.equal(r.status, "done", r.message);
  assert.deepEqual(p.clicks, ["Live flights"]);
  assert.equal(r.cleared, undefined);
});

test("R154: a dialog with no dismiss control is said plainly and nothing is clicked under it", async () => {
  const p = new Fake(0, "dialog", false);
  const r = await run(p, [click("Live flights")]);
  assert.notEqual(r.status, "done");
  assert.deepEqual(p.clicks, []);
  assert.equal(p.live, false);
  assert.match(r.message, /Live flights is under the "Tips" dialog, and I found no Close, Not now, Skip or Next control on it, so I clicked nothing under it/);
});

test("R154: a first-run screen that is only words (no control) is not guessed at: the click runs as before", async () => {
  const p = new Fake(0, "bare");
  const r = await run(p, [click("Live flights")]);
  assert.deepEqual(p.clicks, ["Live flights"]);
  assert.equal(r.cleared, undefined);
});

test("R154: a screen that appears after the look swallows the click: it is not reported done; it is cleared and the click repeated", async () => {
  // the looks before the click are clear, then the first-run screen shows up and the click goes under it
  class Late extends Fake {
    looks = 0;
    override async view(): Promise<PaneView> {
      this.looks++;
      if (this.looks <= 2) { // 1 = the start look, 2 = the step's look
        const s = this.stage;
        this.stage = -1;
        const v = await super.view();
        this.stage = s;
        return v;
      }
      return super.view();
    }
  }
  const p = new Late(3);
  const r = await run(p, [click("Live flights")]);
  assert.equal(r.status, "done", r.message);
  assert.deepEqual(p.clicks, ["Live flights", "Not now", "Live flights"]);
  assert.equal(p.live, true);
});

test("R154: a screen that appears after the look and has nothing safe to press: the swallowed click is not reported done", async () => {
  class Late extends Fake {
    looks = 0;
    override async view(): Promise<PaneView> {
      this.looks++;
      if (this.looks <= 2) { // 1 = the start look, 2 = the step's look
        const s = this.stage;
        this.stage = -1;
        const v = await super.view();
        this.stage = s;
        return v;
      }
      return super.view();
    }
  }
  const p = new Late(0, "dialog", false);
  const r = await run(p, [click("Live flights")]);
  assert.notEqual(r.status, "done");
  assert.equal(p.live, false);
  assert.match(r.message, /Live flights|covered/);
  assert.match(r.message, /I clicked Live flights, but the "Tips" dialog covered it, so the click did not take/);
});

test("R154: an onboarding-only skill whose first control is gone is 'already past this', not a failure and not 'not working'", async () => {
  const p = new Fake(-1);
  const steps = [click("NEXT"), click("EXPLORE MANUALLY"), click("Enter God mode")];
  assert.equal(onboardingOnly(steps), true);
  const data = skill(steps).data;
  const r = await run(p, steps);
  assert.equal(r.status, "done", r.message);
  assert.equal(r.already_past, true);
  assert.match(r.message, /^Nothing to do, already past this: NEXT is not on the page/);
  assert.deepEqual(p.clicks, []);
  const t = outcomeOfReplay(r, data, "now");
  assert.equal(t.status, "untested");
  assert.match(t.reason ?? "", /already past this first-run screen/);
});

test("R154: an onboarding-only skill still runs its own controls when the screen is up (they are never cleared away as a cover)", async () => {
  const p = new Fake(0);
  const r = await run(p, [click("NEXT"), click("EXPLORE MANUALLY Begin with a clean globe"), click("Enter God mode"), click("Not now")]);
  assert.equal(r.status, "done", r.message);
  assert.deepEqual(p.clicks, ["NEXT", "EXPLORE MANUALLY Begin with a clean globe", "Enter God mode", "Not now"]);
  assert.equal(r.already_past, undefined);
});

test("R154: a skill with a click that is not first-run vocabulary is never 'already past'; a missing control still hands over", async () => {
  const p = new Fake(-1);
  const r = await run(p, [click("NEXT"), click("Live flights")]);
  assert.equal(r.status, "needs_agent");
  assert.equal(r.already_past, undefined);
});

test("R154: findBlocker never takes a dialog the skill works in, and never offers a control the skill clicks", () => {
  const v: PaneView = { url: "u", title: "", viewport: { w: 1000, h: 800 }, refs: [{ ref: "d", role: "dialog", name: "Tips", box: { x: 0, y: 0, w: 500, h: 500 } }, { ref: "b", role: "button", name: "Close", box: { x: 10, y: 10, w: 20, h: 20 } }] };
  assert.ok(findBlocker(v, new Set()));
  assert.equal(findBlocker(v, new Set(["close"])), undefined);
});
