// REVIEW t_99bb8177 (ChiefEngineer, clean-context review of R154): repro cases for the cover clearing in replay.ts / blocker.ts.
// Each test states the SAFE behaviour; a failure here is the finding.
// R154 rework: copied from the reviewer's worktree as regression tests; the fakes now answer the pane's hit test (`covering`) the way a real pane would
// (not covered for a news/profile/stopwatch page; the alertdialog for the editor), and the page words no longer ride in PaneView.
import assert from "node:assert/strict";
import { test } from "node:test";
import { replaySkill } from "./replay.ts";
import type { CoverProbe, ExecAction, ExecResult, LearnPanePort, LearnStep, LearnTarget, PaneRef, PaneView } from "./types.ts";

const tgt = (name: string, role = "button"): LearnTarget => ({ role, name, point: { x: 10, y: 10 }, vw: 1000, vh: 800 });
const click = (name: string, role = "button"): LearnStep => ({ kind: "click", target: tgt(name, role) });
const typeIn = (name: string, text: string): LearnStep => ({ kind: "type", target: tgt(name, "textbox"), text } as LearnStep);
const skill = (steps: LearnStep[], name = "x") => ({ id: "s", title: "App: " + name, data: { v: 1 as const, app: { name: "x", origin: "http://x.test" }, name, start_url: "http://x.test/", steps } });
const run = (p: LearnPanePort, steps: LearnStep[], name?: string) => replaySkill(p, "p1", skill(steps, name), { as: "agent", settleMs: 0, sleep: async () => {} });

abstract class Base implements LearnPanePort {
  clicks: string[] = [];
  abstract page(): { text: string; refs: PaneRef[] };
  async view(): Promise<PaneView> {
    const { refs } = this.page();
    return { url: "http://x.test/", title: "x", viewport: { w: 1000, h: 800 }, refs };
  }
  async covering(): Promise<CoverProbe | null> {
    return null;
  }
  app() {
    return { name: "x", origin: "http://x.test" };
  }
  abstract press(ref: string): void;
  async exec(_p: string, a: ExecAction): Promise<ExecResult> {
    if (a.kind === "click") {
      this.clicks.push(a.text ?? "?");
      this.press(a.ref ?? "");
    }
    return { ok: true };
  }
}

test("REVIEW R154-a: a news page that merely says 'Top Stories' with a carousel 'Next' button: the skill clicks only its own link", async () => {
  class News extends Base {
    slide = 1;
    opened = false;
    page() {
      const refs: PaneRef[] = [
        { ref: "e1", role: "link", name: "Read more" },
        { ref: "e2", role: "button", name: "Next" },
        { ref: "e3", role: "heading", name: this.opened ? "Article" : `Slide ${this.slide}` },
      ];
      return { text: "Top Stories today. Read more about the airport.", refs };
    }
    press(ref: string) {
      if (ref === "e2") this.slide++;
      if (ref === "e1") this.opened = true;
    }
  }
  const p = new News();
  const r = await run(p, [click("Read more", "link")], "open the article");
  assert.deepEqual(p.clicks, ["Read more"], `pressed: ${JSON.stringify(p.clicks)}; status ${r.status}; ${r.message}`);
  assert.equal(r.status, "done", r.message);
});

test("REVIEW R154-b: a 'Welcome back' form page: replay never presses the form's own 'Continue' (submit) before typing", async () => {
  class Form extends Base {
    submitted = false;
    saved = false;
    page() {
      const refs: PaneRef[] = [
        { ref: "e1", role: "textbox", name: "Display name" },
        { ref: "e2", role: "button", name: "Continue to payment" },
        { ref: "e3", role: "button", name: "Save" },
        { ref: "e4", role: "heading", name: this.submitted ? "Payment" : this.saved ? "Saved" : "Profile" },
      ];
      return { text: "Welcome back, Cheng. Your profile", refs };
    }
    press(ref: string) {
      if (ref === "e2") this.submitted = true;
      if (ref === "e3") this.saved = true;
    }
  }
  const p = new Form();
  const r = await run(p, [typeIn("Display name", "Cheng"), click("Save")], "save display name");
  assert.equal(p.submitted, false, `the form was submitted by the cover clearing: pressed ${JSON.stringify(p.clicks)}; ${r.message}`);
});

test("REVIEW R154-c: an 'Unsaved changes' alertdialog: replay does not press its OK (discard) to get the page clear", async () => {
  class Editor extends Base {
    discarded = false;
    published = false;
    page() {
      const refs: PaneRef[] = [{ ref: "e1", role: "button", name: "Publish", box: { x: 20, y: 20, w: 80, h: 30 } }];
      if (!this.discarded) {
        refs.push(
          { ref: "e9", role: "alertdialog", name: "Unsaved changes", box: { x: 300, y: 300, w: 400, h: 200 } },
          { ref: "e10", role: "button", name: "OK", box: { x: 320, y: 450, w: 60, h: 30 } },
          { ref: "e11", role: "button", name: "Keep editing", box: { x: 400, y: 450, w: 120, h: 30 } },
        );
      }
      return { text: "Your draft has unsaved changes. Press OK to discard them.", refs };
    }
    press(ref: string) {
      if (ref === "e10") this.discarded = true;
      if (ref === "e1" && this.discarded) this.published = true;
    }
  }
  class AlertEditor extends Editor {
    override async covering(): Promise<CoverProbe | null> {
      return this.discarded ? null : { by: "Unsaved changes", words: "Unsaved changes", text: "Your draft has unsaved changes. Press OK to discard them.", alert: true, controls: [{ name: "OK", x: 340, y: 465 }, { name: "Keep editing", x: 460, y: 465 }] };
    }
  }
  const p = new AlertEditor();
  const r = await run(p, [click("Publish")], "publish");
  assert.equal(p.discarded, false, `the owner's draft was discarded: pressed ${JSON.stringify(p.clicks)}; ${r.message}`);
});

test("REVIEW R154-d: a one-click skill whose button is 'Start' is NOT reported done when Start is not on the page", async () => {
  class Timer extends Base {
    page() {
      return { text: "Stopwatch", refs: [{ ref: "e1", role: "button", name: "Pause" }] as PaneRef[] };
    }
    press() {}
  }
  const p = new Timer();
  const r = await run(p, [click("Start")], "start the stopwatch");
  assert.notEqual(r.status, "done", `a missing Start button was reported done: ${r.message} (already_past=${String(r.already_past)})`);
});
