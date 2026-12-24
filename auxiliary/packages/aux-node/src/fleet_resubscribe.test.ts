// R113i (Kheira v1.0.7, F4 + F5): a fleet.subscribe stream comes back by itself after the core closes it (a core-only
// restart), so a minion keeps getting task.assign/cancel; and calls failing while aux shuts down log nothing.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { quietWhileStopping, socketFleetCore, type FleetDelivery } from "./fleet.ts";
import { startFakeCore, waitFor } from "./testutil.ts";

test("fleet.subscribe resubscribes after the core closes it and the next task.assign arrives", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-resub-"));
  const sock = path.join(dir, "core.sock");
  const core = await startFakeCore(dir, { endpoint: sock });
  const errors: unknown[] = [];
  const links: string[] = [];
  const port = socketFleetCore(
    { endpoint: sock, hello: async () => ({ role: "minion" }) } as never,
    (e) => errors.push(e),
    { initialBackoffMs: 20, maxBackoffMs: 50, onLink: (s) => links.push(s) },
  );
  const got: FleetDelivery[] = [];
  const unsub = port.subscribe(["task.assign", "task.cancel"], (d) => got.push(d));
  try {
    await waitFor(() => core.fleetSubs.length === 1, 3000, "fleet sub");
    core.pushFleet("task.assign", { task_id: "t1" }, "overlord", core.fleetSubs[0]!);
    await waitFor(() => got.length === 1, 3000, "first delivery");

    // Core-only restart: socket closes, the endpoint is gone for a while, then it is back.
    await core.stopServer();
    await new Promise((r) => setTimeout(r, 120)); // several failed reconnect tries meanwhile
    await core.listen();
    await waitFor(() => core.fleetSubs.length === 1, 3000, "resubscribe");
    core.pushFleet("task.assign", { task_id: "t1" }, "overlord", core.fleetSubs[0]!);
    await waitFor(() => got.length === 2, 3000, "second delivery");
    assert.equal(got[1]!.envelope.kind, "task.assign");

    // One down line and one up line for the whole outage, not one error per failed try.
    assert.deepEqual(links, ["down", "up"]);
    assert.ok(errors.length <= 1, `at most one error for the outage, got ${errors.length}`);
  } finally {
    unsub();
    await core.stopServer();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("after unsubscribe the stream does not come back", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-resub-"));
  const sock = path.join(dir, "core.sock");
  const core = await startFakeCore(dir, { endpoint: sock });
  const port = socketFleetCore({ endpoint: sock, hello: async () => ({ role: "minion" }) } as never, undefined, {
    initialBackoffMs: 10,
    maxBackoffMs: 20,
  });
  const unsub = port.subscribe(["task.assign"], () => {});
  try {
    await waitFor(() => core.fleetSubs.length === 1, 3000, "fleet sub");
    const subSock = core.fleetSubs[0]!;
    unsub();
    await waitFor(() => subSock.destroyed, 3000, "sub closed");
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(core.fleetSubs.length, 1, "no second subscription after unsubscribe");
  } finally {
    await core.stopServer();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("quietWhileStopping drops errors once shutdown began and passes them before", () => {
  const seen: unknown[] = [];
  let stopping = false;
  const log = quietWhileStopping(() => stopping, (e) => seen.push(e));
  log(new Error("read EPIPE"));
  stopping = true;
  log(new Error("read EPIPE"));
  log(new Error("write EPIPE"));
  assert.equal(seen.length, 1);
});
