// CC1/CC6 (docs/v1.3.0/k62-overlord-vs-minion.md section 5.2): the Overlord chat (createAssist in assist.ts) on screens
// "operate" and "browser" runs on the shared chat core (chat/chat_turn.ts): ONE agent turn with native tools, its step lines,
// "What I did", the closing line on error. The mission and team screens keep the JSON form patch.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createAssist as createAssistReal, type AssistDeps, type AssistScreen, type AssistTurnOptions, type AssistTurnResult, type PaneOp } from "./assist.ts";
import { retryPrompt } from "./prompts.ts";
import { createStepFeed } from "./steps.ts";

const createAssist = (d: AssistDeps) => createAssistReal({ agentName: () => "", now: () => new Date("2026-12-16T10:00:00Z"), ...d });

function scripted(replies: string[]) {
  const prompts: string[] = [];
  const opts: AssistTurnOptions[] = [];
  return {
    prompts,
    opts,
    runTurn: async (p: string, o: AssistTurnOptions): Promise<AssistTurnResult> => {
      prompts.push(p);
      opts.push(o);
      return { text: replies.shift() ?? "" };
    },
  };
}

const PAGE_SCREENS = ["operate", "browser"] as const satisfies readonly AssistScreen[];
const until = async (ok: () => boolean): Promise<void> => {
  for (let i = 0; i < 200 && !ok(); i++) await new Promise((r) => setTimeout(r, 5));
};

test("PIN-OVERLORD: a pane request on operate and browser is ONE native turn; its tool events are the steps and its reports What I did", async () => {
  for (const screen of PAGE_SCREENS) {
    const prompts: string[] = [];
    const a = createAssist({
      runTurn: async (prompt, opts) => {
        prompts.push(prompt);
        assert.equal(opts.profile, "overlord-assist");
        opts.onEvent?.({ type: "tool_execution_start", data: { tool_call_id: "c1", tool: "pane_act", args: { pane_id: "p1", kind: "click", text: "Save" } } });
        opts.onEvent?.({ type: "tool_execution_end", data: { tool_call_id: "c1", ok: true, summary: "ok" } });
        return { text: "I clicked Save.", stop_reason: "end", reports: [{ ok: true, summary: 'Clicked "Save"', url: "https://app.test/settings", title: "Settings" }] };
      },
      paneAct: async () => "Title: Settings",
    });
    const res = await a.ask({ screen, text: "click Save", mission_id: "m1" });
    assert.equal(prompts.length, 1, `${screen}: one agent turn for the whole request`);
    assert.doesNotMatch(prompts[0]!, /Answer with JSON|pane_act field of your JSON answer/, `${screen}: no JSON answer shape`);
    assert.match(prompts[0]!, /You are the overlord assistant\.[\s\S]*\n\nclick Save$/, `${screen}: the overlord's note, then the owner's words`);
    assert.deepEqual(res.steps?.map((s) => s.text), ["clicked Save", "done"]);
    assert.equal(res.say, 'I clicked Save.\n\nWhat I did:\n1. Clicked "Save"\nThe page now shows: "Settings" at https://app.test/settings');
    assert.equal(res.stop_reason, "end");
    assert.equal(res.acted, undefined, "no JSON pane step ran");
    const hist = await a.history(screen, "m1");
    const reply = hist.find((m) => m.role === "agent");
    assert.equal(reply?.text, res.say);
    assert.deepEqual(reply?.steps?.map((s) => s.text), ["clicked Save", "done"]);
  }
});

test("PIN-OVERLORD: a turn on operate and browser that ends in error gives the closing line, saved in the chat", async () => {
  for (const screen of PAGE_SCREENS) {
    const a = createAssist({
      runTurn: async () => {
        throw Object.assign(new Error("terminated: read EPIPE"), { code: "E_PROVIDER" });
      },
    });
    const res = await a.ask({ screen, text: "click Save" });
    assert.equal(res.say, "The model stopped answering (terminated: read EPIPE), so the answer was not finished. What was already done on the page stays done; send it again if it did not work.");
    assert.equal(res.stop_reason, "error");
    assert.ok((await a.history(screen)).some((m) => m.role === "agent" && m.text === res.say));

    const b = createAssist({ runTurn: async () => ({ text: "", stop_reason: "error" }) });
    const r2 = await b.ask({ screen, text: "what is on screen?" });
    assert.match(r2.say, /^The model stopped answering, so the answer was not finished\./);
  }
});

test("PIN-OVERLORD: a take_work tool call on operate and browser waits for the machine's answer in the same turn", async () => {
  for (const screen of PAGE_SCREENS) {
    let release: () => void = () => undefined;
    const machineDone = new Promise<void>((r) => (release = r));
    let calls = 0;
    let started = false;
    const a = createAssist({
      runTurn: async (_prompt, opts) => {
        calls += 1;
        opts.onEvent?.({ type: "tool_execution_start", data: { tool_call_id: "w1", tool: "take_work", args: { machine: "effibit01", instruction: "check disk usage" } } });
        started = true;
        await machineDone; // the node's take_work tool waits for the machine agent's answer
        opts.onEvent?.({ type: "tool_execution_end", data: { tool_call_id: "w1", ok: true, summary: "Disk is 40% used." } });
        return { text: "effibit01 checked the disk: 40% used.", stop_reason: "end" };
      },
      machines: () => [{ node: "n-eff", name: "effibit01", online: true }],
      work: { take: async () => ({ task_id: "t-1", moved_to_running: true }), stop: async () => 0, status: () => "" },
    });
    let settled = false;
    const pending = a.ask({ screen, text: "ask effibit01 to check disk usage", mission_id: "m1" }).then((r) => {
      settled = true;
      return r;
    });
    await until(() => started);
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(settled, false, `${screen}: the answer waits for the machine`);
    release();
    const res = await pending;
    assert.equal(calls, 1, `${screen}: the hand-off is a tool of the one turn, not a second model call`);
    assert.match(res.say, /^effibit01 checked the disk: 40% used\.\n\nWhat I did:\n1\. Handed the work to effibit01$/);
    assert.doesNotMatch(res.say, /Note: no action was run/);
    assert.deepEqual(res.steps?.length, 2);
  }
});

test("PIN-OVERLORD: plain words on operate and browser are the answer in one turn; the mission and team screens keep the JSON patch and its one retry", async () => {
  for (const screen of PAGE_SCREENS) {
    const plain = scripted(["Just plain words."]);
    const r = await createAssist({ runTurn: plain.runTurn }).ask({ screen, text: "what is the status?" });
    assert.equal(plain.prompts.length, 1);
    assert.equal(r.say, "Just plain words.");
    // an old JSON-shaped say (a session that still answers the old way) is read, never shown raw
    const old = scripted([JSON.stringify({ say: "Old shape.", patch: null })]);
    assert.equal((await createAssist({ runTurn: old.runTurn }).ask({ screen, text: "what is the status?" })).say, "Old shape.");
    assert.equal(old.prompts.length, 1);
  }
  for (const screen of ["mission", "team"] as const satisfies readonly AssistScreen[]) {
    const s = scripted(["{broken json", JSON.stringify({ say: "Recovered answer.", patch: null })]);
    const r = await createAssist({ runTurn: s.runTurn }).ask({ screen, text: "what should I fill in?" });
    assert.equal(s.prompts.length, 2);
    assert.match(s.prompts[0]!, /Answer with JSON only/);
    assert.equal(s.prompts[1], retryPrompt("what should I fill in?"));
    assert.equal(r.say, "Recovered answer.");
    assert.equal(r.steps, undefined);
  }
});

test("PIN-OVERLORD (until cc7): a reply that still carries JSON {say, pane_act} on operate and browser runs the JSON pane loop", async () => {
  // Screen: operate
  const opOps: PaneOp[] = [];
  const opTurns = scripted([
    JSON.stringify({ say: "Clicking Save.", patch: null, pane_act: { node: "n1", pane_id: "p1", kind: "click", ref: "e5" } }),
    JSON.stringify({ say: "Clicked Save.", patch: null }),
    JSON.stringify({ say: "Saved it.", patch: null }),
  ]);
  const opAssist = createAssist({
    runTurn: opTurns.runTurn,
    paneAct: async (op) => {
      opOps.push(op);
      return op.kind === "snapshot" ? "Title: Settings\nhttps://app.test/settings" : "step 1 click: ok";
    },
  });
  const opRes = await opAssist.ask({ screen: "operate", text: "click Save", mission_id: "m1" });
  assert.deepEqual(
    opOps.map((o) => [o.node, o.pane_id, o.kind, o.ref]),
    [
      ["n1", "p1", "click", "e5"],
      ["n1", "p1", "snapshot", undefined],
    ],
  );
  assert.equal(opRes.acted?.ok, true);
  assert.equal(opRes.acted?.op.kind, "click");
  assert.match(opRes.say, /Saved it\.\n\nDone: click on n1\. step 1 click: ok\nDone: snapshot on n1\./);
  assert.match(opRes.say, /Checked: Settings https:\/\/app\.test\/settings/);

  // Screen: browser
  const brOps: PaneOp[] = [];
  const brTurns = scripted([
    JSON.stringify({ say: "Typing query.", patch: null, pane_act: { node: "overlord", pane_id: "x-1", kind: "type", ref: "e2", text: "trellis" } }),
    JSON.stringify({ say: "Typed query.", patch: null }),
    JSON.stringify({ say: "Typed it.", patch: null }),
  ]);
  const brAssist = createAssist({
    runTurn: brTurns.runTurn,
    browserTabs: () => [{ node: "overlord", pane_id: "x-1", url: "https://app.test/search", title: "Search" }],
    paneAct: async (op) => {
      brOps.push(op);
      return op.kind === "snapshot" ? "Title: Search\nhttps://app.test/search" : "step 1 type: ok";
    },
  });
  const brRes = await brAssist.ask({ screen: "browser", text: "type trellis" });
  assert.deepEqual(
    brOps.map((o) => [o.node, o.pane_id, o.kind, o.ref]),
    [
      ["overlord", "x-1", "snapshot", undefined],
      ["overlord", "x-1", "type", "e2"],
      ["overlord", "x-1", "snapshot", undefined],
    ],
  );
  assert.equal(brRes.acted?.ok, true);
  assert.match(brRes.say, /Typed it\.\n\nDone: type on overlord\. step 1 type: ok\nDone: snapshot on overlord\./);
});

