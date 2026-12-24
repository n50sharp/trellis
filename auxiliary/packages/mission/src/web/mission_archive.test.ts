// Tests for mission archive, unarchive, and cleanup HTTP routes (GET /missions filtering, ?include_archived=1,
// POST /missions/:id/archive, POST /missions/:id/unarchive, POST /missions/cleanup).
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
import { mountMissionRoutes, type MissionRecord, type MissionWebService } from "./index.ts";

const servers: http.Server[] = [];
afterEach(async () => {
  while (servers.length) await new Promise<void>((r) => servers.pop()!.close(() => r()));
});

async function withStoreServer(): Promise<{
  baseUrl: string;
  api: Missions;
  events: MissionEvent[];
  cleanup: () => void;
}> {
  const dir = mkdtempSync(join(tmpdir(), "mission-archive-http-"));
  const events: MissionEvent[] = [];
  let i = 0;
  let t = Date.parse("2026-11-27T10:00:00Z");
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

  const svc: MissionWebService = {
    listMissions: (opts) => api.list(opts?.includeArchived ? { includeArchived: true } : {}).missions as unknown as MissionRecord[],
    createMission: (input, actor) => api.create({ text: input.text, name: input.name, by: actor }) as unknown as Promise<{ mission: MissionRecord }>,
    getPlan: () => null,
    editPlan: () => ({ revision: 1 }),
    startMission: () => ({ mission_id: "", state: "running", task_ids: [] }),
    archiveMission: async (missionId, actor) => (await api.archive({ mission_id: missionId, by: actor })) as unknown as { mission: MissionRecord },
    unarchiveMission: async (missionId, actor) => (await api.unarchive({ mission_id: missionId, by: actor })) as unknown as { mission: MissionRecord },
    cleanupMissions: async (input, actor) => {
      const keep = new Set(input.keep ?? []);
      const ids: string[] = [];
      for (const m of api.list().missions) {
        if (m.state === "running" || keep.has(m.mission_id)) continue;
        await api.archive({ mission_id: m.mission_id, by: actor, reason: "cleanup" });
        ids.push(m.mission_id);
      }
      return { archived: ids.length, count: ids.length, mission_ids: ids };
    },
  };

  const server = http.createServer();
  mountMissionRoutes(server, { service: svc });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  servers.push(server);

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

test("POST /archive and /unarchive hide/restore mission in GET /missions and record events", async () => {
  const ctx = await withStoreServer();
  try {
    const a = (await ctx.api.create({ text: "Draft mission" })).mission;
    const b = (await ctx.api.create({ text: "Active mission" })).mission;

    const archRes = await fetch(`${ctx.baseUrl}/mission/api/missions/${a.mission_id}/archive`, {
      method: "POST",
      headers: { "Trellis-Login": "cheng" },
    });
    assert.equal(archRes.status, 200);
    const archBody = (await archRes.json()) as { mission: MissionRecord };
    assert.equal(archBody.mission.archived, true);
    assert.equal(archBody.mission.archived_by, "human:cheng");

    const listDefault = (await (await fetch(`${ctx.baseUrl}/mission/api/missions`)).json()) as { missions: MissionRecord[] };
    assert.deepEqual(listDefault.missions.map((m) => m.mission_id), [b.mission_id]);

    const listAll = (await (await fetch(`${ctx.baseUrl}/mission/api/missions?include_archived=1`)).json()) as { missions: MissionRecord[] };
    assert.deepEqual(listAll.missions.map((m) => m.mission_id), [a.mission_id, b.mission_id]);
    assert.equal(listAll.missions[0]!.archived, true);

    const unarchRes = await fetch(`${ctx.baseUrl}/mission/api/missions/${a.mission_id}/unarchive`, {
      method: "POST",
      headers: { "Trellis-Login": "cheng" },
    });
    assert.equal(unarchRes.status, 200);
    const listAfter = (await (await fetch(`${ctx.baseUrl}/mission/api/missions`)).json()) as { missions: MissionRecord[] };
    assert.deepEqual(listAfter.missions.map((m) => m.mission_id), [a.mission_id, b.mission_id]);

    assert.ok(ctx.events.some((e) => e.kind === "mission_archived"));
    assert.ok(ctx.events.some((e) => e.kind === "mission_unarchived"));
  } finally {
    ctx.cleanup();
  }
});

test("POST /cleanup archives non-running missions except keep list and returns count", async () => {
  const ctx = await withStoreServer();
  try {
    const mDraft = (await ctx.api.create({ text: "draft" })).mission;
    const mSelected = (await ctx.api.create({ text: "selected" })).mission;
    const mRunning = (await ctx.api.create({ text: "running" })).mission;
    await ctx.api.transition({ mission_id: mRunning.mission_id, to: "planned" });
    await ctx.api.transition({ mission_id: mRunning.mission_id, to: "running" });
    const mBlocked = (await ctx.api.create({ text: "blocked" })).mission;
    await ctx.api.transition({ mission_id: mBlocked.mission_id, to: "planned" });
    await ctx.api.transition({ mission_id: mBlocked.mission_id, to: "running" });
    await ctx.api.transition({ mission_id: mBlocked.mission_id, to: "blocked" });

    const res = await fetch(`${ctx.baseUrl}/mission/api/missions/cleanup`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Trellis-Login": "cheng" },
      body: JSON.stringify({ keep: [mSelected.mission_id] }),
    });
    assert.equal(res.status, 200);
    const body = (await res.json()) as { archived: number; count: number; mission_ids: string[] };
    assert.equal(body.archived, 2);
    assert.equal(body.count, 2);
    assert.deepEqual(body.mission_ids.sort(), [mDraft.mission_id, mBlocked.mission_id].sort());

    const remaining = (await (await fetch(`${ctx.baseUrl}/mission/api/missions`)).json()) as { missions: MissionRecord[] };
    assert.deepEqual(remaining.missions.map((m) => m.mission_id), [mSelected.mission_id, mRunning.mission_id]);

    // Bad keep input -> 400
    const badRes = await fetch(`${ctx.baseUrl}/mission/api/missions/cleanup`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ keep: "not-an-array" }),
    });
    assert.equal(badRes.status, 400);

    // Unknown mission archive -> 404
    const notFound = await fetch(`${ctx.baseUrl}/mission/api/missions/m-missing/archive`, { method: "POST" });
    assert.equal(notFound.status, 404);
  } finally {
    ctx.cleanup();
  }
});
