// R113i (Kheira v1.0.7, F4 + F5): a fleet.subscribe stream comes back by itself after the core closes it (a core-only
// restart), so a minion keeps getting task.assign/cancel; and calls failing while aux shuts down log nothing.
import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { quietWhileStopping, socketFleetCore, type FleetDelivery } from "./fleet.ts";

function until(cond: () => boolean, ms = 3000): Promise<void> {
  return new Promise((resolve, reject) => {
    const t0 = Date.now();
    const tick = (): void => {
      if (cond()) return resolve();
      if (Date.now() - t0 > ms) return reject(new Error("timed out waiting"));
      setTimeout(tick, 10);
    };
    tick();
  });
}

/** A fake core: acks fleet.subscribe, keeps each subscriber socket so the test can push a delivery or close it. */
function fakeCore(sock: string) {
  const subs: net.Socket[] = [];
  let server = net.createServer();
  const wire = (s: net.Server): void => {
    s.on("connection", (c) => {
      let buf = "";
      c.on("error", () => {});
      c.on("data", (d) => {
        buf += d.toString("utf8");
        const nl = buf.indexOf("\n");
        if (nl < 0) return;
        const req = JSON.parse(buf.slice(0, nl));
        buf = buf.slice(nl + 1);
        if (req.method === "fleet.subscribe") {
          subs.push(c);
          c.write(`${JSON.stringify({ jsonrpc: "2.0", id: req.id, result: { subscribed: true } })}\n`);
        }
      });
    });
  };
  wire(server);
  return {
    subs,
    listen: () => new Promise<void>((r) => server.listen(sock, r)),
    /** Core restart: the process dies (every socket closes) and the endpoint is gone until listen() again. */
    stop: async () => {
      for (const c of subs.splice(0)) c.destroy();
      await new Promise<void>((r) => server.close(() => r()));
      fs.rmSync(sock, { force: true });
      server = net.createServer();
      wire(server);
    },
    push: (c: net.Socket, kind: string) =>
      c.write(`${JSON.stringify({ envelope: { kind, sender: "overlord", payload: { task_id: "t1" } } })}\n`),
  };
}

test("fleet.subscribe resubscribes after the core closes it and the next task.assign arrives", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-resub-"));
  const sock = path.join(dir, "core.sock");
  const core = fakeCore(sock);
  await core.listen();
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
    await until(() => core.subs.length === 1);
    core.push(core.subs[0]!, "task.assign");
    await until(() => got.length === 1);

    // Core-only restart: socket closes, the endpoint is gone for a while, then it is back.
    await core.stop();
    await new Promise((r) => setTimeout(r, 120)); // several failed reconnect tries meanwhile
    await core.listen();
    await until(() => core.subs.length === 1);
    core.push(core.subs[0]!, "task.assign");
    await until(() => got.length === 2);
    assert.equal(got[1]!.envelope.kind, "task.assign");

    // One down line and one up line for the whole outage, not one error per failed try.
    assert.deepEqual(links, ["down", "up"]);
    assert.ok(errors.length <= 1, `at most one error for the outage, got ${errors.length}`);
  } finally {
    unsub();
    await core.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("after unsubscribe the stream does not come back", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-resub-"));
  const sock = path.join(dir, "core.sock");
  const core = fakeCore(sock);
  await core.listen();
  const port = socketFleetCore({ endpoint: sock, hello: async () => ({ role: "minion" }) } as never, undefined, {
    initialBackoffMs: 10,
    maxBackoffMs: 20,
  });
  const unsub = port.subscribe(["task.assign"], () => {});
  try {
    await until(() => core.subs.length === 1);
    unsub();
    await until(() => core.subs[0]!.destroyed);
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(core.subs.length, 1, "no second subscription after unsubscribe");
  } finally {
    await core.stop();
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
