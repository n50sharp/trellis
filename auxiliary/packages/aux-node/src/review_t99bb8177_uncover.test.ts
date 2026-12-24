// REVIEW t_99bb8177 (v1013-e, ChiefEngineer, clean context): the runner's R154 uncover through the REAL wiring (createLearnWiring ->
// learnPanePort.pageCover -> clearCoverWith with the wiring's own `mine` rule -> exec as the agent). The page's answer to PAGE_COVER_FN is
// faked (no browser in tests): Runtime.evaluate returns the dialog's facts until something is clicked. Each test states the SAFE behaviour;
// a failure is the finding.
// R154 F8 fix: kept as regression tests. The page's answer now carries `fields` / `filled` (PAGE_COVER_FN counts editable fields), as a real compose / rename
// dialog does; uncover-c is the chosen rule: a login dialog is left alone WITH a note for the agent. Added: a field with no decision words, a plain tour with
// no field, a tour that is filled in is left alone.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createRunApprovals } from "../../mission/src/trust/run_approvals.ts";
import { createLearnWiring, type LearnPaneController } from "./wire_learn.ts";

type Facts = { by: string; words: string; text: string; alert?: boolean; modal?: boolean; fields?: number; filled?: boolean; controls: Array<{ name: string; x: number; y: number }>; names?: string[] };

function setup(dialog: Facts) {
  delete process.env["TRELLIS_SHARED_SKILLS_DIR"];
  const state = fs.mkdtempSync(path.join(os.tmpdir(), "rv-uncover-"));
  const acts: unknown[] = [];
  let open = true;
  const page = {
    send: async (method: string): Promise<unknown> => (method === "Runtime.evaluate" ? { result: { value: open ? dialog : null } } : {}),
    on: (): (() => void) => () => undefined,
  };
  const actor = {
    driver: { snapshot: async () => ({ url: "http://app.test/", title: "App", viewport: { w: 1280, h: 720 }, refs: [] }) },
    act: async (req: unknown) => {
      acts.push(req);
      open = false;
      return { ok: true, result: "ok", summary: "done" };
    },
  };
  const ctl: LearnPaneController = {
    list: () => [{ pane_id: "p1", title: "App", app: "http://app.test", agent_id: "coder", source: "owner_open_app", in_canvas: "main" }],
    get: (id) => (id === "p1" ? ({ app: "http://app.test", actor, page } as never) : undefined),
  };
  const w = createLearnWiring({ controller: ctl, stateDir: state, append: async () => {}, settleMs: 0, approvals: createRunApprovals(), mode: () => "advisor", machine: () => "ryzen" } as never)!;
  assert.ok(w);
  return { w, acts };
}

const at = (name: string, x: number) => ({ name, x, y: 100 });

test("REVIEW uncover-a: a compose dialog an earlier step of this mission opened (draft typed in it) is not closed before the next step", async () => {
  const t = setup({
    by: "Hi Bob, here are the Q3 numbers",
    words: "New message",
    text: "New message To bob@corp.test Subject Q3 numbers Hi Bob, here are the Q3 numbers",
    modal: true,
    fields: 3,
    filled: true,
    controls: [at("Close", 900), at("Send", 300)],
  });
  try {
    const r = await t.w.uncover("p1", "Attach the file report.pdf to the email The file report.pdf is attached");
    assert.deepEqual({ cleared: r.cleared, acts: t.acts.length }, { cleared: [], acts: 0 }, `pressed ${JSON.stringify(r.cleared)}: the owner's draft is gone`);
  } finally {
    t.w.close();
  }
});

test("REVIEW uncover-b: the Rename dialog this very step's skill opened is not closed before the agent takes over the step", async () => {
  const t = setup({ by: "Name", words: "Rename file", text: "Rename file Name report.pdf Cancel Rename", modal: true, fields: 1, filled: true, controls: [at("Close", 900), at("Cancel", 500), at("Rename", 600)] });
  try {
    const r = await t.w.uncover("p1", "Rename the file to Q3 final The file is named Q3 final");
    assert.deepEqual({ cleared: r.cleared, acts: t.acts.length }, { cleared: [], acts: 0 }, `pressed ${JSON.stringify(r.cleared)}`);
  } finally {
    t.w.close();
  }
});

test("REVIEW uncover-c: a login dialog is not closed silently (the agent is told, or it is left alone)", async () => {
  const t = setup({ by: "Email", words: "Sign in to continue", text: "Sign in to continue Email Password Forgot password?", modal: true, controls: [at("Close", 900), at("Sign in", 600)] });
  try {
    const r = await t.w.uncover("p1", "Open my saved trips My trips are listed");
    assert.deepEqual({ cleared: r.cleared, acts: t.acts.length }, { cleared: [], acts: 0 }, `pressed ${JSON.stringify(r.cleared)}`);
    assert.match(r.note ?? "", /Sign in to continue.*did not close it.*sign ?in/i);
  } finally {
    t.w.close();
  }
});

test("REVIEW uncover-control-1: a real first-run tour over the page is put away with its Skip control", async () => {
  const t = setup({ by: "Welcome to Acme", words: "Welcome to Acme", text: "Welcome to Acme Take a quick tour Skip tour Next", modal: true, controls: [at("Skip tour", 400), at("Next", 600)] });
  try {
    const r = await t.w.uncover("p1", "Open my saved trips My trips are listed");
    assert.deepEqual(r.cleared, ["Skip tour"]);
  } finally {
    t.w.close();
  }
});

test("REVIEW uncover-control-2: a dialog the step names by its heading is left alone", async () => {
  const t = setup({ by: "Name", words: "Rename file", text: "Rename file Name report.pdf", modal: true, controls: [at("Close", 900)] });
  try {
    const r = await t.w.uncover("p1", "In the Rename file dialog type Q3 final");
    assert.deepEqual({ cleared: r.cleared, acts: t.acts.length }, { cleared: [], acts: 0 });
  } finally {
    t.w.close();
  }
});

test("R154 F8: a dialog that holds an editable field is never closed, whatever its words (note to the agent instead)", async () => {
  const t = setup({ by: "Tell us more", words: "Feedback", text: "Feedback How was it? Skip", modal: true, fields: 1, controls: [at("Skip", 400)] });
  try {
    const r = await t.w.uncover("p1", "Open my saved trips My trips are listed");
    assert.deepEqual({ cleared: r.cleared, acts: t.acts.length }, { cleared: [], acts: 0 });
    assert.match(r.note ?? "", /Feedback.*holds a field to type in/);
  } finally {
    t.w.close();
  }
});

test("R154 F8: a tour with no field is still closed with Skip (the fields rule does not stop a first-run tour)", async () => {
  const t = setup({ by: "Welcome", words: "Welcome", text: "Welcome to Acme Take a quick tour", modal: true, fields: 0, controls: [at("Skip", 400), at("Next", 600)] });
  try {
    const r = await t.w.uncover("p1", "Open my saved trips My trips are listed");
    assert.deepEqual(r.cleared, ["Skip"]);
  } finally {
    t.w.close();
  }
});
