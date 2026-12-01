import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  evaluateEndpointing,
  evaluateReceiptLatencies,
  runEndpointingBenchmark,
  simulateVadReceipts,
  type EndpointTrace,
  type IntendedTurn,
} from "./endpointing.ts";
import { VAD_BY_LANG, vadOptionsForLang } from "../../static/voice.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));

function loadFixture(file: string): { lang: "en" | "zh"; traces: EndpointTrace[] } {
  return JSON.parse(fs.readFileSync(path.join(here, "testdata", file), "utf8"));
}

test("evaluateEndpointing computes latency p50/p95/max, premature cutoffs, false splits, false activations, and timeouts on hand-made traces", () => {
  const turns: IntendedTurn[] = [
    {
      id: "turn-1",
      spans: [
        { startMs: 100, endMs: 1000 },
        { startMs: 1500, endMs: 2200 },
      ],
    },
    {
      id: "turn-2",
      spans: [{ startMs: 4000, endMs: 5000 }],
    },
    {
      id: "turn-3",
      spans: [{ startMs: 7000, endMs: 37500 }],
    },
  ];

  const receipts = [
    // Premature cutoff on turn-1 during the 500 ms pause -> also creates a false split
    { speechStartMs: 100, speechStopMs: 1000, endpointFiredMs: 1400 },
    { speechStartMs: 1500, speechStopMs: 2200, endpointFiredMs: 2800 },
    // Clean endpoint on turn-2 with 750 ms latency
    { speechStartMs: 4000, speechStopMs: 5000, endpointFiredMs: 5750 },
    // Timeout on turn-3
    { speechStartMs: 7000, speechStopMs: 37000, endpointFiredMs: 37000, timedOut: true },
    // False activation from a noise blip at 6000..6080
    { speechStartMs: 6000, speechStopMs: 6080, endpointFiredMs: 6780 },
  ];

  const metrics = evaluateEndpointing(turns, receipts);
  assert.equal(metrics.turns, 3);
  assert.equal(metrics.receipts, 5);
  assert.equal(metrics.prematureCutoffs, 1);
  assert.equal(metrics.falseSplits, 1);
  assert.equal(metrics.falseActivations, 1);
  assert.equal(metrics.timeouts, 1);
  // Valid completed turn latencies: turn-1 final = 2800 - 2200 = 600, turn-2 = 5750 - 5000 = 750
  assert.deepEqual(metrics.latencyMs.samples, [600, 750]);
  assert.equal(metrics.latencyMs.p50, 600);
  assert.equal(metrics.latencyMs.p95, 750);
  assert.equal(metrics.latencyMs.max, 750);
});

test("evaluateReceiptLatencies computes integer-ms p50/p95/max from raw receipts", () => {
  const stats = evaluateReceiptLatencies([
    { speechStartMs: 0, speechStopMs: 500, endpointFiredMs: 1150 },
    { speechStartMs: 2000, speechStopMs: 2500, endpointFiredMs: 3200 },
    { speechStartMs: 4000, speechStopMs: 4600, endpointFiredMs: 5400 },
  ]);
  assert.equal(stats.count, 3);
  assert.equal(stats.p50, 700);
  assert.equal(stats.p95, 800);
  assert.equal(stats.max, 800);
});

test("simulateVadReceipts detects premature cutoffs when redemptionMs is shorter than a 600 ms pause", () => {
  const { traces } = loadFixture("en-traces.json");
  const tooAggressive = runEndpointingBenchmark(traces, {
    minSpeechMs: 150,
    redemptionMs: 400,
    maxUtteranceMs: 30_000,
  });
  assert.ok(tooAggressive.prematureCutoffs > 0, "400 ms redemptionMs must prematurely cut off 420-600 ms pauses");
  assert.ok(tooAggressive.falseSplits > 0, "400 ms redemptionMs must produce false splits");

  const receipts = simulateVadReceipts(traces[0]!, { minSpeechMs: 150, redemptionMs: 400 });
  assert.ok(receipts.length > 1);
});

test("chosen English VAD constants in voice.mjs give zero premature cutoffs on pauses up to 600 ms", () => {
  const { traces } = loadFixture("en-traces.json");
  const cfg = vadOptionsForLang("en");
  assert.equal(cfg.redemptionMs, VAD_BY_LANG.en.redemptionMs);
  assert.ok(cfg.redemptionMs > 600, "English redemptionMs must exceed 600 ms");

  const report = runEndpointingBenchmark(traces, {
    minSpeechMs: cfg.minSpeechMs,
    redemptionMs: cfg.redemptionMs,
    maxUtteranceMs: 30_000,
  });
  assert.equal(report.prematureCutoffs, 0);
  assert.equal(report.falseSplits, 0);
  assert.equal(report.falseActivations, 0);
  assert.equal(report.timeouts, 0);
  assert.ok(report.latencyMs.p95 <= 900, `expected p95 <= 900 ms, got ${report.latencyMs.p95}`);
});

test("chosen Chinese VAD constants in voice.mjs give zero premature cutoffs on pauses up to 600 ms", () => {
  const { traces } = loadFixture("zh-traces.json");
  const cfg = vadOptionsForLang("zh");
  assert.equal(cfg.redemptionMs, VAD_BY_LANG.zh.redemptionMs);
  assert.ok(cfg.redemptionMs > 600, "Chinese redemptionMs must exceed 600 ms");

  const report = runEndpointingBenchmark(traces, {
    minSpeechMs: cfg.minSpeechMs,
    redemptionMs: cfg.redemptionMs,
    maxUtteranceMs: 30_000,
  });
  assert.equal(report.prematureCutoffs, 0);
  assert.equal(report.falseSplits, 0);
  assert.equal(report.falseActivations, 0);
  assert.equal(report.timeouts, 0);
  assert.ok(report.latencyMs.p95 <= 800, `expected p95 <= 800 ms, got ${report.latencyMs.p95}`);
});
