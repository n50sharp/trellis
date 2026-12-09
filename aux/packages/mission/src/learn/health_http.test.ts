// v1.1.0 C16 (docs/78-v110-design.md 5.2, 5.4, 5.7, 6.5): Skill health read API (GET only, no POST/write routes,
// K2 redaction on sensitive text, 405 with Allow: GET and read-only chat words on any write attempt, 503 when view missing,
// 404 on unknown skill, and handleLearnHttp routing). Real http server.
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";

import {
  handleSkillHealthHttp,
  nodeSkillHealthHttp,
  setNodeSkillHealthView,
  type SkillHealthDetail,
  type SkillHealthReadView,
  type SkillHealthSummary,
} from "./health_http.ts";
import { handleLearnHttp } from "./http.ts";
import type { LearnService } from "./service.ts";

const SECRET = "ghp_" + "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8";

function fixtureSkills(): SkillHealthSummary[] {
  return [
    {
      skill: "deploy-site",
      title: "Deploy site",
      state: "working",
      runs: 12,
      good_runs: 12,
      bad_runs: 0,
      last_run_at: "2026-12-09T10:00:00Z",
      last_good_run: "r-deploy-12",
      first_bad_run: null,
      held: false,
      needs_attention: false,
    },
    {
      skill: "sync-orders",
      title: "Sync orders",
      state: "broken_after_working",
      runs: 21,
      good_runs: 5,
      bad_runs: 16,
      last_run_at: "2026-12-09T11:00:00Z",
      last_good_run: "r-sync-5",
      first_bad_run: "r-sync-6",
      held: true,
      held_since: "2026-12-09T10:30:00Z",
      needs_attention: false,
      cause: `Login button missing when token ${SECRET} expired`,
      action: "rollback",
      groups_summary: "14x the same way, 2 other ways",
      chat_words: "tell Kheira: roll back sync-orders",
    },
    {
      skill: "export-csv",
      title: "Export CSV",
      state: "broken_after_working",
      runs: 8,
      good_runs: 6,
      bad_runs: 2,
      last_run_at: "2026-12-09T09:00:00Z",
      last_good_run: "r-csv-6",
      first_bad_run: "r-csv-7",
      held: false,
      needs_attention: true,
      cause: "Export dialog moved to Settings",
      action: "needs_attention",
      groups_summary: "2x the same way",
      chat_words: "tell Kheira: repair export-csv",
    },
    {
      skill: "draft-invoice",
      title: "Draft invoice",
      state: "never_worked",
      runs: 4,
      good_runs: 0,
      bad_runs: 4,
      last_run_at: "2026-12-08T15:00:00Z",
      last_good_run: null,
      first_bad_run: "r-inv-1",
      held: false,
      needs_attention: false,
      cause: "It never worked.",
      action: "needs_attention",
    },
    {
      skill: "legacy-import",
      title: "Legacy import",
      state: "retired",
      runs: 9,
      good_runs: 7,
      bad_runs: 2,
      last_run_at: "2026-12-01T12:00:00Z",
      last_good_run: "r-leg-7",
      first_bad_run: "r-leg-8",
      held: false,
      retired: true,
      needs_attention: false,
      chat_words: "tell Kheira: restore skill legacy-import",
    },
    {
      skill: "check-alerts",
      title: "Check alerts",
      state: "untested",
      runs: 0,
      good_runs: 0,
      bad_runs: 0,
      last_run_at: null,
      last_good_run: null,
      first_bad_run: null,
      held: false,
      needs_attention: false,
    },
  ];
}

function fixtureDetails(): Record<string, SkillHealthDetail> {
  const skills = fixtureSkills();
  const sync = skills[1]!;
  return {
    "sync-orders": {
      skill: sync,
      runs: [
        { run_id: "r-sync-6", at: "2026-12-09T10:05:00Z", result: "failed", via: "agent", error_text: `Auth failed with ${SECRET}`, failed_step: 2 },
        { run_id: "r-sync-5", at: "2026-12-09T09:00:00Z", result: "worked", via: "agent" },
      ],
      groups: [
        { fp: "fp-1", count: 14, error_text: `Button #submit missing (secret ${SECRET})`, failed_step: 2, last_seen: "2026-12-09T11:00:00Z" },
        { fp: "fp-2", count: 1, error_text: "Timeout waiting for table", failed_step: 3, last_seen: "2026-12-09T10:15:00Z" },
        { fp: "fp-3", count: 1, error_text: "Network 502", failed_step: 1, last_seen: "2026-12-09T10:10:00Z" },
      ],
      what_changed: [
        `skill steps changed (hash a1b2 -> c3d4, token ${SECRET})`,
        "app version changed (1.4.0 -> 1.5.0)",
      ],
      review: {
        first_bad_run: "r-sync-6",
        cause: `Login button missing when token ${SECRET} expired`,
        action: "rollback",
        why: "Worked on 1.4.0 before edit c3d4",
        by: "rules",
      },
      chat_words: "tell Kheira: roll back sync-orders",
    },
  };
}

function fakeView(): SkillHealthReadView & { calls: string[] } {
  const calls: string[] = [];
  const listData = fixtureSkills();
  const details = fixtureDetails();
  return {
    calls,
    list: async () => {
      calls.push("list");
      return listData;
    },
    get: async (skill: string) => {
      calls.push(`get:${skill}`);
      return details[skill] ?? null;
    },
  };
}

async function serve(
  t: { after(fn: () => unknown): void },
  handler: (req: http.IncomingMessage, res: http.ServerResponse) => Promise<boolean>,
): Promise<string> {
  const srv = http.createServer((req, res) => {
    void handler(req, res).then((done) => {
      if (!done) res.writeHead(418).end();
    });
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  t.after(() => {
    srv.closeAllConnections();
    srv.close();
  });
  return `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
}

test("GET /mission/api/skills/health returns { skills, chat_hint } covering all 6 states + held + needs_attention, masked with K2", async (t) => {
  const view = fakeView();
  const base = await serve(t, (req, res) => handleSkillHealthHttp(view, req, res));

  const r = await fetch(`${base}/mission/api/skills/health`);
  assert.equal(r.status, 200);
  const body = (await r.json()) as { skills: SkillHealthSummary[]; chat_hint: string };
  assert.equal(body.skills.length, 6);
  assert.match(body.chat_hint, /tell Kheira/i);

  const states = body.skills.map((s) => s.state);
  assert.deepEqual(states, ["working", "broken_after_working", "broken_after_working", "never_worked", "retired", "untested"]);
  assert.equal(body.skills[1]?.held, true);
  assert.equal(body.skills[2]?.needs_attention, true);
  assert.equal(body.skills[1]?.groups_summary, "14x the same way, 2 other ways");

  const raw = JSON.stringify(body);
  assert.ok(!raw.includes(SECRET), "secret never leaves the machine");
  assert.match(body.skills[1]?.cause ?? "", /\[REDACTED\]/);
  assert.ok(view.calls.includes("list"));
});

test("GET /mission/api/skills/health/<skill> returns { skill, runs, groups, what_changed, review, chat_words } with K2 redaction", async (t) => {
  const view = fakeView();
  const base = await serve(t, (req, res) => handleSkillHealthHttp(view, req, res));

  const r = await fetch(`${base}/mission/api/skills/health/sync-orders`);
  assert.equal(r.status, 200);
  const body = (await r.json()) as SkillHealthDetail;
  assert.equal(body.skill.skill, "sync-orders");
  assert.equal(body.skill.groups_summary, "14x the same way, 2 other ways");
  assert.equal(body.runs.length, 2);
  assert.equal(body.groups.length, 3);
  assert.equal(body.what_changed.length, 2);
  assert.equal(body.review?.action, "rollback");
  assert.equal(body.chat_words, "tell Kheira: roll back sync-orders");

  const raw = JSON.stringify(body);
  assert.ok(!raw.includes(SECRET), "secret never leaves the machine on detail endpoint");
  assert.match(body.runs[0]?.error_text ?? "", /\[REDACTED\]/);
  assert.match(body.groups[0]?.error_text ?? "", /\[REDACTED\]/);
  assert.match(body.what_changed[0] ?? "", /\[REDACTED\]/);
  assert.match(body.review?.cause ?? "", /\[REDACTED\]/);
  assert.ok(view.calls.includes("get:sync-orders"));
});

test("no POST/PUT/DELETE/PATCH route: write methods on skill health routes return 405 with Allow: GET and read-only chat words", async (t) => {
  const view = fakeView();
  const base = await serve(t, (req, res) => handleSkillHealthHttp(view, req, res));

  for (const p of ["/mission/api/skills/health", "/mission/api/skills/health/sync-orders", "/mission/api/skills/health/sync-orders/rollback"]) {
    for (const method of ["POST", "PUT", "DELETE", "PATCH"]) {
      const r = await fetch(`${base}${p}`, {
        method,
        body: method === "DELETE" ? undefined : JSON.stringify({ action: "rollback" }),
        headers: { "Content-Type": "application/json" },
      });
      assert.equal(r.status, 405, `${method} ${p}`);
      assert.equal(r.headers.get("allow"), "GET");
      const body = (await r.json()) as { error: { message: string } };
      assert.match(body.error.message, /tell Kheira/i);
    }
  }
  assert.equal(view.calls.length, 0, "refused writes read nothing");
});

test("missing view returns 503 E_UNAVAILABLE; unknown skill returns 404 E_NOT_FOUND", async (t) => {
  const baseNoView = await serve(t, (req, res) => handleSkillHealthHttp(null, req, res));
  const r503 = await fetch(`${baseNoView}/mission/api/skills/health`);
  assert.equal(r503.status, 503);
  assert.equal(((await r503.json()) as { error: { code: string } }).error.code, "E_UNAVAILABLE");

  const view = fakeView();
  const baseWithView = await serve(t, (req, res) => handleSkillHealthHttp(view, req, res));
  const r404 = await fetch(`${baseWithView}/mission/api/skills/health/does-not-exist`);
  assert.equal(r404.status, 404);
  assert.equal(((await r404.json()) as { error: { code: string } }).error.code, "E_NOT_FOUND");
});

test("nodeSkillHealthHttp and handleLearnHttp route /mission/api/skills/health and /mission/api/skills/health/<skill>", async (t) => {
  setNodeSkillHealthView(null);
  t.after(() => setNodeSkillHealthView(null));

  const baseNode = await serve(t, (req, res) => nodeSkillHealthHttp().handle(req, res));
  assert.equal((await fetch(`${baseNode}/mission/api/skills/health`)).status, 503);

  const view = fakeView();
  setNodeSkillHealthView(view);
  const rNode = await fetch(`${baseNode}/mission/api/skills/health`);
  assert.equal(rNode.status, 200);

  const fakeSvc = {} as unknown as LearnService;
  const baseLearn = await serve(t, (req, res) => handleLearnHttp(fakeSvc, req, res));

  const rList = await fetch(`${baseLearn}/mission/api/skills/health`);
  assert.equal(rList.status, 200);
  const listBody = (await rList.json()) as { skills: SkillHealthSummary[] };
  assert.equal(listBody.skills.length, 6);

  const rDetail = await fetch(`${baseLearn}/mission/api/skills/health/sync-orders`);
  assert.equal(rDetail.status, 200);
  const detailBody = (await rDetail.json()) as SkillHealthDetail;
  assert.equal(detailBody.skill.skill, "sync-orders");
  assert.equal(detailBody.chat_words, "tell Kheira: roll back sync-orders");
});
