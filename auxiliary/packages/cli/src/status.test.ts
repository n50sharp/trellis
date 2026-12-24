// T078 step 4: `trellis status` (specs/007-m2-join-and-trust/spec.md scenario 11; E26-S03). Real CLI `run`
// against the fake core admin endpoint on a temp socket / pipe; the aux endpoint does not exist.
import assert from "node:assert/strict";
import { Readable } from "node:stream";
import { test } from "node:test";

import { startFakeAdmin, type FakeAdmin } from "./fakeadmin.ts";
import { run } from "./main.ts";

class Sink {
  chunks: string[] = [];
  write(s: string): boolean {
    this.chunks.push(s);
    return true;
  }
  get text(): string {
    return this.chunks.join("");
  }
}

async function status(admin: FakeAdmin, args: string[] = []) {
  const stdout = new Sink();
  const stderr = new Sink();
  const code = await run(["status", ...args], {
    stdout,
    stderr,
    stdin: Readable.from([]) as Readable & { isTTY?: boolean },
    // aux is down: its socket path does not exist; status must never need it
    env: { TRELLIS_ADMIN_SOCKET: admin.endpoint, TRELLIS_AUX_SOCKET: `${admin.endpoint}.no-aux` },
    connect: async () => {
      throw new Error("status must not connect to the aux");
    },
    onSigint: () => () => {},
    exit: (c) => {
      throw new Error(`unexpected hard exit ${c}`);
    },
  });
  return { code, out: stdout.text, err: stderr.text };
}

async function withAdmin(fn: (a: FakeAdmin) => Promise<void>): Promise<void> {
  const a = await startFakeAdmin();
  try {
    await fn(a);
  } finally {
    await a.close();
  }
}

test("healthy node: no DEGRADED line, policy bundle and stop shown; calls the three core methods", () =>
  withAdmin(async (admin) => {
    const r = await status(admin);
    assert.equal(r.code, 0, r.err);
    assert.ok(!r.out.includes("DEGRADED"));
    assert.ok(!r.out.includes("policy: none"));
    assert.match(r.out, /^node: n-test  role minion  state joined$/m);
    assert.match(r.out, /^lease expires: 2026-11-22T12:01:30Z$/m);
    assert.match(r.out, /^policy: bundle 7 \(fleet\)$/m);
    assert.match(r.out, /^stop: clear$/m);
    assert.deepEqual(
      admin.calls.map((c) => c.method).filter((m) => m.endsWith(".status")),
      ["fleet.status", "policy.status", "stop.status"],
    );
  }));

test("degraded: one DEGRADED line per entry first, then policy: none; orphan and stop shown", () =>
  withAdmin(async (admin) => {
    admin.setStatus("fleet.status", {
      node_id: "n-test",
      role: "minion",
      state: "joined",
      orphan: true,
      lease_expires: "2026-11-22T11:58:00Z",
      degraded: [
        { what: "lease", since: "2026-11-22T12:00:00Z", detail: "no valid lease for 180s" },
        { what: "policy", since: "2026-11-22T11:00:00Z", detail: "" },
      ],
    });
    admin.setStatus("policy.status", { bundle_version: "none", bundle_hash: "", source: "none", overrides: 0 });
    admin.setStatus("stop.status", { local: true, fleet: false, since: "2026-11-22T12:02:00Z", by: "root" });
    const r = await status(admin);
    assert.equal(r.code, 0, r.err);
    const lines = r.out.split("\n");
    assert.deepEqual(lines.slice(0, 3), [
      "DEGRADED: lease since 2026-11-22T12:00:00Z (no valid lease for 180s)",
      "DEGRADED: policy since 2026-11-22T11:00:00Z",
      "policy: none",
    ]);
    assert.match(r.out, /state joined  ORPHAN$/m);
    assert.match(r.out, /^stop: ACTIVE \(local\) since 2026-11-22T12:02:00Z by root$/m);
  }));

test("--json prints the raw results; one failing method is an error line, not a crash; all failing exits 1", () =>
  withAdmin(async (admin) => {
    admin.setStatus("stop.status", { error: { code: "E_NOT_FOUND", message: 'method "stop.status" not found' } });
    let r = await status(admin, ["--json"]);
    assert.equal(r.code, 0, r.err);
    const raw = JSON.parse(r.out) as { fleet: { node_id: string; degraded: unknown[] }; policy: { source: string }; stop: { error: { code: string } } };
    assert.equal(raw.fleet.node_id, "n-test");
    assert.deepEqual(raw.fleet.degraded, []);
    assert.equal(raw.policy.source, "fleet");
    assert.equal(raw.stop.error.code, "E_NOT_FOUND");

    r = await status(admin);
    assert.equal(r.code, 0);
    assert.match(r.out, /^stop: error E_NOT_FOUND: /m);

    for (const m of ["fleet.status", "policy.status"] as const) admin.setStatus(m, { error: { code: "E_UNAVAILABLE", message: "down" } });
    r = await status(admin);
    assert.equal(r.code, 1);
    assert.match(r.out, /^fleet: error E_UNAVAILABLE: down$/m);
  }));

test("status takes no arguments or flags other than --json", () =>
  withAdmin(async (admin) => {
    assert.equal((await status(admin, ["extra"])).code, 2);
    assert.equal((await status(admin, ["--agent", "a"])).code, 2);
    assert.equal(admin.calls.length, 0, "usage errors never connect");
  }));
