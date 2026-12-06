// R135 (Ryzen v1.0.10, 6 Dec): the owner typed "explore God eye view app", "use exploring skill again to explore the god eye view" and
// "use source code D:\pinokio\api\gods-eye-view.git" in Agent Chat with the picker on its default entry (the chat helper, "overlord
// (NGOM-RYZEN5800X)", no `to`). Those words were only caught in code on the machine-agent route (to: machine:<node>), so the helper's model
// answered them itself: no approval card, no "Exploring ... is finished" closing, no source reader. Every Talk-to route of this machine
// (the default helper, the Mission agent, the main machine's agent) has to reach Kheira's in-code explore and source paths.
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createAssist } from "./assist.ts";

const MISSION = "m-01M8VC4BHN8R3EZQ8Y1HB6306J";
// the two God's Eye View panes on the overlord's canvas at the time (owner_open_app pane, the owner's attached Edge tab)
const CANVAS = [
  { node: "n-local", pane_id: "p-01M95R980JN3EZQ88A2E0Y6A5A" },
  { node: "n-local", pane_id: "x-568211419-013b2e" },
];

function build(o: { mainNode?: string | undefined; machines?: Array<{ node: string; name?: string; online: boolean }> } = {}) {
  const helperTurns: string[] = [];
  const machineTurns: Array<{ node: string; text: string; session: string }> = [];
  const explored: Array<{ node: string; text: string; canvas: Array<{ node: string; pane_id: string }> }> = [];
  const a = createAssist({
    stateDir: mkdtempSync(join(tmpdir(), "r135-routes-")),
    agentName: () => "overlord",
    runTurn: async (prompt) => (helperTurns.push(prompt), JSON.stringify({ say: "helper model answer" })),
    machines: () => o.machines ?? [
      { node: "n-local", name: "main machine", online: true },
      { node: "n_zdccf6cctgfax3lto5fz4dih5q", name: "effibit01", online: true },
    ],
    ...("mainNode" in o ? (o.mainNode === undefined ? {} : { mainNode: () => o.mainNode }) : { mainNode: () => "n-local" }),
    // wire_ui_overlord.ts machineTurn: a source request on this machine is answered by the in-code source reader
    machineTurn: async (node, text, session) => (machineTurns.push({ node, text, session }), /source code/.test(text) ? "SOURCE-READER: approval card shown" : "machine agent answer"),
    // wire_ui_overlord.ts exploreChat: this machine's node runs the in-code exploring session; another machine's gets null
    exploreChat: async (i) => (explored.push({ node: i.node, text: i.text, canvas: i.canvas }), i.node === "n-local" ? "Exploring God's Eye View is finished. I saved 3 skills." : null),
  });
  return { a, helperTurns, machineTurns, explored };
}

const ROUTES: Array<{ label: string; to?: string }> = [
  { label: "default chat helper (no to)" },
  { label: "Mission agent", to: "mission" },
  { label: "main machine agent", to: "machine:n-local" },
];

for (const r of ROUTES) {
  for (const words of ["explore God eye view app", "use exploring skill again to explore the god eye view"]) {
    test(`${r.label}: "${words}" starts Kheira's in-code exploring session on this machine, the chat model is not asked`, async () => {
      const t = build();
      const out = await t.a.ask({ screen: "operate", text: words, mission_id: MISSION, canvas: CANVAS, ...(r.to ? { to: r.to } : {}) });
      assert.equal(t.explored.length, 1, "exploreChat ran");
      assert.equal(t.explored[0]!.node, "n-local");
      assert.equal(t.explored[0]!.text, words);
      assert.deepEqual(t.explored[0]!.canvas, CANVAS);
      assert.match(out.say, /Exploring God's Eye View is finished/);
      assert.deepEqual(t.helperTurns, [], "the helper/mission model never answered it");
      assert.deepEqual(t.machineTurns, [], "no machine agent turn either");
    });
  }

  test(`${r.label}: "use source code D:\\pinokio\\api\\gods-eye-view.git" reaches the in-code source reader on this machine`, async () => {
    const t = build();
    const words = "use source code D:\\pinokio\\api\\gods-eye-view.git";
    const out = await t.a.ask({ screen: "operate", text: words, mission_id: MISSION, canvas: CANVAS, ...(r.to ? { to: r.to } : {}) });
    assert.equal(t.machineTurns.length, 1);
    assert.equal(t.machineTurns[0]!.node, "n-local");
    assert.ok(t.machineTurns[0]!.text.endsWith(words), "the owner's words reach the source matcher (after any work note)");
    assert.match(out.say, /SOURCE-READER/);
    assert.deepEqual(t.helperTurns, []);
    assert.deepEqual(t.explored, [], "a source request is never an explore request");
  });
}

test("default helper: the reply keeps the name the owner talked to (overlord), not the machine's label", async () => {
  const t = build();
  const out = await t.a.ask({ screen: "operate", text: "explore God eye view app", mission_id: MISSION, canvas: CANVAS });
  assert.match(out.say, /^overlord: /);
});

test("default helper: any other message is still the helper's own turn", async () => {
  const t = build();
  const out = await t.a.ask({ screen: "operate", text: "is the exploring ended?", mission_id: MISSION, canvas: CANVAS });
  assert.equal(t.helperTurns.length, 1);
  assert.deepEqual(t.explored, []);
  assert.deepEqual(t.machineTurns, []);
  assert.match(out.say, /helper model answer/);
});

test("default helper: the app the owner looks at is on a minion: the minion's node gets the request with the canvas hint", async () => {
  const t = build();
  await t.a.ask({ screen: "operate", text: "explore this app", context: { main_canvas: { node_id: "n_zdccf6cctgfax3lto5fz4dih5q", pane_id: "p3" } }, canvas: [{ node: "n_zdccf6cctgfax3lto5fz4dih5q", pane_id: "p3" }] });
  assert.equal(t.explored[0]!.node, "n_zdccf6cctgfax3lto5fz4dih5q");
  assert.equal(t.machineTurns.length, 1);
  assert.equal(t.machineTurns[0]!.node, "n_zdccf6cctgfax3lto5fz4dih5q");
  assert.match(t.machineTurns[0]!.text, /explore this app\n\[canvas-pane: p3\]/);
  assert.deepEqual(t.helperTurns, []);
});

test("default helper: no canvas, the main machine explores (its own pane choice asks which app)", async () => {
  const t = build();
  await t.a.ask({ screen: "operate", text: "explore God eye view app" });
  assert.equal(t.explored[0]!.node, "n-local");
  assert.deepEqual(t.helperTurns, []);
});

test("a node that cannot name its main machine and shows no canvas leaves the helper's turn as it was", async () => {
  const t = build({ mainNode: undefined });
  await t.a.ask({ screen: "operate", text: "use source code D:\\x" });
  assert.equal(t.helperTurns.length, 1);
  assert.deepEqual(t.machineTurns, []);
});
