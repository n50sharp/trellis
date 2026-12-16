// CC1 (docs/v1.3.0/k62-overlord-vs-minion.md section 5): pin today's behaviour of the Overlord chat
// (createAssist in assist.ts on screens "operate" and "browser") before switching it onto chat_turn.ts.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createAssist as createAssistReal, type AssistDeps, type AssistScreen, type AssistTurnOptions, type PaneOp } from "./assist.ts";
import { retryPrompt } from "./prompts.ts";
import { createStepFeed } from "./steps.ts";

const createAssist = (d: AssistDeps) => createAssistReal({ agentName: () => "", now: () => new Date("2026-12-16T10:00:00Z"), ...d });

function scripted(replies: string[]) {
  const prompts: string[] = [];
  const opts: AssistTurnOptions[] = [];
  return {
    prompts,
    opts,
    runTurn: async (p: string, o: AssistTurnOptions) => {
      prompts.push(p);
      opts.push(o);
      return replies.shift() ?? "";
    },
  };
}

test("PIN-OVERLORD: JSON {say, pane_act} on operate and browser runs paneAct and appends Done: <kind> on <node>. lines", async () => {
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

test("PIN-OVERLORD: unreadable reply on operate and browser is asked once more with retryPrompt", async () => {
  for (const screen of ["operate", "browser"] as const satisfies readonly AssistScreen[]) {
    // Broken JSON ("{" present, parse fails) triggers exactly one retry with retryPrompt(text)
    const recovered = scripted(["{broken json", JSON.stringify({ say: "Recovered answer.", patch: null })]);
    const a1 = createAssist({ runTurn: recovered.runTurn });
    const r1 = await a1.ask({ screen, text: "what is the status?" });
    assert.equal(recovered.prompts.length, 2);
    assert.equal(recovered.prompts[1], retryPrompt("what is the status?"));
    assert.equal(r1.say, "Recovered answer.");

    // Second unreadable reply stops retrying and falls back to the first raw reply
    const twiceBad = scripted(["{first broken", "{still broken"]);
    const a2 = createAssist({ runTurn: twiceBad.runTurn });
    const r2 = await a2.ask({ screen, text: "what is the status?" });
    assert.equal(twiceBad.prompts.length, 2);
    assert.equal(r2.say, "{first broken");

    // Plain words without "{" are accepted directly on operate/browser without a retry
    const plain = scripted(["Just plain words."]);
    const a3 = createAssist({ runTurn: plain.runTurn });
    const r3 = await a3.ask({ screen, text: "what is the status?" });
    assert.equal(plain.prompts.length, 1);
    assert.equal(r3.say, "Just plain words.");
  }
});

test("PIN-OVERLORD: take_work answer on operate and browser hands off and waits", async () => {
  for (const screen of ["operate", "browser"] as const satisfies readonly AssistScreen[]) {
    let releaseDone: (v: { outcome: "done"; text: string }) => void = () => undefined;
    const donePromise = new Promise<{ outcome: "done"; text: string }>((r) => (releaseDone = r));
    const taken: Array<{ node: string; instruction: string; wait?: boolean }> = [];

    const s = scripted([
      JSON.stringify({
        say: "Handing this to effibit01.",
        patch: null,
        take_work: { machine: "effibit01", instruction: "check disk usage" },
      }),
      JSON.stringify({ say: "effibit01 checked the disk.", patch: null }),
    ]);

    const a = createAssist({
      runTurn: s.runTurn,
      machines: () => [{ node: "n-eff", name: "effibit01", online: true }],
      work: {
        take: async (req) => {
          taken.push({ node: req.node, instruction: req.request.instruction, ...(req.wait !== undefined ? { wait: req.wait } : {}) });
          return { task_id: "t-1", moved_to_running: true, was: "draft", done: donePromise };
        },
        stop: async () => 0,
        status: () => "",
      },
    });

    let settled = false;
    const pending = a.ask({ screen, text: "ask effibit01 to check disk usage", mission_id: "m1" }).then((r) => {
      settled = true;
      return r;
    });

    for (let i = 0; i < 100 && taken.length === 0; i++) await new Promise((r) => setTimeout(r, 5));
    assert.equal(taken.length, 1);
    assert.deepEqual(taken[0], { node: "n-eff", instruction: "check disk usage", wait: true });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(settled, false, `${screen}: ask() must wait until handed-off work finishes`);

    releaseDone({ outcome: "done", text: "Disk is 40% used." });
    const res = await pending;
    assert.equal(s.prompts.length, 2);
    assert.match(s.prompts[1]!, /1\. effibit01: answered[\s\S]*Disk is 40% used\./);
    assert.equal(res.say, "effibit01 checked the disk.");
    assert.doesNotMatch(res.say, /Note: no action was run/);

    const hist = await a.history(screen, "m1");
    assert.ok(hist.some((m) => m.role === "agent" && m.text === "effibit01: Disk is 40% used."));
  }
});

test("PIN-OVERLORD: runTurn rejection on operate and browser surfaces as an error", async () => {
  for (const screen of ["operate", "browser"] as const satisfies readonly AssistScreen[]) {
    const a = createAssist({
      runTurn: async () => {
        throw Object.assign(new Error("terminated: read EPIPE"), { code: "E_PROVIDER" });
      },
    });
    await assert.rejects(
      a.ask({ screen, text: "click Save" }),
      (e: { code?: string; message?: string }) => e.code === "E_PROVIDER" && e.message === "terminated: read EPIPE",
    );
  }
});

test("PIN-OVERLORD: native tool events produce no step lines in createAssist alone (overlord wiring only)", async () => {
  for (const screen of ["operate", "browser"] as const satisfies readonly AssistScreen[]) {
    let sawOnEvent = false;
    const a = createAssist({
      runTurn: async (_prompt, opts) => {
        sawOnEvent = typeof opts.onEvent === "function";
        opts.onEvent?.({ type: "tool_execution_start", data: { tool_call_id: "c1", tool: "pane_act", args: { pane_id: "p1", kind: "click", text: "Save" } } });
        opts.onEvent?.({ type: "tool_execution_end", data: { tool_call_id: "c1", ok: true, summary: "ok" } });
        return JSON.stringify({ say: "Clicked Save.", patch: null });
      },
    });

    assert.equal("steps" in a, false, "createAssist alone exposes no steps() method");
    // Non-action phrasing keeps partial streaming enabled so runTurn receives opts.onEvent.
    const res = await a.ask({ screen, text: "what happened?", mission_id: "m1" });
    assert.equal(sawOnEvent, true);
    assert.equal((res as { steps?: unknown }).steps, undefined);
    const hist = await a.history(screen, "m1");
    assert.ok(hist.every((m) => m.steps === undefined));
  }

  // Step lines for native tool events come from createStepFeed (wired in aux-node wire_ui_overlord.ts via observeChatEvents).
  const feed = createStepFeed({ now: () => new Date("2026-12-16T10:00:00Z") });
  feed.begin("assist-operate-m1");
  const obs = feed.observer("assist-operate-m1");
  obs({ type: "tool_execution_start", data: { tool_call_id: "c1", tool: "pane_act", args: { pane_id: "p1", kind: "click", text: "Save" } } });
  obs({ type: "tool_execution_end", data: { tool_call_id: "c1", ok: true, summary: "ok" } });
  assert.deepEqual(
    feed.end("assist-operate-m1").map((s) => s.text),
    ["clicked Save", "done"],
  );
});
