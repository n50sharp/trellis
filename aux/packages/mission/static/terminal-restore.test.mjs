// D106 review: a Terminal card restored after being minimized loads its calls at once, not on the next 30 s tick.
import assert from "node:assert/strict";
import { test } from "node:test";
import { FakeDocument } from "../src/kanban/fakedom.ts";
import { mountTerminal } from "./terminal.mjs";

test("restoring a hidden Terminal card loads the calls right away; nothing is asked while it stays hidden", async () => {
  const doc = new FakeDocument();
  const panel = doc.createElement("div");
  const slot = doc.createElement("div");
  panel.appendChild(slot);
  doc.body.appendChild(panel);
  const timers = [];
  let callsAsked = 0;
  const term = mountTerminal(slot, {
    doc,
    EventSource: null,
    setInterval: (fn, ms) => (timers.push({ fn, ms }), timers.length),
    clearInterval: () => {},
    fetch: async (url) => {
      if (String(url).includes("/terminal/calls")) callsAsked++;
      return { ok: true, status: 200, json: async () => ({ machines: [], rows: [], calls: [], stopped: false }) };
    },
  });
  await new Promise((r) => setTimeout(r, 20));
  const restore = timers.find((t) => t.ms === 1000);
  assert.ok(restore, "a 1 s restore check runs");
  panel.hidden = true;
  restore.fn();
  const whileHidden = callsAsked;
  restore.fn();
  restore.fn();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(callsAsked, whileHidden, "no request while hidden");
  panel.hidden = false;
  restore.fn();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(callsAsked, whileHidden + 1, "calls loaded once when the card comes back");
  restore.fn();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(callsAsked, whileHidden + 1, "and not again while it stays shown");
  term.close();
});
