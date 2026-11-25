// T176 rollout: node by node, overlord last, stops at a failure, artifact pick per os/arch, aux bundle for a bare node.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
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

function setup(failNode?: string) {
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
    releasesDir: release(), now: () => new Date(0), timeoutMs: 1000,
    call: async (m, p: any) => {
      if (m === "core.hello") return { node_id: "self", role: "overlord", core_version: "1.1.0", aux_version: "1.1.0" };
      if (m === "fleet.status") return { role: "overlord", nodes, health };
      if (m === "release.apply") { applied.push(p); return { ok: true, restart: false }; }
      if (m === "blob.put") return { sha256: "sha256:" + ++n, size: 3 };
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
  return { ro, sends, events, applied };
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
