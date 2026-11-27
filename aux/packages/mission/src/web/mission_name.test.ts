// Mission name on create: the HTTP route validates `name`, the store keeps it, old DBs migrate (card t_c0355e38).
import assert from "node:assert/strict";
import http from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, test } from "node:test";
import type { LedgerAppendEventInput, LedgerAppendReceipt } from "@trellis/aux-sdk";
import { Missions } from "../store/api.ts";
import { MissionStore } from "../store/store.ts";
import type { MissionEvent } from "../store/projection.ts";
import { mountMissionRoutes, type CreateMissionInput, type MissionRecord, type MissionWebService } from "./index.ts";

const servers: http.Server[] = [];
afterEach(async () => {
  while (servers.length) await new Promise<void>((r) => servers.pop()!.close(() => r()));
});

async function serve(): Promise<{ url: string; seen: CreateMissionInput[] }> {
  const seen: CreateMissionInput[] = [];
  const svc = {
    listMissions: () => [] as MissionRecord[],
    createMission(input: CreateMissionInput) {
      seen.push(input);
      return { mission: { mission_id: "m-1", text: input.text, ...(input.name ? { name: input.name } : {}) } as MissionRecord };
    },
  } as unknown as MissionWebService;
  const server = http.createServer();
  mountMissionRoutes(server, { service: svc });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  servers.push(server);
  return { url: `http://127.0.0.1:${(server.address() as { port: number }).port}/mission/api/missions`, seen };
}

function post(url: string, body: unknown): Promise<Response> {
  return fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
}

test("route: name is trimmed and passed through; blank is omitted", async () => {
  const { url, seen } = await serve();
  assert.equal((await post(url, { text: "t", name: "  Q3 close  " })).status, 201);
  assert.equal(seen[0]!.name, "Q3 close");
  await post(url, { text: "t", name: "   " });
  assert.equal("name" in seen[1]!, false);
  await post(url, { text: "t" });
  assert.equal("name" in seen[2]!, false);
});

test("route: 81-char or non-string name is 400 E_BAD_REQUEST; 80 is fine", async () => {
  const { url } = await serve();
  const long = await post(url, { text: "t", name: "x".repeat(81) });
  assert.equal(long.status, 400);
  assert.equal(((await long.json()) as { error: { code: string } }).error.code, "E_BAD_REQUEST");
  assert.equal((await post(url, { text: "t", name: 42 })).status, 400);
  assert.equal((await post(url, { text: "t", name: "x".repeat(80) })).status, 201);
});

async function withApi(fn: (api: Missions, events: MissionEvent[], dir: string) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "mission-name-"));
  const events: MissionEvent[] = [];
  let i = 0;
  const api = new Missions({
    store: new MissionStore(join(dir, "fleet.db")),
    append: async (input: LedgerAppendEventInput[]): Promise<LedgerAppendReceipt[]> =>
      input.map((e) => {
        const seq = events.length + 1;
        events.push({ seq, event_id: `ev-${seq}`, kind: e.kind, ts: new Date(0).toISOString(), payload: structuredClone(e.payload) } as MissionEvent);
        return { seq, event_id: `ev-${seq}`, hash: `h${seq}`, ts: new Date(0).toISOString() };
      }),
    newId: () => `m-${String(++i).padStart(26, "0")}`,
  });
  try {
    await fn(api, events, dir);
  } finally {
    api.store.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

test("store: create with name keeps it, id unchanged; without name it is absent; duplicates allowed", async () => {
  await withApi(async (api, events) => {
    const a = (await api.create({ text: "x", name: "  Payroll  " })).mission;
    const b = (await api.create({ text: "y" })).mission;
    const c = (await api.create({ text: "z", name: "Payroll" })).mission;
    assert.equal(a.name, "Payroll");
    assert.match(a.mission_id, /^m-0+1$/);
    assert.equal("name" in b, false);
    assert.equal(c.name, "Payroll");
    assert.equal(events[0]!.payload.name, "Payroll");
    assert.equal("name" in events[1]!.payload, false);
    assert.equal(api.list().missions[0]!.name, "Payroll");
    await assert.rejects(api.create({ text: "x", name: "n".repeat(81) }), /at most 80/);
    await assert.rejects(api.create({ text: "x", name: 5 as unknown as string }), /string/);
  });
});

test("store: an old DB without the name column migrates and keeps its rows", () => {
  const dir = mkdtempSync(join(tmpdir(), "mission-name-old-"));
  try {
    const path = join(dir, "fleet.db");
    const first = new MissionStore(path);
    first.insertMission({ mission_id: "m-old", text: "old goal", at: "2026-01-01T00:00:00.000Z" });
    first.close();
    const raw = new DatabaseSync(path);
    raw.exec("ALTER TABLE missions DROP COLUMN name");
    raw.close();
    const reopened = new MissionStore(path);
    const m = reopened.get("m-old")!;
    assert.equal(m.text, "old goal");
    assert.equal("name" in m, false);
    reopened.insertMission({ mission_id: "m-new", text: "t", name: "Named", at: "2026-01-02T00:00:00.000Z" });
    assert.equal(reopened.get("m-new")!.name, "Named");
    reopened.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
