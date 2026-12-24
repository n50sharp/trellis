// Mission store against a fake core ledger: mission.create, the state machine, rebuild equals live state.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { CoreError, type LedgerAppendEventInput, type LedgerAppendReceipt } from "@trellis/aux-sdk";
import { MissionStore } from "./store.ts";
import { MissionProjection, canTransition, type MissionEvent } from "./projection.ts";
import { Missions, missionHandlers } from "./api.ts";

/** Fake core: an in-memory append-only ledger with ledger.append receipts. */
class FakeCore {
  events: MissionEvent[] = [];
  async append(input: LedgerAppendEventInput[]): Promise<LedgerAppendReceipt[]> {
    return input.map((e) => {
      const seq = this.events.length + 1;
      const rec = { seq, event_id: `ev-${seq}`, kind: e.kind, ts: new Date(0).toISOString(), payload: structuredClone(e.payload) };
      this.events.push(rec);
      return { seq, event_id: rec.event_id, hash: `h${seq}`, ts: rec.ts };
    });
  }
}

async function withApi(fn: (api: Missions, core: FakeCore, dir: string) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "mission-store-"));
  const core = new FakeCore();
  let i = 0;
  let t = Date.parse("2026-11-24T10:00:00Z");
  const api = new Missions({
    store: new MissionStore(join(dir, "fleet.db")),
    append: (e) => core.append(e),
    newId: () => `m-${String(++i).padStart(26, "0")}`,
    now: () => new Date((t += 1000)),
  });
  try {
    await fn(api, core, dir);
  } finally {
    api.store.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

const ORIGIN = "http://app.example.test:4173";

test("mission.create stores text and fields as given, appends mission_created, state draft", async () => {
  await withApi(async (api, core) => {
    const handlers = missionHandlers(api);
    const res = (await handlers["mission.create"]({
      text: "track flight SQ-482 and report anything unusual",
      fields: {
        objective: "track SQ-482",
        success_criteria: ["position reported every 10 min", "anomalies flagged"],
        area_asset: "flight SQ-482",
        apps: [ORIGIN, { app_id: "cctv", source: "desktop", command: "cctv --cam 7" }],
        time_window: { from: "20:00", to: "06:00", tz: "Asia/Singapore" },
        constraints: ["read only"],
        interests: ["diversion"],
      },
      by: "human:owner",
    })) as { mission: { mission_id: string; state: string } };
    const m = api.get({ mission_id: res.mission.mission_id }).mission;
    assert.equal(m.state, "draft");
    assert.equal(m.text, "track flight SQ-482 and report anything unusual");
    assert.equal(m.objective, "track SQ-482");
    assert.deepEqual(m.success_criteria, ["position reported every 10 min", "anomalies flagged"]);
    assert.deepEqual(m.apps, [ORIGIN, { app_id: "cctv", source: "desktop", command: "cctv --cam 7" }]);
    assert.deepEqual(m.time_window, { from: "20:00", to: "06:00", tz: "Asia/Singapore" });
    assert.deepEqual(m.interests, ["diversion"]);
    assert.equal(m.created_by, "human:owner");
    assert.equal(core.events.length, 1);
    assert.equal(core.events[0]!.kind, "mission_created");
    assert.match(m.mission_id, /^m-/);

    // Empty apps = the node's configured pane apps; nothing is invented here.
    const bare = await api.create({ text: "watch camera 7" });
    assert.deepEqual(bare.mission.apps, []);
    assert.deepEqual(api.list().missions.map((x) => x.mission_id).sort(), [m.mission_id, bare.mission.mission_id].sort());

    await assert.rejects(api.create({ text: "" }), (e: unknown) => e instanceof CoreError && e.code === "E_BAD_REQUEST");
    await assert.rejects(
      api.create({ text: "x", fields: { apps: ["ftp://nope"] } }),
      (e: unknown) => e instanceof CoreError && e.code === "E_BAD_REQUEST",
    );
    assert.equal(core.events.length, 2, "rejected creates append nothing");
  });
});

test("state machine: legal path is applied, illegal transitions are refused and append nothing", async () => {
  await withApi(async (api, core) => {
    const { mission } = await api.create({ text: "goal" });
    const id = mission.mission_id;

    // draft -> running skips planned.
    await assert.rejects(api.transition({ mission_id: id, to: "running" }), (e: unknown) => e instanceof CoreError && e.code === "E_CONFLICT");
    // draft -> done skips everything.
    await assert.rejects(api.transition({ mission_id: id, to: "done" }), (e: unknown) => e instanceof CoreError && e.code === "E_CONFLICT");
    await assert.rejects(api.transition({ mission_id: "m-missing", to: "planned" }), (e: unknown) => e instanceof CoreError && e.code === "E_NOT_FOUND");
    assert.equal(core.events.length, 1);

    for (const to of ["planned", "running", "blocked", "running", "judging", "done"] as const) {
      const r = await api.transition({ mission_id: id, to, reason: `to ${to}`, by: "overlord" });
      assert.equal(r.mission.state, to);
    }
    const changes = core.events.filter((e) => e.kind === "mission_state_change").map((e) => e.payload as { from: string; to: string });
    assert.deepEqual(
      changes.map((c) => `${c.from}>${c.to}`),
      ["draft>planned", "planned>running", "running>blocked", "blocked>running", "running>judging", "judging>done"],
    );
    // done is terminal.
    await assert.rejects(api.transition({ mission_id: id, to: "running" }), (e: unknown) => e instanceof CoreError && e.code === "E_CONFLICT");

    assert.equal(canTransition("judging", "failed"), true);
    assert.equal(canTransition("blocked", "judging"), false);
    assert.equal(canTransition("failed", "running"), false);
  });
});

test("rebuild(events) gives the same missions and mission_tasks tables as the live store", async () => {
  await withApi(async (api, core, dir) => {
    const a = await api.create({ text: "first", fields: { apps: [ORIGIN] } });
    const b = await api.create({ text: "second", fields: { objective: "obj" } });
    await api.transition({ mission_id: a.mission.mission_id, to: "planned" });
    // A plan (as the planner will record it) fills mission_tasks; the app is an origin carried by the step.
    await api.record("mission_planned", {
      mission_id: a.mission.mission_id,
      revision: 1,
      planned_by: "agent:overlord",
      steps: [
        { step_no: 1, instruction: "open the app and find the flight", assignee: "minion:m1", app: ORIGIN, task_id: "t-1" },
        { step_no: 2, instruction: "watch the feed", assignee: "capability:desktop", app: { app_id: "cctv", source: "desktop", command: "cctv" } },
      ],
    });
    await api.transition({ mission_id: a.mission.mission_id, to: "running" });
    await api.transition({ mission_id: b.mission.mission_id, to: "planned" });
    await api.transition({ mission_id: b.mission.mission_id, to: "running" });
    await api.transition({ mission_id: b.mission.mission_id, to: "failed", reason: "minion crashed" });

    const tasks = api.get({ mission_id: a.mission.mission_id }).tasks;
    assert.equal(tasks.length, 2);
    assert.equal(tasks[0]!.app_origin, ORIGIN);
    assert.equal(tasks[0]!.task_id, "t-1");
    assert.equal(tasks[1]!.app_id, "cctv");
    assert.equal(api.get({ mission_id: a.mission.mission_id }).mission.plan_revision, 1);

    const live = api.store.dump();

    // Rebuild into the same db, and into a fresh db: both equal the live tables.
    api.projection.rebuild(core.events);
    assert.deepEqual(api.store.dump(), live);

    const fresh = new MissionStore(join(dir, "fresh.db"));
    try {
      new MissionProjection(fresh).rebuild([...core.events].reverse());
      assert.deepEqual(fresh.dump(), live);
    } finally {
      fresh.close();
    }

    // Replaying the same event twice changes nothing.
    assert.equal(api.projection.apply(core.events[0]!).applied, false);
    assert.deepEqual(api.store.dump(), live);
  });
});

test("projection: mission and minion mode scope, override removal, rebuild equality", async () => {
  await withApi(async (api, core) => {
    const { mission } = await api.create({ text: "x" });
    const id = mission.mission_id;
    const sop = [{ name: "s", version: "1", allow: [{ kinds: ["click"] }] }];
    await api.record("mission_mode_set", { mission_id: id, scope: "mission", from: null, to: "supervisor", sops: sop, by: "overlord" });
    await api.record("mission_mode_set", { mission_id: id, scope: "minion", minion: "n1", from: null, to: "advisor", by: "human:o" });
    assert.equal(api.store.get(id)!.mode, "supervisor");
    assert.deepEqual(api.store.get(id)!.sops, sop);
    assert.deepEqual(api.store.minionModes(id).map((r) => [r.minion, r.mode]), [["n1", "advisor"]]);
    const before = api.store.dump();
    api.projection.rebuild(core.events);
    assert.deepEqual(api.store.dump(), before);
    await api.record("mission_mode_set", { mission_id: id, scope: "minion", minion: "n1", from: "advisor", to: null, by: "human:o" });
    assert.deepEqual(api.store.minionModes(id), []);
    assert.equal(api.store.get(id)!.mode, "supervisor");
  });
});

test("state moves made in the store (running -> blocked -> running) each get one mission_state_change, once", async () => {
  await withApi(async (api, core) => {
    const { mission } = await api.create({ text: "watch the gate" });
    const id = mission.mission_id;
    await api.transition({ mission_id: id, to: "planned" });
    await api.transition({ mission_id: id, to: "running" });
    const before = core.events.filter((e) => e.kind === "mission_state_change").length;
    // What FindingsConsumer.drive does: it moves the store and returns the moves.
    api.store.setState(id, "blocked", "2026-11-24T10:05:00Z");
    api.store.setState(id, "running", "2026-11-24T10:06:00Z");
    const moves = [
      { from: "running", to: "blocked" },
      { from: "blocked", to: "running" },
    ];
    assert.equal(await api.ledgerStateChanges(id, moves, "ev-cause", "task event"), 2);
    assert.equal(await api.ledgerStateChanges(id, moves, "ev-cause", "task event"), 0); // replay: nothing twice
    const added = core.events.filter((e) => e.kind === "mission_state_change").slice(before);
    assert.deepEqual(
      added.map((e) => [e.payload.from, e.payload.to, e.payload.reason]),
      [
        ["running", "blocked", "task event"],
        ["blocked", "running", "task event"],
      ],
    );
    assert.ok(added.every((e) => typeof e.payload.at === "string"));
  });
});

test("archive and unarchive record events, hide from default list, and survive rebuild", async () => {
  await withApi(async (api, core, dir) => {
    const { mission: a } = await api.create({ text: "old draft" });
    const { mission: b } = await api.create({ text: "active mission" });
    const arch = await api.archive({ mission_id: a.mission_id, by: "human:cheng", reason: "cleanup" });
    assert.equal(arch.mission.archived, true);
    assert.equal(arch.mission.archived_by, "human:cheng");
    assert.ok(typeof arch.mission.archived_at === "string" && arch.mission.archived_at.length > 0);
    assert.deepEqual(api.list().missions.map((m) => m.mission_id), [b.mission_id]);
    assert.deepEqual(api.list({ includeArchived: true }).missions.map((m) => m.mission_id), [a.mission_id, b.mission_id]);

    // Idempotent second archive appends nothing new.
    const countBefore = core.events.length;
    await api.archive({ mission_id: a.mission_id, by: "human:cheng" });
    assert.equal(core.events.length, countBefore);

    // Unarchive restores to default list.
    const rest = await api.unarchive({ mission_id: a.mission_id, by: "human:cheng" });
    assert.equal("archived" in rest.mission, false);
    assert.deepEqual(api.list().missions.map((m) => m.mission_id), [a.mission_id, b.mission_id]);

    // Archive again and verify rebuild(events) matches live store.
    await api.archive({ mission_id: a.mission_id, by: "human:cheng" });
    const liveDump = api.store.dump();
    const rebuilt = new MissionStore(join(dir, "rebuilt.db"));
    try {
      new MissionProjection(rebuilt).rebuild(core.events);
      assert.deepEqual(rebuilt.dump(), liveDump);
    } finally {
      rebuilt.close();
    }
  });
});

// A mission.db made by 0.9.21 has no name/archived/... columns; opening it must migrate before indexing.
test("opens a 0.9.21-shaped mission.db: columns migrated before the archived index", async () => {
  const { DatabaseSync } = await import("node:sqlite");
  const dir = mkdtempSync(join(tmpdir(), "mission-old-"));
  const path = join(dir, "mission.db");
  try {
    const old = new DatabaseSync(path);
    old.exec(`CREATE TABLE missions (
      mission_id TEXT PRIMARY KEY, text TEXT NOT NULL, objective TEXT,
      success_criteria TEXT NOT NULL DEFAULT '[]', scope TEXT, area_asset TEXT,
      apps TEXT NOT NULL DEFAULT '[]', time_window TEXT, constraints TEXT NOT NULL DEFAULT '[]',
      interests TEXT NOT NULL DEFAULT '[]', state TEXT NOT NULL, plan_revision INTEGER NOT NULL DEFAULT 0,
      planned_by TEXT, created_by TEXT, report_ref TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
      INSERT INTO missions (mission_id, text, state, created_at, updated_at) VALUES ('m1','old','active','t','t');`);
    old.close();
    for (let i = 0; i < 2; i++) { // second open proves idempotence
      const store = new MissionStore(path);
      const cols = (store.db.prepare("PRAGMA table_info(missions)").all() as { name: string }[]).map((c) => c.name);
      assert.ok(cols.includes("archived") && cols.includes("name"));
      const idx = store.db.prepare("PRAGMA index_list(missions)").all() as { name: string }[];
      assert.ok(idx.some((x) => x.name === "missions_archived"));
      assert.equal((store.db.prepare("SELECT archived FROM missions WHERE mission_id='m1'").get() as { archived: number }).archived, 0);
      store.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// A real Delete. The mission leaves every list for good; the ledger keeps a mission_deleted marker.
test("delete removes the mission from list and includeArchived, keeps a mission_deleted marker, and survives rebuild", async () => {
  await withApi(async (api, core, dir) => {
    const { mission: a } = await api.create({ text: "old draft", name: "old one" });
    const { mission: b } = await api.create({ text: "keep me" });
    await api.archive({ mission_id: a.mission_id, by: "human:cheng" });
    const gone = await api.delete({ mission_id: a.mission_id, by: "human:cheng" });
    assert.equal(gone.mission_id, a.mission_id);
    assert.deepEqual(api.list().missions.map((m) => m.mission_id), [b.mission_id]);
    assert.deepEqual(api.list({ includeArchived: true }).missions.map((m) => m.mission_id), [b.mission_id]);
    assert.equal(api.store.get(a.mission_id), null);
    assert.deepEqual(api.store.tasks(a.mission_id), []);
    const marker = core.events.find((e) => e.kind === "mission_deleted");
    assert.ok(marker, "the audit ledger keeps a mission_deleted marker");
    assert.equal((marker!.payload as Record<string, unknown>).mission_id, a.mission_id);
    assert.equal((marker!.payload as Record<string, unknown>).by, "human:cheng");
    // the creation event is still in the ledger (append-only)
    assert.ok(core.events.some((e) => e.kind === "mission_created" && (e.payload as Record<string, unknown>).mission_id === a.mission_id));
    // a second delete says not found and appends nothing
    const before = core.events.length;
    await assert.rejects(api.delete({ mission_id: a.mission_id }), (e: unknown) => e instanceof CoreError && e.code === "E_NOT_FOUND");
    assert.equal(core.events.length, before);
    // replaying the whole ledger gives the same store
    const live = api.store.dump();
    const rebuilt = new MissionStore(join(dir, "rebuilt-del.db"));
    try {
      new MissionProjection(rebuilt).rebuild(core.events);
      assert.deepEqual(rebuilt.dump(), live);
    } finally {
      rebuilt.close();
    }
  });
});

test("R112a/R112c: a planned step with goal, done_when, kind, every_s, for_min and way_hint reads back with them", async () => {
  await withApi(async (api, core, dir) => {
    const { mission: m } = await api.create({ text: "track any aircraft leaving Changi" });
    await api.record("mission_planned", {
      mission_id: m.mission_id,
      revision: 1,
      steps: [
        {
          step_no: 1,
          instruction: "Go to Changi Airport",
          assignee: "minion:ryzen",
          app_origin: "https://map.example.test",
          goal: "Centre the map on Changi Airport",
          done_when: "The map's place readout shows Changi",
          kind: "once",
          way_hint: { skill: "Go to [place]", inputs: { place: "Changi Airport" } },
        },
        {
          step_no: 2,
          instruction: "Follow the selected aircraft for 10 minutes",
          assignee: "minion:ryzen",
          app_origin: "https://map.example.test",
          goal: "Watch the aircraft leaving Changi",
          done_when: "Its details panel shows a fresh position at each check",
          kind: "watch",
          every_s: 30,
          for_min: 10,
          way_hint: "direct",
        },
      ],
      by: "overlord",
    });
    const got = api.get({ mission_id: m.mission_id });
    assert.equal(got.tasks.length, 2);
    assert.equal(got.tasks[0]!.goal, "Centre the map on Changi Airport");
    assert.equal(got.tasks[0]!.done_when, "The map's place readout shows Changi");
    assert.equal(got.tasks[0]!.kind, "once");
    assert.equal(got.tasks[0]!.every_s, undefined);
    assert.equal(got.tasks[0]!.for_min, undefined);
    assert.deepEqual(got.tasks[0]!.way_hint, { skill: "Go to [place]", inputs: { place: "Changi Airport" } });
    assert.equal(got.tasks[1]!.goal, "Watch the aircraft leaving Changi");
    assert.equal(got.tasks[1]!.done_when, "Its details panel shows a fresh position at each check");
    assert.equal(got.tasks[1]!.kind, "watch");
    assert.equal(got.tasks[1]!.every_s, 30);
    assert.equal(got.tasks[1]!.for_min, 10);
    assert.equal(got.tasks[1]!.way_hint, "direct");
    const rebuilt = new MissionStore(join(dir, "rebuilt-r112.db"));
    try {
      new MissionProjection(rebuilt).rebuild(core.events);
      assert.deepEqual(rebuilt.dump(), api.store.dump());
    } finally {
      rebuilt.close();
    }
  });
});

test("R112c: migrating an older mission_tasks table without spec_json keeps existing rows", () => {
  const dir = mkdtempSync(join(tmpdir(), "mission-mig-"));
  const dbPath = join(dir, "old.db");
  const raw = new DatabaseSync(dbPath);
  raw.exec(`
    CREATE TABLE missions (
      mission_id TEXT PRIMARY KEY,
      text TEXT NOT NULL,
      objective TEXT,
      success_criteria TEXT NOT NULL DEFAULT '[]',
      scope TEXT,
      area_asset TEXT,
      apps TEXT NOT NULL DEFAULT '[]',
      time_window TEXT,
      constraints TEXT NOT NULL DEFAULT '[]',
      interests TEXT NOT NULL DEFAULT '[]',
      sub_objectives TEXT NOT NULL DEFAULT '[]',
      roles TEXT NOT NULL DEFAULT '[]',
      state TEXT NOT NULL,
      plan_revision INTEGER NOT NULL DEFAULT 0,
      planned_by TEXT,
      created_by TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE mission_tasks (
      mission_id TEXT NOT NULL,
      step_no INTEGER NOT NULL,
      task_id TEXT,
      assignee TEXT NOT NULL,
      app_id TEXT,
      app_origin TEXT,
      app_json TEXT,
      instruction TEXT NOT NULL,
      PRIMARY KEY (mission_id, step_no)
    );
    INSERT INTO missions(mission_id, text, state, created_at, updated_at) VALUES ('m-old', 'old mission', 'planned', '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z');
    INSERT INTO mission_tasks(mission_id, step_no, task_id, assignee, app_id, app_origin, app_json, instruction) VALUES ('m-old', 1, 't-1', 'minion:ryzen', NULL, 'https://a.test', NULL, 'old step');
  `);
  raw.close();
  const store = new MissionStore(dbPath);
  try {
    const tasks = store.tasks("m-old");
    assert.equal(tasks.length, 1);
    assert.equal(tasks[0]!.instruction, "old step");
    assert.equal(tasks[0]!.task_id, "t-1");
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("delete also removes the mission's plan steps and modes, and a running mission is refused", async () => {
  await withApi(async (api) => {
    const { mission: a } = await api.create({ text: "planned then deleted" });
    await api.record("mission_planned", {
      mission_id: a.mission_id,
      revision: 1,
      steps: [{ step_no: 1, instruction: "open the page", assignee: "minion:n1", app_origin: ORIGIN }],
      by: "overlord",
    });
    await api.record("mission_mode_set", { mission_id: a.mission_id, scope: "minion", minion: "n1", to: "advisor", by: "human:o" });
    assert.equal(api.store.tasks(a.mission_id).length, 1);
    await api.delete({ mission_id: a.mission_id });
    assert.deepEqual(api.store.tasks(a.mission_id), []);
    assert.deepEqual(api.store.minionModes(a.mission_id), []);

    const { mission: r } = await api.create({ text: "running one" });
    await api.record("mission_planned", {
      mission_id: r.mission_id,
      revision: 1,
      steps: [{ step_no: 1, instruction: "go", assignee: "minion:n1", app_origin: ORIGIN }],
      by: "overlord",
    });
    await api.transition({ mission_id: r.mission_id, to: "planned" });
    await api.transition({ mission_id: r.mission_id, to: "running" });
    await assert.rejects(api.delete({ mission_id: r.mission_id }), (e: unknown) => e instanceof CoreError && e.code === "E_CONFLICT");
    assert.ok(api.store.get(r.mission_id));
  });
});

test("deleteArchived removes every archived mission (not running ones) and leaves the rest", async () => {
  await withApi(async (api, core) => {
    const ids: string[] = [];
    for (const t of ["a", "b", "c", "d"]) ids.push((await api.create({ text: `mission ${t}` })).mission.mission_id);
    await api.archive({ mission_id: ids[0]!, by: "human:cheng" });
    await api.archive({ mission_id: ids[1]!, by: "human:cheng" });
    const res = await api.deleteArchived({ by: "human:cheng" });
    assert.equal(res.deleted, 2);
    assert.deepEqual(res.mission_ids.sort(), [ids[0]!, ids[1]!].sort());
    assert.deepEqual(api.list({ includeArchived: true }).missions.map((m) => m.mission_id), [ids[2]!, ids[3]!]);
    assert.equal(core.events.filter((e) => e.kind === "mission_deleted").length, 2);
    const again = await api.deleteArchived({});
    assert.equal(again.deleted, 0);
  });
});

// A mission stuck in judging could not be archived.
test("archive works for a mission stuck in judging: it moves to failed, then is archived", async () => {
  await withApi(async (api, core, dir) => {
    const { mission: a } = await api.create({ text: "stuck in judging" });
    for (const to of ["planned", "running", "judging"] as const) await api.transition({ mission_id: a.mission_id, to });
    assert.equal(api.store.get(a.mission_id)!.state, "judging");
    const res = await api.archive({ mission_id: a.mission_id, by: "human:cheng" });
    assert.equal(res.mission.archived, true);
    assert.equal(res.mission.state, "failed");
    const kinds = core.events.map((e) => e.kind);
    assert.ok(kinds.lastIndexOf("mission_state_change") < kinds.lastIndexOf("mission_archived"));
    assert.deepEqual(api.list().missions, []);
    const live = api.store.dump();
    const rebuilt = new MissionStore(join(dir, "rebuilt-judging.db"));
    try {
      new MissionProjection(rebuilt).rebuild(core.events);
      assert.deepEqual(rebuilt.dump(), live);
    } finally {
      rebuilt.close();
    }
  });
});

test("K4: state_reason persists across rebuild; a stopped mission can move failed -> running, while a really failed mission cannot", async () => {
  await withApi(async (api, core, dir) => {
    const stopped = await api.create({ text: "stopped run" });
    const failed = await api.create({ text: "crashed run" });
    for (const m of [stopped.mission, failed.mission]) {
      await api.transition({ mission_id: m.mission_id, to: "planned" });
      await api.transition({ mission_id: m.mission_id, to: "running" });
    }
    await api.transition({ mission_id: stopped.mission.mission_id, to: "failed", reason: "stopped by cheng: stopped while running", by: "human:cheng" });
    await api.transition({ mission_id: failed.mission.mission_id, to: "failed", reason: "minion crashed", by: "overlord" });

    assert.equal(api.store.get(stopped.mission.mission_id)!.state_reason, "stopped by cheng: stopped while running");
    assert.equal(api.store.get(failed.mission.mission_id)!.state_reason, "minion crashed");

    // A really failed mission still cannot move failed -> running
    await assert.rejects(
      api.transition({ mission_id: failed.mission.mission_id, to: "running", by: "human:cheng" }),
      (e: unknown) => e instanceof CoreError && e.code === "E_CONFLICT",
    );
    assert.equal(canTransition("failed", "running"), false);

    // Rebuild keeps state_reason identical
    const live = api.store.dump();
    const rebuilt = new MissionStore(join(dir, "rebuilt-stopped.db"));
    try {
      new MissionProjection(rebuilt).rebuild(core.events);
      assert.deepEqual(rebuilt.dump(), live);
    } finally {
      rebuilt.close();
    }

    // A stopped mission CAN continue (failed -> running), clearing state_reason
    const resumed = await api.transition({ mission_id: stopped.mission.mission_id, to: "running", reason: "cheng continued from step 2", by: "human:cheng" });
    assert.equal(resumed.mission.state, "running");
    assert.equal(resumed.mission.state_reason, undefined);
  });
});

test("recordLocked (k62e): a move whose apply fails after the append (the store moved during the append) ends where asked and the ledger replays to the same state", async () => {
  const dir = mkdtempSync(join(tmpdir(), "mission-store-race-"));
  const core = new FakeCore();
  let t = Date.parse("2026-11-24T10:00:00Z");
  let raceHook: (() => void) | undefined;
  const api = new Missions({
    store: new MissionStore(join(dir, "fleet.db")),
    append: async (e) => {
      raceHook?.();
      return core.append(e);
    },
    newId: () => "m-00000000000000000000000001",
    now: () => new Date((t += 1000)),
  });
  try {
    const { mission } = await api.create({ text: "goal" });
    const id = mission.mission_id;
    await api.transition({ mission_id: id, to: "planned" });
    await api.transition({ mission_id: id, to: "running" });

    // Simulate a concurrent store.setState during append that makes projection.apply fail.
    let raced = false;
    raceHook = () => {
      if (raced) return;
      raced = true;
      api.store.setState(id, "blocked", "2026-11-24T10:00:30Z"); // the findings consumer moves the store outside the api queue
    };

    const res = await api.transition({ mission_id: id, to: "failed", reason: "stopped by cheng", by: "human:cheng" });
    assert.equal(raced, true);
    assert.equal(res.mission.state, "failed");
    assert.equal(api.get({ mission_id: id }).mission.state, "failed");
    // the ledger and the store agree: replaying every appended event gives the same state
    api.projection.rebuild(core.events);
    assert.equal(api.get({ mission_id: id }).mission.state, "failed");
  } finally {
    api.store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

