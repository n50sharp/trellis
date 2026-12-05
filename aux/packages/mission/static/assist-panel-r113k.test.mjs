// R113k (Kheira v1.0.7): an approval card ends at 15 minutes ("ran out of time") or when stopped; the panel shows how long is left,
// polls at most every 5 s once an approval has been open for more than a minute, and nothing keeps the fast poll after it ended.
import assert from "node:assert/strict";
import { test } from "node:test";

import { FakeDocument } from "../src/kanban/fakedom.ts";
import { approvalNote, mountAssist } from "./assist-panel.mjs";

const MIN = 60_000;
const T0 = Date.parse("2026-12-05T10:00:00.000Z");

function makeHost() {
  const doc = new FakeDocument();
  const host = doc.createElement("aside");
  host.id = "assist-panel";
  doc.body.append(host);
  return { doc, host };
}

function makeFakeFetch(routes) {
  return async (url, init = {}) => {
    const handler = routes[`${(init.method || "GET").toUpperCase()} ${url}`];
    if (!handler) return { ok: false, status: 404, json: async () => ({}) };
    const res = await handler();
    return { ok: res.status >= 200 && res.status < 300, status: res.status, json: async () => res.body };
  };
}

function approval(over = {}) {
  return {
    msg_id: "ap-run:1",
    role: "agent",
    text: "I need your approval to do this: open the price list. You have 15 minutes to answer.",
    at: new Date(T0).toISOString(),
    approval: { request_id: "run:1", state: "pending", label: "", summary: "open the price list", kind: "run", wait_s: 900, deadline: T0 + 15 * MIN, expires_at: new Date(T0 + 15 * MIN).toISOString(), ...over },
  };
}

/** A fake feed: keeps what the panel subscribed with, so the test asks for the interval itself. */
function fakeFeed() {
  const f = { sub: null, subscribe(s) { f.sub = s; return () => { f.sub = null; }; } };
  return f;
}

async function mountWith(messages, clock) {
  const { doc, host } = makeHost();
  const feed = fakeFeed();
  const fetch = makeFakeFetch({ "GET /mission/api/assist?screen=operate": () => ({ status: 200, body: { messages } }) });
  const panel = mountAssist(host, { screen: "operate", fetch, doc, pollMs: 1500, now: () => clock.t, feed });
  await panel.ready;
  for (let i = 0; i < 20 && !feed.sub; i++) await new Promise((r) => setTimeout(r, 5));
  assert.ok(feed.sub, "the panel subscribed to the poll feed");
  return { host, feed, panel };
}

test("an open approval polls every 1.5 s for the first minute, then at most every 5 s", async () => {
  const clock = { t: T0 + 10_000 };
  const { feed, panel } = await mountWith([approval()], clock);
  assert.equal(feed.sub.getIntervalMs(), 1500, "fast while it is new");
  clock.t = T0 + MIN;
  assert.equal(feed.sub.getIntervalMs(), 1500, "exactly one minute is still fast");
  clock.t = T0 + MIN + 1000;
  assert.equal(feed.sub.getIntervalMs(), 5000, "open longer than a minute: at most every 5 s");
  clock.t = T0 + 14 * MIN;
  assert.equal(feed.sub.getIntervalMs(), 5000);
  panel.close?.();
});

test("after the approval runs out of time nothing keeps the fast poll, and the card says so with no buttons", async () => {
  const clock = { t: T0 + 2 * MIN };
  const { feed, host } = await mountWith([approval()], clock);
  assert.equal(feed.sub.getIntervalMs(), 5000);
  clock.t = T0 + 15 * MIN;
  assert.equal(feed.sub.getIntervalMs(), 0, "past its end time on this page's clock: not an open approval");
  // the server's next answer says expired
  await feed.sub.onData({ messages: [approval({ state: "expired" })] });
  const msg = host.querySelector(".assist-msg-approval");
  assert.equal(msg.dataset.approval, "expired");
  assert.equal(msg.querySelector(".assist-approve"), null);
  assert.match(msg.querySelector(".assist-approval-note").textContent, /Ran out of time\. Nothing was done\./);
  assert.equal(feed.sub.getIntervalMs(), 0);
});

test("a stopped approval keeps nothing polling and says 'Stopped'", async () => {
  const clock = { t: T0 + 3 * MIN };
  const { feed, host } = await mountWith([approval()], clock);
  assert.equal(feed.sub.getIntervalMs(), 5000);
  await feed.sub.onData({ messages: [approval({ state: "cancelled", stopped: true })] });
  assert.equal(feed.sub.getIntervalMs(), 0);
  assert.match(host.querySelector(".assist-approval-note").textContent, /^Stopped\. Nothing was done\./);
  assert.equal(host.querySelector(".assist-approve"), null);
});

test("the countdown under an open approval is redrawn as the minutes pass", async () => {
  const clock = { t: T0 + 2 * MIN };
  const { feed, host } = await mountWith([approval()], clock);
  assert.match(host.querySelector(".assist-approval-note").textContent, /Runs out of time in 13 minutes\./);
  clock.t = T0 + 10 * MIN;
  await feed.sub.onData({ messages: [approval()] });
  assert.match(host.querySelector(".assist-approval-note").textContent, /Runs out of time in 5 minutes\./);
  clock.t = T0 + 15 * MIN - 5000;
  await feed.sub.onData({ messages: [approval()] });
  assert.match(host.querySelector(".assist-approval-note").textContent, /Runs out of time in less than a minute\./);
});

test("approvalNote words", () => {
  const exp = new Date(T0 + 15 * MIN).toISOString();
  assert.equal(approvalNote({ state: "expired" }, T0), "Ran out of time. Nothing was done.");
  assert.equal(approvalNote({ state: "cancelled", stopped: true }, T0), "Stopped. Nothing was done.");
  assert.equal(approvalNote({ state: "pending", expires_at: exp }, T0 + 14 * MIN), "Runs out of time in 1 minute.");
  assert.equal(approvalNote({ state: "pending", expires_at: exp }, T0 + 15 * MIN), "This request ran out of time. Nothing was done.");
  assert.equal(approvalNote({ state: "pending" }, T0), "", "no end time: no line");
});
