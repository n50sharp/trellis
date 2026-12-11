// R202 (Cheng 11 Dec): "approve" / "approved" / "yes" typed or said in a mission's chat while that mission's approval card waits answers
// that card, like the Approve button (R193 / R194); it never starts a new agent turn. Fails on main today (proof for the bug).
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { handleAssist } from "./api.ts";
import { createChatApprovals } from "./approvals.ts";

async function serve(words: string) {
  const approvals = createChatApprovals({ runApprovals: null, decide: async () => undefined });
  const decided: Array<{ mission_id: string; decision: string }> = [];
  approvals.setPlanHandler(async (p) => {
    decided.push({ mission_id: p.mission_id, decision: p.decision });
    return undefined as never;
  });
  approvals.postPlan({ mission_id: "m1", revision: 41, steps: [{ step_no: 1, instruction: "open Live Flights", assignee: "overlord" }] } as never);
  const asked: string[] = [];
  const assist = {
    ask: async (i: { text: string }) => {
      asked.push(i.text);
      return { msg_id: "am_x", say: "Mission Run 3: Overlord: Live Flights clicked", patch: null };
    },
    history: async () => [],
  } as never;
  const srv = http.createServer(async (req, res) => {
    const ok = await handleAssist(req, res, { assist, approvals, owner: () => "human:cheng" });
    if (!ok) res.writeHead(404).end();
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  const r = await fetch(`${base}/mission/api/assist`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ screen: "operate", mission_id: "m1", text: words }) });
  await r.json();
  const card = approvals.messages().find((m) => m.approval.request_id === "plan:m1:r41")!;
  srv.close();
  return { asked, decided, state: card.approval.state };
}

for (const words of ["approved", "Approve", "yes", "Approve the mission."]) {
  test(`R202: "${words}" in the mission's chat answers its waiting plan card, no new agent turn`, async () => {
    const r = await serve(words);
    assert.equal(r.state, "approved", "the plan card is still pending after the owner approved it in words");
    assert.deepEqual(r.asked, [], "the words went to a new agent turn (assist.ask) instead of the waiting approval");
  });
}

// ---- R202 beyond the doc's proof: the word list, the reply, and which card (R194: this chat's only) ----
import type { TestContext } from "node:test";
import * as missionWords from "./mission_words.ts";
import { createRunApprovals, type RunApprovals } from "../trust/run_approvals.ts";

// through the namespace, so a missing export fails these cases only, not the whole file
const wordOf = (t: unknown): unknown => (missionWords as unknown as { approvalWordOf(t: unknown): unknown }).approvalWordOf(t);
const misread = (list: unknown[], want: "approve" | "deny" | undefined) => list.map((w) => [w, wordOf(w)]).filter(([, got]) => got !== want);

test("R202 words: approve", () => {
  const list = ["approve", "approved", "Approve", "yes", "yes approve", "ok go", "go ahead", "I approve", "approve it", "approve the mission", "approve the plan", "approve step 3", "Yes, approve it.", "Approved!", "please approve", "approve please", "Approve the mission."];
  assert.deepEqual(misread(list, "approve"), []);
});

test("R202 words: deny", () => {
  assert.deepEqual(misread(["deny", "denied", "reject", "reject it", "deny the plan", "Deny.", "please reject it"], "deny"), []);
});

test("R202 words: a bare 'no', a negation, a question, a sentence or other words are not an answer", () => {
  const list = ["no", "don't approve", "do not approve", "never approve", "approve?", "can you approve it?", "why approve", "yes but change step 2 first", "ok", "go", "yes go ahead and approve the whole plan", "I think you should approve this one", "stop", "", "   ", undefined, null, 42, {}];
  assert.deepEqual(misread(list, undefined), []);
});

type Msg = { msg_id: string; role: string; text: string; approval?: unknown };

async function chat(t: TestContext, o: { runs?: RunApprovals; decide?: (id: string, d: "approve" | "deny") => Promise<unknown> } = {}) {
  const paneDecided: string[] = [];
  const approvals = createChatApprovals({ runApprovals: o.runs ?? null, decide: o.decide ?? (async (id, d) => void paneDecided.push(`${id}:${d}`)) });
  const plans: string[] = [];
  approvals.setPlanHandler(async (p) => void plans.push(`${p.mission_id}:${p.decision}`));
  const asked: string[] = [];
  const assist = {
    ask: async (i: { text: string }) => {
      asked.push(i.text);
      return { msg_id: "am_x", say: "the agent answered", patch: null };
    },
    history: async () => [],
  } as never;
  const srv = http.createServer(async (req, res) => {
    if (!(await handleAssist(req, res, { assist, approvals, owner: () => "human:cheng" }))) res.writeHead(404).end();
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  t.after(() => {
    srv.closeAllConnections();
    srv.close();
  });
  const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}/mission/api/assist`;
  return {
    approvals,
    asked,
    plans,
    paneDecided,
    async post(text: string, mission_id?: string) {
      const r = await fetch(base, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ screen: "operate", text, ...(mission_id ? { mission_id } : {}) }) });
      return { status: r.status, body: (await r.json()) as { msg_id: string; say: string; patch: unknown } };
    },
    /** The chat's lines without the approval cards. */
    async lines(mission_id?: string) {
      const r = await fetch(`${base}?screen=operate${mission_id ? `&mission_id=${mission_id}` : ""}`);
      return ((await r.json()) as { messages: Msg[] }).messages.filter((m) => !m.approval);
    },
    plan(mission_id: string) {
      approvals.postPlan({ mission_id, revision: 1, steps: [{ step_no: 1, instruction: "open Live Flights", assignee: "overlord" }] });
      return `plan:${mission_id}:r1`;
    },
    pane(extra: { node?: string } = {}) {
      approvals.notice({ request_id: "ap-pane", state: "pending", pane_id: "p1", step: 1, kind: "click", label: "Send", summary: "click Send.", wait_ms: 900_000, deadline: Date.now() + 900_000, ...extra });
      return "ap-pane";
    },
    state: (id: string) => approvals.messages().find((m) => m.approval.request_id === id)?.approval.state,
  };
}

test("R202: one card waits here: it is approved, the reply is one 'Approved: ...' line, and both lines are saved in this chat only", async (t) => {
  const c = await chat(t);
  const id = c.plan("m1");
  const { status, body } = await c.post("approved", "m1");
  assert.equal(status, 200);
  assert.equal(c.state(id), "approved");
  assert.deepEqual(c.plans, ["m1:approve"]);
  assert.deepEqual(c.asked, []);
  assert.match(body.say, /^Approved: .*Plan for m1.*\.$/);
  assert.doesNotMatch(body.say, /\.\.$|\n/);
  assert.equal(body.patch, null);
  assert.equal(typeof body.msg_id, "string");

  const mine = await c.lines("m1");
  const i = mine.findIndex((m) => m.role === "owner" && m.text === "approved");
  assert.ok(i >= 0, `the owner's words are not in the chat: ${JSON.stringify(mine)}`);
  assert.equal(mine[i + 1]?.role, "agent");
  assert.equal(mine[i + 1]?.text, body.say);
  assert.equal(mine[i + 1]?.msg_id, body.msg_id);
  for (const other of [await c.lines("m2"), await c.lines()]) {
    assert.deepEqual(other.filter((m) => m.text === "approved" || m.text === body.say), []);
  }
});

test("R202: a pane approval's own full stop is not doubled", async (t) => {
  const c = await chat(t);
  const id = c.pane();
  const { body } = await c.post("yes", "m1");
  assert.equal(body.say, "Approved: click Send.");
  assert.deepEqual(c.paneDecided, [`${id}:approve`]);
  assert.equal(c.state(id), "approved");
  assert.deepEqual(c.asked, []);
});

test("R202: 'deny' cancels the one waiting plan card", async (t) => {
  const c = await chat(t);
  const id = c.plan("m1");
  const { status, body } = await c.post("deny", "m1");
  assert.equal(status, 200);
  assert.equal(c.state(id), "cancelled");
  assert.deepEqual(c.plans, ["m1:cancel"]);
  assert.match(body.say, /^Denied: /);
  assert.deepEqual(c.asked, []);
});

test("R202: two cards wait here: nothing is decided, the reply names both and asks for a click", async (t) => {
  const c = await chat(t);
  const pane = c.pane();
  const plan = c.plan("m1");
  const { status, body } = await c.post("approve", "m1");
  assert.equal(status, 200);
  assert.deepEqual(c.asked, []);
  assert.equal(c.state(pane), "pending");
  assert.equal(c.state(plan), "pending");
  assert.deepEqual([c.plans, c.paneDecided], [[], []]);
  assert.match(body.say, /click Send/);
  assert.match(body.say, /Plan for m1/);
  assert.match(body.say, /Click the one you mean/);
});

test("R202: nothing waits: 'yes' goes to the agent as before", async (t) => {
  const c = await chat(t);
  const { status, body } = await c.post("yes", "m1");
  assert.equal(status, 200);
  assert.deepEqual(c.asked, ["yes"]);
  assert.equal(body.say, "the agent answered");
});

test("R202 / R194: another mission's card is never decided from this mission's chat or the Overlord chat", async (t) => {
  const c = await chat(t);
  const id = c.plan("m2");
  await c.post("approve", "m1");
  await c.post("approve");
  assert.equal(c.state(id), "pending");
  assert.deepEqual(c.plans, []);
  assert.deepEqual(c.asked, ["approve", "approve"]);
});

test("R202: \"don't approve\" decides nothing and goes to the agent", async (t) => {
  const c = await chat(t);
  const id = c.plan("m1");
  await c.post("don't approve", "m1");
  assert.equal(c.state(id), "pending");
  assert.deepEqual(c.asked, ["don't approve"]);
});

test("R202: 'approve step 3' does not approve step 2's ask; 'approve step 2' does", async (t) => {
  const runs = createRunApprovals();
  const c = await chat(t, { runs });
  const { approval } = runs.request({ mission_id: "m1", task_id: "t1", minion: "here", what: "click Search", kind: "step", step: 2, steps: 4 });
  t.after(() => runs.cancelTask("t1"));
  const wrong = await c.post("approve step 3", "m1");
  assert.equal(wrong.status, 200);
  assert.equal(runs.get(approval.id)?.state, "pending");
  assert.deepEqual(c.asked, []);
  assert.match(wrong.body.say, /step/i);
  assert.doesNotMatch(wrong.body.say, /^Approved/);
  const right = await c.post("approve step 2", "m1");
  assert.equal(runs.get(approval.id)?.state, "approved");
  assert.match(right.body.say, /^Approved: /);
  assert.deepEqual(c.asked, []);
});

test("R202: an approval that waits on another machine cannot be pressed from here: the reply says to click it", async (t) => {
  const c = await chat(t, {
    decide: async () => {
      throw Object.assign(new Error("no action on this node waits on that approval any more"), { code: "E_CONFLICT" });
    },
  });
  const id = c.pane({ node: "n_other" });
  const { status, body } = await c.post("approve", "m1");
  assert.equal(status, 200, JSON.stringify(body));
  assert.match(body.say, /another machine/i);
  assert.match(body.say, /click/i);
  assert.equal(c.state(id), "pending");
  assert.deepEqual(c.asked, []);
});
