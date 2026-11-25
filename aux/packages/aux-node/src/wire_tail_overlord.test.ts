// T182 entry test: startMissions (overlord) with a fake core drives the spec 013 tail routes through wireTailOverlord.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import type { FleetDelivery } from "./fleet.ts";
import { startMissions, type MissionsCorePort, type MissionsHandle } from "./missions.ts";

type Ev = { seq: number; event_id: string; kind: string; ts: string; payload: Record<string, unknown>; node_id?: string; import_seq?: number; imported?: number };

class Core implements MissionsCorePort {
  calls: Array<{ method: string; params: any }> = [];
  imported: Ev[] = [];
  h?: MissionsHandle;
  async hello() { return { role: "overlord" }; }
  async call<T>(method: string, params?: any): Promise<T> {
    this.calls.push({ method, params });
    switch (method) {
      case "core.hello": return { node_id: "ov.example.test", core_version: "1.0.0", aux_version: "1.0.0" } as T;
      case "fleet.status": return { nodes: [{ node_id: "m1.example.test", host: "m1.example.test", role: "minion", state: "active", os: "linux" }], health: [{ node_id: "m1.example.test", info: { core_version: "1.0.0", aux_version: "1.0.0", arch: "amd64" } }] } as T;
      case "policy.versions": return { current: { version: "2", hash: "sha256:v2" }, versions: [{ version: "2", hash: "sha256:v2", by: "system", at: "2026-11-25T10:00:00Z", parent: "" }] } as T;
      case "policy.check": return { ok: true, errors: [], golden: { passed: 1, total: 1, flipped: [] } } as T;
      case "ledger.query": return { events: [], has_more: false } as T;
      case "ledger.read": return { events: params?.filter?.imported ? this.imported.filter((e) => e.import_seq! >= (params.from_seq ?? 1)) : [] } as T;
      case "blob.put": return { sha256: `sha256:${this.calls.length}`, size: 3 } as T;
      case "fleet.send":
        if (params.kind === "update.offer") {
          const n = this.imported.length + 1;
          this.imported.push({ seq: n, import_seq: n, imported: 1, event_id: `r${n}`, node_id: params.to, ts: new Date().toISOString(), kind: "update_result", payload: { offer_id: params.payload.offer_id, phase: "done" } });
          setTimeout(() => void this.h?.poll(), 5);
        }
        return { msg_id: "m" } as T;
      default: return {} as T;
    }
  }
  subscribe(_k: string[], _cb: (d: FleetDelivery) => void) { return () => {}; }
  async ledgerAppend(events: Array<{ kind: string }>) { return events.map((_, i) => ({ event_id: `e${i}`, seq: i + 1, hash: "h" })); }
  async ledgerRead() { return []; }
  async ledgerReadImported(from: number, limit: number) { return this.imported.filter((e) => e.import_seq! >= from).slice(0, limit); }
  async reply() {}
}

test("tail routes answer through startMissions (overlord)", async () => {
  const cfg = fs.mkdtempSync(path.join(os.tmpdir(), "t182-cfg-"));
  const rel = path.join(cfg, "releases", "1.2.0");
  for (const p of ["linux-amd64/trellisd", "aux-linux-amd64.tar"]) {
    fs.mkdirSync(path.dirname(path.join(rel, p)), { recursive: true });
    fs.writeFileSync(path.join(rel, p), p);
    fs.writeFileSync(path.join(rel, p + ".sig.json"), "{}");
  }
  fs.writeFileSync(path.join(rel, "VERSION"), "1.2.0\n");
  fs.writeFileSync(path.join(cfg, "aux.toml"), `[updates]\ndir = "${path.join(cfg, "releases")}"\n`);
  const core = new Core();
  const h = (await startMissions({ core: null, missionsCore: core, pollMs: 60_000, configDir: cfg, stateDir: cfg } as never)) as MissionsHandle;
  core.h = h;
  assert.equal(core.calls.filter((c) => c.method === "core.hello").length >= 1, true);
  const server = http.createServer((req, res) => void h.http!(req, res).then((ok) => { if (!ok) { res.writeHead(404); res.end(); } }));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const json = { "content-type": "application/json", "Trellis-Login": "alice" };
  try {
    // rules: draft then check calls policy.check with the compiled Cedar
    const row = { id: "r1", effect: "forbid", who: { any_agent: true }, kind: "endpoint", endpoint: { host: "*.example.test" } };
    const put = await fetch(`${base}/mission/api/rules/draft`, { method: "PUT", headers: json, body: JSON.stringify({ rows: [row], raw: "" }) });
    assert.equal(put.status, 200);
    const chk = await fetch(`${base}/mission/api/rules/check`, { method: "POST", headers: json, body: "{}" });
    assert.equal(chk.status, 200);
    const pc = core.calls.find((c) => c.method === "policy.check");
    assert.ok(pc && /forbid/.test(pc.params.policies), "policy.check got compiled Cedar");

    // rules list: a node from a replicated policy_applied
    core.imported.push({ seq: 3, import_seq: 1, imported: 1, event_id: "pa1", node_id: "m1.example.test", ts: "2026-11-25T10:00:05Z", kind: "policy_applied", payload: { version: "2", hash: "sha256:v2", by: "core", parent: "1", result: "applied" } });
    const list = await fetch(`${base}/mission/api/rules`);
    assert.equal(list.status, 200);
    const listBody = (await list.json()) as any;
    const listText = JSON.stringify(listBody);
    assert.ok(/"version":"2"/.test(listText) && /applied/.test(listText) && listText.includes("sha256:v2"), listText);

    // traces: a usage event on the imported cursor
    core.imported.push({ seq: 4, import_seq: 2, imported: 1, event_id: "u1", node_id: "m1.example.test", ts: new Date().toISOString(), kind: "usage", payload: { provider: "anthropic", model: "m", lane: "default", input: 10, output: 5 } });
    await h.poll();
    const tr = await fetch(`${base}/mission/api/traces`);
    assert.equal(tr.status, 200);
    const trText = JSON.stringify(await tr.json());
    assert.ok(trText.includes("trellis.node.id") && trText.includes("m1.example.test"), trText);

    // update rollout to the named node
    const ro = await fetch(`${base}/mission/api/updates/rollout`, { method: "POST", headers: json, body: JSON.stringify({ version: "1.2.0", nodes: ["m1.example.test"] }) });
    assert.equal(ro.status, 200, await ro.clone().text());
    const methods = core.calls.map((c) => c.method);
    assert.ok(methods.includes("blob.put") && methods.includes("fleet.send_object"));
    assert.ok(core.calls.some((c) => c.method === "fleet.send" && c.params.kind === "update.offer" && c.params.to === "m1.example.test"));

    // backup route reaches handleBackup (not a 404)
    const bk = await fetch(`${base}/mission/api/backup`);
    assert.notEqual(bk.status, 404);
  } finally {
    server.close();
    await h.close();
  }
});
