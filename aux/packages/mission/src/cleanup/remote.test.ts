// R111 rework: the overlord asks each minion about its own leftovers over the fleet channel (terminal.run cleanup_op ->
// terminal.out cleanup_result). A minion's live app of a FINISHED mission is found and closes only after the owner's yes; an app of a
// blocked/judging mission is not listed; the owner's own tabs close only when named; a minion that does not answer is reported, never judged.

import assert from "node:assert/strict";
import { test } from "node:test";

import { createCleanupMinion, createCleanupRemote, createNodeCleanup, createLeftoversService, isCleanupOp } from "./index.ts";

interface Pane { pane_id: string; source?: string; mission_id?: string; title?: string }

function minionNode(node: string, host: string, panes: Pane[], closed: string[]) {
  let unfinished: Set<string> | null = null;
  const cleanup = createNodeCleanup({
    machine: host,
    panes: () => panes,
    closePane: async (id) => { closed.push(id); panes.splice(panes.findIndex((p) => p.pane_id === id), 1); },
    missionRunning: (id) => (unfinished === null ? true : id ? unfinished.has(id) : unfinished.size > 0),
  });
  const out: Array<{ kind: string; payload: Record<string, unknown> }> = [];
  const m = createCleanupMinion({
    local: cleanup.local,
    panes: () => cleanup.livePaneIds(),
    setUnfinished: (ids) => { unfinished = ids ? new Set(ids) : null; },
    send: async (kind, payload) => { out.push({ kind, payload }); },
    onError: (e) => { throw e; },
  });
  return { node, m, out, cleanup };
}

function wire(minions: Array<ReturnType<typeof minionNode>>, unfinished: () => string[]) {
  const remote = createCleanupRemote({
    send: async (node, payload) => {
      const mn = minions.find((x) => x.node === node);
      if (!mn) throw new Error("unknown node");
      assert.ok(isCleanupOp(payload));
      await mn.m.handle(payload);
      const sent = mn.out.splice(0);
      for (const s of sent) assert.equal(remote.onOut(s.payload, node), true);
    },
    machines: async () => minions.map((x) => ({ node: x.node, label: `${x.node}-box` })),
    unfinished,
  });
  return remote;
}

test("a minion's live app of a finished mission is listed under the machine's label and closes only after the yes", async () => {
  const closed: string[] = [];
  const mn = minionNode("n1", "host-1", [{ pane_id: "p-1", source: "mission_task", mission_id: "m-done", title: "Shop" }], closed);
  const remote = wire([mn], () => ["m-live"]);
  const svc = createLeftoversService({ local: createNodeCleanup({ machine: "main", panes: () => [], missionRunning: () => true }).local, remotes: () => remote.remotes() });
  const rep = await svc.list();
  assert.deepEqual(rep.machines.map((m) => m.machine), ["main", "n1-box"], "grouped by machine");
  const item = rep.machines[1]!.items[0]!;
  assert.equal(item.id, "n1-box:mission_app:p-1");
  assert.equal(item.machine, "n1-box");
  const no = await svc.clean({ ids: [item.id], by: "agent:x" });
  assert.equal(no.cleared.length, 0);
  assert.deepEqual(closed, []);
  const yes = await svc.clean({ ids: [item.id], by: "agent:x", approved: true });
  assert.deepEqual(yes.cleared.map((c) => c.id), ["n1-box:mission_app:p-1"]);
  assert.deepEqual(closed, ["p-1"]);
  assert.equal(svc.history().some((h) => h.machine === "n1-box" && h.by === "agent:x"), true, "recorded with who");
});

test("an app of a mission that is not finished (blocked, judging) is not listed on the minion", async () => {
  const mn = minionNode("n1", "host-1", [{ pane_id: "p-1", source: "mission_task", mission_id: "m-blocked" }], []);
  const remote = wire([mn], () => ["m-blocked"]);
  const [m] = await remote.remotes();
  assert.deepEqual(await m!.list(), []);
});

test("before the overlord has said anything, the minion calls no mission finished", async () => {
  const mn = minionNode("n1", "host-1", [{ pane_id: "p-1", source: "mission_task", mission_id: "m-x" }], []);
  assert.deepEqual(await mn.cleanup.local.list(), []);
});

test("the owner's own app on a minion closes only when named, even with the yes", async () => {
  const closed: string[] = [];
  const mn = minionNode("n1", "host-1", [{ pane_id: "p-own", source: "owner_open_app", title: "Mine" }], closed);
  const remote = wire([mn], () => []);
  const [m] = await remote.remotes();
  const id = (await m!.list())[0]!.id;
  const r1 = await m!.clean({ ids: [id], by: "agent:x", approved: true });
  assert.equal(r1.cleared.length, 0);
  assert.deepEqual(closed, []);
  const r2 = await m!.clean({ ids: [id], by: "agent:x", approved: true, named: [id] });
  assert.equal(r2.cleared.length, 1);
  assert.deepEqual(closed, ["p-own"]);
});

test("livePanes: the minion's own window list; a minion that does not answer is null", async () => {
  const mn = minionNode("n1", "host-1", [{ pane_id: "p-1" }], []);
  const remote = wire([mn], () => []);
  assert.deepEqual([...(await remote.livePanes("n1"))!], ["p-1"]);
  assert.equal(await remote.livePanes("n-missing"), null);
});

test("a minion that never answers is reported as not answering and times out", async () => {
  const remote = createCleanupRemote({ send: async () => {}, machines: async () => [{ node: "n1", label: "box" }], unfinished: () => [], timeoutMs: 20 });
  const svc = createLeftoversService({ local: createNodeCleanup({ machine: "main", panes: () => [], missionRunning: () => true }).local, remotes: () => remote.remotes() });
  const rep = await svc.list();
  const g = rep.machines.find((m) => m.machine === "box")!;
  assert.equal(g.ok, false);
  assert.match(g.error ?? "", /did not answer/);
});

test("a stale answer from another node is ignored", async () => {
  let id = "";
  const remote = createCleanupRemote({ send: async (_n, p) => { id = String(p.request_id); }, machines: async () => [{ node: "n1", label: "box" }], unfinished: () => [], timeoutMs: 50 });
  const [m] = await remote.remotes();
  const p = m!.list();
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(remote.onOut({ request_id: id, cleanup_result: { items: [] } }, "n-other"), true);
  await assert.rejects(p, /did not answer/);
});
