import assert from "node:assert/strict";
import test from "node:test";
import { mountFlowNav, stepsDone, FLOW_STEPS } from "./flow-nav.mjs";

function node(tag) {
  const n = { tag, children: [], attrs: {}, dataset: {}, className: "", textContent: "", _cls: new Set() };
  n.classList = {
    add: (c) => n._cls.add(c),
    toggle: (c, on) => (on ? n._cls.add(c) : n._cls.delete(c)),
    contains: (c) => n._cls.has(c),
  };
  n.setAttribute = (k, v) => { n.attrs[k] = v; };
  n.appendChild = (c) => { n.children.push(c); return c; };
  return n;
}
const doc = { head: node("head"), createElement: node };

test("flow bar renders the four steps and marks the current one", async () => {
  const el = node("div");
  const bar = mountFlowNav(el, { doc, current: "team", fetch: async () => ({ ok: true, json: async () => ({ welcome_done: true, mission_id: "m1", team: { size: 2, joined: 0 } }) }) });
  assert.deepEqual(bar.nav.children.map((a) => a.textContent), ["1. Welcome", "2. Mission", "3. Team", "4. Operate"]);
  assert.equal(bar.links.team.attrs["aria-current"], "step");
  assert.equal(bar.links.welcome.attrs["aria-current"], undefined);
  await bar.ready;
  assert.ok(bar.links.welcome.classList.contains("done"));
  assert.ok(bar.links.mission.classList.contains("done"));
  assert.ok(bar.links.operate.classList.contains("todo"));
  assert.equal(bar.links.operate.href, FLOW_STEPS[3].href);
});

test("flow bar still renders when fetch fails; no element is a no-op", async () => {
  const bar = mountFlowNav(node("div"), { doc, current: "welcome", fetch: async () => { throw new Error("x"); } });
  await bar.ready;
  assert.equal(bar.nav.children.length, 4);
  assert.equal(mountFlowNav(null, { doc }), null);
  assert.deepEqual(stepsDone(null), { welcome: false, mission: false, team: false, join: false, operate: false });
});

const answer = (flow) => async () => ({ ok: true, json: async () => flow });

test("before Finish the bar shows the current step; after Finish it is hidden on operate.html only", async () => {
  const pre = mountFlowNav(node("div"), { doc, current: "operate", fetch: answer({ setup_complete: false, welcome_done: true, mission_id: "m1", team: { size: 1, joined: 1 } }) });
  await pre.ready;
  assert.notEqual(pre.nav.hidden, true);
  assert.equal(pre.links.operate.attrs["aria-current"], "step");

  const post = mountFlowNav(node("div"), { doc, current: "operate", fetch: answer({ setup_complete: true, welcome_done: true, mission_id: "m1", team: { size: 1, joined: 1 } }) });
  await post.ready;
  assert.equal(post.nav.hidden, true);
  assert.ok(post.links.operate.classList.contains("done"));

  // a settings page stays visible after completion
  const settings = mountFlowNav(node("div"), { doc, current: "team", fetch: answer({ setup_complete: true, welcome_done: true, mission_id: "m1", team: { size: 1, joined: 1 } }) });
  await settings.ready;
  assert.notEqual(settings.nav.hidden, true);
});

test("a minion sees Welcome, Join, Operate and no Mission or Team step", async () => {
  const bar = mountFlowNav(node("div"), { doc, current: "join", fetch: answer({ role: "minion", setup_complete: false, welcome_done: true, join: { state: "pending" } }) });
  await bar.ready;
  assert.deepEqual(bar.nav.children.map((a) => a.textContent), ["1. Welcome", "2. Join", "3. Operate"]);
  assert.equal(bar.links.join.attrs["aria-current"], "step");
  assert.ok(bar.links.welcome.classList.contains("done"));
  assert.equal(bar.links.team, undefined);
});
