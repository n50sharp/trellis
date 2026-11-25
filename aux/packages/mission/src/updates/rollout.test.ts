// T176 rollout: node by node, overlord last, stops at a failure, artifact pick per os/arch, aux bundle for a bare node.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { createRollout } from "./rollout.ts";

function release() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rel-"));
  const r = path.join(dir, "1.2.0");
  for (const p of ["linux-amd64/trellisd", "windows-amd64/trellisd.exe"]) {
    fs.mkdirSync(path.dirname(path.join(r, p)), { recursive: true });
    fs.writeFileSync(path.join(r, p), p);
    fs.writeFileSync(path.join(r, p + ".sig.json"), "{}");
  }
  for (const p of ["aux-linux-amd64.tar", "aux-windows-amd64.tar"]) {
    fs.writeFileSync(path.join(r, p), p);
    fs.writeFileSync(path.join(r, p + ".sig.json"), "{}");
  }
  fs.writeFileSync(path.join(r, "VERSION"), "1.2.0\n");
  return dir;
}

function setup(failNode?: string, partBytes?: number) {
  const objects: any[] = [];
  const uploads: any[] = [];
  const sends: any[] = [];
  const applied: any[] = [];
  const events: any[] = [];
  let n = 0;
  const nodes = [
    { node_id: "a.example.test", os: "linux", state: "active" },
    { node_id: "w.example.test", os: "windows", state: "active" },
  ];
  const health = [
    { node_id: "a.example.test", info: { core_version: "1.1.0", aux_version: "" } },
    { node_id: "w.example.test", info: { core_version: "1.1.0", aux_version: "1.1.0" } },
  ];
  const ro: ReturnType<typeof createRollout> = createRollout({
    releasesDir: release(), now: () => new Date(0), timeoutMs: 1000, ...(partBytes ? { partBytes } : {}),
    call: async (m, p: any) => {
      if (m === "core.hello") return { node_id: "self", role: "overlord", core_version: "1.1.0", aux_version: "1.1.0" };
      if (m === "fleet.status") return { role: "overlord", nodes, health };
      if (m === "release.apply") { applied.push(p); return { ok: true, restart: false }; }
      if (m === "blob.put") { uploads.push(p); return { sha256: "sha256:" + ++n, size: 3 }; }
      if (m === "fleet.send_object") objects.push(p);
      if (m === "fleet.send") {
        sends.push(p);
        const to = p.to as string;
        if (to === failNode) setImmediate(() => ro.feed({ offer_id: p.payload.offer_id, phase: "failed", error: "boom" }));
        else setImmediate(() => ro.feed({ offer_id: p.payload.offer_id, phase: "done" }));
      }
      return {};
    },
    append: async (k, p) => (events.push({ k, ...(p as object) }), {}),
  });
  return { ro, sends, events, applied, objects, uploads };
}

test("lists releases with their targets", () => {
  const { ro } = setup();
  assert.deepEqual(ro.releases()[0]!.targets.map((t) => `${t.kind}:${t.os}-${t.arch}`).sort(),
    ["aux:linux-amd64", "aux:windows-amd64", "core:linux-amd64", "core:windows-amd64"]);
});

test("node by node, overlord last, artifacts picked per os/arch, bare node gets aux", async () => {
  const { ro, sends, events, applied } = setup();
  const r = await ro.rollout({ version: "1.2.0", by: "owner" });
  assert.equal(r.ok, true);
  // the overlord (last) applies locally: no bus offer to itself, release.apply instead, the core part restarts it
  assert.deepEqual(sends.map((s) => s.to), ["a.example.test", "w.example.test"]);
  assert.equal(applied.length, 1);
  assert.equal(sends[1].payload.targets[0].os, "windows");
  assert.deepEqual(events.map((e) => e.k), ["update_offered", "update_offered", "update_offered"]);
  assert.equal(r.offer_ids.length, 3);
});

test("stops at the first failure", async () => {
  const { ro, sends } = setup("w.example.test");
  const r = await ro.rollout({ version: "1.2.0" });
  assert.equal(r.ok, false);
  assert.deepEqual(sends.map((s) => s.to), ["a.example.test", "w.example.test"]);
  assert.match(r.error!, /boom/);
});

test("an artifact over the object cap goes to a minion in parts, a smaller one in one piece", async () => {
  // linux-amd64/trellisd is 20 bytes, aux-linux-amd64.tar is 19: cut at 19
  const { ro, sends, objects } = setup(undefined, 19);
  const r = await ro.rollout({ version: "1.2.0", nodes: ["a.example.test"] });
  assert.equal(r.ok, true);
  const core = sends[0].payload.targets.find((t: any) => t.kind === "core");
  assert.equal(core.ref, "sha256:" + crypto.createHash("sha256").update("linux-amd64/trellisd").digest("hex"));
  assert.equal(core.parts.length, 2); // 20 bytes in parts of 19 and 1
  assert.deepEqual(objects.filter((o) => core.parts.includes(o.ref)).map((o) => o.ref), core.parts);
  assert.ok(!objects.some((o) => o.ref === core.ref), "the whole is never sent as one object");
  const aux = sends[0].payload.targets.find((t: any) => t.kind === "aux");
  assert.equal(aux.parts, undefined);
  assert.ok(objects.some((o) => o.ref === aux.ref));
});
