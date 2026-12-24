// Card t_d3f3a87c (R49 + R55): Agent Chat talks to a machine's agent over the fleet, and to the mission agent.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createAgentTurnRemote, createAgentTurnRouter } from "./agent_chat_route.ts";
import { createAgentTurnMinion } from "./minion_chat.ts";
import { createAssist, missionAgentPrompt } from "../../mission/src/assist/index.ts";

/** A fake fleet port: terminal.run to a node reaches that node's real minion-side handler; its terminal.out comes back to the overlord. */
function fleet(nodes: Record<string, (req: { prompt: string; session_id: string }) => Promise<string>>) {
  const ran: Array<{ node: string; prompt: string; session_id: string }> = [];
  const remote = createAgentTurnRemote({ sendRun: async (node, payload) => { void minions[node]!.handle(payload); }, newId: () => `r${ran.length}` });
  const minions: Record<string, ReturnType<typeof createAgentTurnMinion>> = {};
  for (const [node, run] of Object.entries(nodes)) {
    minions[node] = createAgentTurnMinion({
      runTurn: async (r) => { ran.push({ node, prompt: r.prompt, session_id: r.session_id }); return run(r); },
      send: async (_k, payload) => void remote.onOut(payload, node),
      onError: (e) => { throw e; },
    });
  }
  const machineTurn = createAgentTurnRouter({ isSelf: (n) => n === "ryzen", local: async (r) => `main: ${r.prompt}`, remote: remote.remote });
  return { ran, machineTurn };
}

const machines = [
  { node: "ryzen", name: "ryzen", online: true },
  { node: "effibit01", name: "effibit01", online: true },
  { node: "trellis-demo-mn", name: "trellis-demo-mn", online: true },
  { node: "old-box", name: "old-box", online: false },
];

test("the picker lists online machines' agents and, with a mission, the Mission agent first", async () => {
  const a = createAssist({ runTurn: async () => "", machines: () => machines });
  const t = await a.talkTargets!("m1");
  assert.deepEqual(t.map((x) => x.name), ["Mission agent", "ryzen agent", "effibit01 agent", "trellis-demo-mn agent"]);
  assert.equal(t[0]!.recommended, true);
  assert.deepEqual((await a.talkTargets!()).map((x) => x.name), ["ryzen agent", "effibit01 agent", "trellis-demo-mn agent"]);
});

test("a message to effibit01 runs a real turn there (kept session) and the reply lands in the chat by its name", async () => {
  const f = fleet({ effibit01: async (r) => `Looking at it: ${r.prompt}` });
  const a = createAssist({ runTurn: async () => "helper", machines: () => machines, machineTurn: f.machineTurn, agentName: () => "Overlord" });
  const r = await a.ask({ screen: "operate", text: "what is running?", to: "machine:effibit01", mission_id: "m1", by: "ngom" });
  assert.equal(r.say, "effibit01: Looking at it: what is running?");
  await a.ask({ screen: "operate", text: "and now?", to: "machine:effibit01", mission_id: "m1", by: "ngom" });
  assert.equal(f.ran.length, 2);
  assert.equal(f.ran[0]!.session_id, f.ran[1]!.session_id); // follow-ups keep their context
  const h = await a.history("operate", "m1");
  assert.deepEqual(h.map((m) => m.role), ["owner", "agent", "owner", "agent"]);
});

test("an offline machine gives a plain line", async () => {
  const f = fleet({});
  const a = createAssist({ runTurn: async () => "helper", machines: () => machines, machineTurn: f.machineTurn });
  const r = await a.ask({ screen: "operate", text: "hi", to: "machine:old-box", mission_id: "m1" });
  assert.equal(r.say, "old-box is offline");
  assert.deepEqual(f.ran, []);
});

test("a machine that errors is told plainly", async () => {
  const f = fleet({ effibit01: async () => { throw new Error("model down"); } });
  const a = createAssist({ runTurn: async () => "helper", machines: () => machines, machineTurn: f.machineTurn });
  const r = await a.ask({ screen: "operate", text: "hi", to: "machine:effibit01", mission_id: "m1" });
  assert.match(r.say, /effibit01 did not answer: model down/);
});

test("the mission agent gets the mission context, keeps one session per mission, and tell_machine reaches the route", async () => {
  const f = fleet({ effibit01: async (r) => `done: ${r.prompt}` });
  const prompts: string[] = [];
  const sessions: string[] = [];
  const replies = [
    JSON.stringify({ say: "Asking effibit01.", tell_machine: { machine: "effibit01", text: "run the smoke test" } }),
    JSON.stringify({ say: "effibit01 ran the smoke test." }),
  ];
  const a = createAssist({
    runTurn: async (p, o) => { prompts.push(p); sessions.push(o.session_id); return replies.shift() ?? "{}"; },
    machines: () => machines,
    machineTurn: f.machineTurn,
    missionBrief: (id) => `Objective: ship v1 (${id})\nStep 2 on effibit01: running\nFinding: login page slow`,
    agentName: () => "Overlord",
  });
  const r = await a.ask({ screen: "operate", text: "how is it going? have effibit01 test", to: "mission", mission_id: "m1", by: "ngom" });
  assert.match(prompts[0]!, /Objective: ship v1 \(m1\)/);
  assert.match(prompts[0]!, /Step 2 on effibit01: running/);
  assert.match(prompts[0]!, /Do not use terminal or code tools/);
  assert.deepEqual(f.ran.map((x) => [x.node, x.prompt]), [["effibit01", "run the smoke test"]]);
  assert.match(prompts[1]!, /It answered: done: run the smoke test/);
  assert.equal(r.say, "Overlord: effibit01 ran the smoke test.");
  assert.deepEqual(sessions, ["mission-agent:m1", "mission-agent:m1"]);
});

test("the mission agent needs a mission; a bad target is refused", async () => {
  const a = createAssist({ runTurn: async () => "{}" });
  await assert.rejects(a.ask({ screen: "operate", text: "hi", to: "mission" }), /needs a mission/);
  await assert.rejects(a.ask({ screen: "operate", text: "hi", to: "bogus", mission_id: "m1" }), /to must be/);
  assert.match(missionAgentPrompt("", "x"), /no mission context/);
});

test("minion side answers once per request and rejects an empty prompt", async () => {
  const out: Array<Record<string, unknown>> = [];
  let runs = 0;
  const m = createAgentTurnMinion({ runTurn: async () => (runs++, "ok"), send: async (_k, p) => void out.push(p), onError: (e) => { throw e; } });
  const c = { request_id: "q1", command: "agent_turn", agent_turn: { prompt: "hi", session_id: "s" } };
  await m.handle(c); await m.handle(c);
  assert.equal(runs, 1);
  await m.handle({ request_id: "q2", command: "agent_turn", agent_turn: { prompt: " ", session_id: "s" } });
  assert.deepEqual(out.map((o) => o.agent_turn_result), [{ text: "ok" }, { error: { code: "E_BAD_REQUEST", message: "agent_turn needs prompt and session_id" } }]);
});

// R198-A1 (card t_0111f6f1): destructive words sent to a machine's own agent (the overlord's own minion n-local and every other
// machine) are never passed to that agent's model; the owner is told where the confirm card is. Other words go through as before.
test("R198-A1: destructive words never reach a machine's agent, on the self path or over the fleet", async () => {
  const f = fleet({ effibit01: async (r) => `eff: ${r.prompt}` });
  for (const node of ["ryzen", "effibit01"]) {
    for (const words of ["delete all archived missions", "restart the agents on effibit01", "archive this mission", "remove machine effibit01", "delete the Changi mission"]) {
      const said = await f.machineTurn(node, words, "s1");
      assert.match(said, /Overlord chat or the mission's chat/, `${node}: ${words}`);
      assert.doesNotMatch(said, /^(main|eff):/, `${node}: ${words}`);
    }
  }
  assert.equal(f.ran.length, 0, "no turn ran on any minion");
  // ordinary words (and a file to delete on that machine) still go to the agent
  assert.equal(await f.machineTurn("ryzen", "delete notes.txt", "s1"), "main: delete notes.txt");
  assert.equal(await f.machineTurn("effibit01", "yes", "s1"), "eff: yes");
  assert.equal(f.ran.length, 1);
});
