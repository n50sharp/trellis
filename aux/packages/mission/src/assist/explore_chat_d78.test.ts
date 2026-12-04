// D78 (Kheira v1.0.3): the owner's own sentences start exploring, the app the owner sees is chosen (add-on tab, name, canvas),
// and the chat's agent is the one the session guards.
import assert from "node:assert/strict";
import test from "node:test";
import { chooseExplorePane, createExploreChat, matchExplore, type ExplorePaneRow, type ExploreSessionPort } from "./explore_chat.ts";

const ADDON: ExplorePaneRow = { pane_id: "x-12-abcdef", app: "127.0.0.1", title: "God's Eye View", owner_opened: true, via_addon: true, in_canvas: false };
const MC: ExplorePaneRow = { pane_id: "p1", app: "http://box", title: "Mission Control", owner_opened: true, in_canvas: true };
const ROWS = [ADDON, MC];

test("D78 matcher: the owner's sentences start exploring; stop / do not / questions do not", () => {
  assert.deepEqual(matchExplore("use exploring skill to explore the god eye view"), { minutes: 15 });
  assert.deepEqual(matchExplore("Use the exploring skill to explore God's Eye View for 5 minutes"), { minutes: 5 });
  assert.ok(matchExplore("please use the explore-an-app skill on this app"));
  assert.ok(matchExplore("look around this app"));
  assert.equal(matchExplore("stop exploring"), null);
  assert.equal(matchExplore("do not explore this app"), null);
  assert.equal(matchExplore("how do I use the exploring skill?"), null);
  assert.equal(matchExplore("what is exploring?"), null);
  assert.equal(matchExplore(""), null);
});

test("D78 pane choice: name beats canvas, add-on tab beats canvas, canvas, only shown, else ask", () => {
  assert.deepEqual(chooseExplorePane(ROWS, "p1", "use exploring skill to explore the god eye view"), { pane: ADDON });
  assert.deepEqual(chooseExplorePane(ROWS, "p1", "explore this app", "x-12-abcdef"), { pane: ADDON });
  assert.deepEqual(chooseExplorePane(ROWS, "p1", "explore this app"), { pane: MC });
  assert.deepEqual(chooseExplorePane(ROWS, undefined, "explore this app"), { pane: MC }); // two owned, one in a canvas
  const none = chooseExplorePane([ADDON, { ...MC, in_canvas: false }], undefined, "explore this app");
  assert.ok("say" in none, JSON.stringify(none));
  assert.ok(none.say.includes("God's Eye View") && none.say.includes("Mission Control"), none.say);
  // an address-like title never matches by name
  const addr: ExplorePaneRow = { pane_id: "x-3-abcdef", app: "127.0.0.1", title: "127.0.0.1:42003", owner_opened: true, via_addon: true, in_canvas: false };
  const other: ExplorePaneRow = { ...MC, in_canvas: false };
  const byAddr = chooseExplorePane([addr, other], undefined, "explore 127.0.0.1:42003");
  assert.ok("say" in byAddr, JSON.stringify(byAddr));
});

function fakeSession(o: { fail?: Error } = {}) {
  const starts: Array<{ pane_id: string; minutes: number; agent?: string }> = [];
  let active = false;
  const session: ExploreSessionPort = {
    panes: () => ROWS,
    async start(p) {
      starts.push({ pane_id: p.pane_id, minutes: p.minutes, ...(p.agent ? { agent: p.agent } : {}) });
      if (o.fail) throw o.fail;
      active = true;
      return { session_id: "s1", pane_id: p.pane_id, app: "God's Eye View", ends_at: new Date(Date.now() + 600_000).toISOString(), minutes: p.minutes };
    },
    status: () => ({ active, steps: 2 }),
    async finish() {
      active = false;
      return { saved: [{ title: "God's Eye View", steps: 2 }], steps: 2, refused: 0 };
    },
  };
  return { session, starts };
}

const INPUT = { text: "use exploring skill to explore the god eye view", session_id: "s", agent: "missioner", addonPane: "x-12-abcdef" };

test("D78 createExploreChat: one start on the add-on tab for the chat's agent; the first prompt carries the marker", async () => {
  const f = fakeSession();
  const prompts: string[] = [];
  const chat = createExploreChat({
    session: f.session,
    setTimer: () => () => undefined,
    async turn(t) {
      prompts.push(t.prompt);
      return { text: "mapped it", stop_reason: "end" };
    },
    stallTurns: 1,
  });
  const out = await chat(INPUT);
  assert.equal(f.starts.length, 1);
  assert.equal(f.starts[0]!.pane_id, "x-12-abcdef");
  assert.equal(f.starts[0]!.agent, "missioner");
  assert.ok(prompts.length >= 1);
  assert.ok(prompts[0]!.startsWith("[kheira-explore"), prompts[0]!.slice(0, 80));
  assert.ok(out && out.includes("God's Eye View"), out ?? "null");
});

test("D78 createExploreChat: a denied start is a plain line and no turn", async () => {
  const f = fakeSession({ fail: Object.assign(new Error("no"), { code: "E_DENIED" }) });
  let turns = 0;
  const chat = createExploreChat({ session: f.session, setTimer: () => () => undefined, turn: async () => (turns++, { text: "x" }) });
  const out = await chat(INPUT);
  assert.match(out ?? "", /did not approve/i);
  assert.equal(turns, 0);
  assert.equal(f.starts.length, 1);
});

test("D78 createExploreChat: a start that fails otherwise says why and runs no turn", async () => {
  const f = fakeSession({ fail: Object.assign(new Error("the owner did not answer in time"), { code: "E_TIMEOUT" }) });
  let turns = 0;
  const chat = createExploreChat({ session: f.session, setTimer: () => () => undefined, turn: async () => (turns++, { text: "x" }) });
  const out = await chat(INPUT);
  assert.match(out ?? "", /could not start exploring/i);
  assert.match(out ?? "", /did not answer in time/);
  assert.equal(turns, 0);
});
