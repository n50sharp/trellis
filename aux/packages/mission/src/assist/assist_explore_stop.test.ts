// v1.0.12 (card t_f0c00ad9): a bare "stop" typed in the overlord's Agent Chat while that chat explores ends the exploring session:
// isExploring is false after, the agent turn is cancelled, and ONE plain line is posted. Without exploring, "stop" goes as before.
// Covered for this machine's own explore (exploreChat, in process) and another machine's (its node; the stop is sent there).
import assert from "node:assert/strict";
import test from "node:test";
import { isExploring } from "../learn/explore_stop.ts";
import { createAssist } from "./assist.ts";
import { createExploreChat, type ExplorePaneRow, type ExploreSessionPort } from "./explore_chat.ts";
import { isExploreStop, stopExploringTurn } from "./explore_chat_stop.ts";

const PANE: ExplorePaneRow = { pane_id: "p-gev", app: "http://127.0.0.1:42003", title: "God's Eye View", owner_opened: true, in_canvas: true };
const machines = [
  { node: "ryzen", name: "ryzen", online: true },
  { node: "effibit01", name: "effibit01", online: true },
];
const ASK = "explore God's Eye View for 15 minutes";

/** The real exploring chat on a fake session; its agent turn runs until it is cancelled. */
function exploring(log: string[]) {
  let active = false;
  const session: ExploreSessionPort = {
    panes: () => [PANE],
    async start(p) {
      log.push("start");
      active = true;
      return { session_id: "lr-1", pane_id: p.pane_id, app: "God's Eye View", ends_at: new Date(Date.now() + 15 * 60_000).toISOString(), minutes: 15 };
    },
    status: () => ({ active, steps: 1 }),
    async finish(_id, o) {
      log.push(`finish save=${o?.save !== false}`);
      active = false;
      return { saved: [], steps: 1, refused: 0 };
    },
  };
  return createExploreChat({
    session,
    setTimer: () => () => undefined,
    turn: (req) => {
      log.push(`turn ${req.session_id}`);
      return new Promise(() => undefined);
    },
    cancel: (sid) => void log.push(`cancel ${sid}`),
  });
}

async function until(f: () => boolean, ms = 3000): Promise<void> {
  const t0 = Date.now();
  while (!f()) {
    if (Date.now() - t0 > ms) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 5));
  }
}

test("the stop words: bare stop, stop it, stop exploring; nothing longer", () => {
  for (const t of ["stop", "Stop.", " stop it! ", "stop exploring", "Stop exploring.", "please stop"]) assert.equal(isExploreStop(t), true, t);
  for (const t of ["stop the watch", "don't stop", "stop exploring and open the map", "explore God's Eye View", "", "/stop"]) assert.equal(isExploreStop(t), false, t);
  assert.equal(stopExploringTurn("stop", "chat:nothing-running"), null, "no exploring on this node: the turn goes on as before");
});

test("overlord chat, this machine: 'stop' ends the exploring, cancels the agent turn and posts one plain line", async () => {
  const log: string[] = [];
  const explore = exploring(log);
  const helper: string[] = [];
  const machine: string[] = [];
  const a = createAssist({
    runTurn: async (p) => (helper.push(p), '{"say":"helper"}'),
    machines: () => machines,
    machineTurn: async (n, p) => (machine.push(`${n}: ${p}`), "machine answer"),
    exploreChat: async ({ node, text, session_id }) => (node === "ryzen" ? explore({ text, session_id }) : null),
  });
  const running = a.ask({ screen: "operate", text: ASK, to: "machine:ryzen" });
  const sid = await a.currentSessionId("operate");
  const key = `chat:${sid}:ryzen`;
  await until(() => isExploring(key) && log.includes(`turn ${key}`));

  const stop = await a.ask({ screen: "operate", text: "stop", to: "machine:ryzen" });
  assert.match(stop.say, /^Stopped exploring God's Eye View as you asked/);
  assert.equal(isExploring(key), false, "the exploring session ended");
  assert.ok(log.includes(`cancel ${key}`), `the agent turn was cancelled: ${log.join(" | ")}`);
  assert.ok(log.includes("finish save=false"), "nothing more saved");
  await running;
  const h = await a.history("operate");
  assert.deepEqual(h.map((m) => `${m.role}: ${m.text}`), [`owner: ${ASK}`, "owner: stop", `agent: ${stop.say}`], "one line after the stop, none from the explore request");
  assert.deepEqual(helper, [], "the stop never reached the helper's model");
  assert.deepEqual(machine, [], "nor the machine's agent");
});

test("overlord chat helper (no Talk-to): 'stop exploring' ends this chat's exploring too", async () => {
  const log: string[] = [];
  const explore = exploring(log);
  const helper: string[] = [];
  const a = createAssist({
    runTurn: async (p) => (helper.push(p), '{"say":"helper"}'),
    machines: () => machines,
    machineTurn: async () => "machine answer",
    exploreChat: async ({ node, text, session_id }) => (node === "ryzen" ? explore({ text, session_id }) : null),
  });
  const running = a.ask({ screen: "operate", text: ASK, to: "machine:ryzen" });
  const key = `chat:${await a.currentSessionId("operate")}:ryzen`;
  await until(() => isExploring(key));
  const stop = await a.ask({ screen: "operate", text: "stop exploring" });
  assert.match(stop.say, /^Stopped exploring God's Eye View/);
  assert.equal(isExploring(key), false);
  assert.ok(log.includes(`cancel ${key}`));
  await running;
  assert.deepEqual(helper, []);
});

test("overlord chat, without exploring: 'stop' goes the ordinary way (helper turn, machine turn)", async () => {
  const helper: string[] = [];
  const machine: string[] = [];
  const a = createAssist({
    runTurn: async (p) => (helper.push(p), '{"say":"Nothing is running."}'),
    machines: () => machines,
    machineTurn: async (n, p) => (machine.push(`${n}: ${p}`), "Nothing to stop."),
    exploreChat: async () => null,
  });
  const h = await a.ask({ screen: "operate", text: "stop" });
  assert.equal(helper.length, 1, "the helper's model got the message");
  assert.doesNotMatch(h.say, /Stopped exploring/);
  const m = await a.ask({ screen: "operate", text: "stop", to: "machine:effibit01" });
  assert.deepEqual(machine, ["effibit01: stop"]);
  assert.match(m.say, /Nothing to stop/);
});

test("overlord chat, another machine (a minion's node explores): the stop is sent there and one line comes back", async () => {
  const log: string[] = [];
  const explore = exploring(log);
  const sent: string[] = [];
  // the minion node's side, as wire_ui_minion.ts exploringTurn does it: a forwarded bare stop ends its exploring, else the explore runs
  const minion = async (prompt: string, session_id: string): Promise<string> => stopExploringTurn(prompt, session_id) ?? (await explore({ text: prompt, session_id })) ?? `plain: ${prompt}`;
  const a = createAssist({
    runTurn: async () => '{"say":"helper"}',
    machines: () => machines,
    machineTurn: async (n, p, s) => (sent.push(`${n}: ${p}`), n === "effibit01" ? minion(p, s) : "main"),
    exploreChat: async () => null, // not this machine
  });
  const running = a.ask({ screen: "operate", text: ASK, to: "machine:effibit01" });
  const key = `chat:${await a.currentSessionId("operate")}:effibit01`;
  await until(() => isExploring(key));
  const stop = await a.ask({ screen: "operate", text: "stop it", to: "machine:effibit01" });
  assert.match(stop.say, /^Stopped exploring God's Eye View as you asked/);
  assert.equal(isExploring(key), false);
  assert.ok(log.includes(`cancel ${key}`));
  assert.deepEqual(sent, [`effibit01: ${ASK}`, "effibit01: stop it"]);
  await running;
  const h = await a.history("operate");
  assert.equal(h.filter((m) => m.role === "agent").length, 1, "one line, the session's own");
});
