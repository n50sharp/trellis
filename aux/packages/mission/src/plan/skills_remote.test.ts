// R112d review fix: the overlord asks a minion for its learned skills over the fleet channel the pane actions already use
// (terminal.run skills_op, answered by terminal.out skills_result), so a planner on the overlord sees the skills of the
// machine that will run the step.
import assert from "node:assert/strict";
import { test } from "node:test";

import { createSkillsMinion, createSkillsRemote, isSkillsOp } from "./skills_remote.ts";

const goTo = { name: "Go to [place]", inputs: ["place"], goal: "The map shows the place", status: "working" as const };

function link(card: (app: string) => Promise<{ skills: typeof goTo[]; features?: string[] }>, o: { drop?: boolean } = {}) {
  let remote!: ReturnType<typeof createSkillsRemote>;
  const sent: Array<{ node: string; payload: Record<string, unknown> }> = [];
  const minion = createSkillsMinion({
    card,
    send: async (_kind, payload) => { remote.onOut(payload, "n2"); },
    onError: (e) => { throw e; },
  });
  remote = createSkillsRemote({
    send: async (node, payload) => {
      sent.push({ node, payload });
      if (!o.drop && minion.handles(payload)) await minion.handle(payload);
    },
    timeoutMs: 50,
  });
  return { remote, sent, minion };
}

test("the overlord gets a minion's skills (name, inputs, goal, status) and feature list over its own read-only command", async () => {
  const { remote, sent } = link(async (app) => ({ skills: app === "http://maps.test" ? [goTo] : [], features: ["Live Flights"] }));
  const got = await remote.ask("n2", "http://maps.test");
  assert.deepEqual(got.skills, [goTo]);
  assert.deepEqual(got.features, ["Live Flights"]);
  assert.equal(sent[0]!.node, "n2");
  assert.equal(sent[0]!.payload.command, "skills_op");
  assert.equal(isSkillsOp(sent[0]!.payload), true);
});

test("a minion that does not answer in time rejects (the planner leaves that machine out)", async () => {
  const { remote } = link(async () => ({ skills: [goTo] }), { drop: true });
  await assert.rejects(() => remote.ask("n2", "http://maps.test"), /did not answer/);
});

test("a minion's own failure comes back as a rejection with its words", async () => {
  const { remote } = link(async () => { throw new Error("the learning service is off"); });
  await assert.rejects(() => remote.ask("n2", "http://maps.test"), /learning service is off/);
});

test("an answer from another machine is ignored; an unrelated clean-up answer is not taken", async () => {
  const { remote, sent } = link(async () => ({ skills: [goTo] }), { drop: true });
  const p = remote.ask("n2", "http://maps.test");
  const id = sent[0]?.payload.request_id as string | undefined;
  // the request has not been sent yet at this tick; wait for it
  await new Promise((r) => setImmediate(r));
  const rid = id ?? (sent[0]!.payload.request_id as string);
  assert.equal(remote.onOut({ request_id: "cleanup_x", cleanup_result: { items: [] } }, "n2"), false);
  assert.equal(remote.onOut({ request_id: rid, skills_result: { skills: [] } }, "n9"), false);
  assert.equal(remote.onOut({ request_id: rid, skills_result: { skills: [goTo] } }, "n2"), true);
  assert.deepEqual((await p).skills, [goTo]);
});

test("a redelivered request is answered once", async () => {
  let n = 0;
  const { remote, sent, minion } = link(async () => { n++; return { skills: [goTo] }; });
  await remote.ask("n2", "http://maps.test");
  await minion.handle(sent[0]!.payload);
  assert.equal(n, 1);
});
