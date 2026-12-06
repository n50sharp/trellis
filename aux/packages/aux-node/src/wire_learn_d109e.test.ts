// card D109e: the live node's step port gives a stuck mission step the recommendation lines posted for its mission since the step
// began (StepPort.advice, mission/src/runner/steps.ts), read from this node's ledger: own events and minions' replicated ones.
// Pure reads: a fake ledger that honours from_seq and limit; any write or call throws.
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { MissionLedgerEvent, MissionsCorePort } from "./missions.ts";
import { nodeStepPort } from "./wire_learn.ts";

type Ledger = Pick<MissionsCorePort, "ledgerRead" | "ledgerReadImported">;

const SINCE = Date.parse("2026-12-06T10:00:00.000Z");
const at = (offset_s: number): string => new Date(SINCE + offset_s * 1000).toISOString();

/** One event before it has a seq. */
type Line = { kind: string; ts: string; payload: Record<string, unknown> };

const rec = (offset_s: number, text: string, mission_id = "mis-1"): Line => ({
  kind: "mission_recommendation",
  ts: at(offset_s),
  payload: { rec_id: `rec-${text.slice(0, 20)}-${offset_s}`, mission_id, minion: "m1", text, source: "pane" },
});

function fakeLedger(own: Line[], imported?: Line[]): { port: Ledger; writes: string[] } {
  const writes: string[] = [];
  const events = (lines: Line[], isImported: boolean): MissionLedgerEvent[] =>
    lines.map((l, i) => ({ ...l, seq: i + 1, event_id: `${isImported ? "imp" : "own"}-${i + 1}`, ...(isImported ? { imported: 1, import_seq: i + 1, node_id: "n-2" } : {}) }));
  const mine = events(own, false);
  const theirs = imported ? events(imported, true) : undefined;
  const refuse = (what: string) => async (): Promise<never> => {
    writes.push(what);
    throw new Error(`advice must only read, it called ${what}`);
  };
  const port = {
    ledgerRead: async (from_seq: number, limit: number) => mine.filter((e) => e.seq >= from_seq).slice(0, limit),
    ...(theirs ? { ledgerReadImported: async (from_import_seq: number, limit: number) => theirs.filter((e) => e.import_seq! >= from_import_seq).slice(0, limit) } : {}),
    ledgerAppend: refuse("ledgerAppend"),
    call: refuse("call"),
  };
  return { port, writes };
}

async function advise(port: Ledger): Promise<string[]> {
  const step = nodeStepPort(port);
  assert.equal(typeof step.advice, "function", "nodeStepPort(ledger) has no advice()");
  return step.advice!({ mission_id: "mis-1", task_id: "t1", since_ms: SINCE });
}

const filler = (n: number): Line[] => Array.from({ length: n }, (_v, i) => ({ kind: "task_progress", ts: at(1), payload: { mission_id: "mis-1", text: `progress ${i}` } }));

describe("the live node's step port gives the mission's recommendation lines (D109e)", () => {
  it("returns exactly the recommendations of this mission since the step began, newest last, and writes nothing", async () => {
    const l = fakeLedger([
      rec(-30, "old line from before the step"),
      rec(0, "use the Search box"),
      rec(2, "a line of another mission", "mis-2"),
      { kind: "mission_recommendation_done", ts: at(3), payload: { rec_id: "r", mission_id: "mis-1", text: "not a recommendation", outcome: "done" } },
      { kind: "task_progress", ts: at(4), payload: { mission_id: "mis-1", text: "progress, not advice" } },
      rec(5, "zoom out first"),
    ]);
    assert.deepEqual(await advise(l.port), ["use the Search box", "zoom out first"]);
    assert.deepEqual(l.writes, []);
  });

  it("returns [] when there is no recommendation", async () => {
    assert.deepEqual(await advise(fakeLedger([], []).port), []);
    assert.deepEqual(await advise(fakeLedger([rec(-1, "too old")], [rec(5, "other mission", "mis-2")]).port), []);
  });

  it("merges a minion's imported lines with its own, by time", async () => {
    const l = fakeLedger([rec(2, "own second"), rec(6, "own fourth")], [rec(-5, "imported old"), rec(1, "imported first"), rec(4, "imported third")]);
    assert.deepEqual(await advise(l.port), ["imported first", "own second", "imported third", "own fourth"]);
    assert.deepEqual(l.writes, []);
  });

  it("keeps the newest 5 of more, across own and imported", async () => {
    const l = fakeLedger([rec(1, "line 1"), rec(3, "line 3"), rec(5, "line 5"), rec(7, "line 7")], [rec(2, "line 2"), rec(4, "line 4"), rec(6, "line 6")]);
    assert.deepEqual(await advise(l.port), ["line 3", "line 4", "line 5", "line 6", "line 7"]);
  });

  it("cuts a long line to at most 300 characters", async () => {
    const long = `Press the layers button. ${"x".repeat(900)}`;
    const got = await advise(fakeLedger([rec(1, long)]).port);
    assert.equal(got.length, 1);
    assert.ok(got[0]!.length <= 300, `length ${got[0]!.length}`);
    assert.ok(got[0]!.startsWith("Press the layers button. xxxx"), got[0]);
  });

  it("reads a ledger longer than one read batch (500) to the end, own and imported", async () => {
    const l = fakeLedger([...filler(1200), rec(10, "own line far down")], [...filler(700), rec(11, "imported line far down")]);
    assert.deepEqual(await advise(l.port), ["own line far down", "imported line far down"]);
    assert.deepEqual(l.writes, []);
  });

  it("has no advice without a ledger", () => {
    assert.equal(nodeStepPort().advice, undefined);
  });
});
