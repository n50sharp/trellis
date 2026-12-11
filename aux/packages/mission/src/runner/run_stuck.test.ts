// D109b (builds on R112d, see steps.test.ts): a stuck mission step tries the advisers' way once by itself before asking the owner.
// R159: a try that says "Step done: yes" on a page that shows the step's place (or does not show it failed) is accepted at once as "confirmed
// (agent, lenient)" (r159_fast_lenient_check.test.ts): no extra try to verify it. The tests below use a "Step done: no" first try, or a page that
// shows an explicit failure, for the paths that still need the extra try and the doubt pass.
// An unconfirmed once step gets exactly ONE more agent turn (what was tried, what the page shows, what the earlier try said, the
// posted advice, "DIFFERENT way"). Still unconfirmed, it passes "with doubt" only when that try says "Step done: yes" AND the page
// shows the step's place; otherwise the same one question. Steps that save/send/delete/buy/purchase/upload get neither.
// Real mission runner on the real TaskRunner; a fake host, sender, agent and step port at the edge.
import { test } from "node:test";
import assert from "node:assert/strict";
import { minion } from "@trellis/fleet";
import { createMissionRunner } from "./run.ts";
import { confirmDoneWhen, pausedQuestion, type StepPort, type StepSkillCall } from "./steps.ts";
import type { MissionAgentPort, MissionTurnRequest, TurnIO } from "./types.ts";

const origin = "http://app.test:4173";

type Page = { lines: string[] };
type Advice = (p: { mission_id: string; task_id: string; since_ms: number }) => string[] | Promise<string[]>;
type Sent = { kind: string; payload: Record<string, unknown> };

interface Rig {
  sent: Sent[];
  turns: MissionTurnRequest[];
  skillCalls: StepSkillCall[];
  adviceCalls: Array<{ mission_id: string; task_id: string; since_ms: number }>;
  blobs: string[];
  mr: ReturnType<typeof createMissionRunner>;
  runner: minion.TaskRunner;
  page: Page;
  say(text: string): Promise<"steered" | "kept">;
  assign(body: Record<string, unknown>): Promise<void>;
}

function rig(
  o: {
    skill?: boolean;
    /** The fake agent: may change the page; what it returns is that turn's final text. `n` is the 1-based turn number. */
    agent?: (req: MissionTurnRequest, page: Page, n: number, io: TurnIO) => string | void | Promise<string | void>;
    advice?: Advice;
    page?: string[];
    onSend?: (s: Sent, r: Rig) => void | Promise<void>;
  } = {},
): Rig {
  const sent: Sent[] = [];
  const turns: MissionTurnRequest[] = [];
  const skillCalls: StepSkillCall[] = [];
  const adviceCalls: Rig["adviceCalls"] = [];
  const blobs: string[] = [];
  const page: Page = { lines: o.page ?? ['textbox "Place: Singapore"'] };
  let self: Rig;
  const sender: minion.FleetSender = {
    send: async (kind, payload) => {
      const s = { kind, payload: payload as Record<string, unknown> };
      sent.push(s);
      await o.onSend?.(s, self);
    },
  };
  const agent: MissionAgentPort = {
    runTurn: async (req, io) => {
      turns.push(req);
      const text = await o.agent?.(req, page, turns.length, io);
      return { stop_reason: "end", text: text ?? "Worked on the page." };
    },
  };
  const steps: StepPort & { advice?: Advice } = {
    ...(o.skill ? { runSkill: async (c: StepSkillCall) => (skillCalls.push(c), { status: "done" as const, message: "Done." }) } : {}),
    ...(o.advice ? { advice: async (p: Rig["adviceCalls"][number]) => (adviceCalls.push({ ...p }), o.advice!(p)) } : {}),
    look: async () => [...page.lines],
  };
  const mr = createMissionRunner({
    stepPauseMs: 0, // R183: no 3 s pause between steps in tests
    host: { open: async () => ({ pane_id: "pane-1" }), close: async () => undefined, closeMission: async () => [] },
    agent,
    allowOrigin: () => true,
    storeBlob: async (t) => (blobs.push(t), "sha256:x"),
    sender,
    steps,
  });
  const runner = new minion.TaskRunner({
    sender: mr.sender(sender),
    agents: mr.agents({ listAgents: async () => [{ agent: "m1" }], runTurn: async () => ({ stop_reason: "end", text: "plain" }), cancelTurn: async () => undefined }),
    defaultAgent: "m1",
    storeResult: mr.storeResult(async () => "sha256:plain"),
    scheduleEvery: () => () => undefined,
  });
  mr.install(runner);
  self = {
    sent, turns, skillCalls, adviceCalls, blobs, mr, runner, page,
    say: (text) => mr.steer({ task_id: "t1", text, by: "owner" }),
    assign: (body) =>
      runner.assign({
        task_id: "t1",
        run_id: "run-t1",
        mission_id: "mis-1",
        app_id: "app-1",
        app: { app_id: "app-1", source: "web", origin, name: "Map" },
        body: JSON.stringify({ mission_id: "mis-1", app_origin: origin, ...body }),
      } as never),
  };
  return self;
}

const goStep = {
  step_no: 1,
  instruction: "Go to Changi Airport",
  goal: "Show Changi Airport on the map",
  done_when: "the map's place readout shows Changi",
  kind: "once",
  way_hint: "agent" as const,
};
const liveStep = { step_no: 2, instruction: "Turn on Live Flights", goal: "Live Flights on", done_when: "the switch says ON and aircraft show", kind: "once", way_hint: "agent" };
const reportStep = { step_no: 3, instruction: "Open the weather panel", goal: "Weather shown", done_when: 'the "Weather" panel shows', kind: "once", way_hint: "agent" };
/** A step whose check wants three things; a page with two of them shows the step's place but does not confirm. */
const cardStep = {
  step_no: 1,
  instruction: "Open the Changi Airport card",
  goal: "The Changi Airport card is open",
  done_when: 'the "Changi Airport" card shows "Terminal 3" and "Departures"',
  kind: "once",
  way_hint: "agent",
};
const cardPlace = ['heading "Changi Airport"', 'tab "Departures"'];
const changiPage = ['textbox "Place readout: Changi Airport"'];
const livePage = ['switch "Live Flights: ON"', 'img "aircraft"'];

const YES = "I opened it.\nStep done: yes";
const NO = "I could not finish it.\nStep done: no";

const until = async (f: () => boolean, what: string): Promise<void> => {
  for (let i = 0; i < 400; i++) {
    if (f()) return;
    await new Promise((r) => setTimeout(r, 5));
  }
  assert.fail(`timed out waiting for ${what}`);
};
const pause = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const progress = (r: Rig): string[] => r.sent.filter((s) => s.kind === "task.progress").map((s) => String(s.payload["text"] ?? ""));
const questions = (r: Rig): string[] => progress(r).filter((t) => /Retry/.test(t) && /Skip/.test(t) && /Stop/.test(t));
const retried = (r: Rig): string[] => progress(r).filter((t) => t.includes("trying a different way once"));
const ends = (r: Rig): Sent[] => r.sent.filter((s) => s.kind === "task.result" || s.kind === "task.blocked");
const resultOf = (r: Rig): { step_results: Array<Record<string, unknown>>; summary: string } => JSON.parse(r.blobs.at(-1)!);
const count = (text: string, part: string): number => text.split(part).length - 1;

/** runner.idle() with a limit: a run left paused on a question would otherwise never end (and would cancel the tests after it). */
const ended = async (r: Rig): Promise<void> => {
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      r.runner.idle(),
      new Promise<never>((_ok, fail) => {
        timer = setTimeout(() => fail(new Error(`the run did not end after ${r.turns.length} agent turns; asked: ${questions(r)[0] ?? "nothing"}`)), 1500);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
};

test("a stuck step uses the posted recommendation once and the mission goes on without the owner", async () => {
  const advice = "Adviser: type Changi Airport into the Search box and press Enter";
  let firstTurnAt = 0;
  const before = Date.now();
  const r = rig({
    advice: () => [advice],
    agent: async (req, page, n) => {
      if (n === 1) {
        firstTurnAt = Date.now();
        await pause(15); // so "when the step began" and "now" are not the same millisecond
      }
      if (/Do ONLY this step now: Turn on Live Flights/.test(req.text)) page.lines = [...livePage];
      else if (req.text.includes(advice)) page.lines = [...changiPage];
    },
  });
  await r.assign({ instruction: "do the steps", steps_meta: [goStep, liveStep] });
  await ended(r);
  assert.equal(r.turns.length, 3, "step 1, its one extra try, step 2");
  assert.ok(!r.turns[0]!.text.includes(advice));
  assert.ok(r.turns[1]!.text.includes(advice), "the extra turn got the recommendation");
  assert.match(r.turns[2]!.text, /Turn on Live Flights/, "step 2 ran");
  assert.ok(r.sent.some((s) => s.kind === "task.result"));
  assert.equal(questions(r).length, 0, "the owner was not asked");
  const res = resultOf(r);
  assert.deepEqual(res.step_results.map((s) => s["confirmed"]), [true, true]);
  assert.ok(r.adviceCalls.length >= 1);
  const call = r.adviceCalls[0]!;
  assert.equal(call.mission_id, "mis-1");
  assert.equal(call.task_id, "t1");
  assert.ok(call.since_ms <= firstTurnAt, `since_ms ${call.since_ms} is after the first turn started ${firstTurnAt}`);
  assert.ok(call.since_ms >= before, "since the step began, not since for ever");
});

test("the one extra turn says what was tried, what the page shows, what the earlier try said and the advice; then it asks", async () => {
  const advice = ["Adviser: use the Search box at the top", "Overlord: zoom out first, then click the airport marker"];
  const said = "I clicked the marker but the readout did not move.";
  const r = rig({ skill: true, advice: () => advice, agent: (_req, _page, n) => (n === 1 ? said : "Still stuck.") });
  await r.assign({ instruction: "do the steps", steps_meta: [{ ...goStep, way_hint: { skill: "Go to [place]", inputs: { place: "Changi" } } }] });
  await until(() => questions(r).length === 1, "the owner's question");
  assert.equal(r.turns.length, 2, "one try and exactly one more");
  assert.equal(r.skillCalls.length, 1, "the skill is not run again: the extra try is an agent turn only");
  const text = r.turns[1]!.text;
  assert.match(text, /DIFFERENT way/);
  assert.match(text, /skill/i, "what was tried");
  assert.match(text, /Singapore/, "what the page shows");
  assert.ok(text.includes(said), "what the earlier try said");
  for (const line of advice) assert.ok(text.includes(line), `advice line missing: ${line}`);
  assert.match(text, /Go to Changi Airport/, "still the same step");
  assert.equal(retried(r).length, 1);
  assert.equal(count(questions(r)[0]!, "a saved skill"), 1, "the ways are not listed twice");
  assert.equal(count(questions(r)[0]!, "working on the page myself"), 1, "the ways are not listed twice");
  await pause(40);
  assert.equal(r.turns.length, 2);
  assert.equal(questions(r).length, 1, "asked once");
  assert.equal(ends(r).length, 0, "paused");
  await r.say("stop");
  await ended(r);
});

test("what the owner or an adviser says while the step runs goes into the extra turn", async () => {
  const unread = "Try the layers menu on the left";
  const read = "The airport is listed under Favourites";
  const r: Rig = rig({
    agent: async (_req, page, n, io) => {
      if (n === 1) {
        await r.say(read);
        await io.step({ summary: "Looked at the page" }); // the running turn takes this one
        await r.say(unread); // this one it never takes
        return;
      }
      page.lines = [...changiPage];
    },
  });
  await r.assign({ instruction: "do the steps", steps_meta: [goStep] });
  await ended(r);
  assert.equal(r.turns.length, 2);
  assert.ok(r.turns[1]!.text.includes(read), "a line the first turn already received");
  assert.ok(r.turns[1]!.text.includes(unread), "a line the first turn never received");
  assert.equal(questions(r).length, 0);
});

test("never more than one automatic extra try per step, and each stuck step gets its own", async () => {
  const r = rig({ advice: () => [] });
  await r.assign({ instruction: "do the steps", steps_meta: [goStep, liveStep] });
  await until(() => questions(r).length === 1, "the question for step 1");
  assert.equal(r.turns.length, 2);
  await r.say("skip");
  await until(() => questions(r).length === 2, "the question for step 2");
  assert.equal(r.turns.length, 4);
  assert.equal(retried(r).length, 2);
  await pause(40);
  assert.equal(r.turns.length, 4);
  await r.say("stop");
  await ended(r);
});

test("a port without advice, or one whose advice fails, still tries once more", async () => {
  for (const advice of [undefined, (): string[] => { throw new Error("no board"); }]) {
    const r = rig({
      ...(advice ? { advice } : {}),
      agent: (_req, page, n) => {
        if (n === 2) page.lines = [...changiPage];
      },
    });
    await r.assign({ instruction: "do the steps", steps_meta: [goStep] });
    await ended(r);
    assert.equal(r.turns.length, 2);
    assert.match(r.turns[1]!.text, /DIFFERENT way/);
    assert.equal(questions(r).length, 0);
    assert.equal(resultOf(r).step_results[0]!["confirmed"], true);
  }
});

test("every step turn asks the agent to end with Step done: yes or no", async () => {
  const r = rig({});
  await r.assign({ instruction: "do the steps", steps_meta: [goStep] });
  await until(() => questions(r).length === 1, "the owner's question");
  await r.say("retry");
  await until(() => questions(r).length === 2, "the second question");
  assert.equal(r.turns.length, 3, "first try, extra try, owner's retry");
  for (const [i, t] of r.turns.entries()) {
    assert.ok(t.text.includes("Step done: yes"), `turn ${i + 1} does not ask for "Step done: yes"`);
    assert.ok(t.text.includes("Step done: no"), `turn ${i + 1} does not ask for "Step done: no"`);
  }
  await r.say("stop");
  await ended(r);
});

test("the owner's Retry gets what was tried, the page and freshly fetched advice; after it fails there is no further automatic try", async () => {
  const lines = ["Adviser: use the Search box"];
  let firstTurnAt = 0;
  const r = rig({
    skill: true,
    advice: () => [...lines],
    agent: async (_req, _page, n) => {
      if (n === 1) {
        firstTurnAt = Date.now();
        await pause(15);
      }
    },
  });
  await r.assign({ instruction: "do the steps", steps_meta: [{ ...goStep, way_hint: { skill: "Go to [place]", inputs: { place: "Changi" } } }] });
  await until(() => questions(r).length === 1, "the owner's question");
  assert.equal(r.turns.length, 2);
  const fetched = r.adviceCalls.length;
  lines.push("Adviser: the airport is called SIN in this map");
  r.page.lines = ['textbox "Place: Jakarta"'];
  await r.say("retry");
  await until(() => questions(r).length === 2, "it pauses again");
  assert.equal(r.turns.length, 3, "the retry is one turn, with no automatic extra try after it");
  const text = r.turns[2]!.text;
  assert.ok(r.adviceCalls.length > fetched, "advice is fetched again");
  assert.ok(r.adviceCalls.at(-1)!.since_ms <= firstTurnAt, "still since the step began");
  assert.ok(text.includes("Adviser: use the Search box"));
  assert.ok(text.includes("Adviser: the airport is called SIN in this map"));
  assert.match(text, /skill|working on the page/i, "what was tried");
  assert.match(text, /Singapore|Jakarta/, "what the page showed");
  assert.equal(retried(r).length, 1);
  await pause(40);
  assert.equal(r.turns.length, 3);
  await r.say("stop");
  await ended(r);
});

test("R159: 'Step done: yes' on a page that shows the step's place is accepted at the first try (agent, lenient): no extra try, no question", async () => {
  const r = rig({
    page: [...cardPlace],
    agent: (req, page) => {
      if (/Do ONLY this step now: Turn on Live Flights/.test(req.text)) page.lines = [...livePage];
      return YES;
    },
  });
  assert.equal(confirmDoneWhen(cardStep.done_when, cardPlace).confirmed, false, "the check itself does not confirm this page");
  await r.assign({ instruction: "do the steps", steps_meta: [cardStep, liveStep] });
  await ended(r);
  assert.equal(r.turns.length, 2, "step 1 once, then step 2: no extra try to verify");
  assert.equal(questions(r).length, 0);
  assert.equal(retried(r).length, 0);
  assert.ok(progress(r).some((t) => /Step 1 of 2 confirmed \(agent, lenient\): /.test(t)), progress(r).join(" | "));
  assert.ok(r.sent.some((s) => s.kind === "task.result"));
  const [first, second] = resultOf(r).step_results;
  assert.equal(first!["confirmed"], true);
  assert.equal(first!["lenient"], true);
  assert.equal(second!["confirmed"], true);
  assert.notEqual(second!["lenient"], true);
});

test("a first try that says 'Step done: no' still gets the one extra try; the extra try's 'yes' on the step's place is accepted (lenient)", async () => {
  const r = rig({ page: [...cardPlace], agent: (_req, _page, n) => (n === 1 ? NO : YES) });
  await r.assign({ instruction: "do the steps", steps_meta: [cardStep] });
  await ended(r);
  assert.equal(r.turns.length, 2);
  assert.equal(retried(r).length, 1);
  assert.equal(questions(r).length, 0);
  const [s] = resultOf(r).step_results;
  assert.equal(s!["confirmed"], true);
  assert.equal(s!["lenient"], true);
});

test("an owner Retry that says 'Step done: yes' on the step's place passes on the agent's word (lenient)", async () => {
  const r = rig({ page: [...cardPlace], agent: (_req, _page, n) => (n < 3 ? NO : YES) });
  await r.assign({ instruction: "do the steps", steps_meta: [cardStep] });
  await until(() => questions(r).length === 1, "the owner's question");
  assert.equal(r.turns.length, 2);
  await r.say("retry");
  await ended(r);
  assert.equal(r.turns.length, 3);
  assert.equal(questions(r).length, 1);
  const [s] = resultOf(r).step_results;
  assert.equal(s!["confirmed"], true);
  assert.equal(s!["lenient"], true);
});

test("matching coordinates count as the step's place: accepted at the first try (lenient)", async () => {
  const done_when = 'the "Terminal 3" card shows at lat 1.36, lon 103.99';
  const page = ['status "lat 1.36, lon 103.99"'];
  assert.equal(confirmDoneWhen(done_when, page).confirmed, false);
  const r = rig({ page, agent: () => YES });
  await r.assign({ instruction: "do the steps", steps_meta: [{ ...cardStep, done_when }] });
  await ended(r);
  assert.equal(r.turns.length, 1);
  assert.equal(questions(r).length, 0);
  assert.equal(resultOf(r).step_results[0]!["lenient"], true);
});

const noDoubt: Array<{ name: string; done_when: string; page: string[]; says: (n: number) => string }> = [
  { name: "the extra try gives no 'Step done: yes' line", done_when: cardStep.done_when, page: cardPlace, says: (n) => (n === 1 ? NO : "Looks done to me.") },
  { name: "the extra try says 'Step done: no'", done_when: cardStep.done_when, page: cardPlace, says: () => NO },
  { name: "the page shows another place", done_when: cardStep.done_when, page: ['heading "Haneda Airport"', 'tab "Arrivals"'], says: () => YES },
  { name: "the page shows only a minority of what was asked", done_when: cardStep.done_when, page: ['heading "Changi Airport"', 'tab "Arrivals"'], says: () => YES },
  {
    name: "the names are only in the page title and the address",
    done_when: cardStep.done_when,
    page: ['page "Changi Airport Departures - Map"', `address "${origin}/#Changi Airport/Departures"`, 'heading "Singapore"'],
    says: () => YES,
  },
  { name: "a switch is OFF where ON is wanted", done_when: 'the "Live Flights" switch says ON and the "Aircraft" layer shows', page: ['switch "Live Flights: OFF"', 'button "Aircraft"'], says: () => YES },
  {
    name: "a coordinate is more than 1 degree off",
    done_when: 'the "Changi Airport" card shows "Terminal 3" and "Departures" at lat 1.36, lon 103.99',
    page: ['heading "Changi Airport"', 'tab "Departures"', 'heading "Terminal 3"', 'status "lat 35.55, lon 139.78"'],
    says: () => YES,
  },
];
for (const c of noDoubt) {
  test(`no doubt pass, one question after two tries: ${c.name}`, async () => {
    const r = rig({ page: c.page, agent: (_req, _page, n) => c.says(n) });
    await r.assign({ instruction: "do the steps", steps_meta: [{ ...cardStep, done_when: c.done_when }] });
    await until(() => questions(r).length === 1, "the owner's question");
    assert.equal(r.turns.length, 2);
    const expected = pausedQuestion({ step: 1, steps: 1, instruction: cardStep.instruction, done_when: c.done_when, tried: ["agent"], evidence: confirmDoneWhen(c.done_when, c.page).evidence });
    assert.equal(questions(r)[0], expected, "the same single question as before, the way listed once");
    await pause(40);
    assert.equal(r.turns.length, 2);
    assert.equal(questions(r).length, 1);
    assert.equal(ends(r).length, 0, "paused");
    assert.ok(!progress(r).some((t) => /with doubt/.test(t)));
    await r.say("stop");
    await ended(r);
  });
}

for (const word of ["stop", "Stop."]) {
  test(`after a step passed with doubt, the owner's "${word}" ends the task and later steps do not run`, async () => {
    let said = false;
    const r = rig({
      page: [...cardPlace],
      agent: () => YES,
      onSend: async (s, self) => {
        if (said || !/confirmed \(agent, lenient\)/.test(String(s.payload["text"] ?? ""))) return;
        said = true;
        await self.say(word);
      },
    });
    await r.assign({ instruction: "do the steps", steps_meta: [cardStep, liveStep] });
    await ended(r);
    assert.ok(said, "the step passed with doubt");
    const blocked = r.sent.find((s) => s.kind === "task.blocked");
    assert.ok(blocked, "the task ends blocked");
    assert.equal(blocked!.payload["block_reason"], "owner_stopped");
    assert.equal(r.turns.length, 1, "step 2 did not run");
    assert.ok(!r.sent.some((s) => s.kind === "task.result"));
  });
}

test("'stop' sent while the step after a doubt pass is running ends the task before the one after it", async () => {
  const r: Rig = rig({
    page: [...cardPlace],
    agent: async (req, page) => {
      if (/Do ONLY this step now: Turn on Live Flights/.test(req.text)) {
        page.lines = [...livePage];
        await r.say("Stop.");
      }
      return YES;
    },
  });
  await r.assign({ instruction: "do the steps", steps_meta: [cardStep, liveStep, reportStep] });
  await ended(r);
  const blocked = r.sent.find((s) => s.kind === "task.blocked");
  assert.ok(blocked, "the task ends blocked");
  assert.equal(blocked!.payload["block_reason"], "owner_stopped");
  assert.equal(r.turns.length, 2, "step 3 did not run");
  // R205-A: the first turn's brief lists every step; step 3 never became the step being done
  assert.ok(!r.turns.some((t) => /Do ONLY this step now: Open the weather panel/.test(t.text)));
});

test("after a doubt pass, a longer message that only mentions stop does not end the task", async () => {
  let said = false;
  const r = rig({
    page: [...cardPlace],
    agent: (req, page) => {
      if (/Do ONLY this step now: Turn on Live Flights/.test(req.text)) page.lines = [...livePage];
      return YES;
    },
    onSend: async (s, self) => {
      if (said || !/confirmed \(agent, lenient\)/.test(String(s.payload["text"] ?? ""))) return;
      said = true;
      await self.say("do not stop the live feed once it is on");
    },
  });
  await r.assign({ instruction: "do the steps", steps_meta: [cardStep, liveStep] });
  await ended(r);
  assert.ok(said, "the step passed on the agent's word");
  assert.ok(r.sent.some((s) => s.kind === "task.result"));
  assert.equal(r.turns.filter((t) => t.trigger !== "owner").length, 2);
});

// Steps that change or spend something: one agent turn, then the question. The word sits in the instruction or in the goal.
const risky: Array<{ word: string; instruction: string; goal: string }> = [
  { word: "save", instruction: "Save the Changi Airport card", goal: "The card is kept" },
  { word: "send", instruction: "Open the Changi Airport card", goal: "Send the card to the team" },
  { word: "delete", instruction: "Delete the old Changi Airport card", goal: "The old card is gone" },
  { word: "buy", instruction: "Open the Changi Airport card", goal: "Buy the lounge pass on it" },
  { word: "purchase", instruction: "Purchase the pass on the Changi Airport card", goal: "The pass is held" },
  { word: "upload", instruction: "Open the Changi Airport card", goal: "Upload the photo to it" },
];
for (const c of risky) {
  test(`a "${c.word}" step gets no automatic extra try and no doubt pass`, async () => {
    const r = rig({ page: [...cardPlace], advice: () => ["Adviser: press the button again"], agent: () => YES });
    await r.assign({ instruction: "do the steps", steps_meta: [{ ...cardStep, instruction: c.instruction, goal: c.goal }] });
    await until(() => questions(r).length === 1, "the owner's question");
    await pause(40);
    assert.equal(r.turns.length, 1, "one agent turn only");
    assert.equal(retried(r).length, 0);
    await r.say("retry");
    await until(() => questions(r).length === 2, "after the retry it asks again: no doubt pass");
    assert.equal(r.turns.length, 2);
    assert.ok(!progress(r).some((t) => /with doubt/.test(t)));
    assert.equal(ends(r).length, 0);
    await r.say("stop");
    await ended(r);
  });
}
