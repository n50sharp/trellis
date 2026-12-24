// Tests for chat_turn.ts: the owner chat turn shared by the page chat and exploring (moved from wire_ui_minion.ts + agent_control.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { FAILED_STEP_NOTE, NO_ACTION_NOTE } from "../assist/evidence.ts";
import type { StepEvent } from "../assist/steps.ts";
import { createChatTurn, reportLines } from "./chat_turn.ts";
import type { ChatTurnPorts, ChatTurnReport } from "./chat_turn.ts";

type Out = { text?: string | null; stop_reason?: string };
function rig(out: Out | Error = { text: "hi", stop_reason: "end" }, extra: Partial<ChatTurnPorts> = {}, reports: ChatTurnReport[] | null = null) {
  const log: string[] = [];
  const prompts: string[] = [];
  const ports: ChatTurnPorts = {
    async turn(agent, prompt, opts) {
      log.push(`turn ${agent} ${opts.session_id}`);
      prompts.push(prompt);
      opts.onEvent({ type: "tool" });
      if (out instanceof Error) throw out;
      return out;
    },
    async cancel(agent, sid) {
      log.push(`cancel ${agent} ${sid}`);
    },
    steps: (sid) => (ev) => void log.push(`steps ${sid} ${ev.type}`),
    releaseHolds: (agent, sid) => void log.push(`release ${agent} ${sid}`),
    ...(reports ? { ownerTurns: { begin: (agent: string) => (log.push(`begin ${agent}`), { reports, end: () => void log.push("end") }) } } : {}),
    ...extra,
  };
  return { log, prompts, chat: createChatTurn(ports) };
}
const closing = (why: string) => `The model stopped answering${why}, so the answer was not finished. What was already done on the page stays done; send it again if it did not work.`;
const say = async (r: ReturnType<typeof rig>, text = "hello") => (await r.chat.answer("a1", text, "s1")).say;

test("reportLines: empty", () => {
  assert.deepEqual(reportLines([]), []);
});

test("reportLines: ok and failed with and without a message", () => {
  assert.deepEqual(
    reportLines([
      { ok: true, summary: "Clicked A" },
      { ok: false, summary: "Typed B", error: { code: "gone", message: "no field" } },
      { ok: false, summary: "Typed C", error: { code: "gone", message: "" } },
      { ok: false, summary: "Typed D" },
    ]),
    ["1. Clicked A", "2. Typed B - did not work (gone: no field)", "3. Typed C - did not work (gone)", "4. Typed D - did not work (failed)"],
  );
});

test("reportLines: the last url, with and without a title", () => {
  const a = { ok: true, summary: "A", url: "https://a.test/", title: "First" };
  assert.equal(reportLines([a, { ok: true, summary: "B", url: "https://b.test/" }, { ok: true, summary: "C" }]).at(-1), "The page now shows: https://b.test/");
  assert.equal(reportLines([a]).at(-1), 'The page now shows: "First" at https://a.test/');
});

test("answer: ownerTurns wraps the turn and events reach steps and watch", async () => {
  const seen: string[] = [];
  const r = rig(undefined, { watch: (sid) => (ev) => void seen.push(`${sid} ${ev.type}`) }, []);
  assert.deepEqual(await r.chat.answer("a1", "hello", "s1"), { say: "hi", finished: true });
  assert.deepEqual(r.log, ["begin a1", "turn a1 s1", "steps s1 tool", "end"]);
  assert.deepEqual(seen, ["s1 tool"]);
});

test("answer: task context note goes in front; a rejection means the raw text", async () => {
  const a = rig(undefined, { taskContext: async () => "NOTE" });
  await say(a);
  assert.deepEqual(a.prompts, ["NOTE\n\nhello"]);
  const b = rig(undefined, { taskContext: () => Promise.reject(new Error("no records")) });
  await say(b);
  assert.deepEqual(b.prompts, ["hello"]);
});

test("answer: wrap sees the owner's own words and watch is looked up after wrap started", async () => {
  let listener: ((ev: StepEvent) => void) | undefined;
  const seen: string[] = [];
  const r = rig(undefined, {
    taskContext: async () => "NOTE",
    watch: () => listener,
    wrap: (run) => async (req) => {
      seen.push(req.prompt);
      listener = (ev) => void seen.push(`ev ${ev.type}`);
      return run(req);
    },
  });
  assert.equal(await say(r), "hi");
  assert.deepEqual(seen, ["hello", "ev tool"]);
  assert.deepEqual(r.prompts, ["NOTE\n\nhello"]);
});

test("answer: a wrap that answers itself runs no turn", async () => {
  const r = rig(undefined, { wrap: () => async () => "fast reply" });
  assert.deepEqual(await r.chat.answer("a1", "hello", "s1"), { say: "fast reply", finished: true });
  assert.deepEqual(r.prompts, []);
});

test("answer: a thrown error gives the closing line with the reason and releases holds once, after end", async () => {
  const r = rig(new Error("  model\n\n went   away "), {}, []);
  assert.deepEqual(await r.chat.answer("a1", "hello", "s1"), { say: closing(" (model went away)"), finished: false });
  assert.deepEqual(r.log, ["begin a1", "turn a1 s1", "steps s1 tool", "end", "release a1 s1"]);
});

test("answer: the reason is cut at 160 characters", async () => {
  assert.equal(await say(rig(new Error("x".repeat(400)))), closing(` (${"x".repeat(160)})`));
});

test("answer: stop_reason error gives the closing line without a reason", async () => {
  const r = rig({ text: "half", stop_reason: "error" });
  assert.deepEqual(await r.chat.answer("a1", "hello", "s1"), { say: closing(""), finished: false });
  assert.equal(r.log.filter((l) => l === "release a1 s1").length, 1);
});

test("name prefix on the reply, the closing line and named()", async () => {
  const p = { agentName: () => "Bo" };
  assert.equal(await say(rig(undefined, p)), "Bo: hi");
  assert.equal(await say(rig({ stop_reason: "error" }, p)), `Bo: ${closing("")}`);
  assert.equal(rig(undefined, p).chat.named("yo"), "Bo: yo");
  assert.equal(rig().chat.named("yo"), "yo");
});

test("answer: the reply is cleaned, and empty text is replaced", async () => {
  assert.equal(await say(rig({ text: "clean<|im_end|>", stop_reason: "end" })), "clean");
  assert.equal(await say(rig({ text: "  ", stop_reason: "end" })), "(no answer)");
  assert.equal(await say(rig({ text: null, stop_reason: "max_tokens" })), "The agent stopped: max_tokens.");
});

test("answer: What I did block from the reports", async () => {
  const reports = [{ ok: true, summary: "Clicked Save", url: "https://a.test/" }];
  assert.equal(await say(rig(undefined, {}, reports)), "hi\n\nWhat I did:\n1. Clicked Save\nThe page now shows: https://a.test/");
});

test("answer: evidence note from the reports, none without ownerTurns", async () => {
  assert.equal(await say(rig(undefined, {}, []), "click the button"), `hi\n\n${NO_ACTION_NOTE}`);
  assert.match(await say(rig(undefined, {}, [{ ok: true, summary: "snapshot of the page" }]), "click the button"), new RegExp(`\\n\\n${NO_ACTION_NOTE}$`));
  assert.match(await say(rig({ text: "Done.", stop_reason: "end" }, {}, [{ ok: false, summary: "Clicked Save" }])), new RegExp(`\\n\\n${FAILED_STEP_NOTE}$`));
  assert.equal(await say(rig(), "click the button"), "hi");
});

test("answer: addon notice only with a failed report, and not twice", async () => {
  const p = { addonNotice: () => "Update the add-on." };
  const bad = [{ ok: false, summary: "Clicked Save" }];
  assert.match(await say(rig(undefined, p, bad)), /\n\nUpdate the add-on\.$/);
  assert.doesNotMatch(await say(rig(undefined, p, [{ ok: true, summary: "Clicked Save" }])), /Update the add-on/);
  assert.doesNotMatch(await say(rig(undefined, p)), /Update the add-on/);
  const twice = await say(rig({ text: "Update the add-on.", stop_reason: "end" }, p, bad));
  assert.equal(twice.split("Update the add-on.").length, 2);
});

test("run: steps go to stepsOf; cleaned text; no prefix, report lines or release", async () => {
  const r = rig({ text: " found<|im_end|> ", stop_reason: "end" }, { agentName: () => "Bo" }, [{ ok: true, summary: "Clicked Save" }]);
  assert.deepEqual(await r.chat.run("a1", "look", "explore-1", "s1"), { text: "found", stop_reason: "end" });
  assert.deepEqual(r.log, ["begin a1", "turn a1 explore-1", "steps s1 tool", "end"]);
  assert.deepEqual(await rig({ text: "x" }).chat.run("a1", "look", "e", "s1"), { text: "x" });
});

test("run: rethrows what the turn throws and still ends the owner turn", async () => {
  const r = rig(new Error("boom"), {}, []);
  await assert.rejects(r.chat.run("a1", "look", "explore-1", "s1"), /boom/);
  assert.deepEqual(r.log, ["begin a1", "turn a1 explore-1", "steps s1 tool", "end"]);
});

test("cancel forwards to the port", async () => {
  const r = rig();
  await r.chat.cancel("a1", "s1");
  assert.deepEqual(r.log, ["cancel a1 s1"]);
});
