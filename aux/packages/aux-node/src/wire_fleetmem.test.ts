import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { wireFleetMemory, type FleetMemoryPort } from "./wire_fleetmem.ts";
import { wireChangesMinion } from "./wire_changes_minion.ts";
import { setFleetProposer } from "../../memory/src/propose.ts";

type D = { from?: string; envelope: { kind: string; sender?: string; payload?: unknown } };

/** A fake fleet: nodes share a bus; a minion's fleet.send goes to the overlord, the overlord's to `to`. */
function fakeFleet() {
  const subs: { node: string; kinds: string[]; cb: (d: D) => void }[] = [];
  const ledger: { kind: string; payload: any }[] = [];
  const settle: Promise<unknown>[] = [];
  const deliver = (node: string, d: D) => subs.filter((s) => s.node === node && s.kinds.includes(d.envelope.kind)).forEach((s) => s.cb(d));
  const port = (node: string, role: string): FleetMemoryPort => ({
    hello: async () => ({ role }),
    call: async (_m: string, p: any) => {
      const msg = p as { kind: string; to?: string; payload: unknown };
      const target = role === "overlord" ? (msg.to as string) : "overlord";
      queueMicrotask(() => deliver(target, { from: node, envelope: { kind: msg.kind, sender: node, payload: msg.payload } }));
      return {};
    },
    subscribe: (kinds, cb) => {
      const s = { node, kinds, cb };
      subs.push(s);
      return () => void subs.splice(subs.indexOf(s), 1);
    },
    ledgerAppend: async (e) => void ledger.push(...(e as any)),
  });
  return { port, ledger, settle };
}
const tick = () => new Promise((r) => setTimeout(r, 20));

test("minion propose -> overlord accept -> second minion pulls the item", async () => {
  const f = fakeFleet();
  const over = wireFleetMemory({ port: f.port("overlord", "overlord"), role: "overlord" });
  // a lesson proposed by minion 1 reaches the overlord as memory.propose
  f.port("m-1.example.test", "minion").call("fleet.send", {
    kind: "memory.propose",
    payload: { proposal_id: "p1", item_id: "i1", text: "check the example.test queue first", sensitivity: "internal", scope: "fleet", source_event_ids: [] },
  });
  await tick();
  assert.deepEqual(f.ledger.map((e) => e.kind), ["memory_proposed", "memory_decided"]);
  assert.equal(f.ledger[1]?.payload.decision, "accepted");

  const seen: any[] = [];
  const m2 = wireFleetMemory({ port: f.port("m-2.example.test", "minion") });
  m2.registerHandler("lesson", (i) => void seen.push(i));
  await m2.pullNow();
  await tick();
  assert.equal(seen.length, 1);
  assert.equal(seen[0].version, 1);
  assert.equal(seen[0].text, "check the example.test queue first");

  // a second pull sends since_version 1 and delivers nothing new
  await m2.pullNow();
  await tick();
  assert.equal(seen.length, 1);
  await m2.dispose();
  await over.dispose();
});

// v1.1.0 C1 (design 78 section 1 M4 "Stall fix"): an item kind with no handler, or an item whose handler keeps
// failing, must not stop the minion's pull loop.

type Item = { kind: string; version: number; [k: string]: unknown };

/** A scripted overlord: answers memory.pull with its items above since_version, `page` at a time. */
function scriptedOverlord(f: ReturnType<typeof fakeFleet>, items: Item[], page = 200) {
  const pulls: number[] = [];
  const port = f.port("overlord", "overlord");
  port.subscribe(["memory.pull"], (d) => {
    const since = (d.envelope.payload as { since_version: number }).since_version;
    pulls.push(since);
    const above = items.filter((i) => i.version > since).sort((a, b) => a.version - b.version);
    const payload: Record<string, unknown> = { version: items.length, items: above.slice(0, page) };
    if (above.length > page) payload.more = true;
    void port.call("fleet.send", { kind: "memory.items", to: d.from, payload });
  });
  return { pulls };
}

function readNodeDb(stateDir: string) {
  const db = new DatabaseSync(path.join(stateDir, "node.db"));
  try {
    const since = (db.prepare("SELECT v FROM fleet_pull_state WHERE k = 'since_version'").get() as { v: number } | undefined)?.v;
    const skipped = db.prepare("SELECT version, kind, reason, tries FROM fleet_pull_skipped ORDER BY version").all() as {
      version: number;
      kind: string;
      reason: string;
      tries: number;
    }[];
    return { since, skipped: skipped.map((r) => ({ ...r })) };
  } finally {
    db.close();
  }
}

test("C1: a lesson with no handler is skipped, the skill after it applies, a later lesson handler replays it", async () => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "fleetmem-c1-"));
  const f = fakeFleet();
  const over = scriptedOverlord(f, [
    { kind: "lesson", version: 1, text: "a shared lesson" },
    { kind: "skill", version: 2, name: "triage" },
  ]);
  const skills: number[] = [];
  const m = wireFleetMemory({ port: f.port("n-local", "minion"), stateDir });
  m.registerHandler("skill", (i) => void skills.push((i as Item).version));
  await tick();
  assert.deepEqual(skills, [2], "the skill after the unhandled lesson is applied");
  await m.pullNow();
  await tick();
  assert.equal(over.pulls.at(-1), 2, "the cursor passed both items");
  assert.deepEqual(skills, [2], "nothing applied twice");
  await m.dispose();
  assert.deepEqual(readNodeDb(stateDir), { since: 2, skipped: [{ version: 1, kind: "lesson", reason: "no handler", tries: 0 }] });

  // restart with both handlers: registering "lesson" replays the skipped lesson only
  const f2 = fakeFleet();
  const over2 = scriptedOverlord(f2, [
    { kind: "lesson", version: 1, text: "a shared lesson" },
    { kind: "skill", version: 2, name: "triage" },
  ]);
  const skills2: number[] = [];
  const lessons: Item[] = [];
  const m2 = wireFleetMemory({ port: f2.port("n-local", "minion"), stateDir });
  m2.registerHandler("skill", (i) => void skills2.push((i as Item).version));
  m2.registerHandler("lesson", (i) => void lessons.push(i as Item));
  await tick();
  assert.deepEqual(lessons.map((l) => l.version), [1], "the skipped lesson is replayed once");
  assert.equal(lessons[0]?.text, "a shared lesson");
  assert.deepEqual(skills2, [], "the skill is not applied again");
  assert.ok(over2.pulls.includes(0), "the replay pulls from min(version) - 1");
  await m2.dispose();
  assert.deepEqual(readNodeDb(stateDir), { since: 2, skipped: [] });
});

test("C1: a lesson handler registered later on the same minion replays the skipped lesson", async () => {
  const f = fakeFleet();
  scriptedOverlord(f, [
    { kind: "skill", version: 1, name: "a" },
    { kind: "lesson", version: 2, text: "l2" },
    { kind: "skill", version: 3, name: "b" },
    { kind: "lesson", version: 4, text: "l4" },
    { kind: "skill", version: 5, name: "c" },
  ], 2);
  const skills: number[] = [];
  const lessons: number[] = [];
  const m = wireFleetMemory({ port: f.port("n-local", "minion") });
  m.registerHandler("skill", (i) => void skills.push((i as Item).version));
  await tick();
  assert.deepEqual(skills, [1, 3, 5], "every skill applies across pages");
  m.registerHandler("lesson", (i) => void lessons.push((i as Item).version));
  await tick();
  assert.deepEqual(lessons, [2, 4], "both skipped lessons replay, across pages");
  assert.deepEqual(skills, [1, 3, 5]);
  await m.dispose();
});

test("C1: an item that throws 3 times moves to skipped and later items apply", async () => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "fleetmem-c1-"));
  const f = fakeFleet();
  scriptedOverlord(f, [
    { kind: "skill", version: 1, name: "broken" },
    { kind: "skill", version: 2, name: "good" },
  ]);
  const tries: number[] = [];
  const applied: number[] = [];
  const errors: unknown[] = [];
  const m = wireFleetMemory({ port: f.port("n-local", "minion"), stateDir, onError: (e) => void errors.push(e) });
  m.registerHandler("skill", (i) => {
    const v = (i as Item).version;
    tries.push(v);
    if (v === 1) throw new Error("bad skill");
    applied.push(v);
  });
  await tick();
  assert.deepEqual(applied, [], "today's retry: the cursor stays below the failing item");
  while (tries.filter((v) => v === 1).length < 3) {
    await m.pullNow();
    await tick();
  }
  assert.equal(tries.filter((v) => v === 1).length, 3, "tried exactly 3 times");
  assert.deepEqual(applied, [2], "the item after the bad one applies");
  assert.equal(errors.length, 3, "each failure is reported");
  await m.pullNow();
  await tick();
  assert.equal(tries.filter((v) => v === 1).length, 3, "no fourth try while the cursor passes it");
  await m.dispose();
  assert.deepEqual(readNodeDb(stateDir), { since: 2, skipped: [{ version: 1, kind: "skill", reason: "failed", tries: 3 }] });
});

// v1.1.2 M12 (research/v1.1-memory-skills/06-v1.1.2-design.md decision 5): a minion wired with the changes wire adopts a
// curated fleet lesson from memory.items once, as a memory_write with scope fleet and the fleet version.
test("M12: a minion with the lesson handler applies a memory.items lesson once", async () => {
  const f = fakeFleet();
  scriptedOverlord(f, [
    { kind: "lesson", version: 1, item_id: "L-1", text: "Lesson: run the tests before a deploy", source_node: "n-2" },
    { kind: "lesson", version: 2, item_id: "L-2", text: "Lesson: use token sk-abc123def456ghi789jkl0", source_node: "n-2" },
  ]);
  const port = f.port("n-local", "minion");
  const m = wireFleetMemory({ port });
  const dispose = wireChangesMinion({ port: port as never, fleetmem: m, config: { opt_out: [] }, pullEveryMs: 60_000 });
  try {
    await tick();
    await m.pullNow();
    await tick();
    const writes = f.ledger.filter((e) => e.kind === "memory_write");
    assert.equal(writes.length, 1, JSON.stringify(f.ledger));
    assert.equal(writes[0]!.payload.item_id, "L-1");
    assert.equal(writes[0]!.payload.scope, "fleet");
    assert.equal(writes[0]!.payload.fleet_version, 1);
    assert.equal(writes[0]!.payload.from_node, "n-2");
    assert.ok(!JSON.stringify(f.ledger).includes("sk-abc"), "the lesson with a key is never written");
  } finally {
    await dispose();
    await m.dispose();
    setFleetProposer(null);
  }
});
