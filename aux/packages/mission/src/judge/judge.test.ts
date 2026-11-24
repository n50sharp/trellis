// T112 tests: goal judgement turn from a fake agent reply; owner confirm or override (spec 009 scenario 7).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { LedgerAppendEventInput, LedgerAppendReceipt } from "@trellis/aux-sdk";

import { memoryNotifications } from "../chat/alerts.ts";
import type { TurnRequest, TurnReply } from "../plan/turn.ts";
import { Missions } from "../store/api.ts";
import { MissionStore } from "../store/store.ts";
import { judgeMission, parseJudgementReply, type JudgeFinding } from "./turn.ts";

class FakeCore {
  events: { seq: number; event_id: string; kind: string; payload: Record<string, unknown> }[] = [];
  async append(input: LedgerAppendEventInput[]): Promise<LedgerAppendReceipt[]> {
    return input.map((e) => {
      const seq = this.events.length + 1;
      this.events.push({ seq, event_id: `ev-${seq}`, kind: e.kind, payload: structuredClone(e.payload) as Record<string, unknown> });
      return { seq, event_id: `ev-${seq}`, hash: `h${seq}`, ts: new Date(0).toISOString() };
    });
  }
  kinds(): string[] {
    return this.events.map((e) => e.kind);
  }
}

const FINDINGS: JudgeFinding[] = [
  { finding_id: "f-1", task_id: "t-1", text: "flight SQ-482 landed 20 min late", evidence_refs: ["sha256:aa"] },
];

export interface Harness {
  api: Missions;
  core: FakeCore;
  mission_id: string;
}

/** A real mission store in a temp dir with one running mission of two criteria. */
export async function withMission(fn: (h: Harness) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "mission-judge-"));
  const core = new FakeCore();
  const api = new Missions({ store: new MissionStore(join(dir, "fleet.db")), append: (e) => core.append(e) });
  try {
    const { mission } = await api.create({
      text: "track SQ-482",
      fields: { objective: "Track flight SQ-482", success_criteria: ["report the landing time", "report any delay"], apps: ["https://app.example"] },
    });
    await api.transition({ mission_id: mission.mission_id, to: "planned" });
    await api.transition({ mission_id: mission.mission_id, to: "running" });
    await fn({ api, core, mission_id: mission.mission_id });
  } finally {
    api.store.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

export const REPLY_MET = JSON.stringify({
  rows: [
    { criterion: 1, verdict: "met", evidence_refs: ["sha256:aa"], reason: "landing reported" },
    { criterion: 2, verdict: "met", evidence_refs: ["sha256:aa"], reason: "20 min delay reported" },
  ],
});

export const REPLY_UNMET = JSON.stringify({
  rows: [
    { criterion: 1, verdict: "met", evidence_refs: ["sha256:aa"], reason: "landing reported" },
    { criterion: 2, verdict: "unmet", evidence_refs: [], reason: "no delay finding" },
  ],
});

function fakeTurn(replies: (TurnReply | Error)[]) {
  const seen: TurnRequest[] = [];
  return {
    seen,
    run: async (req: TurnRequest): Promise<TurnReply> => {
      seen.push(req);
      const r = replies.shift() ?? { text: "" };
      if (r instanceof Error) throw r;
      return r;
    },
  };
}

test("judgement from a fake agent reply: running -> judging, mission_goal_judgement appended, no auto-done", async () => {
  await withMission(async ({ api, core, mission_id }) => {
    const turn = fakeTurn([{ text: "```json\n" + REPLY_MET + "\n```" }]);
    const out = await judgeMission({ missions: api, findings: () => FINDINGS, runTurn: turn.run, append: (e) => core.append(e) }, mission_id);
    assert.equal(out.state, "judged");
    assert.equal(turn.seen.length, 1);
    assert.match(turn.seen[0]!.prompt, /1\. report the landing time/);
    assert.match(turn.seen[0]!.prompt, /f-1 \[t-1\]: flight SQ-482 landed 20 min late refs=\[sha256:aa\]/);
    const ev = core.events.find((e) => e.kind === "mission_goal_judgement")!;
    const rows = ev.payload.criteria as { criterion: number; verdict: string; text: string }[];
    assert.deepEqual(rows.map((r) => [r.criterion, r.verdict, r.text]), [[1, "met", "report the landing time"], [2, "met", "report any delay"]]);
    assert.deepEqual(ev.payload.actions, ["confirm", "override"]);
    assert.match(String(ev.payload.text), /2\/2 criteria met/);
    // every criterion met, but the mission is not done without the owner's action
    assert.equal(api.get({ mission_id }).mission.state, "judging");
  });
});

test("a cap hit leaves the mission judging with an alert", async () => {
  await withMission(async ({ api, core, mission_id }) => {
    const notifications = memoryNotifications();
    const capErr = Object.assign(new Error("tool_calls cap (20) reached"), { code: "E_CAP_REACHED" });
    const out = await judgeMission(
      { missions: api, findings: () => [], runTurn: fakeTurn([capErr]).run, append: (e) => core.append(e), notifications },
      mission_id,
    );
    assert.deepEqual(out, { state: "judging", alert: "cap_reached: tool_calls cap (20) reached" });
    assert.equal(api.get({ mission_id }).mission.state, "judging");
    assert.equal(notifications.rows.get(`${mission_id}/judge`)?.state, "open");
    assert.ok(!core.kinds().includes("mission_goal_judgement"));
  });
});

test("an invalid reply gets one repair turn", async () => {
  await withMission(async ({ api, core, mission_id }) => {
    const turn = fakeTurn([{ text: '{"rows":[{"criterion":1,"verdict":"met"}]}' }, { text: REPLY_UNMET }]);
    const out = await judgeMission({ missions: api, findings: () => FINDINGS, runTurn: turn.run, append: (e) => core.append(e) }, mission_id);
    assert.equal(out.state, "judged");
    assert.equal(turn.seen.length, 2);
    assert.match(turn.seen[1]!.prompt, /criteria not judged: 2/);
  });
});

test("parseJudgementReply refuses unknown verdicts and out-of-range criteria", () => {
  assert.equal(parseJudgementReply('{"rows":[{"criterion":1,"verdict":"maybe"}]}', ["a"]).ok, false);
  assert.equal(parseJudgementReply('{"rows":[{"criterion":3,"verdict":"met"}]}', ["a"]).ok, false);
  assert.equal(parseJudgementReply('{"rows":[{"criterion":1,"verdict":"unknown"}]}', ["a"]).ok, true);
});
