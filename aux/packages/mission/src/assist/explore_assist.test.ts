// D73: Agent Chat to a machine's agent: an "explore this app" message goes to Kheira's explore path (this node's machine), or to the
// minion with the app the owner looks at in a hint line; any other message is the ordinary turn.
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createAssist } from "./assist.ts";

function build(o: { exploreReply?: string | null } = {}) {
  const sent: Array<{ node: string; text: string }> = [];
  const explored: Array<{ node: string; text: string; canvas: Array<{ node: string; pane_id: string }> }> = [];
  const a = createAssist({
    stateDir: mkdtempSync(join(tmpdir(), "d73-assist-")),
    agentName: () => "Kheira",
    runTurn: async () => "{}",
    machines: () => [
      { node: "overlord", name: "main", online: true },
      { node: "ryzen", name: "ryzen", online: true },
    ],
    machineTurn: async (node, text) => (sent.push({ node, text }), "agent answer"),
    exploreChat: async (i) => (explored.push({ node: i.node, text: i.text, canvas: i.canvas }), i.node === "overlord" ? (o.exploreReply === undefined ? "explored it" : o.exploreReply) : null),
  });
  return { a, sent, explored };
}

const ctx = { main_canvas: { node_id: "overlord", pane_id: "p7", app: "Mission Control" } };

test("main machine: an explore message is handled by Kheira's explore path, the agent is not asked directly", async () => {
  const t = build();
  const r = await t.a.ask({ screen: "operate", text: "Explore the app that is open in the canvas for 10 minutes", to: "machine:overlord", context: ctx, canvas: [{ node: "overlord", pane_id: "p7" }] });
  assert.match(r.say, /explored it/);
  assert.deepEqual(t.sent, []);
  assert.deepEqual(t.explored[0]!.canvas, [{ node: "overlord", pane_id: "p7" }]);
});

test("another machine: the message goes to its node with the app the owner looks at in a hint line", async () => {
  const t = build();
  await t.a.ask({ screen: "operate", text: "explore this app for 5 minutes", to: "machine:ryzen", canvas: [{ node: "ryzen", pane_id: "p3" }, { node: "overlord", pane_id: "p7" }] });
  assert.equal(t.sent.length, 1);
  assert.equal(t.sent[0]!.node, "ryzen");
  assert.match(t.sent[0]!.text, /explore this app for 5 minutes\n\[canvas-pane: p3\]/);
});

test("another message goes the ordinary way, with no hint and no explore path", async () => {
  const t = build();
  await t.a.ask({ screen: "operate", text: "open Missions", to: "machine:ryzen", canvas: [{ node: "ryzen", pane_id: "p3" }] });
  assert.equal(t.sent[0]!.text, "open Missions");
  assert.deepEqual(t.explored, []);
});

test("the explore path answers null for a machine that is not on this node: the ordinary turn goes on", async () => {
  const t = build({ exploreReply: null });
  await t.a.ask({ screen: "operate", text: "explore this app", to: "machine:overlord" });
  assert.equal(t.sent.length, 1);
});
