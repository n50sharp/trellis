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
import http from "node:http";
import type { AddressInfo } from "node:net";
import { GoalJudge, handleJudgeHttp } from "./confirm.ts";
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

interface Harness {
  api: Missions;
  core: FakeCore;
  mission_id: string;
}

/** A real mission store in a temp dir with one running mission of two criteria. */
async function withMission(fn: (h: Harness) => Promise<void>): Promise<void> {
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

const REPLY_MET = JSON.stringify({
  rows: [
    { criterion: 1, verdict: "met", evidence_refs: ["sha256:aa"], reason: "landing reported" },
    { criterion: 2, verdict: "met", evidence_refs: ["sha256:aa"], reason: "20 min delay reported" },
  ],
});

const REPLY_UNMET = JSON.stringify({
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

/** Judge the mission with a fake reply and return a GoalJudge whose book saw the judgement. */
async function judged(h: Harness, reply: string): Promise<GoalJudge> {
  const judge = new GoalJudge({ missions: h.api, append: (e) => h.core.append(e) });
  const out = await judgeMission(
    { missions: h.api, findings: () => FINDINGS, runTurn: fakeTurn([{ text: reply }]).run, append: (e) => h.core.append(e), onEvent: (ev) => judge.book.apply(ev) },
    h.mission_id,
  );
  assert.equal(out.state, "judged");
  return judge;
}

test("confirm with every criterion met -> done, actor human:<login>", async () => {
  await withMission(async (h) => {
    const judge = await judged(h, REPLY_MET);
    await assert.rejects(judge.confirm(h.mission_id, {}, "overlord"), /human:<login>/);
    const r = await judge.confirm(h.mission_id, { note: "looks right" }, "human:cheng");
    assert.equal(r.state, "done");
    assert.equal(h.api.get({ mission_id: h.mission_id }).mission.state, "done");
    const c = h.core.events.find((e) => e.kind === "mission_goal_confirmed")!;
    assert.equal(c.payload.by, "human:cheng");
    assert.equal(c.payload.outcome, "done");
    const last = h.core.events.at(-1)!;
    assert.deepEqual([last.kind, last.payload.to, last.payload.by], ["mission_state_change", "done", "human:cheng"]);
    await assert.rejects(judge.confirm(h.mission_id, {}, "human:cheng"), /not judging/);
  });
});

test("confirm with an unmet criterion -> failed", async () => {
  await withMission(async (h) => {
    const judge = await judged(h, REPLY_UNMET);
    const r = await judge.confirm(h.mission_id, {}, "human:cheng");
    assert.equal(r.state, "failed");
    assert.equal(h.api.get({ mission_id: h.mission_id }).mission.state, "failed");
  });
});

test("override flips one row (still judging), then confirm -> done; over HTTP", async () => {
  await withMission(async (h) => {
    const judge = await judged(h, REPLY_UNMET);
    const srv = http.createServer((req, res) => {
      void handleJudgeHttp(judge, req, res).then((ok) => {
        if (!ok) res.writeHead(404).end();
      });
    });
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}/mission/api/${h.mission_id}`;
    const post = (path: string, body: unknown, login = "cheng") =>
      fetch(base + path, { method: "POST", headers: { "Content-Type": "application/json", ...(login ? { "Trellis-Login": login } : {}) }, body: JSON.stringify(body) });
    try {
      assert.equal((await post("/confirm", {}, "")).status, 401);
      const o = await post("/override", { criterion: 2, verdict: "met", note: "delay seen on the canvas" });
      assert.equal(o.status, 200);
      const ob = (await o.json()) as { state: string; rows: { criterion: number; verdict: string }[] };
      assert.equal(ob.state, "judging");
      assert.deepEqual(ob.rows.map((r) => r.verdict), ["met", "met"]);
      assert.equal(h.api.get({ mission_id: h.mission_id }).mission.state, "judging", "override of one row does not end the mission");
      const ov = h.core.events.find((e) => e.kind === "mission_goal_overridden")!;
      assert.deepEqual([ov.payload.criterion, ov.payload.verdict, ov.payload.by], [2, "met", "human:cheng"]);
      const c = await post("/confirm", {});
      assert.equal(((await c.json()) as { state: string }).state, "done");
      assert.equal(h.api.get({ mission_id: h.mission_id }).mission.state, "done");
    } finally {
      await new Promise((r) => srv.close(r));
    }
  });
});

test("override of the whole verdict ends the mission; the book replays to the same rows", async () => {
  await withMission(async (h) => {
    const judge = await judged(h, REPLY_MET);
    const r = await judge.override(h.mission_id, { verdict: "unmet", note: "wrong flight" }, "human:cheng");
    assert.equal(r.state, "failed");
    const replay = new GoalJudge({ missions: h.api, append: (e) => h.core.append(e) });
    for (const ev of h.core.events) replay.book.apply(ev);
    assert.deepEqual(replay.book.get(h.mission_id)?.rows.map((x) => x.verdict), ["unmet", "unmet"]);
    assert.equal(replay.book.get(h.mission_id)?.outcome, "failed");
  });
});
