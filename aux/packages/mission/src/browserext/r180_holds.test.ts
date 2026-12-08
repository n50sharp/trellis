// R180 (5) one session per tab: the holds registry (holds.ts) and the pane scope (scope.ts) that enforces it for agents. A session asking
// for a pane another live session holds is refused with a plain note and gets its own pane of the same app; a stopped session's panes
// are free at once, a silent one's after the stale time; the owner's own Take over (the pane lease) is never refused.
import assert from "node:assert/strict";
import { test } from "node:test";

import { HOLD_STALE_MS, TabHolds } from "./holds.ts";
import { scopePanesToMission } from "./scope.ts";

const APP = "https://gev.example.com";

test("holds: one session per pane; another live session is refused with the holder; release and stale time free it", () => {
  const clock = { t: 0 };
  const h = new TabHolds({ now: () => clock.t });
  const a = { kind: "mission" as const, id: "m-a", label: "Changi watch" };
  const chat = { kind: "chat" as const, id: "assistant" };
  assert.deepEqual(h.claim("x-1-aaaaaa", a), { ok: true });
  const refused = h.claim("x-1-aaaaaa", chat);
  assert.equal(refused.ok, false);
  assert.deepEqual(!refused.ok && refused.holder, { kind: "mission", id: "m-a", label: "Changi watch" });
  assert.deepEqual(h.claim("x-1-aaaaaa", { kind: "mission", id: "m-a" }), { ok: true }, "the holder itself may always");
  assert.deepEqual(h.decorate({ pane_id: "x-1-aaaaaa" }).session, { kind: "mission", id: "m-a", label: "Changi watch" });
  // the session ended: free at once
  assert.deepEqual(h.releaseSession(a), ["x-1-aaaaaa"]);
  assert.equal(h.holderOf("x-1-aaaaaa"), undefined);
  // a chat session that went quiet: free after the stale time, not before
  h.claim("x-1-aaaaaa", chat);
  clock.t += HOLD_STALE_MS - 1;
  assert.equal(h.claim("x-1-aaaaaa", a).ok, false);
  clock.t += 1;
  assert.equal(h.claim("x-1-aaaaaa", a).ok, true, "a dead session never blocks a tab forever");
});

test("holds: a live mission is never stale; an ended one is free at once; an exploring agent's actions are its run's", () => {
  const clock = { t: 0 };
  const h = new TabHolds({ now: () => clock.t });
  const live = new Map<string, boolean | undefined>([["m-a", true]]);
  h.setLiveness((s) => (s.kind === "mission" ? live.get(s.id) : undefined));
  h.claim("p-1", { kind: "mission", id: "m-a" });
  clock.t += 5 * HOLD_STALE_MS;
  assert.equal(h.holderOf("p-1")?.id, "m-a", "a running mission keeps its pane however long its step takes");
  live.set("m-a", false);
  assert.equal(h.holderOf("p-1"), undefined, "the mission ended: its pane is free");
  const unbind = h.bindAgent("assistant", { kind: "explore", id: "chat-7", label: "exploring God's Eye View" });
  assert.equal(h.sessionOfAgent("assistant", undefined).kind, "explore");
  h.claim("p-1", h.sessionOfAgent("assistant", undefined));
  unbind();
  assert.equal(h.holderOf("p-1"), undefined, "the exploring run ended: its pane is free");
  assert.deepEqual(h.sessionOfAgent("assistant", undefined), { kind: "chat", id: "assistant", label: "chat with assistant" });
  assert.equal(h.sessionOfAgent("m1", "m-b").id, "m-b");
});

function rig() {
  const clock = { t: 0 };
  const holds = new TabHolds({ now: () => clock.t });
  const panes: Array<Record<string, unknown> & { pane_id: string }> = [{ pane_id: "p-1", app: APP, url: `${APP}/`, source: "mission_task" }];
  const calls: string[] = [];
  let n = 0;
  const base = {
    list: (_a?: string) => panes.map((p) => ({ ...p })),
    snapshot: async (id: string, _agent?: string, _o?: { full?: boolean }) => (calls.push(`snap ${id}`), { text: "t", url: "u" }),
    act: async (id: string, agent: string, _req?: Record<string, unknown>) => (calls.push(`act ${id} ${agent}`), { ok: true }),
    open: async (p: Record<string, unknown>) => {
      const pane_id = `p-own-${++n}`;
      calls.push(`open ${String(p.url)} ${String(p.agentId)}`);
      panes.push({ pane_id, app: APP, url: String(p.url), source: "agent" });
      return { pane: { pane_id } };
    },
    applyLease: async (req: { pane_id: string; to: string }) => (calls.push(`lease ${req.pane_id} ${req.to}`), { ok: true, state: req.to }),
  };
  const missions: Record<string, string | undefined> = { m1: "m-a" };
  const scoped = scopePanesToMission(base, { missionOfAgent: (a) => missions[a], isExtId: (id) => id.startsWith("x-"), holds });
  return { scoped, holds, calls, clock, missions };
}

test("a chat session asking for a mission's pane is refused in plain words and gets its own pane of the same app", async () => {
  const r = rig();
  await r.scoped.act("p-1", "m1", { kind: "click" }); // the mission's agent works in its pane: the mission holds it
  await assert.rejects(
    () => r.scoped.act("p-1", "assistant", { kind: "click" }),
    (e: Error & { code?: string; own_pane_id?: string }) => {
      assert.equal(e.code, "E_FORBIDDEN");
      assert.match(e.message, /Pane p-1 is in use by another session \(mission m-a\); only one session works in a tab\./);
      assert.match(e.message, /Use pane p-own-1\./);
      assert.equal(e.own_pane_id, "p-own-1");
      return true;
    },
  );
  assert.deepEqual(r.calls, ["act p-1 m1", `open ${APP}/ assistant`], "the chat's act never reached the mission's pane");
  await r.scoped.act("p-own-1", "assistant", { kind: "click" });
  // a second ask for the mission's pane uses the chat's own pane again: never a second copy
  await assert.rejects(() => r.scoped.snapshot("p-1", "assistant"), /Use pane p-own-1\./);
  assert.equal(r.calls.filter((c) => c.startsWith("open")).length, 1);
  // each agent's pane_list: its own pane only; the canvas (no agent) sees every pane with its holder
  assert.deepEqual((r.scoped.list("m1") as Array<{ pane_id: string }>).map((p) => p.pane_id), ["p-1"]);
  assert.deepEqual((r.scoped.list("assistant") as Array<{ pane_id: string }>).map((p) => p.pane_id), ["p-own-1"]);
  const all = r.scoped.list() as Array<{ pane_id: string; session?: { kind: string; label: string }; session_name?: string }>;
  assert.deepEqual(all.map((p) => [p.pane_id, p.session?.kind, p.session?.label, p.session_name]), [["p-1", "mission", "mission m-a", "mission m-a"], ["p-own-1", "chat", "chat with assistant", "chat with assistant"]]);
});

test("a stopped session frees its pane: the other session then uses it", async () => {
  const r = rig();
  await r.scoped.act("p-1", "m1", { kind: "click" });
  await assert.rejects(() => r.scoped.act("p-1", "assistant", { kind: "click" }), { code: "E_FORBIDDEN" });
  r.holds.releaseSession({ kind: "mission", id: "m-a" }); // the mission was stopped
  await r.scoped.act("p-1", "assistant", { kind: "click" });
  assert.equal(r.holds.holderOf("p-1")?.kind, "chat");
});

test("the owner's own Take over still works on a pane a session holds", async () => {
  const r = rig();
  await r.scoped.act("p-1", "m1", { kind: "click" });
  const reply = await (r.scoped as unknown as { applyLease(q: { pane_id: string; to: string }): Promise<{ ok: boolean; state: string }> }).applyLease({ pane_id: "p-1", to: "human" });
  assert.deepEqual(reply, { ok: true, state: "human" });
  assert.ok(r.calls.includes("lease p-1 human"));
  // a picture only (vision, a finding's frame) changes nothing in the tab: never refused, never a claim
  await r.scoped.act("p-1", "assistant", { kind: "screenshot" });
  assert.equal(r.holds.holderOf("p-1")?.id, "m-a");
});
