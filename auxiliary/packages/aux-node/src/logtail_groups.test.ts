// Tests for log.tail grouped: true (v1.1.1 D8).

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { failureFingerprint } from "../../aux-sdk/src/fingerprint.ts";
import { LogRing, createLogger, fileSink } from "../../aux-sdk/src/log.ts";
import { createLogTailHandler } from "./logtail.ts";

const T0 = Date.parse("2026-11-23T09:12:00.000Z");

test("log.tail grouped: true returns grouped warnings from LogRing", async () => {
  const ring = new LogRing();
  let t = T0;
  const log = createLogger({ level: "debug", sinks: [ring.sink], now: () => new Date(t) });
  log.info("fleet.connected", { node_id: "m1" });
  for (let i = 0; i < 200; i++) {
    t = T0 + i * 1000;
    log.warn("fleet.lag", {
      component: "fleet",
      code: "E_LAG",
      message: `queue depth ${i} on req_${100000 + i}`,
    });
  }

  const h = createLogTailHandler(ring, { now: () => t });
  const reply = await h({ grouped: true, level: "warn" });
  assert.equal(reply.error, undefined);
  assert.deepEqual(reply.lines, []);
  assert.ok(Array.isArray(reply.groups));
  assert.equal(reply.groups.length, 1);
  assert.equal(reply.groups[0].count, 200);
  assert.equal(
    reply.groups[0].fp,
    failureFingerprint({ skill: "fleet", error_code: "E_LAG", error_text: "queue depth 0 on req_100000" }),
  );
});

test("log.tail grouped: true works on file source and respects level, since, and limit", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "trellis-logtail-groups-"));
  try {
    const file = path.join(dir, "aux.jsonl");
    let t = T0;
    const log = createLogger({ level: "debug", sinks: [fileSink(file)], now: () => new Date(t) });
    log.warn("a.old", { message: "old warn 1" });
    t += 60 * 60_000;
    log.warn("b.new", { message: "new warn 1" });
    t += 1000;
    log.error("c.err", { message: "err 1" });
    t += 1000;
    log.error("c.err", { message: "err 2" });

    const h = createLogTailHandler({ file }, { now: () => t });
    const recent = await h({ grouped: true, since: "10m", limit: 1 });
    assert.equal(recent.truncated, true);
    assert.equal(recent.groups?.length, 1);
    assert.equal(recent.groups?.[0].code, "c.err");
    assert.equal(recent.groups?.[0].count, 2);

    const bad = await h({ grouped: "yes" });
    assert.equal(bad.error?.code, "E_BAD_REQUEST");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
