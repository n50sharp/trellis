import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { renderFastReport, summarizeFastReport } from "./report.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const fixture = (name: string): string => path.join(here, "testdata", name);
const reportScript = path.join(here, "report.ts");

test("empty file prints 'no fast decisions yet'", () => {
  const text = fs.readFileSync(fixture("empty.jsonl"), "utf8");
  assert.equal(renderFastReport(text).trim(), "no fast decisions yet");

  const cliOut = execFileSync(process.execPath, [reportScript, fixture("empty.jsonl")], { encoding: "utf8" });
  assert.equal(cliOut.trim(), "no fast decisions yet");
});

test("pass.jsonl computes watch-job check cost vs fast checks, counts, latency, agreement, and PASS", () => {
  const text = fs.readFileSync(fixture("pass.jsonl"), "utf8");
  const r = summarizeFastReport(text);

  assert.equal(r.agentChecks.count, 2);
  assert.equal(r.agentChecks.avgSeconds, 4);
  assert.equal(r.agentChecks.avgTokens, 1450);

  assert.equal(r.fastChecks.count, 2);
  assert.equal(r.fastChecks.avgSeconds, 0.3);
  assert.equal(r.fastChecks.avgTokens, 200);

  assert.equal(r.totalFastDecisions, 52);
  assert.equal(r.countsByUseOutcome["monitor/acted"], 2);
  assert.equal(r.countsByUseOutcome["route/shadow"], 50);
  assert.ok(Math.abs(r.totalCostUsd - 52 * 0.00002) < 1e-9);
  assert.ok(r.avgLatencyMs > 200 && r.avgLatencyMs < 300);
  assert.equal(r.p95LatencyMs, 290);

  assert.deepEqual(r.agreementBySkill["show-cloud-layer"], { cases: 30, agrees: 29 });
  assert.deepEqual(r.agreementBySkill["check-disk"], { cases: 20, agrees: 19 });
  assert.deepEqual(r.agreementByModel["jev-1.14"], { cases: 50, agrees: 48 });

  assert.equal(r.switchGate.pass, true);
  assert.equal(r.switchGate.model, "jev-1.14");

  const cliOut = execFileSync(process.execPath, [reportScript, fixture("pass.jsonl")], { encoding: "utf8" });
  assert.match(cliOut, /agent turn checks:\s*2\b/i);
  assert.match(cliOut, /4\.00s/);
  assert.match(cliOut, /1450 tokens/);
  assert.match(cliOut, /fast checks:\s*2\b/i);
  assert.match(cliOut, /0\.30s/);
  assert.match(cliOut, /200 tokens/);
  assert.match(cliOut, /monitor\s*\/\s*acted:\s*2/);
  assert.match(cliOut, /route\s*\/\s*shadow:\s*50/);
  assert.match(cliOut, /p95 latency:\s*290 ms/i);
  assert.match(cliOut, /show-cloud-layer:\s*29\/30 \(96\.7%\)/);
  assert.match(cliOut, /check-disk:\s*19\/20 \(95\.0%\)/);
  assert.match(cliOut, /jev-1\.14:\s*48\/50 \(96\.0%\)/);
  assert.match(cliOut, /^Switch shadow -> on:\s*PASS\b/m);
});

test("fail.jsonl reports per-version agreement and FAIL when current model is below threshold", () => {
  const text = fs.readFileSync(fixture("fail.jsonl"), "utf8");
  const r = summarizeFastReport(text);

  assert.equal(r.countsByUseOutcome["route/shadow"], 60);
  assert.equal(r.countsByUseOutcome["route/fell_back"], 1);
  assert.deepEqual(r.agreementByModel["jev-1.13"], { cases: 50, agrees: 48 });
  assert.deepEqual(r.agreementByModel["jev-1.14"], { cases: 10, agrees: 8 });
  assert.equal(r.p95LatencyMs, 300);

  assert.equal(r.switchGate.pass, false);
  assert.equal(r.switchGate.model, "jev-1.14");

  const out = renderFastReport(text);
  assert.match(out, /jev-1\.13:\s*48\/50 \(96\.0%\)/);
  assert.match(out, /jev-1\.14:\s*8\/10 \(80\.0%\)/);
  assert.match(out, /^Switch shadow -> on:\s*FAIL\b/m);
});

test("multi-call unkeyed work:* turn counts as one check with summed tokens and full turn duration", () => {
  const rows = [
    // Turn 1 on work:job-9: 1 user_msg + 3 usage events spanning 20s, 3000 tokens total
    { seq: 1, ts: "2026-12-01T12:00:00.000Z", kind: "user_msg", session_id: "work:job-9", payload: { content: "check" } },
    { seq: 2, ts: "2026-12-01T12:00:03.000Z", kind: "usage", session_id: "work:job-9", payload: { input: 900, output: 100 } },
    { seq: 3, ts: "2026-12-01T12:00:10.000Z", kind: "usage", session_id: "work:job-9", payload: { input: 900, output: 100 } },
    { seq: 4, ts: "2026-12-01T12:00:20.000Z", kind: "usage", session_id: "work:job-9", payload: { input: 900, output: 100 } },
    // Turn 2 on work:job-9: 1 user_msg + 2 usage events spanning 10s, 1000 tokens total
    { seq: 5, ts: "2026-12-01T12:05:00.000Z", kind: "user_msg", session_id: "work:job-9", payload: { content: "check" } },
    { seq: 6, ts: "2026-12-01T12:05:04.000Z", kind: "usage", session_id: "work:job-9", payload: { input: 450, output: 50 } },
    { seq: 7, ts: "2026-12-01T12:05:10.000Z", kind: "usage", session_id: "work:job-9", payload: { input: 450, output: 50 } },
  ].map((r) => JSON.stringify(r)).join("\n");

  const r = summarizeFastReport(rows);
  assert.equal(r.agentChecks.count, 2);
  assert.equal(r.agentChecks.avgSeconds, 15);
  assert.equal(r.agentChecks.avgTokens, 2000);

  const out = renderFastReport(rows);
  assert.match(out, /agent turn checks:\s*2 \(avg 15\.00s, 2000 tokens\)/);
});
