// Overlord wiring: the canvas HTTP server (what the front door proxies /mission/ and /canvas/ to) answers every
// /mission/ route. Built the way main.ts does it: startCanvasServer + startMissions, then mountMissionHttp.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { startCanvasServer } from "../../canvas/src/server/index.ts";
import type { CoreBridge } from "../../canvas/src/server/types.ts";
import type { FleetDelivery } from "./fleet.ts";
import { mountMissionHttp, startMissions, type MissionsCorePort, type MissionsHandle } from "./missions.ts";

class FakeCore implements MissionsCorePort {
  ledger: Array<{ seq: number; event_id: string; kind: string; ts: string; payload: Record<string, unknown> }> = [];
  async hello() {
    return { role: "overlord" };
  }
  async call<T>(method: string): Promise<T> {
    if (method === "fleet.status") return { nodes: [] } as T;
    throw new Error(`unexpected ${method}`);
  }
  subscribe(_kinds: string[], _cb: (d: FleetDelivery) => void) {
    return () => {};
  }
  async ledgerAppend(events: Array<{ kind: string; payload?: unknown }>) {
    return events.map((e) => {
      const seq = this.ledger.length + 1;
      this.ledger.push({ seq, event_id: `ev-${seq}`, kind: e.kind, ts: new Date().toISOString(), payload: (e.payload ?? {}) as Record<string, unknown> });
      return { event_id: `ev-${seq}`, seq, hash: "h" };
    });
  }
  async ledgerRead(from: number, limit: number) {
    return this.ledger.filter((e) => e.seq >= from).slice(0, limit);
  }
  async reply() {}
}

const bridge: CoreBridge = {
  async fleetStatus() {
    return { nodes: [] } as never;
  },
  async publishWatch() {
    return true;
  },
  async subscribeLive() {
    return { close() {} };
  },
} as CoreBridge;

function req(sock: string, method: string, p: string, body?: unknown): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? undefined : JSON.stringify(body);
    const r = http.request(
      { socketPath: sock, method, path: p, headers: { "Trellis-Login": "owner", ...(data ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(data) } : {}) } },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, text: Buffer.concat(chunks).toString("utf8") }));
      },
    );
    r.on("error", reject);
    r.end(data);
  });
}

/** The canvas server with the mission routes mounted, on a unix socket in a temp dir. */
async function bootMissions() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mhttp-"));
  const sock = path.join(dir, "canvas.sock");
  const canvas = await startCanvasServer({ core: bridge, socketPath: sock });
  const missions = (await startMissions({ core: null, missionsCore: new FakeCore(), pollMs: 60_000 })) as MissionsHandle;
  mountMissionHttp(canvas, missions);
  const close = async () => {
    await missions.close();
    await canvas.close();
    fs.rmSync(dir, { recursive: true, force: true });
  };
  return { sock, close };
}

test("overlord canvas server serves /mission/ routes; canvas routes keep their rules", async () => {
  const { sock, close } = await bootMissions();
  try {
    const created = await req(sock, "POST", "/mission/api/missions", { text: "watch the river" });
    assert.equal(created.status, 201, created.text);
    const list = await req(sock, "GET", "/mission/api/missions");
    assert.equal(list.status, 200, list.text);
    assert.match(list.text, /watch the river/);
    const kb = await req(sock, "GET", "/mission/api/kanban?minion=n1"); assert.equal(kb.status, 200, kb.text);
    // T216: before setup is finished /mission/ forwards to the Welcome page, which is served
    assert.equal((await req(sock, "GET", "/mission/")).status, 302);
    const page = await req(sock, "GET", "/mission/static/welcome.html");
    assert.equal(page.status, 200);
    assert.match(page.text, /<html/i);
    assert.equal((await req(sock, "GET", "/canvas/")).status, 200);
    assert.equal((await req(sock, "POST", "/api/panes")).status, 405);
  } finally {
    await close();
  }
});

// T198 entry test: POST /mission/api/missions with the spec 015 fields, through startMissions and the canvas server.

test("POST /mission/api/missions stores sub_objectives, roles and systems -> apps", async () => {
  const { sock, close } = await bootMissions();
  try {
    const roles = [{ name: "Clerk", does: "enters invoices" }];
    const created = await req(sock, "POST", "/mission/api/missions", {
      text: "close the month",
      fields: { sub_objectives: ["collect", "file"], roles, systems: ["https://ledger.example.test", "Ledger Pro"] },
    });
    assert.equal(created.status, 201, created.text);
    const list = JSON.parse((await req(sock, "GET", "/mission/api/missions")).text) as { missions: Array<Record<string, unknown>> };
    const m = list.missions[0]!;
    assert.deepEqual(m.sub_objectives, ["collect", "file"]);
    assert.deepEqual(m.roles, roles);
    const apps = m.apps as unknown[];
    assert.equal(apps[0], "https://ledger.example.test");
    assert.equal((apps[1] as { source: string }).source, "desktop");
  } finally {
    await close();
  }
});
