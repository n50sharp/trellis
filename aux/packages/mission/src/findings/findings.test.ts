// T108: mission.finding tool (evidence as blob refs only) and the overlord findings consumer (mission state driven
// by task_* events, findings table, idempotent replay). Real SQLite in a temp dir, fake core at the process edge.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MissionStore } from "../store/store.ts";
import type { MissionEvent } from "../store/projection.ts";
import { missionFinding, findingToolHandlers, FINDING_TOOL, type FindingCore } from "./tool.ts";
import { FindingsConsumer } from "./consume.ts";

/** Fake core: blob.put stores bytes by sha256, ledger.append keeps events. */
class FakeCore implements FindingCore {
  blobs = new Map<string, { content_type: string; bytes: Buffer }>();
  events: MissionEvent[] = [];
  appended: Array<Record<string, unknown>> = [];
  async call<T>(method: string, params?: unknown): Promise<T> {
    const p = params as Record<string, unknown>;
    if (method === "blob.put") {
      const bytes = Buffer.from(String(p.data), "base64");
      const hex = createHash("sha256").update(bytes).digest("hex");
      this.blobs.set(hex, { content_type: String(p.content_type), bytes });
      return { sha256: hex } as T;
    }
    if (method === "ledger.append") {
      const evs = p.events as Array<Record<string, unknown>>;
      return evs.map((e) => {
        this.appended.push(e);
        const seq = this.events.length + 1;
        this.events.push({ seq, event_id: `ev-${seq}`, kind: String(e.kind), payload: structuredClone(e.payload) });
        return { seq, event_id: `ev-${seq}`, hash: `h${seq}`, ts: new Date(0).toISOString() };
      }) as T;
    }
    throw new Error(`unexpected ${method}`);
  }
}

const PAGE_TEXT = "Track 42 left the corridor near the harbour";
const FRAME = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5, 6, 7, 8, 0xff, 0xd9]);

test("mission.finding stores evidence as blobs and appends sha256 refs only", async () => {
  const core = new FakeCore();
  const panes: string[] = [];
  const handlers = findingToolHandlers({
    core,
    pane: {
      snapshot: async (id) => (panes.push(`snapshot:${id}`), { text: PAGE_TEXT }),
      frame: async (id) => (panes.push(`frame:${id}`), FRAME),
    },
    context: () => ({ mission_id: "m-1", task_id: "t-1", agent_id: "agent:minion-a", pane_id: "p-1", pane_event_id: "ev-pane-9" }),
    newId: () => "f-1",
  });
  const res = (await handlers[FINDING_TOOL]({
    text: "Track 42 deviated",
    evidence: ["screenshot", "page_text"],
    matched_interest: "route deviation",
  })) as Awaited<ReturnType<typeof missionFinding>>;

  assert.deepEqual(panes, ["frame:p-1", "snapshot:p-1"]);
  assert.equal(core.blobs.size, 2);
  assert.equal(core.appended.length, 1);
  const ev = core.appended[0]!;
  assert.equal(ev.kind, "mission_finding");
  assert.equal(ev.agent_id, "agent:minion-a");
  const payload = ev.payload as Record<string, unknown>;
  const refs = payload.evidence_refs as string[];
  assert.equal(refs.length, 2);
  for (const r of refs) {
    assert.match(r, /^sha256:[0-9a-f]{64}$/);
    assert.ok(core.blobs.has(r.slice(7)));
  }
  assert.equal(core.blobs.get(refs[0]!.slice(7))!.content_type, "image/jpeg");
  assert.equal(core.blobs.get(refs[1]!.slice(7))!.bytes.toString("utf8"), PAGE_TEXT);
  assert.deepEqual(payload, {
    mission_id: "m-1",
    task_id: "t-1",
    finding_id: "f-1",
    text: "Track 42 deviated",
    evidence_refs: refs,
    matched_interest: "route deviation",
    pane_event_id: "ev-pane-9",
  });
  const wire = JSON.stringify(ev);
  assert.ok(!wire.includes(PAGE_TEXT), "page text never rides in the event");
  assert.ok(!wire.includes(FRAME.toString("base64")), "frame bytes never ride in the event");
  assert.deepEqual(res, { finding_id: "f-1", evidence_refs: refs, event_id: "ev-1" });

  // No evidence asked: no pane access, empty refs.
  await missionFinding(
    { core, context: () => ({ mission_id: "m-1", task_id: "t-1", agent_id: "agent:minion-a" }), newId: () => "f-2" },
    { text: "Nothing else seen", goal_at_risk: "criterion 1" },
  );
  const p2 = core.appended[1]!.payload as Record<string, unknown>;
  assert.deepEqual(p2.evidence_refs, []);
  assert.equal(p2.goal_at_risk, "criterion 1");
  await assert.rejects(missionFinding({ core, context: () => null }, { text: "x" }), /mission task/);
});

// --- consumer -------------------------------------------------------------------------------------------------------

const HEX = "a".repeat(64);
let seq = 0;
function ev(kind: string, payload: Record<string, unknown>): MissionEvent {
  seq++;
  return { seq, event_id: `e-${seq}`, kind, ts: `2026-11-24T10:00:${String(seq).padStart(2, "0")}Z`, payload };
}

function missionEvents(): MissionEvent[] {
  seq = 0;
  return [
    ev("mission_created", { mission_id: "m-1", text: "watch the harbour", interests: ["route deviation"] }),
    ev("mission_state_change", { mission_id: "m-1", from: "draft", to: "planned" }),
    ev("mission_planned", {
      mission_id: "m-1",
      revision: 1,
      steps: [
        { step_no: 1, instruction: "watch tracks", assignee: "minion:a", app_origin: "https://app.example", task_id: "t-1" },
        { step_no: 2, instruction: "check port", assignee: "minion:b", app_origin: "https://app.example", task_id: "t-2" },
      ],
    }),
    ev("task_assigned", { op: "create", task_id: "t-1", run_id: "queue:t-1", mission_id: "m-1", assignee: "minion:a" }),
    ev("task_assigned", { op: "create", task_id: "t-2", run_id: "queue:t-2", mission_id: "m-1", assignee: "minion:b" }),
  ];
}

async function withConsumer(fn: (c: FindingsConsumer) => void | Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "mission-findings-"));
  const store = new MissionStore(join(dir, "fleet.db"));
  try {
    await fn(new FindingsConsumer(store));
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

test("consumer drives mission state from task events and fills the findings table", () =>
  withConsumer((c) => {
    for (const e of missionEvents()) c.apply(e);
    const state = () => c.store.get("m-1")!.state;
    assert.equal(state(), "planned");

    const steps: Array<[MissionEvent, string]> = [
      [ev("task_claimed", { task_id: "t-1", run_id: "r-1", claimed_by: "minion:a" }), "running"],
      [ev("task_progress", { task_id: "t-1", run_id: "r-1", text: "opened app" }), "running"],
      [ev("task_blocked", { task_id: "t-2", run_id: "queue:t-2", block_reason: "capability_gap" }), "blocked"],
      [ev("task_assigned", { op: "assign", task_id: "t-2", run_id: "queue:t-2" }), "running"],
      [ev("task_result", { task_id: "t-1", run_id: "r-1", outcome: "done", result_ref: `sha256:${HEX}` }), "running"],
      [ev("task_blocked", { task_id: "t-2", run_id: "r-2", block_reason: "failure", final: true }), "judging"],
    ];
    for (const [e, want] of steps) {
      const r = c.apply(e);
      assert.ok(r.applied, `${e.kind}: ${r.reason}`);
      assert.equal(state(), want, `after ${e.kind} ${JSON.stringify(e.payload)}`);
    }
    assert.deepEqual(
      c.taskStates("m-1").map((t) => [t.task_id, t.state, t.final]),
      [
        ["t-1", "done", false],
        ["t-2", "blocked", true],
      ],
    );

    const f = c.apply(
      ev("mission_finding", {
        mission_id: "m-1",
        task_id: "t-1",
        finding_id: "f-1",
        text: "Track 42 deviated",
        evidence_refs: [`sha256:${HEX}`],
        matched_interest: "route deviation",
        pane_event_id: "ev-pane-9",
      }),
    );
    assert.ok(f.applied, f.reason);
    assert.deepEqual(c.findings("m-1"), [
      {
        finding_id: "f-1",
        mission_id: "m-1",
        task_id: "t-1",
        pane_event_id: "ev-pane-9",
        text: "Track 42 deviated",
        evidence_refs: [`sha256:${HEX}`],
        flags: { matched_interest: "route deviation" },
        event_id: f.event_id,
        at: "2026-11-24T10:00:12Z",
      },
    ]);
    // Embedded bytes instead of a ref are refused.
    const bad = c.apply(ev("mission_finding", { mission_id: "m-1", task_id: "t-1", finding_id: "f-2", text: "x", evidence_refs: ["data:image/jpeg;base64,AAAA"] }));
    assert.equal(bad.applied, false);
    assert.equal(c.findings("m-1").length, 1);
  }));

test("replaying the same events twice, and rebuilding twice, gives the same tables", () =>
  withConsumer((c) => {
    const all = [
      ...missionEvents(),
      ev("task_claimed", { task_id: "t-1", run_id: "r-1" }),
      ev("mission_finding", { mission_id: "m-1", task_id: "t-1", finding_id: "f-1", text: "seen", evidence_refs: [`sha256:${HEX}`] }),
      ev("task_blocked", { task_id: "t-2", run_id: "queue:t-2", block_reason: "capability_gap" }),
    ];
    for (const e of all) c.apply(e);
    const live = c.dump();
    assert.equal(c.store.get("m-1")!.state, "blocked");
    for (const e of all) assert.equal(c.apply(e).applied, false);
    assert.deepEqual(c.dump(), live);
    c.rebuild(all);
    assert.deepEqual(c.dump(), live);
    c.rebuild([...all].reverse());
    assert.deepEqual(c.dump(), live);
    assert.equal(c.findings("m-1").length, 1);
  }));
