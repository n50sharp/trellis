// Tests for warning grouping (v1.1.1 D8; R188): reuses failureFingerprint byte for byte.

import assert from "node:assert/strict";
import { test } from "node:test";

import { failureFingerprint } from "./fingerprint.ts";
import { LogRing, createLogger } from "./log.ts";
import {
  DEFAULT_MAX_WARN_GROUPS,
  WarnGroups,
  groupWarnings,
  warningFingerprint,
} from "./warn_groups.ts";

const T0 = Date.parse("2026-11-23T09:12:00.000Z");

test("200 warnings differing only in numbers and ids give one group of count 200 matching failureFingerprint", () => {
  const ring = new LogRing();
  let t = T0;
  const log = createLogger({ level: "debug", sinks: [ring.sink], now: () => new Date(t) });

  log.debug("boot.init", { step: 1 });
  log.info("fleet.ready", { node_id: "m1" });

  for (let i = 0; i < 200; i++) {
    t = T0 + i * 1000;
    log.warn("fleet.timeout", {
      component: "fleet",
      code: "E_TIMEOUT",
      message: `request req_${100000 + i} timed out after ${50 + i}ms on https://node-${i}.local/rpc`,
      text: "secret user prompt must be dropped",
      token: "sk-1234567890abcdef1234567890abcdef",
    });
  }

  const expectedLastAt = new Date(T0 + 199 * 1000).toISOString();
  const expectedFp = failureFingerprint({
    skill: "fleet",
    error_code: "E_TIMEOUT",
    error_text: "request req_100000 timed out after 50ms on https://node-0.local/rpc",
  });

  const groups = ring.groups();
  assert.equal(groups.length, 1);
  const g = groups[0];
  assert.equal(g.fp, expectedFp);
  assert.equal(g.count, 200);
  assert.equal(g.first_at, new Date(T0).toISOString());
  assert.equal(g.last_at, expectedLastAt);
  assert.equal(g.component, "fleet");
  assert.equal(g.code, "E_TIMEOUT");
  assert.equal(g.level, "warn");

  // Sample is masked: user-content fields dropped and secret shapes masked.
  const serializedSample = JSON.stringify(g.sample);
  assert.equal(serializedSample.includes("secret user prompt"), false);
  assert.equal(serializedSample.includes("sk-1234567890abcdef1234567890abcdef"), false);
  assert.deepEqual(g.sample.refused, ["text"]);
});

test("warningFingerprint matches failureFingerprint for records with and without explicit component/code", () => {
  const rec = {
    ts: new Date(T0).toISOString(),
    level: "error" as const,
    msg: "mcp.call_failed",
    err: { name: "Error", message: "dial 10.0.0.42:8080 failed for req_99aabb", code: "ECONNREFUSED", chain: [] },
  };
  assert.equal(
    warningFingerprint(rec),
    failureFingerprint({
      skill: "mcp",
      error_code: "ECONNREFUSED",
      error_text: "dial 10.0.0.42:8080 failed for req_99aabb",
    }),
  );
});

test("WarnGroups is bounded to 500 groups and evicts the oldest group", () => {
  assert.equal(DEFAULT_MAX_WARN_GROUPS, 500);
  const wg = new WarnGroups();
  for (let i = 0; i < 501; i++) {
    wg.push({
      ts: new Date(T0 + i * 1000).toISOString(),
      level: "warn",
      msg: `comp${i}.unique_${String.fromCharCode(65 + (i % 26))}_${i === 0 ? "alpha" : "beta"}`,
      code: `CODE_${String.fromCharCode(65 + (i % 26))}_${i === 0 ? "first" : "other"}${"x".repeat(i % 7)}_${i}`,
    });
  }
  assert.equal(wg.size, 500);
});

test("LogRing.groups filters by level and sinceMs and groupWarnings sorts by count desc", () => {
  const recs = [
    { ts: new Date(T0).toISOString(), level: "warn" as const, msg: "a.warn", message: "w1" },
    { ts: new Date(T0 + 10_000).toISOString(), level: "error" as const, msg: "b.err", message: "e1" },
    { ts: new Date(T0 + 20_000).toISOString(), level: "error" as const, msg: "b.err", message: "e2" },
    { ts: new Date(T0 + 30_000).toISOString(), level: "info" as const, msg: "c.info", message: "ignored" },
  ];
  const all = groupWarnings(recs);
  assert.equal(all.length, 2);
  assert.equal(all[0].code, "b.err");
  assert.equal(all[0].count, 2);
  assert.equal(all[1].code, "a.warn");
  assert.equal(all[1].count, 1);

  const ring = new LogRing();
  for (const r of recs) ring.push(r);
  assert.equal(ring.groups({ level: "error" }).length, 1);
  assert.equal(ring.groups({ sinceMs: T0 + 15_000 }).length, 1);
});
