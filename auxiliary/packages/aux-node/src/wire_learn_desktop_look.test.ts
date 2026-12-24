// v1.4.0 cu10 (docs/v1.4.0/cu0-computer-use-design.md section 7; card t_63aad148): the node side of a desktop card's outcome check.
// nodeStepPort().look on a desktop:<handle> pane is a FRESH read of that window (wire_learn.ts desktopLook): its controls as lines the
// words check reads like page lines, plus ONE line with the window picture's hash (evidence for the owner, no picture bytes). A window
// that is gone, a locked screen or a helper that is down throws with that reason in plain words (the card's gate is then "unsure").
// Real createNodeDesktop over the fake UIA layer (pane/src/desktop/fake.ts); the last two tests go through the real mission runner.
import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { FakeUia, fakeCalculator, FAKE_JPEG_B64 } from "../../pane/src/desktop/fake.ts";
import { createNodeDesktop } from "../../pane/src/desktop/index.ts";
import { startDesktopApp } from "../../mission/src/openapp/minion.ts";
import { createMissionRunner } from "../../mission/src/runner/run.ts";
import { actionWords, outcomeWords } from "../../mission/src/runner/progress.ts";
import type { MissionAgentPort, MissionTurnOutcome, TurnIO } from "../../mission/src/runner/types.ts";
import { TaskRunner } from "../../fleet/src/minion/index.ts";
import { desktopLook, nodeStepPort } from "./wire_learn.ts";
import { setNodeDesktop } from "./panes.ts";

const PICTURE = `picture sha256:${crypto.createHash("sha256").update(Buffer.from(FAKE_JPEG_B64, "base64")).digest("hex").slice(0, 16)}`;

async function calculator(o: { up?: () => boolean } = {}) {
  const uia = new FakeUia();
  uia.launchable["calc.exe"] = () => fakeCalculator();
  const desktop = createNodeDesktop({ layer: () => (o.up?.() ?? true ? uia : undefined), platform: "win32", sleep: async () => undefined });
  const opened = await startDesktopApp(desktop, "calc");
  return { uia, desktop, opened, press: (id: string) => desktop.driver.act({ agentId: "m1", window: opened.window_query, verb: "invoke", locator: { id } }) };
}

test("cu10: a desktop pane's look is a fresh read of its window: one line per named control, then the picture's hash; no picture bytes, no title", async () => {
  const { desktop, opened, press } = await calculator();
  assert.equal(opened.pane_id, "desktop:100");
  const first = await desktopLook(desktop, opened.pane_id);
  assert.ok(first.includes('text "Display is 0"'), first.join("\n"));
  assert.ok(first.includes('button "Seven"') && first.includes('button "Equals"'), first.join("\n"));
  assert.equal(first.at(-1), PICTURE, "ONE picture hash line, last");
  assert.equal(first.filter((l) => l.startsWith("picture ")).length, 1);
  assert.ok(first.every((l) => !l.includes(FAKE_JPEG_B64.slice(0, 20)) && !/^window\b/.test(l) && !l.includes("Calculator")), first.join("\n"));
  // fresh: the display after the agent's presses, not the first read again
  for (const id of ["num3Button", "plusButton", "num4Button", "equalButton"]) assert.equal((await press(id)).ok, true);
  const after = await desktopLook(desktop, opened.pane_id);
  assert.ok(after.includes('text "Display is 7"'), after.join("\n"));
  assert.ok(!after.includes('text "Display is 0"'));
});

test("cu10: a password field's value is never in the look", async () => {
  const { uia, desktop, opened } = await calculator();
  uia.wins[0]!.add({ controlType: "Edit", name: "PIN", patterns: ["Value"], value: "4242", password: true });
  const lines = await desktopLook(desktop, opened.pane_id);
  assert.ok(lines.every((l) => !l.includes("4242")), lines.join("\n"));
});

test("cu10: the window gone, the screen locked or the helper down: the look throws that reason in plain words", async () => {
  const gone = await calculator();
  gone.uia.wins.length = 0; // the owner closed it on the machine
  await assert.rejects(desktopLook(gone.desktop, gone.opened.pane_id), { message: "the window is gone: it was closed on the machine" });

  const locked = await calculator();
  locked.uia.inputDesktopName = ""; // Windows names no input desktop while the screen is locked
  await assert.rejects(desktopLook(locked.desktop, locked.opened.pane_id), { message: "the screen is locked, so the window could not be read" });

  let up = true;
  const down = await calculator({ up: () => up });
  up = false; // the helper in the owner's session stopped
  await assert.rejects(desktopLook(down.desktop, down.opened.pane_id), { message: "the desktop helper is not running, so the window could not be read" });
  await assert.rejects(desktopLook(null, "desktop:100"), { message: "the desktop helper is not running, so the window could not be read" });
});

test("cu10: nodeStepPort().look takes the desktop branch for a desktop:<handle> pane (no learning service needed)", async (t) => {
  const { desktop, opened } = await calculator();
  setNodeDesktop(desktop);
  t.after(() => setNodeDesktop(null));
  const lines = await nodeStepPort().look(opened.pane_id, ["7"]);
  assert.ok(lines.includes('text "Display is 0"'), lines.join("\n"));
  assert.equal(lines.at(-1), PICTURE);
});

// ---- the real runner path: a card on Calculator, its agent acting through the node's desktop driver, checked by nodeStepPort().look ----

function calcCard(): Record<string, unknown> {
  return {
    card_version: 1,
    card_id: "mis-c/c1",
    mission_id: "mis-c",
    mission_name: "Add in Calculator",
    card_no: 1,
    cards: 1,
    title: "Add 3 and 4 in Calculator",
    objective: "Add 3 and 4 in Calculator and report the total.",
    apps: [{ app_id: "app-calc", source: "desktop", command: "calc", name: "Calculator", where: "canvas", owner_tab_rules: false }],
    constraints: [],
    limits: { wall_s: 60, idle_s: 30, soft_requests: 30 },
    information: { inputs: {}, from_cards: {}, skills_hint: [], learned: [], owner_notes: [] },
    gates: [
      { id: "G1", says: "The total is given", check: "answer", fields: { total: "number" }, required: true },
      { id: "G2", says: "The window shows it", check: "page_matches_answer", fields: ["total"], required: true },
    ],
    returns: { total: "number" },
    watch: null,
    mode: "supervisor",
    plan_approved: true,
  };
}

const REPORT = { card_id: "mis-c/c1", status: "done", summary: "I clicked Equals and the display shows 7.", result: { total: 7 }, evidence: ["Display is 7"], gates: [] };

/** One card run on the real runner; the agent presses 3 + 4 = through the node's desktop driver and reports each act as wire_turns.ts does. */
async function runCalcCard(t: { after(fn: () => void): void }, o: { closeBeforeReport?: boolean } = {}) {
  const calc = await calculator();
  setNodeDesktop(calc.desktop);
  t.after(() => setNodeDesktop(null));
  const sent: Array<{ kind: string; payload: Record<string, unknown> }> = [];
  let turns = 0;
  const agent: MissionAgentPort = {
    runTurn: async (_req, io: TurnIO): Promise<MissionTurnOutcome> => {
      turns++;
      for (const [id, name] of [["num3Button", "Three"], ["plusButton", "Plus"], ["num4Button", "Four"], ["equalButton", "Equals"]] as const) {
        const args = { window: calc.opened.window_query, verb: "invoke", locator: { name } };
        const r = await calc.desktop.driver.act({ agentId: "m1", window: calc.opened.window_query, verb: "invoke", locator: { id } });
        const answer = r.ok ? "invoke done on the control. Take a new desktop_snapshot before the next act: the refs moved on." : `verdict: ${r.verdict}. ${r.code} ${r.message}`;
        await io.step({ tools: ["desktop_act"], summary: answer, action: actionWords("desktop_act", args), outcome: outcomeWords("desktop_act", r.ok, answer), ok: r.ok });
      }
      if (o.closeBeforeReport) calc.uia.wins.length = 0;
      return { stop_reason: "end", text: `Done.\n\`\`\`card-report\n${JSON.stringify(REPORT)}\n\`\`\`` };
    },
  };
  const mr = createMissionRunner({
    stepPauseMs: 0,
    pauseWaitMs: 30,
    node: "ryzen",
    host: { open: async () => ({ pane_id: calc.opened.pane_id, window_query: calc.opened.window_query }), close: async () => undefined, closeMission: async () => [] },
    agent,
    allowOrigin: () => true,
    storeBlob: async () => "sha256:x",
    sender: { send: async (kind, payload) => void sent.push({ kind, payload: payload as Record<string, unknown> }) },
    steps: nodeStepPort(),
  });
  const runner = new TaskRunner({
    sender: mr.sender({ send: async (kind, payload) => void sent.push({ kind, payload: payload as Record<string, unknown> }) }),
    agents: mr.agents({ listAgents: async () => [{ agent: "m1" }], runTurn: async () => ({ stop_reason: "end", text: "plain" }), cancelTurn: async () => undefined }),
    defaultAgent: "m1",
    storeResult: mr.storeResult(async () => "sha256:plain"),
    scheduleEvery: () => () => undefined,
  });
  mr.install(runner);
  const app = { app_id: "app-calc", source: "desktop", command: "calc", name: "Calculator" };
  await runner.assign({ task_id: "t1", run_id: "run-t1", mission_id: "mis-c", app_id: app.app_id, app, body: JSON.stringify({ mission_id: "mis-c", instruction: "add", card: calcCard() }) } as never);
  await runner.idle();
  const progress = sent.filter((s) => s.kind === "task.progress").map((s) => String(s.payload["text"] ?? ""));
  const result = sent.find((s) => s.kind === "task.result")?.payload;
  const gates = ((result?.["report"] as { gates?: Array<{ id: string; met: string; evidence: string }> } | undefined)?.gates ?? []);
  return { turns: () => turns, progress, result, blocked: sent.find((s) => s.kind === "task.blocked")?.payload, gates };
}

test("cu10 (runner path): the agent's desktop acts are its receipts and the window's fresh read meets the gate, with the picture hash for the owner", async (t) => {
  const r = await runCalcCard(t);
  const all = r.progress.join("\n");
  assert.equal(r.blocked, undefined, all);
  assert.equal(r.turns(), 1, `no rework: 'I clicked Equals' has its receipt\n${all}`);
  assert.equal(r.result?.["outcome"], "review", all);
  assert.deepEqual(r.gates.map((g) => `${g.id}:${g.met}`), ["G1:yes", "G2:yes"], all);
  const g2 = r.gates.find((g) => g.id === "G2")!;
  assert.match(g2.evidence, /total=7 in "Display is 7"/);
  assert.ok(g2.evidence.includes(`picture of the window: ${PICTURE.replace("picture ", "")}`), g2.evidence);
  assert.ok(r.progress.some((l) => l.includes('clicked "Equals" -> ok')), all);
});

test("cu10 (runner path): the window closed before the check: the gate is unsure with that reason and the card ends done, not fully checked", async (t) => {
  const r = await runCalcCard(t, { closeBeforeReport: true });
  const all = r.progress.join("\n");
  assert.equal(r.blocked, undefined, all);
  assert.equal(r.turns(), 1, "unsure is never reworked");
  assert.deepEqual(r.gates.map((g) => `${g.id}:${g.met}`), ["G1:yes", "G2:unsure"], all);
  assert.equal(r.gates.find((g) => g.id === "G2")!.evidence, "the window is gone: it was closed on the machine");
  assert.ok(r.progress.some((l) => l.startsWith("Card 1 done, not fully checked")), all);
});
