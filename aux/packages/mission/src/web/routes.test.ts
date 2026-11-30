// Tests for /mission/ HTTP routes (spec 009 design decisions 5, 7; scenarios 1, 8; tasks.md T105).
import assert from "node:assert/strict";
import http from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import type { LedgerAppendEventInput, LedgerAppendReceipt } from "@trellis/aux-sdk";
import { Missions } from "../store/api.ts";
import { MissionStore } from "../store/store.ts";
import type { MissionEvent } from "../store/projection.ts";

import {
  MissionWebError,
  mountMissionRoutes,
  type CreateMissionInput,
  type EditPlanInput,
  type MissionPlan,
  type MissionRecord,
  type MissionWebService,
  type StartMissionResult,
} from "./index.ts";

class FakeMissionService implements MissionWebService {
  missions = new Map<string, MissionRecord>();
  plans = new Map<string, MissionPlan>();
  lastActor: string | null = null;
  startedIds: string[] = [];
  private seq = 0;

  seed(mission: MissionRecord, plan: MissionPlan | null = null): void {
    this.missions.set(mission.mission_id, mission);
    if (plan) this.plans.set(mission.mission_id, plan);
  }

  listMissions(): MissionRecord[] {
    return [...this.missions.values()];
  }

  createMission(input: CreateMissionInput, actor?: string): { mission: MissionRecord } {
    this.lastActor = actor ?? null;
    this.seq += 1;
    const id = `m-01TEST000000000000000000${String(this.seq).padStart(2, "0")}`;
    const fields = input.fields ?? {};
    const mission: MissionRecord = {
      mission_id: id,
      text: input.text,
      objective: fields.objective ?? input.text,
      success_criteria: fields.success_criteria ?? [],
      scope: fields.scope ?? "",
      area_asset: fields.area_asset,
      apps: fields.apps ?? [],
      time_window: fields.time_window ?? null,
      constraints: fields.constraints ?? [],
      interests: fields.interests ?? [],
      state: "draft",
      plan_revision: 0,
      created_at: "2026-11-24T00:00:00Z",
    };
    this.missions.set(id, mission);
    return { mission };
  }

  getPlan(missionId: string): { mission: MissionRecord; plan: MissionPlan | null } | null {
    const mission = this.missions.get(missionId);
    if (!mission) return null;
    return { mission, plan: this.plans.get(missionId) ?? null };
  }

  editPlan(input: EditPlanInput, actor?: string): { revision: number; plan: MissionPlan } {
    this.lastActor = actor ?? null;
    const mission = this.missions.get(input.mission_id);
    if (!mission) {
      throw new MissionWebError("E_NOT_FOUND", `mission ${input.mission_id} not found`);
    }
    if (mission.state !== "draft" && mission.state !== "planned") {
      throw new MissionWebError("E_CONFLICT", `mission ${input.mission_id} already ${mission.state}`);
    }
    const existing = this.plans.get(input.mission_id);
    const currentRev = existing?.revision ?? mission.plan_revision ?? 0;
    if (input.revision !== currentRev) {
      throw new MissionWebError("E_CONFLICT", `stale revision ${input.revision}, current is ${currentRev}`);
    }
    const nextRev = currentRev + 1;
    const plan: MissionPlan = {
      mission_id: input.mission_id,
      revision: nextRev,
      steps: input.steps,
      planned_by: actor ?? "overlord",
    };
    this.plans.set(input.mission_id, plan);
    mission.plan_revision = nextRev;
    mission.state = "planned";
    return { revision: nextRev, plan };
  }

  startMission(missionId: string, actor?: string): StartMissionResult {
    this.lastActor = actor ?? null;
    const mission = this.missions.get(missionId);
    if (!mission) {
      throw new MissionWebError("E_NOT_FOUND", `mission ${missionId} not found`);
    }
    const plan = this.plans.get(missionId);
    if (!plan || plan.steps.length === 0) {
      throw new MissionWebError("E_CONFLICT", "mission has no planned steps");
    }
    mission.state = "running";
    this.startedIds.push(missionId);
    return {
      mission_id: missionId,
      state: "running",
      task_ids: plan.steps.map((s) => `t-${missionId}-${s.step_no}`),
    };
  }
}

const openServers: http.Server[] = [];

afterEach(async () => {
  while (openServers.length > 0) {
    const s = openServers.pop()!;
    await new Promise<void>((resolve) => s.close(() => resolve()));
  }
});

async function startTestServer(
  service: MissionWebService | null,
  withCanvasFallback = false,
  changes?: import("../changes/api.ts").ChangesDeps,
): Promise<{ baseUrl: string; server: http.Server }> {
  const server = http.createServer(
    withCanvasFallback
      ? (req, res) => {
          if (req.method !== "GET" && req.method !== "HEAD") {
            res.writeHead(405, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: { code: "E_BAD_REQUEST", message: "method not allowed" } }));
            return;
          }
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ canvas: true, url: req.url }));
        }
      : undefined,
  );
  mountMissionRoutes(server, { service, changes });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  openServers.push(server);
  const addr = server.address() as { port: number };
  return { baseUrl: `http://127.0.0.1:${addr.port}`, server };
}

test("GET /mission/ serves static HTML and ember.css theme asset without breaking canvas routes", async () => {
  const svc = new FakeMissionService();
  const { baseUrl } = await startTestServer(svc, true);

  const pageRes = await fetch(`${baseUrl}/mission/`);
  assert.equal(pageRes.status, 200);
  assert.match(pageRes.headers.get("content-type") ?? "", /text\/html/);
  const html = await pageRes.text();
  assert.match(html, /Trellis beta Mission/);

  const themeRes = await fetch(`${baseUrl}/mission/theme/ember.css`);
  assert.equal(themeRes.status, 200);
  assert.match(themeRes.headers.get("content-type") ?? "", /text\/css/);
  const css = await themeRes.text();
  assert.match(css, /--bg:#4a382f/);

  // Non-/mission/ paths pass through to the existing canvas server listener.
  const canvasRes = await fetch(`${baseUrl}/api/panes`);
  assert.equal(canvasRes.status, 200);
  const canvasBody = (await canvasRes.json()) as { canvas: boolean; url: string };
  assert.equal(canvasBody.canvas, true);
  assert.equal(canvasBody.url, "/api/panes");
});

test("GET /mission/api/missions passes Trellis-Login as display text only and lists missions", async () => {
  const svc = new FakeMissionService();
  svc.seed({
    mission_id: "m-01SEED",
    text: "Watch staging portal",
    objective: "Verify dashboard status",
    success_criteria: ["Alert on 500 errors"],
    scope: "read-only",
    area_asset: "portal",
    apps: [{ app_id: "portal", source: "web", origin: "https://app.example.test" }],
    time_window: { from: "09:00", to: "17:00", tz: "UTC" },
    constraints: ["no writes"],
    interests: ["HTTP 500"],
    state: "draft",
    plan_revision: 0,
    created_at: "2026-11-24T00:00:00Z",
  });
  const { baseUrl } = await startTestServer(svc);

  const res = await fetch(`${baseUrl}/mission/api/missions`, {
    headers: { "Trellis-Login": "alice@example.ts.net" },
  });
  assert.equal(res.status, 200);
  const body = (await res.json()) as { login: string | null; missions: MissionRecord[] };
  assert.equal(body.login, "alice@example.ts.net");
  assert.equal(body.missions.length, 1);
  assert.equal(body.missions[0]?.mission_id, "m-01SEED");

  const anonRes = await fetch(`${baseUrl}/mission/api/missions`);
  assert.equal(anonRes.status, 200);
  const anonBody = (await anonRes.json()) as { login: string | null; missions: MissionRecord[] };
  assert.equal(anonBody.login, null);
});

test("POST /mission/api/missions creates mission, GET/PUT /plan reviews and edits, POST /start launches", async () => {
  const svc = new FakeMissionService();
  const { baseUrl } = await startTestServer(svc, true);

  // Create mission with plain-words goal + fields
  const createRes = await fetch(`${baseUrl}/mission/api/missions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Trellis-Login": "cheng",
    },
    body: JSON.stringify({
      text: "Check the fleet tracker for anomalies between 20:00 and 06:00",
      fields: {
        objective: "Monitor tracker alerts",
        success_criteria: ["Capture alert screenshot", "Summarize anomaly"],
        scope: "read-only observation",
        area_asset: "sector-7",
        apps: [{ app_id: "tracker", name: "Tracker", source: "web", origin: "https://tracker.example.test" }],
        time_window: { from: "20:00", to: "06:00", tz: "Asia/Singapore" },
        constraints: ["Do not acknowledge alerts"],
        interests: ["intrusion"],
      },
    }),
  });
  assert.equal(createRes.status, 201);
  const created = (await createRes.json()) as { mission: MissionRecord };
  assert.equal(created.mission.state, "draft");
  assert.equal(created.mission.objective, "Monitor tracker alerts");
  assert.deepEqual(created.mission.success_criteria, ["Capture alert screenshot", "Summarize anomaly"]);
  assert.equal(svc.lastActor, "human:cheng");

  const id = created.mission.mission_id;

  // GET /plan before planning
  const getPlanRes = await fetch(`${baseUrl}/mission/api/${id}/plan`);
  assert.equal(getPlanRes.status, 200);
  const planView = (await getPlanRes.json()) as { mission: MissionRecord; plan: MissionPlan | null };
  assert.equal(planView.mission.mission_id, id);
  assert.equal(planView.plan, null);

  // PUT /plan edits steps at revision 0 -> 1
  const putPlanRes = await fetch(`${baseUrl}/mission/api/${id}/plan`, {
    method: "PUT",
    headers: { "Content-Type": "application/json", "Trellis-Login": "cheng" },
    body: JSON.stringify({
      revision: 0,
      steps: [
        {
          step_no: 1,
          instruction: "Open tracker and filter sector-7",
          assignee: "minion:m-alpha",
          app_id: "tracker",
          app_origin: "https://tracker.example.test",
          criterion_refs: [0],
        },
        {
          step_no: 2,
          instruction: "Report any intrusion alerts",
          assignee: "capability:web",
          app: { app_id: "tracker", source: "web", origin: "https://tracker.example.test" },
          criterion_refs: [1],
        },
      ],
    }),
  });
  assert.equal(putPlanRes.status, 200);
  const putBody = (await putPlanRes.json()) as { mission_id: string; revision: number; plan: MissionPlan };
  assert.equal(putBody.revision, 1);
  assert.equal(putBody.plan.steps.length, 2);

  // Stale revision returns 409 E_CONFLICT
  const staleRes = await fetch(`${baseUrl}/mission/api/${id}/plan`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      revision: 0,
      steps: [{ step_no: 1, instruction: "stale", assignee: "minion:m-alpha" }],
    }),
  });
  assert.equal(staleRes.status, 409);
  const staleErr = (await staleRes.json()) as { error: { code: string } };
  assert.equal(staleErr.error.code, "E_CONFLICT");

  // POST /start starts the mission
  const startRes = await fetch(`${baseUrl}/mission/api/${id}/start`, {
    method: "POST",
    headers: { "Trellis-Login": "cheng" },
  });
  assert.equal(startRes.status, 200);
  const startBody = (await startRes.json()) as StartMissionResult;
  assert.equal(startBody.mission_id, id);
  assert.equal(startBody.state, "running");
  assert.equal(startBody.task_ids.length, 2);
});

test("Validation errors return 400 E_BAD_REQUEST and missing mission returns 404 E_NOT_FOUND", async () => {
  const svc = new FakeMissionService();
  const { baseUrl } = await startTestServer(svc);

  const badCreate = await fetch(`${baseUrl}/mission/api/missions`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text: "   " }),
  });
  assert.equal(badCreate.status, 400);

  const missingPlan = await fetch(`${baseUrl}/mission/api/m-missing/plan`);
  assert.equal(missingPlan.status, 404);
  const missingBody = (await missingPlan.json()) as { error: { code: string } };
  assert.equal(missingBody.error.code, "E_NOT_FOUND");
});

test("GET /mission/api/changes serves the T149 shape; unknown /mission/api/* stays 404", async () => {
  const row = (id: string, state: "pending" | "approved", at: string) => ({
    proposal_id: id, minion: "m1", tier: "T1", what: "w", summary: { files: 1, added: 2, removed: 0 },
    gate: { result: "pass" as const, checks: [] }, rationale: "r", state, requested_at: at,
  });
  const { baseUrl } = await startTestServer(new FakeMissionService(), false, {
    list: () => [row("a", "pending", "2026-01-01"), row("b", "approved", "2026-01-02"), row("c", "pending", "2026-01-03")],
  });
  const r = await fetch(`${baseUrl}/mission/api/changes?state=pending`);
  assert.equal(r.status, 200);
  const body = (await r.json()) as { changes: { proposal_id: string }[] };
  assert.deepEqual(body.changes.map((c) => c.proposal_id), ["c", "a"]);
  assert.equal((await fetch(`${baseUrl}/mission/api/nope`)).status, 404);
});

// R70 / R71 (v0.10.15): the Operation page's Start button, real Delete, "Delete all archived", Archive for a judging mission.
async function withMissionStoreServer(): Promise<{ baseUrl: string; api: Missions; events: MissionEvent[]; cleanup: () => void }> {
  const dir = mkdtempSync(join(tmpdir(), "mission-routes-r70-"));
  const events: MissionEvent[] = [];
  let i = 0;
  let t = Date.parse("2026-11-30T10:00:00Z");
  const api = new Missions({
    store: new MissionStore(join(dir, "fleet.db")),
    append: async (input: LedgerAppendEventInput[]): Promise<LedgerAppendReceipt[]> =>
      input.map((e) => {
        const seq = events.length + 1;
        const ts = new Date((t += 1000)).toISOString();
        events.push({ seq, event_id: `ev-${seq}`, kind: e.kind, ts, payload: structuredClone(e.payload) });
        return { seq, event_id: `ev-${seq}`, hash: `h${seq}`, ts };
      }),
    newId: () => `m-${String(++i).padStart(4, "0")}`,
    now: () => new Date((t += 1000)),
  });
  const rec = (m: unknown) => m as MissionRecord;
  const svc: MissionWebService = {
    listMissions: (opts) => api.list(opts?.includeArchived ? { includeArchived: true } : {}).missions as unknown as MissionRecord[],
    createMission: (input, actor) => api.create({ text: input.text, name: input.name, by: actor }) as unknown as Promise<{ mission: MissionRecord }>,
    getPlan: (id) => {
      try {
        const { mission, tasks } = api.get({ mission_id: id });
        return { mission: rec(mission), plan: mission.plan_revision > 0 ? ({ mission_id: id, revision: mission.plan_revision, steps: tasks } as unknown as MissionPlan) : null };
      } catch {
        return null;
      }
    },
    editPlan: () => ({ revision: 1 }),
    // like the overlord: only a planned mission starts
    startMission: async (id, actor) => {
      const m = api.get({ mission_id: id }).mission;
      if (m.state !== "planned") throw new MissionWebError("E_CONFLICT", `mission ${id} is ${m.state}; only a planned mission can start`);
      await api.transition({ mission_id: id, to: "running", by: actor });
      return { mission_id: id, state: "running", task_ids: [] };
    },
    archiveMission: async (id, actor) => (await api.archive({ mission_id: id, by: actor })) as unknown as { mission: MissionRecord },
    unarchiveMission: async (id, actor) => (await api.unarchive({ mission_id: id, by: actor })) as unknown as { mission: MissionRecord },
    updateMission: async (id, input, actor) => {
      // the overlord re-plans a draft after an edit; here the plan lands at once
      const r = (await api.update({ mission_id: id, ...(input as object), by: actor } as never)) as unknown as { mission: MissionRecord };
      await api.record("mission_planned", { mission_id: id, revision: r.mission.plan_revision + 1, steps: [{ step_no: 1, instruction: "go", assignee: "minion:n1", app_origin: "http://app.example.test:4173" }], by: "overlord" });
      await api.transition({ mission_id: id, to: "planned", by: actor });
      return { mission: rec(api.get({ mission_id: id }).mission) };
    },
    deleteMission: async (id, actor) => api.delete({ mission_id: id, by: actor }),
    deleteArchivedMissions: async (actor) => api.deleteArchived({ by: actor }),
  };
  const server = http.createServer();
  mountMissionRoutes(server, { service: svc });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  openServers.push(server);
  return {
    baseUrl: `http://127.0.0.1:${(server.address() as { port: number }).port}`,
    api,
    events,
    cleanup: () => {
      api.store.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

const jsonPost = (url: string, body: unknown = {}, method = "POST") =>
  fetch(url, { method, headers: { "Content-Type": "application/json", "Trellis-Login": "cheng" }, body: method === "DELETE" ? undefined : JSON.stringify(body) });

test("start route: a planned mission starts running; a draft is planned first (edit path) and then starts", async () => {
  const ctx = await withMissionStoreServer();
  try {
    const planned = (await ctx.api.create({ text: "planned one" })).mission;
    await ctx.api.record("mission_planned", { mission_id: planned.mission_id, revision: 1, steps: [{ step_no: 1, instruction: "go", assignee: "minion:n1", app_origin: "http://app.example.test:4173" }], by: "overlord" });
    await ctx.api.transition({ mission_id: planned.mission_id, to: "planned" });
    const ok = await jsonPost(`${ctx.baseUrl}/mission/api/${planned.mission_id}/start`);
    assert.equal(ok.status, 200);
    assert.equal(((await ok.json()) as StartMissionResult).state, "running");
    assert.equal(ctx.api.get({ mission_id: planned.mission_id }).mission.state, "running");

    const draft = (await ctx.api.create({ text: "draft one" })).mission;
    const refused = await jsonPost(`${ctx.baseUrl}/mission/api/${draft.mission_id}/start`);
    assert.equal(refused.status, 409, "a draft cannot start before it is planned");
    const edit = await jsonPost(`${ctx.baseUrl}/mission/api/missions/${draft.mission_id}`, { text: "draft one" }, "PATCH");
    assert.equal(edit.status, 200);
    assert.equal(ctx.api.get({ mission_id: draft.mission_id }).mission.state, "planned");
    const started = await jsonPost(`${ctx.baseUrl}/mission/api/${draft.mission_id}/start`);
    assert.equal(started.status, 200);
    assert.equal(ctx.api.get({ mission_id: draft.mission_id }).mission.state, "running");
  } finally {
    ctx.cleanup();
  }
});

test("DELETE /missions/:id removes the mission from GET /missions and include_archived, and the ledger keeps mission_deleted", async () => {
  const ctx = await withMissionStoreServer();
  try {
    const a = (await ctx.api.create({ text: "to delete" })).mission;
    const b = (await ctx.api.create({ text: "to keep" })).mission;
    await ctx.api.archive({ mission_id: a.mission_id });
    const del = await fetch(`${ctx.baseUrl}/mission/api/missions/${a.mission_id}`, { method: "DELETE", headers: { "Trellis-Login": "cheng" } });
    assert.equal(del.status, 200);
    assert.equal(((await del.json()) as { mission_id: string }).mission_id, a.mission_id);
    for (const q of ["", "?include_archived=1"]) {
      const list = (await (await fetch(`${ctx.baseUrl}/mission/api/missions${q}`)).json()) as { missions: MissionRecord[] };
      assert.deepEqual(list.missions.map((m) => m.mission_id), [b.mission_id], `list${q}`);
    }
    assert.equal((await fetch(`${ctx.baseUrl}/mission/api/missions/${a.mission_id}`)).status, 404);
    const marker = ctx.events.find((e) => e.kind === "mission_deleted");
    assert.ok(marker);
    assert.equal((marker!.payload as Record<string, unknown>).by, "human:cheng");
    assert.ok(ctx.events.some((e) => e.kind === "mission_created" && (e.payload as Record<string, unknown>).mission_id === a.mission_id));
    // deleting it again is a plain 404; a running mission is refused with 409
    assert.equal((await fetch(`${ctx.baseUrl}/mission/api/missions/${a.mission_id}`, { method: "DELETE" })).status, 404);
    await ctx.api.record("mission_planned", { mission_id: b.mission_id, revision: 1, steps: [{ step_no: 1, instruction: "go", assignee: "minion:n1", app_origin: "http://app.example.test:4173" }], by: "overlord" });
    await ctx.api.transition({ mission_id: b.mission_id, to: "planned" });
    await ctx.api.transition({ mission_id: b.mission_id, to: "running" });
    assert.equal((await fetch(`${ctx.baseUrl}/mission/api/missions/${b.mission_id}`, { method: "DELETE" })).status, 409);
  } finally {
    ctx.cleanup();
  }
});

test("POST /missions/delete-archived deletes every archived mission and no other", async () => {
  const ctx = await withMissionStoreServer();
  try {
    const ids: string[] = [];
    for (const t of ["a", "b", "c"]) ids.push((await ctx.api.create({ text: `mission ${t}` })).mission.mission_id);
    await ctx.api.archive({ mission_id: ids[0]! });
    await ctx.api.archive({ mission_id: ids[1]! });
    const res = await jsonPost(`${ctx.baseUrl}/mission/api/missions/delete-archived`);
    assert.equal(res.status, 200);
    const body = (await res.json()) as { deleted: number; mission_ids: string[] };
    assert.equal(body.deleted, 2);
    assert.deepEqual(body.mission_ids.sort(), [ids[0]!, ids[1]!]);
    const list = (await (await fetch(`${ctx.baseUrl}/mission/api/missions?include_archived=1`)).json()) as { missions: MissionRecord[] };
    assert.deepEqual(list.missions.map((m) => m.mission_id), [ids[2]!]);
    assert.equal(ctx.events.filter((e) => e.kind === "mission_deleted").length, 2);
    assert.equal((await fetch(`${ctx.baseUrl}/mission/api/missions/delete-archived`, { method: "GET" })).status, 405);
  } finally {
    ctx.cleanup();
  }
});

test("POST /missions/:id/archive works for a mission stuck in judging", async () => {
  const ctx = await withMissionStoreServer();
  try {
    const a = (await ctx.api.create({ text: "stuck in judging" })).mission;
    for (const to of ["planned", "running", "judging"] as const) await ctx.api.transition({ mission_id: a.mission_id, to });
    const res = await jsonPost(`${ctx.baseUrl}/mission/api/missions/${a.mission_id}/archive`);
    assert.equal(res.status, 200);
    const body = (await res.json()) as { mission: MissionRecord };
    assert.equal(body.mission.archived, true);
    assert.equal(body.mission.state, "failed");
    const list = (await (await fetch(`${ctx.baseUrl}/mission/api/missions`)).json()) as { missions: MissionRecord[] };
    assert.deepEqual(list.missions, []);
  } finally {
    ctx.cleanup();
  }
});

test("delete routes answer 503 E_UNAVAILABLE when the service has no delete", async () => {
  const { baseUrl } = await startTestServer(new FakeMissionService());
  const one = await fetch(`${baseUrl}/mission/api/missions/m-1`, { method: "DELETE" });
  assert.equal(one.status, 503);
  const all = await fetch(`${baseUrl}/mission/api/missions/delete-archived`, { method: "POST", body: "{}", headers: { "Content-Type": "application/json" } });
  assert.equal(all.status, 503);
});
