// Tests for /mission/ HTTP routes (spec 009 design decisions 5, 7; scenarios 1, 8; tasks.md).
import assert from "node:assert/strict";
import http from "node:http";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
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
  mountMissionRoutes(server, { service });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  openServers.push(server);
  const addr = server.address() as { port: number };
  return { baseUrl: `http://127.0.0.1:${addr.port}`, server };
}

test("GET /mission/ redirects to operate.html and ember.css theme asset serves without breaking canvas routes", async () => {
  const svc = new FakeMissionService();
  const { baseUrl } = await startTestServer(svc, true);

  const redirRes = await fetch(`${baseUrl}/mission/`, { redirect: "manual" });
  assert.equal(redirRes.status, 302);
  assert.equal(redirRes.headers.get("location"), "/mission/static/operate.html");

  const pageRes = await fetch(`${baseUrl}/mission/`);
  assert.equal(pageRes.status, 200);
  assert.match(pageRes.headers.get("content-type") ?? "", /text\/html/);
  const html = await pageRes.text();
  assert.match(html, /Kheira beta · Operation/);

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

test("POST /mission/api/missions creates mission, retired /plan returns 404, POST /start launches", async () => {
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

  // Retired GET/PUT /plan route returns 404
  assert.equal((await fetch(`${baseUrl}/mission/api/${id}/plan`)).status, 404);
  assert.equal(
    (
      await fetch(`${baseUrl}/mission/api/${id}/plan`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", "Trellis-Login": "cheng" },
        body: JSON.stringify({ revision: 0, steps: [{ step_no: 1, instruction: "x", assignee: "capability:web" }] }),
      })
    ).status,
    404,
  );

  // Seed planned steps via service and launch with POST /start
  await svc.editPlan({
    mission_id: id,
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
  });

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

test("R113b: the old /mission/api/changes route is gone; unknown /mission/api/* stays 404", async () => {
  const { baseUrl } = await startTestServer(new FakeMissionService());
  assert.equal((await fetch(`${baseUrl}/mission/api/changes?state=pending`)).status, 404);
  assert.equal((await fetch(`${baseUrl}/mission/api/nope`)).status, 404);
});

// The Operation page's Start button, real Delete, "Delete all archived", Archive for a judging mission.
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

// /mission/ is pinned for every step, and operate.html for welcome/mission/team/operate, in ui_pages.test.ts; the join 302 status was not.
test("GET /mission/static/operate.html answers 302 to the join page while the flow step is join", async () => {
  const svc = Object.assign(new FakeMissionService(), {
    welcome: { welcome: {} as never, flow: { get: async () => ({ step: "join" }) as never }, owner: () => "owner@example.test" },
  });
  const { baseUrl } = await startTestServer(svc as unknown as MissionWebService);
  const res = await fetch(`${baseUrl}/mission/static/operate.html`, { redirect: "manual" });
  assert.equal(res.status, 302);
  assert.equal(res.headers.get("location"), "/mission/static/join.html");
});

// POST /mission/api/missions: plan_style and mode reach the service's createMission.
async function postCreate(body: unknown, login: string | null = "cheng") {
  const inputs: CreateMissionInput[] = [];
  const svc = new (class extends FakeMissionService {
    override createMission(input: CreateMissionInput, actor?: string) {
      inputs.push(input);
      return super.createMission(input, actor);
    }
  })();
  const { baseUrl } = await startTestServer(svc);
  const res = await fetch(`${baseUrl}/mission/api/missions`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(login ? { "Trellis-Login": login } : {}) },
    body: JSON.stringify(body),
  });
  const json = (await res.json()) as { error?: { code?: string; message?: string } };
  return { status: res.status, error: json.error, inputs, input: inputs[0] as (CreateMissionInput & { mode?: string; fields?: Record<string, unknown> }) | undefined };
}

for (const [name, body, want] of [
  ["fields.plan_style cards", { text: "t", fields: { plan_style: "cards" } }, "cards"],
  ["top-level plan_style cards", { text: "t", plan_style: "cards" }, "cards"],
  ["top-level plan_style next to a fields object", { text: "t", fields: { objective: "x" }, plan_style: "cards" }, "cards"],
  ["fields.plan_style steps", { text: "t", fields: { plan_style: "steps" } }, "steps"],
] as const) {
  test(`create: ${name} reaches createMission`, async () => {
    const r = await postCreate(body);
    assert.equal(r.status, 201);
    assert.equal(r.input?.fields?.plan_style, want);
  });
}

for (const [name, body, message] of [
  ["fields.plan_style banana", { text: "t", fields: { plan_style: "banana" } }, "plan_style must be steps or cards"],
  ["top-level plan_style 3", { text: "t", plan_style: 3 }, "plan_style must be steps or cards"],
  ["mode root", { text: "t", mode: "root" }, "mode must be advisor, operator or supervisor"],
] as const) {
  test(`create: ${name} is refused with 400 and createMission is not called`, async () => {
    const r = await postCreate(body);
    assert.equal(r.status, 400);
    assert.equal(r.error?.code, "E_BAD_REQUEST");
    assert.equal(r.error?.message, message);
    assert.equal(r.inputs.length, 0);
  });
}

test("create: mode operator with an owner login reaches createMission", async () => {
  const r = await postCreate({ text: "t", mode: "operator" });
  assert.equal(r.status, 201);
  assert.equal(r.input?.mode, "operator");
});

test("create: mode without an owner login is refused with 401 and createMission is not called", async () => {
  const r = await postCreate({ text: "t", mode: "supervisor" }, null);
  assert.equal(r.status, 401);
  assert.equal(r.error?.code, "E_UNAUTHENTICATED");
  assert.equal(r.error?.message, "no owner login");
  assert.equal(r.inputs.length, 0);
});

test("create: no mode in the body means no mode key in the input", async () => {
  const r = await postCreate({ text: "t" });
  assert.equal(r.status, 201);
  assert.ok(r.input && !("mode" in r.input));
});

test("gate f16: every key of the store's FIELD_KEYS reaches createMission", async () => {
  const src = readFileSync(new URL("../store/api.ts", import.meta.url), "utf8");
  const literal = /const FIELD_KEYS = (\[[^\]]*\]) as const/.exec(src);
  assert.ok(literal, "FIELD_KEYS literal not found in store/api.ts");
  const keys = JSON.parse(literal[1]!) as string[];
  const table: Record<string, unknown> = {
    objective: "watch the pier",
    success_criteria: ["quiet"],
    scope: "pier",
    area_asset: "harbour",
    apps: ["https://a.example.test"],
    time_window: { from: "09:00", to: "17:00", tz: "UTC" },
    constraints: ["read only"],
    interests: ["ships"],
    sub_objectives: ["one"],
    roles: [{ name: "owner", does: "decides" }],
    machines: ["node-1"],
    plan_style: "cards",
  };
  assert.deepEqual(Object.keys(table).sort(), [...keys].sort());
  const dropped: string[] = [];
  for (const [key, value] of Object.entries(table)) {
    const r = await postCreate({ text: "t", fields: { [key]: value } });
    assert.equal(r.status, 201, key);
    try {
      assert.deepEqual(r.input?.fields?.[key], value);
    } catch {
      dropped.push(key);
    }
  }
  assert.deepEqual(dropped, [], `dropped before createMission: ${dropped.join(", ")}`);
});
