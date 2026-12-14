// Card K2: exploring starts at once only when the owner typed it in THIS machine's own chat. Arriving any other way (the
// overlord's link, an agent's app_learn call, an unknown origin) it asks this machine's owner first, on the real learn wiring.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { stopExploring } from "../../mission/src/learn/explore_stop.ts";
import { createRunApprovals } from "../../mission/src/trust/run_approvals.ts";
import { createAgentControl } from "./agent_control.ts";
import { agentLearn, createLearnWiring, nodeExploreSession, type LearnPaneController } from "./wire_learn.ts";
import { createMinionChat, wireUiMinion } from "./wire_ui_minion.ts";
import { overlordExploreChat } from "./wire_ui_overlord.ts";

const ASK = "explore this app for 5 minutes";
const NOT_APPROVED = /You did not approve exploring .+, so I did not start, and nothing was recorded\./;
const hint = (h: Record<string, unknown>): string => `wl1:${JSON.stringify(h)}`;
const agentStart = (): Promise<unknown> => agentLearn({ action: "start", agent_id: "coder", pane_id: "p1", app_name: hint({ explore: true, minutes: 5 }) });

/** The real wiring over temp-dir stores and real RunApprovals; only the app's page is a fake. `acts` = what reached the pane. */
function setup(t: TestContext, o: { agentApprovalWaitMs?: number } = {}) {
  delete process.env["TRELLIS_SHARED_SKILLS_DIR"];
  const state = fs.mkdtempSync(path.join(os.tmpdir(), "learn-origin-"));
  const acts: unknown[] = [];
  let url = "http://shop.test:8080/orders";
  const pane = {
    app: "http://shop.test:8080",
    actor: {
      driver: { snapshot: async () => ({ url, title: "Shop", viewport: { w: 1280, h: 720 }, refs: [] }) },
      act: async (req: unknown) => {
        acts.push(req);
        const r = req as { kind?: string; url?: string };
        if (r.kind === "navigate" && r.url) url = r.url;
        return { ok: true, result: "ok", summary: "done" };
      },
    },
    page: { send: async () => ({}), on: () => () => {} },
  };
  const ctl: LearnPaneController = {
    list: () => [{ pane_id: "p1", title: "Shop", app: "http://shop.test:8080", agent_id: "coder", source: "owner_open_app", in_canvas: "main" }],
    get: (id) => (id === "p1" ? pane : undefined),
  };
  const approvals = createRunApprovals();
  const w = createLearnWiring({
    controller: ctl,
    stateDir: state,
    append: async () => {},
    settleMs: 0,
    closePollMs: 20,
    downloadWaitMs: 20,
    approvals,
    mode: () => "advisor",
    machine: () => "testbox",
    ...o,
  })!;
  t.after(() => {
    stopExploring("p1");
    w.close();
    fs.rmSync(state, { recursive: true, force: true });
  });
  // An exploring agent turn: counted, then the owner's Stop ends the session so no test waits out its minutes.
  const ran = { turns: 0 };
  const turn = async (): Promise<{ text: string; stop_reason: string }> => {
    ran.turns++;
    stopExploring("p1");
    return { text: "Looked around.", stop_reason: "end" };
  };
  const nothingStarted = (): void => {
    assert.equal(ran.turns, 0, "no agent turn");
    assert.deepEqual(acts, [], "nothing reached the pane");
  };
  return { state, acts, approvals, w, ran, turn, nothingStarted };
}
type Setup = ReturnType<typeof setup>;

/** Waits until `run` asks or ends without asking, then answers its one card. */
async function answer(s: Setup, run: Promise<unknown>, decision: "approve" | "deny"): Promise<void> {
  let settled = false;
  void run.then(() => (settled = true), () => (settled = true));
  for (let i = 0; i < 400 && !settled && s.approvals.pending().length === 0; i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(s.approvals.pending().length, 1, "expected 1 approval card");
  const card = s.approvals.pending()[0]!;
  assert.match(card.what, /^Explore .+ on testbox by itself for up to 5 minutes\. It only looks around/);
  assert.match(card.task_id, /^learn-rec:/);
  s.nothingStarted();
  assert.ok(s.approvals.decide(card.id, decision, "owner"));
}

/** The overlord's chat over the link: terminal.run with agent_turn, answered by terminal.out (the core port is the only fake). */
function overLink(t: TestContext, s: Setup): Promise<string> {
  let deliver: (d: unknown) => void = () => {};
  let reply: (text: string) => void = () => {};
  const said = new Promise<string>((r) => (reply = r));
  const port = {
    async hello() {
      return { role: "minion" };
    },
    async call(method: string, params?: { payload?: { agent_turn_result?: { text?: string; error?: { message: string } } } }) {
      const res = method === "fleet.send" ? params?.payload?.agent_turn_result : undefined;
      if (res) reply(res.text ?? `error: ${res.error?.message}`);
      return {};
    },
    subscribe(kinds: string[], cb: (d: unknown) => void) {
      if (kinds.includes("terminal.run")) deliver = cb;
      return () => {};
    },
    async ledgerAppend(events: unknown[]) {
      return events.map((_e, i) => ({ event_id: `ev-${i}`, seq: i + 1, hash: "h" }));
    },
  };
  const off = wireUiMinion({
    port: port as never,
    agent: async () => "coder",
    chatTurn: async () => (await s.turn()).text,
    stateDir: s.state,
    configDir: s.state,
    onError: (e) => {
      throw e;
    },
  });
  t.after(() => off());
  const payload = { request_id: "x1", agent_turn: { prompt: ASK, session_id: "assist:overlord-chat" } };
  deliver({ from: "ov", envelope: { kind: "terminal.run", sender: "ov", payload } });
  return said;
}

test("typed on this machine's page chat: exploring starts at once, no card", async (t) => {
  const s = setup(t);
  const chat = createMinionChat({ agent: async () => "coder", turns: async () => ({ turn: s.turn }), explore: { session: nodeExploreSession } });
  await chat.ask(ASK);
  assert.equal(s.ran.turns, 1);
  assert.deepEqual(s.approvals.list(), [], "no approval card");
});

test("typed in the overlord's Agent Chat for its own machine: exploring starts at once, no card", async (t) => {
  const s = setup(t);
  await overlordExploreChat({ session: nodeExploreSession()!, runTurn: s.turn })({ text: ASK, session_id: "own-chat" });
  assert.equal(s.ran.turns, 1);
  assert.deepEqual(s.approvals.list(), [], "no approval card");
});

test("over the overlord link: one card, nothing starts before approve, approve starts", async (t) => {
  const s = setup(t);
  const said = overLink(t, s);
  await answer(s, said, "approve");
  await said;
  assert.equal(s.ran.turns, 1);
  assert.equal(s.approvals.list().length, 1, "one card only");
});

test("over the overlord link: deny, nothing starts", async (t) => {
  const s = setup(t);
  const said = overLink(t, s);
  await answer(s, said, "deny");
  assert.match(await said, NOT_APPROVED);
  s.nothingStarted();
});

test("agent app_learn start: one card, approve starts", async (t) => {
  const s = setup(t);
  const run = agentStart();
  await answer(s, run, "approve");
  assert.equal(((await run) as { state: string }).state, "learning");
});

test("agent app_learn start while the owner's own chat turn runs: still one card, deny is E_DENIED", async (t) => {
  const s = setup(t);
  let run: Promise<unknown> | undefined;
  let end: () => void = () => {};
  const ended = new Promise<void>((r) => (end = r));
  const chat = createMinionChat({
    agent: async () => "coder",
    ownerTurns: createAgentControl().ownerTurns,
    turns: async () => ({
      turn: async () => {
        run = agentStart();
        run.catch(() => undefined);
        await ended;
        return { text: "ok", stop_reason: "end" };
      },
    }),
  });
  const asked = chat.ask("look at my orders");
  for (let i = 0; i < 400 && !run; i++) await new Promise((r) => setTimeout(r, 5));
  try {
    await answer(s, run!, "deny");
    await assert.rejects(run!, (e: { code?: string }) => e.code === "E_DENIED");
    s.nothingStarted();
  } finally {
    end();
    await asked;
  }
});

test("agent app_learn start nobody answers: the card is withdrawn (E_TIMEOUT), nothing starts", async (t) => {
  const s = setup(t, { agentApprovalWaitMs: 50 });
  await assert.rejects(agentStart(), (e: { code?: string }) => e.code === "E_TIMEOUT");
  assert.equal(s.approvals.list().length, 1, "expected 1 approval card");
  assert.equal(s.approvals.pending().length, 0, "the card is withdrawn");
  s.nothingStarted();
});

test("port start with no origin fact: one card, deny starts nothing", async (t) => {
  const s = setup(t);
  const run = Promise.resolve(nodeExploreSession()!.start({ pane_id: "p1", minutes: 5 }));
  run.catch(() => undefined);
  await answer(s, run, "deny");
  await assert.rejects(run);
  s.nothingStarted();
});
