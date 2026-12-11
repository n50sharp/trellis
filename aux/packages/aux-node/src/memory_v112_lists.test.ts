// v1.1.2 M10-M12: MemoryService.readView().lessons and .workflows end-to-end through real node.db + real projection
// (FakeLedger) + handleMemoryHttp(mem.readView(), ...) and nodeMemoryHttp() over 127.0.0.1 HTTP.

import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { test } from "node:test";

import { SkillStore, setState, usageFile, usageSettled } from "@trellis/skills";
import { withWriteOrigin } from "../../skills/src/provenance.ts";
import { fixture } from "../../memory/src/testdata/helpers.ts";
import { handleMemoryHttp, nodeMemoryHttp, setNodeMemoryView, type MemoryRow } from "../../mission/src/memory/memory_http.ts";
import { MemoryService } from "./memory.ts";

const NOW = Date.parse("2026-12-11T10:00:00.000Z");
const SECRET = "ghp_" + "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8";

async function open(t: Parameters<typeof fixture>[0]) {
  const { ledger, dir } = await fixture(t, { vectors: false });
  const prevShared = process.env.TRELLIS_SHARED_SKILLS_DIR;
  delete process.env.TRELLIS_SHARED_SKILLS_DIR;
  t.after(() => {
    if (prevShared === undefined) delete process.env.TRELLIS_SHARED_SKILLS_DIR;
    else process.env.TRELLIS_SHARED_SKILLS_DIR = prevShared;
  });

  const clock = { now: NOW - 60 * 60_000 };
  ledger.clock = clock.now;
  const homes = path.join(dir, "homes");
  const mem = await MemoryService.open({
    stateDir: path.join(dir, "state"),
    embedder: "off",
    read: ledger.read,
    append: ledger.append,
    agentHome: (a) => path.join(homes, a),
    now: () => clock.now,
  });
  t.after(async () => {
    await mem.close();
    setNodeMemoryView(null);
  });
  return { ledger, mem, clock, homes, dir };
}

async function serveHttp(t: { after(fn: () => unknown): void }, handler: (req: http.IncomingMessage, res: http.ServerResponse) => Promise<boolean>): Promise<string> {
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
  return `http://127.0.0.1:${(srv.address() as AddressInfo).port}/mission/api/memory`;
}

test("v1.1.2 M10/M12: GET /mission/api/memory/lessons returns local + shared open lessons with counts, provenance, query filter, and K2 masking", async (t) => {
  const { ledger, mem, clock } = await open(t);

  // 1) Local lesson sourced from a user_msg in a failed turn ("Upload CSV to portal"), then recalled 3 times (2 done, 1 failed)
  const srcMsg = ledger.userMsg(`Portal rejected CSV upload with token ${SECRET}`, {
    agent_id: "overlord",
    session_id: "s-csv",
    turn_id: "t-csv-src",
    ts: new Date(clock.now).toISOString(),
  });
  ledger.push({
    kind: "turn_outcome",
    agent_id: "overlord",
    session_id: "s-csv",
    turn_id: "t-csv-src",
    ts: new Date(clock.now + 1000).toISOString(),
    payload: {
      turn_id: "t-csv-src",
      session_id: "s-csv",
      agent_id: "overlord",
      goal: "Upload CSV to portal",
      result: "failed",
      steps: 3,
      tools_failed: 1,
      recall_ids: [],
      owner_signal: "none",
      ms: 45,
    },
  });

  clock.now += 5000;
  const local = await mem.remember("overlord", {
    text: `Lesson: Always lowercase CSV headers and strip ${SECRET} before portal upload.`,
    session_id: "s-csv",
    source_event_ids: [srcMsg.event_id],
    subject: "lesson",
    kind: "fp:1",
  });

  // Recall local lesson in 3 subsequent turns: 2 done, 1 failed -> used: 3, helped: 2, hurt: 1
  for (const [turnId, result] of [
    ["t-recall-1", "done"],
    ["t-recall-2", "done"],
    ["t-recall-3", "failed"],
  ] as const) {
    clock.now += 1000;
    ledger.push({
      kind: "turn_outcome",
      agent_id: "overlord",
      session_id: "s-csv",
      ts: new Date(clock.now).toISOString(),
      payload: {
        turn_id: turnId,
        session_id: "s-csv",
        agent_id: "overlord",
        goal: `goal ${turnId}`,
        result,
        steps: 2,
        tools_failed: result === "done" ? 0 : 1,
        recall_ids: [local.item_id],
        owner_signal: "none",
        ms: 30,
      },
    });
  }

  // 2) Shared fleet lesson adopted from ryzen
  clock.now += 1000;
  ledger.push({
    kind: "memory_write",
    agent_id: null,
    session_id: null,
    sensitivity: "internal",
    ts: new Date(clock.now).toISOString(),
    payload: {
      item_id: "l-shared",
      op: "add",
      scope: "fleet",
      sensitivity: "internal",
      text: "Lesson: Retry HTTP 429 with exponential backoff.",
      valid_from: new Date(clock.now).toISOString(),
      source_event_ids: [],
      fleet_version: 2,
      revision: 2,
      from_node: "ryzen",
      by: "fleet",
      subject: "lesson",
      kind: "fleet:l-shared",
    },
  });

  // 3) Remember + forget another lesson (must not appear)
  clock.now += 1000;
  const forgotten = await mem.remember("overlord", {
    text: "Lesson: Obsolete rule that was forgotten.",
    session_id: "s-csv",
    source_event_ids: [srcMsg.event_id],
    subject: "lesson",
    kind: "fp:forgotten",
  });
  await mem.forget("overlord", { item_id: forgotten.item_id, reason: "obsolete" });

  await mem.sync();
  clock.now = NOW;

  const base = await serveHttp(t, (req, res) => handleMemoryHttp(mem.readView(), req, res));
  const res = await fetch(`${base}/lessons`);
  assert.equal(res.status, 200);
  const raw = await res.text();
  assert.ok(!raw.includes(SECRET), "secret is masked before leaving the machine");

  const body = JSON.parse(raw) as { lessons: MemoryRow[]; line: string; hint: string };
  assert.equal(body.lessons.length, 2, "returns only the 2 open lessons (forgotten excluded)");

  const localRow = body.lessons.find((r) => r.ref === `item:${local.item_id}`);
  assert.ok(localRow, "local lesson returned with item: ref");
  assert.match(localRow.text, /\[REDACTED\]/, "secret in lesson text is masked");
  assert.equal(localRow.used, 3);
  assert.equal(localRow.helped, 2);
  assert.equal(localRow.hurt, 1);
  assert.equal(localRow.task, "Upload CSV to portal");
  assert.equal(localRow.result, "failed");
  assert.equal(localRow.from_node, undefined, "local lesson has no from_node");

  const sharedRow = body.lessons.find((r) => r.ref === "item:l-shared");
  assert.ok(sharedRow, "shared lesson returned with item: ref");
  assert.equal(sharedRow.from_node, "ryzen");
  assert.match(sharedRow.text, /Retry HTTP 429/);

  // ?query= filtering
  const filteredRes = await fetch(`${base}/lessons?query=backoff`);
  assert.equal(filteredRes.status, 200);
  const filteredBody = (await filteredRes.json()) as { lessons: MemoryRow[] };
  assert.equal(filteredBody.lessons.length, 1);
  assert.equal(filteredBody.lessons[0]!.ref, "item:l-shared");

  // POST refused with 405
  const postRes = await fetch(`${base}/lessons`, { method: "POST", body: "{}" });
  assert.equal(postRes.status, 405);
});

test("v1.1.2 M11: GET /mission/api/memory/workflows returns candidate/kept/retired workflow skills with provenance, excludes non-workflow, filters by ?query=, and refuses POST", async (t) => {
  const { ledger, mem, clock, homes } = await open(t);
  const nowDate = () => new Date(clock.now);

  const bgStore = new SkillStore({
    home: path.join(homes, "background"),
    now: nowDate,
    append: async (events) => {
      for (const e of events) {
        ledger.push({
          kind: e.kind,
          agent_id: "background",
          session_id: null,
          sensitivity: e.sensitivity ?? "internal",
          ts: nowDate().toISOString(),
          payload: e.payload,
        });
      }
      return [];
    },
  });

  // a) Candidate workflow skill (created_by: workflow, candidate: true, workflow_fingerprint: "wf1") with 1 worked run
  await withWriteOrigin("workflow", () =>
    bgStore.manage({
      action: "create",
      name: "wf-candidate",
      content: [
        "---",
        "name: wf-candidate",
        'description: "Export daily invoice report"',
        "metadata:",
        "  created_by: workflow",
        '  workflow_fingerprint: "wf1"',
        "  candidate: true",
        "---",
        "# Wf candidate",
        "1. Export invoice report.",
        "",
      ].join("\n"),
    }),
  );
  await usageSettled();
  await setState(usageFile(bgStore.dir), "wf-candidate", "candidate", nowDate());

  ledger.push({
    kind: "skill_run",
    agent_id: "overlord",
    session_id: "s-wf",
    ts: nowDate().toISOString(),
    payload: {
      skill: "wf-candidate",
      run_id: "run-cand-1",
      result: "worked",
      via: "agent",
      skill_kind: "workflow",
      agent_id: "overlord",
    },
  });

  // Seed workflow_seen + outcomes for "wf1"
  for (const [turnId, tsOffset] of [
    ["t-wf-1", 1000],
    ["t-wf-2", 2000],
  ] as const) {
    ledger.push({
      kind: "turn_outcome",
      agent_id: "overlord",
      session_id: "s-wf",
      turn_id: turnId,
      ts: new Date(clock.now + tsOffset).toISOString(),
      payload: {
        turn_id: turnId,
        session_id: "s-wf",
        agent_id: "overlord",
        goal: "Export daily invoice report",
        result: "done",
        steps: 4,
        tools_failed: 0,
        recall_ids: [],
        owner_signal: "none",
        ms: 60,
      },
    });
  }

  // b) Kept workflow skill (created_by: workflow, no candidate: true, usage state active)
  await withWriteOrigin("workflow", () =>
    bgStore.manage({
      action: "create",
      name: "wf-kept",
      content: [
        "---",
        "name: wf-kept",
        'description: "Run nightly database backup"',
        "metadata:",
        "  created_by: workflow",
        '  workflow_fingerprint: "wf2"',
        "---",
        "# Wf kept",
        "1. Run backup script.",
        "",
      ].join("\n"),
    }),
  );
  await usageSettled();
  await setState(usageFile(bgStore.dir), "wf-kept", "active", nowDate());

  // c) Retired workflow skill (in .archive/<name>-..., created_by: workflow, 2 skill_run failed)
  await withWriteOrigin("workflow", () =>
    bgStore.manage({
      action: "create",
      name: "wf-retired",
      content: [
        "---",
        "name: wf-retired",
        'description: "Sync flaky billing portal"',
        "metadata:",
        "  created_by: workflow",
        '  workflow_fingerprint: "wf3"',
        "  candidate: true",
        "---",
        "# Wf retired",
        "1. Call flaky portal.",
        "",
      ].join("\n"),
    }),
  );
  await usageSettled();
  for (const runId of ["run-ret-1", "run-ret-2"]) {
    ledger.push({
      kind: "skill_run",
      agent_id: "overlord",
      session_id: "s-wf",
      ts: nowDate().toISOString(),
      payload: {
        skill: "wf-retired",
        run_id: runId,
        result: "failed",
        via: "agent",
        skill_kind: "workflow",
        agent_id: "overlord",
        failed_step: { index: 1, text: "Call flaky portal" },
        error_code: "E_TIMEOUT",
        error_text: "portal timed out",
      },
    });
  }
  await bgStore.manage({ action: "archive", name: "wf-retired" });
  await setState(usageFile(bgStore.dir), "wf-retired", "archived", nowDate());

  // d) Non-workflow skill (created_by: owner) -> MUST NOT appear in /workflows
  await withWriteOrigin("owner", () =>
    bgStore.manage({
      action: "create",
      name: "owner-manual",
      content: [
        "---",
        "name: owner-manual",
        'description: "Owner written manual skill"',
        "---",
        "# Owner manual",
        "1. Follow manual checklist.",
        "",
      ].join("\n"),
    }),
  );
  await usageSettled();

  await mem.sync();

  // Insert workflow_seen for "wf1" referencing the synced outcomes t-wf-1 and t-wf-2
  const t1 = new Date(clock.now + 1000).toISOString();
  const t2 = new Date(clock.now + 2000).toISOString();
  mem.db
    .stmt(
      "INSERT OR REPLACE INTO workflow_seen(fingerprint, steps, first_turn, first_agent, first_at, ok_runs, second_turn, second_agent, second_at, last_turn, last_at) " +
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .run("wf1", JSON.stringify(["browser(action=open)", "file(action=read)", "shell(command=export)"]), "t-wf-1", "overlord", t1, 2, "t-wf-2", "overlord", t2, "t-wf-2", t2);

  // Serve through nodeMemoryHttp() (registered by MemoryService.open)
  const base = await serveHttp(t, nodeMemoryHttp().handle);
  const res = await fetch(`${base}/workflows`);
  assert.equal(res.status, 200);
  const body = (await res.json()) as { workflows: MemoryRow[]; line: string; hint: string };

  assert.equal(body.workflows.length, 3, "returns all 3 workflow skills and excludes owner-manual");
  assert.equal(
    body.workflows.some((w) => w.name === "owner-manual" || w.ref === "skill:owner-manual"),
    false,
    "non-workflow skill must not appear in /workflows",
  );

  const cand = body.workflows.find((w) => w.ref === "skill:wf-candidate");
  assert.ok(cand, "candidate workflow skill returned");
  assert.equal(cand.name, "wf-candidate");
  assert.equal(cand.workflow_status, "candidate");
  assert.equal(cand.used_ok, 1);
  assert.equal(cand.keep_target, 2);
  assert.match(cand.source, /Export daily invoice report|2 matching runs/i);

  const kept = body.workflows.find((w) => w.ref === "skill:wf-kept");
  assert.ok(kept, "kept workflow skill returned");
  assert.equal(kept.name, "wf-kept");
  assert.equal(kept.workflow_status, "kept");

  const retired = body.workflows.find((w) => w.ref === "skill:wf-retired");
  assert.ok(retired, "retired workflow skill returned");
  assert.equal(retired.name, "wf-retired");
  assert.equal(retired.workflow_status, "retired");
  assert.equal(retired.retired_reason, "failed twice");

  // ?query= filtering
  const qRes = await fetch(`${base}/workflows?query=backup`);
  assert.equal(qRes.status, 200);
  const qBody = (await qRes.json()) as { workflows: MemoryRow[] };
  assert.equal(qBody.workflows.length, 1);
  assert.equal(qBody.workflows[0]!.ref, "skill:wf-kept");

  // POST refused with 405
  const postRes = await fetch(`${base}/workflows`, { method: "POST", body: "{}" });
  assert.equal(postRes.status, 405);
  assert.equal(postRes.headers.get("allow"), "GET");
});
