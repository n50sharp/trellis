// R123 rework: the adapters the page servers plug in so /stop, /steer and /btw reach the live agent (AuxTurns-shaped port).
import assert from "node:assert/strict";
import { test } from "node:test";

import { assistControlFromTurns } from "./control.ts";

test("assistControlFromTurns: stop, steer and btw go to the named agent and session", async () => {
  const calls: unknown[][] = [];
  const control = assistControlFromTurns(
    {
      cancel: async (a, s) => void calls.push(["cancel", a, s]),
      steer: async (a, s, t, by) => (calls.push(["steer", a, s, t, by]), "steer" as const),
      btw: async (a, s, q) => (calls.push(["btw", a, s, q]), "side"),
    },
    "overlord-assist",
  );
  assert.equal(await control.cancel!("sid~r2"), true);
  assert.equal(await control.steer!("sid~r2", "use blue", "sam"), "steer");
  assert.equal(await control.btw!("sid~r2", "what now?"), "side");
  assert.deepEqual(calls, [["cancel", "overlord-assist", "sid~r2"], ["steer", "overlord-assist", "sid~r2", "use blue", "sam"], ["btw", "overlord-assist", "sid~r2", "what now?"]]);
});

test("assistControlFromTurns: a port that says nothing about steer is read as reached the running turn; follow_up is passed through", async () => {
  const quiet = assistControlFromTurns({ cancel: async () => undefined, steer: async () => undefined }, "a");
  assert.equal(await quiet.steer!("s", "x", "o"), "steer");
  const queued = assistControlFromTurns({ cancel: async () => undefined, steer: async () => "follow_up" }, "a");
  assert.equal(await queued.steer!("s", "x", "o"), "follow_up");
});

test("assistControlFromTurns: without turn.btw on the port, btw is left out so the chat falls back to a side turn", () => {
  const control = assistControlFromTurns({ cancel: async () => undefined, steer: async () => undefined }, "a");
  assert.equal(control.btw, undefined);
});

test("assistControlFromTurns: an agent that is not running makes cancel say nothing ended, not throw", async () => {
  const control = assistControlFromTurns({ cancel: async () => { throw new Error("agent is not running"); }, steer: async () => undefined }, "a");
  assert.equal(await control.cancel!("s"), false);
});
