// Spec 013 T189 entry test: the fleet and safety tail reached through startServices (the function main.ts calls) on an
// overlord and a minion, with a fake core each and an in-memory fleet port between them. specs/013-fleet-safety-tail/tasks.md.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { startCanvasServer } from "../../canvas/src/server/index.ts";
import type { CoreBridge } from "../../canvas/src/server/types.ts";
import { FakeMissionsCore, waitFor } from "./testutil.ts";
import { startServices } from "./wire_services.ts";
import { createAuxTurns } from "./wire_turns.ts";

const newCore = (role: string, id: string) =>
  new FakeMissionsCore(role, id, {
    nodes: [{ node_id: "n1", state: "active", os: "linux", arch: "amd64", capabilities: ["web"] }],
    health: [{ node_id: "n1", state: "online", info: { core_version: "1.0.0", aux_version: "1.0.0" } }],
  });

const bridge = {
  async fleetStatus() {
    return { nodes: [] } as never;
  },
  async publishWatch() {
    return true;
  },
  async subscribeLive() {
    return { close() {} };
  },
} as unknown as CoreBridge;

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

const until = (cond: () => boolean, what: string, ms = 8000) => waitFor(cond, ms, what);

const noAgents = () => createAuxTurns({ async call() { return { agents: [] } as never; }, onNotification() {} });

test("tail: rollout on the overlord -> update.offer on the minion -> drain, release.apply, done; rules, traces, backup answer", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tailwire-"));
  const cfg = path.join(dir, "cfg");
  const rel = path.join(dir, "releases", "2.0.0");
  fs.mkdirSync(cfg, { recursive: true });
  fs.mkdirSync(rel, { recursive: true });
  fs.writeFileSync(path.join(cfg, "aux.toml"), `[updates]\ndir = ${JSON.stringify(path.join(dir, "releases"))}\ndrain_s = 5\n`);
  fs.writeFileSync(path.join(rel, "VERSION"), "2.0.0\n");
  fs.writeFileSync(path.join(rel, "aux-linux-amd64.tar"), "tar");
  fs.writeFileSync(path.join(rel, "aux-linux-amd64.tar.sig.json"), "{}");

  const ov = newCore("overlord", "ov");
  const mn = newCore("minion", "n1");
  ov.peer = mn;
  mn.mirror = ov;

  const sock = path.join(dir, "canvas.sock");
  const canvas = await startCanvasServer({ core: bridge, socketPath: sock });
  const errors: unknown[] = [];
  const overlord = await startServices({ core: null, stateDir: path.join(dir, "ov-state"), configDir: cfg, canvas, fleetCore: ov, missionsCore: ov, tickMs: 40, pollMs: 100, onError: (e) => errors.push(e), connectTurns: noAgents });
  const minion = await startServices({ core: null, stateDir: path.join(dir, "mn-state"), fleetCore: mn, missionsCore: mn, onError: (e) => errors.push(e), connectTurns: noAgents });
  try {
    assert.equal(mn.cbs.filter((c) => c.kinds.includes("update.offer")).length, 1, "the minion wiring subscribes to update.offer exactly once");
    // wireTailMinion once: covered by mn.cbs above; wireTailOverlord once: covered by /rules, /traces, /backup and rollout below (and wire_tail_overlord.test.ts).

    for (const p of ["/mission/api/rules", "/mission/api/traces", "/mission/api/backup"]) {
      const r = await req(sock, "GET", p);
      assert.equal(r.status, 200, `${p}: ${r.status} ${r.text}`);
    }
    const rules = JSON.parse((await req(sock, "GET", "/mission/api/rules")).text);
    assert.equal(rules.current.version, "v1");
    assert.ok(Array.isArray(JSON.parse((await req(sock, "GET", "/mission/api/traces")).text).spans));

    const r = await req(sock, "POST", "/mission/api/updates/rollout", { version: "2.0.0", nodes: ["n1"] });
    assert.equal(r.status, 200, r.text);
    const body = JSON.parse(r.text);
    assert.equal(body.ok, true, r.text);
    assert.equal(body.offer_ids.length, 1);
    assert.ok(ov.ledger.some((e) => e.kind === "update_offered"), "offer on the overlord ledger");
    const phases = mn.ledger.filter((e) => e.kind === "update_result").map((e) => e.payload.phase);
    assert.deepEqual(phases, ["draining", "applying", "done"]);
    const apply = mn.calls.find((c) => c.method === "release.apply");
    assert.ok(apply, "minion called release.apply");
    assert.equal((apply!.params as { targets: Array<{ name: string }> }).targets[0]!.name, "aux");
    assert.deepEqual(errors, []);
  } finally {
    await minion.close();
    await overlord.close();
    await canvas.close?.();
  }
});
