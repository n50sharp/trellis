import assert from "node:assert/strict";
import { test } from "node:test";
import type { ChatContext, ChatEvent, ChatMessage } from "../chat/project.ts";
import { projectChat, setTrustProjector } from "../chat/project.ts";
import { createOrderGrouping, type OrderCard } from "./orders.ts";

const ctx: ChatContext = { task: () => null };
let seq = 0;
const ev = (kind: string, payload: Record<string, unknown>, node_id?: string): ChatEvent => ({ seq: ++seq, event_id: `e${seq}`, kind, ts: "2026-11-25T10:00:00Z", ...(node_id ? { node_id } : {}), payload });
const req = (rid: string, node: string) => ev("approval_requested", { request_id: rid, digest: `act ${rid}` }, node);
const mark = (rid: string, rule = "operator_confirm") => ev("pane_action", { approval_request_id: rid, mission_id: "m1", task_id: "t1", mode_rule: rule, irreversible_class: "none" });

function project(events: ChatEvent[]): ChatMessage[] {
  setTrustProjector(createOrderGrouping().project);
  try {
    return projectChat(events, ctx, { mission_id: "m1" });
  } finally {
    setTrustProjector(null);
  }
}

test("two minions' rows make one card, a third joins, all decided closes it", () => {
  const out = project([req("a", "n1"), mark("a"), req("b", "n2"), mark("b"), mark("c"), req("c", "n3")]);
  const cards = out.filter((m) => m.msg_id.startsWith("order:"));
  assert.equal(cards.length, 1);
  assert.equal(cards[0]!.refs.request_id, "order:m1:1");
  assert.equal((cards[0] as OrderCard).rows.length, 3);
  assert.equal(out.filter((m) => m.type === "approval").length, 1, "no double cards");
  const closed = project([req("a", "n1"), mark("a"), ev("approval_decided", { request_id: "a", decision: "approve" })]);
  const card = closed.find((m) => m.msg_id.startsWith("order:")) as OrderCard;
  assert.equal(card.rows[0]!.state, "approved");
  assert.ok(card.actions.every((a) => a.done));
});

test("an expired row shows expired; the next pending row opens order 2", () => {
  const out = project([req("a", "n1"), mark("a"), ev("approval_expired", { request_id: "a" }), req("b", "n1"), mark("b")]);
  const cards = out.filter((m) => m.msg_id.startsWith("order:")) as OrderCard[];
  assert.equal(cards.length, 2);
  assert.equal(cards[0]!.rows[0]!.state, "expired");
  assert.equal(cards[1]!.refs.request_id, "order:m1:2");
});

test("rows without mode_rule keep the single approval message", () => {
  const out = project([ev("approval_requested", { request_id: "z", mission_id: "m1", digest: "act z" }, "n1")]);
  assert.equal(out.length, 1);
  assert.equal(out[0]!.msg_id.startsWith("order:"), false);
  assert.equal(out[0]!.refs.request_id, "z");
});

test("the core's approval_decided carries reason denied (no decision field): the row shows denied, not approved", () => {
  const out = project([req("a", "n1"), mark("a"), req("b", "n1"), mark("b"), ev("approval_decided", { request_id: "a", reason: "denied" }), ev("approval_decided", { request_id: "b", reason: "approved" })]);
  const card = out.find((m) => m.msg_id.startsWith("order:")) as OrderCard;
  assert.deepEqual(card.rows.map((r) => r.state), ["denied", "approved"]);
});
