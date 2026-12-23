// Goal judgement turn from a fake agent reply; owner confirm or override (spec 009 scenario 7).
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
import { GoalJudge, handleJudgeHttp, outcomeOf } from "./confirm.ts";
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
async function withMission(fn: (h: Harness) => Promise<void>, criteria: string[] = ["report the landing time", "report any delay"]): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "mission-judge-"));
  const core = new FakeCore();
  const api = new Missions({ store: new MissionStore(join(dir, "fleet.db")), append: (e) => core.append(e) });
  try {
    const { mission } = await api.create({
      text: "track SQ-482",
      fields: { objective: "Track flight SQ-482", success_criteria: criteria, apps: ["https://app.example"] },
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

test("judgement from a fake agent reply: running -> judging, mission_goal_judgement appended", async () => {
  await withMission(async ({ api, core, mission_id }) => {
    const turn = fakeTurn([{ text: "```json\n" + REPLY_UNMET + "\n```" }]);
    const out = await judgeMission({ missions: api, findings: () => FINDINGS, runTurn: turn.run, append: (e) => core.append(e) }, mission_id);
    assert.equal(out.state, "judged");
    assert.equal(turn.seen.length, 1);
    assert.match(turn.seen[0]!.prompt, /1\. report the landing time/);
    assert.match(turn.seen[0]!.prompt, /f-1 \[t-1\]: flight SQ-482 landed 20 min late refs=\[sha256:aa\]/);
    const ev = core.events.find((e) => e.kind === "mission_goal_judgement")!;
    const rows = ev.payload.criteria as { criterion: number; verdict: string; text: string }[];
    assert.deepEqual(rows.map((r) => [r.criterion, r.verdict, r.text]), [[1, "met", "report the landing time"], [2, "unmet", "report any delay"]]);
    assert.deepEqual(ev.payload.actions, ["confirm", "override"]);
    assert.match(String(ev.payload.text), /1\/2 criteria met/);
    // one criterion unmet: the mission waits for the owner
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
  assert.equal(out.state, reply === REPLY_MET ? "done" : "judged");
  return judge;
}

test("confirm after the owner sets every row to met -> done, actor human:<login>", async () => {
  await withMission(async (h) => {
    const judge = await judged(h, REPLY_UNMET);
    await assert.rejects(judge.confirm(h.mission_id, {}, "overlord"), /human:<login>/);
    await judge.override(h.mission_id, { criterion: 2, verdict: "met" }, "human:cheng");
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
    const judge = await judged(h, REPLY_UNMET);
    const r = await judge.override(h.mission_id, { verdict: "unmet", note: "wrong flight" }, "human:cheng");
    assert.equal(r.state, "failed");
    const replay = new GoalJudge({ missions: h.api, append: (e) => h.core.append(e) });
    for (const ev of h.core.events) replay.book.apply(ev);
    assert.deepEqual(replay.book.get(h.mission_id)?.rows.map((x) => x.verdict), ["unmet", "unmet"]);
    assert.equal(replay.book.get(h.mission_id)?.outcome, "failed");
  });
});

// --- missions with no goals or every goal met finish by themselves ---

test("no success goals: the mission ends done by itself, no model turn, no Confirm", async () => {
  await withMission(async ({ api, core, mission_id }) => {
    const turn = fakeTurn([]);
    const out = await judgeMission({ missions: api, findings: () => FINDINGS, runTurn: turn.run, append: (e) => core.append(e) }, mission_id);
    assert.equal(out.state, "done");
    assert.equal(turn.seen.length, 0, "no model turn with nothing to judge");
    assert.equal(api.get({ mission_id }).mission.state, "done");
    const j = core.events.find((e) => e.kind === "mission_goal_judgement")!;
    assert.deepEqual(j.payload.criteria, []);
    assert.match(String(j.payload.text), /no success goals/);
    const c = core.events.find((e) => e.kind === "mission_goal_confirmed")!;
    assert.deepEqual([c.payload.by, c.payload.outcome, c.payload.judgement_id], ["overlord", "done", j.payload.judgement_id]);
    const last = core.events.at(-1)!;
    assert.deepEqual([last.kind, last.payload.to, last.payload.by], ["mission_state_change", "done", "overlord"]);
  }, []);
});

test("every goal met: the mission ends done by itself (overlord, 'all goals met'), no Confirm", async () => {
  await withMission(async ({ api, core, mission_id }) => {
    const turn = fakeTurn([{ text: REPLY_MET }]);
    const out = await judgeMission({ missions: api, findings: () => FINDINGS, runTurn: turn.run, append: (e) => core.append(e) }, mission_id);
    assert.equal(out.state, "done");
    assert.equal(api.get({ mission_id }).mission.state, "done");
    const c = core.events.find((e) => e.kind === "mission_goal_confirmed")!;
    assert.deepEqual([c.payload.by, c.payload.note, c.payload.outcome], ["overlord", "all goals met", "done"]);
  });
});

test("one goal unmet or unclear: the mission stays judging for the owner", async () => {
  for (const reply of [REPLY_UNMET, REPLY_MET.replace('"verdict":"met","evidence_refs":["sha256:aa"],"reason":"20 min', '"verdict":"unknown","evidence_refs":["sha256:aa"],"reason":"20 min')]) {
    await withMission(async ({ api, core, mission_id }) => {
      const out = await judgeMission({ missions: api, findings: () => FINDINGS, runTurn: fakeTurn([{ text: reply }]).run, append: (e) => core.append(e) }, mission_id);
      assert.equal(out.state, "judged");
      assert.equal(api.get({ mission_id }).mission.state, "judging");
      assert.ok(!core.kinds().includes("mission_goal_confirmed"));
    });
  }
});

test("outcomeOf: no rows is done, any row not met is failed", () => {
  assert.equal(outcomeOf([]), "done");
  const row = (verdict: "met" | "unmet" | "unknown") => ({ criterion: 1, text: "x", verdict, evidence_refs: [], reason: "" });
  assert.equal(outcomeOf([row("met")]), "done");
  assert.equal(outcomeOf([row("met"), row("unknown")]), "failed");
});

test("owner confirm on a judgement with 0 rows -> done", async () => {
  await withMission(async (h) => {
    await h.api.transition({ mission_id: h.mission_id, to: "judging" });
    const judge = new GoalJudge({ missions: h.api, append: (e) => h.core.append(e) });
    judge.book.apply({ kind: "mission_goal_judgement", event_id: "ev-x", seq: 1, payload: { mission_id: h.mission_id, judgement_id: "j-0", criteria: [] } });
    const r = await judge.confirm(h.mission_id, {}, "human:cheng");
    assert.equal(r.state, "done");
    assert.equal(h.api.get({ mission_id: h.mission_id }).mission.state, "done");
  });
});

test("GoalJudge.finishByItself ends an all-met or no-row judgement, leaves an unmet one", async () => {
  await withMission(async (h) => {
    const judge = new GoalJudge({ missions: h.api, append: (e) => h.core.append(e) });
    assert.equal(await judge.finishByItself(h.mission_id), "none", "no judgement yet");
    await h.api.transition({ mission_id: h.mission_id, to: "judging" });
    const row = (criterion: number, verdict: string) => ({ criterion, text: `c${criterion}`, verdict, evidence_refs: [], reason: "" });
    judge.book.apply({ kind: "mission_goal_judgement", event_id: "ev-x", seq: 1, payload: { mission_id: h.mission_id, judgement_id: "j-1", criteria: [row(1, "met"), row(2, "unmet")] } });
    assert.equal(await judge.finishByItself(h.mission_id), "waiting");
    assert.equal(h.api.get({ mission_id: h.mission_id }).mission.state, "judging");
    judge.book.apply({ kind: "mission_goal_judgement", event_id: "ev-y", seq: 2, payload: { mission_id: h.mission_id, judgement_id: "j-2", criteria: [row(1, "met"), row(2, "met")] } });
    assert.equal(await judge.finishByItself(h.mission_id), "done");
    assert.equal(h.api.get({ mission_id: h.mission_id }).mission.state, "done");
    assert.equal(await judge.finishByItself(h.mission_id), "none", "already done");
  });
});

test("GET /mission/api/<id>/judgement: rows, outcome, state, waiting_for_owner; 404 when none", async () => {
  await withMission(async (h) => {
    const judge = await judged(h, REPLY_UNMET);
    const srv = http.createServer((req, res) => {
      void handleJudgeHttp(judge, req, res).then((ok) => {
        if (!ok) res.writeHead(404).end();
      });
    });
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}/mission/api`;
    try {
      const r = await fetch(`${base}/${h.mission_id}/judgement`);
      assert.equal(r.status, 200);
      const b = (await r.json()) as Record<string, unknown>;
      assert.deepEqual(Object.keys(b).sort(), ["judgement_id", "outcome", "rows", "state", "waiting_for_owner"]);
      assert.equal(b.state, "judging");
      assert.equal(b.outcome, null);
      assert.equal(b.waiting_for_owner, true);
      assert.deepEqual(b.rows, [
        { criterion: 1, text: "report the landing time", verdict: "met" },
        { criterion: 2, text: "report any delay", verdict: "unmet" },
      ]);
      assert.match(String(b.judgement_id), /^j-/);
      assert.equal((await fetch(`${base}/nope/judgement`)).status, 404);
      await judge.confirm(h.mission_id, {}, "human:cheng");
      const after = (await (await fetch(`${base}/${h.mission_id}/judgement`)).json()) as Record<string, unknown>;
      assert.deepEqual([after.state, after.outcome, after.waiting_for_owner], ["failed", "failed", false]);
      assert.equal((await fetch(`${base}/${h.mission_id}/judgement`, { method: "POST" })).status, 400);
    } finally {
      await new Promise((r) => srv.close(r));
    }
  });
});

// --- a met goal counts only with proof recorded for this mission (an evidence ref or a finding id) ---

/** f-2 has no evidence refs, so only its finding id can prove anything. */
const PROOF_FINDINGS: JudgeFinding[] = [...FINDINGS, { finding_id: "f-2", task_id: "t-2", text: "the delay was 20 min", evidence_refs: [] }];

/** A reply with both goals met, citing the given refs. */
const met = (one: string[], two: string[]): TurnReply => ({
  text: JSON.stringify({ rows: [one, two].map((evidence_refs, i) => ({ criterion: i + 1, verdict: "met", evidence_refs, reason: "seen" })) }),
});

/** Judge one fresh mission with the given replies. */
async function judgeProof(replies: TurnReply[], findings: JudgeFinding[], check: (r: { out: Awaited<ReturnType<typeof judgeMission>>; prompts: string[]; state: string; core: FakeCore }) => void, proof?: Proof[]): Promise<void> {
  await withMission(async ({ api, core, mission_id }) => {
    const turn = fakeTurn([...replies]);
    const out = await judgeMission({ missions: api, findings: () => findings, runTurn: turn.run, append: (e) => core.append(e), ...(proof ? { proof: () => proof } : {}) }, mission_id);
    check({ out, prompts: turn.seen.map((s) => s.prompt), state: api.get({ mission_id }).mission.state, core });
  });
}

/** Two model turns, the listed goals turned unknown, the others kept, the mission left for the owner. */
function assertUnproven(r: Parameters<Parameters<typeof judgeProof>[2]>[0], unproven: number[]): void {
  assert.equal(r.prompts.length, 2, "one correction turn, never more");
  assert.equal(r.out.state, "judged");
  assert.equal(r.state, "judging");
  assert.ok(!r.core.kinds().includes("mission_goal_confirmed"));
  const rows = r.core.events.find((e) => e.kind === "mission_goal_judgement")!.payload.criteria as { criterion: number; verdict: string; evidence_refs: string[]; reason: string }[];
  assert.deepEqual(rows.map((x) => x.verdict), [1, 2].map((n) => (unproven.includes(n) ? "unknown" : "met")));
  for (const x of rows) {
    if (!unproven.includes(x.criterion)) {
      assert.deepEqual(x.evidence_refs, ["sha256:aa"]);
      continue;
    }
    assert.deepEqual(x.evidence_refs, []);
    assert.match(x.reason, /no recorded proof/i);
  }
}

/** The second prompt, without the repeated first prompt, names goal 2 and what may be cited. */
function assertCorrection(prompts: string[]): void {
  const correction = prompts[1]!.replace(prompts[0]!, "");
  for (const want of [/goal 2\b/i, /\bf-1\b/, /\bf-2\b/, /sha256:aa/]) assert.match(correction, want);
}

test("a real evidence ref and a finding id of a finding with no refs both count as proof", async () => {
  await judgeProof([met(["sha256:aa"], ["f-2"])], PROOF_FINDINGS, (r) => {
    assert.equal(r.out.state, "done");
    assert.equal(r.state, "done");
    assert.equal(r.prompts.length, 1);
    assert.match(r.prompts[0]!, /finding id/i);
  });
});

test("a met goal with no proof is asked again, then becomes unknown", async () => {
  await judgeProof([met(["sha256:aa"], []), met(["sha256:aa"], [])], PROOF_FINDINGS, (r) => {
    assertUnproven(r, [2]);
    assertCorrection(r.prompts);
  });
});

test("a met goal citing a made-up reference is asked again, then becomes unknown", async () => {
  await judgeProof([met(["sha256:aa"], ["sha256:zz"]), met(["sha256:aa"], ["sha256:zz"])], PROOF_FINDINGS, (r) => {
    assertUnproven(r, [2]);
    assertCorrection(r.prompts);
  });
});

test("with no findings at all no goal can be met", async () => {
  await judgeProof([met(["sha256:aa"], ["sha256:aa"]), met(["sha256:aa"], ["sha256:aa"])], [], (r) => assertUnproven(r, [1, 2]));
});

test("a corrected second reply with proof ends the mission done", async () => {
  for (const proof of ["sha256:aa", "f-2"]) {
    await judgeProof([met(["sha256:aa"], []), met(["sha256:aa"], [proof])], PROOF_FINDINGS, (r) => {
      assert.equal(r.prompts.length, 2);
      assert.equal(r.out.state, "done");
      assert.equal(r.state, "done");
    });
  }
});

// --- nc6: what the runner confirmed (steps, cards) is proof too ---

type Proof = { id: string; text: string; checked: boolean };
const item = (id: string, checked = true): Proof => ({ id, text: `did ${id}`, checked });
const rowsOf = (core: FakeCore) => core.events.find((e) => e.kind === "mission_goal_judgement")!.payload.criteria as { verdict: string; reason: string }[];

test("a fully checked proof item counts as proof", async () => {
  await judgeProof([met(["step:t-1:1"], ["step:t-1:1"])], [], (r) => {
    assert.match(r.prompts[0]!, /^ {2}step:t-1:1: did step:t-1:1$/m);
    assert.equal(r.out.state, "done");
  }, [item("step:t-1:1")]);
});

test("a proof item not fully checked does not count alone: one repair turn, then unknown", async () => {
  const reply = met(["step:t-1:1"], ["step:t-2:1"]);
  await judgeProof([reply, reply], [], (r) => {
    assert.match(r.prompts[0]!, /^ {2}step:t-2:1 \[not fully checked\]: did step:t-2:1$/m);
    assert.equal(r.prompts.length, 2);
    const correction = r.prompts[1]!.replace(r.prompts[0]!, "");
    assert.match(correction, /step:t-1:1/);
    assert.doesNotMatch(correction, /at least one of[^\n]*step:t-2:1/);
    assert.deepEqual(rowsOf(r.core).map((x) => x.verdict), ["met", "unknown"]);
    assert.match(rowsOf(r.core)[1]!.reason, /not fully checked/i);
    assert.equal(r.state, "judging");
  }, [item("step:t-1:1"), item("step:t-2:1", false)]);
});

test("a proof item not fully checked together with a finding counts", async () => {
  await judgeProof([met(["step:t-2:1", "f-1"], ["step:t-2:1", "f-1"])], FINDINGS, (r) => {
    assert.match(r.prompts[0]!, /step:t-2:1 \[not fully checked\]/);
    assert.equal(r.out.state, "done");
  }, [item("step:t-2:1", false)]);
});

test("the proof list is capped: fully checked and newest first, the rest is left out and cannot be cited", async () => {
  const checked = Array.from({ length: 45 }, (_, i) => item(`step:t-1:${i + 1}`));
  const unchecked = Array.from({ length: 5 }, (_, i) => item(`step:t-2:${i + 1}`, false));
  const reply = met(["step:t-1:6"], ["step:t-1:5"]);
  await judgeProof([reply, reply], [], (r) => {
    const shown = [...r.prompts[0]!.matchAll(/^ {2}(step:\S+?)(?: \[not fully checked\])?: /gm)].map((m) => m[1]);
    assert.deepEqual(shown, checked.slice(5).map((p) => p.id));
    assert.match(r.prompts[0]!, /\b10\b[^\n]*left out/);
    assert.deepEqual(rowsOf(r.core).map((x) => x.verdict), ["met", "unknown"]);
  }, [...checked, ...unchecked]);
});
