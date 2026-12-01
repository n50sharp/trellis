// R77 (v0.11.2): pure integer-ms endpointing benchmark, ported from hermes-talk's
// talk_endpointing_benchmark.py (MIT). Evaluates VAD endpointing settings over
// integer-millisecond speech/endpoint receipts with no audio and no clock.
// Specification: CHANGELOG.md R77 ("conversational, no waiting").

export const DEFAULT_VAD_FRAME_MS = 32;

export interface SpeechSpan {
  /** Inclusive start time in integer ms (>= 0). */
  startMs: number;
  /** Exclusive end time in integer ms (>= startMs). */
  endMs: number;
}

export interface IntendedTurn {
  id: string;
  /** Ground-truth speech spans belonging to this single conversational turn. */
  spans: readonly SpeechSpan[];
}

export interface EndpointReceipt {
  /** Integer ms when VAD entered active speech. */
  speechStartMs: number;
  /** Integer ms when speech last stopped before endpointing. */
  speechStopMs: number;
  /** Integer ms when the endpoint fired (utterance emitted). */
  endpointFiredMs: number;
  /** True if the utterance was terminated by max-utterance timeout rather than silence. */
  timedOut?: boolean;
}

export interface EndpointTrace {
  id: string;
  lang: "en" | "zh";
  description?: string;
  turns: readonly IntendedTurn[];
  /** Non-speech noise blips (clicks, coughs, transient background noise). */
  noiseBlips?: readonly SpeechSpan[];
  /** Trace horizon in integer ms; defaults to last span end + 5000 ms. */
  durationMs?: number;
}

export interface VadEndpointConfig {
  /** Minimum continuous speech (ms) before speechStart is confirmed. */
  minSpeechMs: number;
  /** Silence duration (ms) after speech stops before endpoint fires. */
  redemptionMs: number;
  /** Maximum utterance duration (ms) before forced timeout; 0 or omitted disables. */
  maxUtteranceMs?: number;
  /** Discrete frame step in integer ms (default 32, matching vad-web Silero v5). */
  frameMs?: number;
}

export interface LatencyStatsMs {
  count: number;
  p50: number;
  p95: number;
  max: number;
  samples: number[];
}

export interface EndpointingMetrics {
  turns: number;
  receipts: number;
  latencyMs: LatencyStatsMs;
  prematureCutoffs: number;
  falseSplits: number;
  falseActivations: number;
  timeouts: number;
}

function intMs(value: number): number {
  return Math.max(0, Math.round(value));
}

function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1));
  return sorted[idx]!;
}

/** Summarize integer-ms latency samples into count, p50, p95, and max. */
export function summarizeLatencies(samples: readonly number[]): LatencyStatsMs {
  const clean = samples.map((n) => Math.max(0, Math.round(n))).sort((a, b) => a - b);
  return {
    count: clean.length,
    p50: percentile(clean, 0.5),
    p95: percentile(clean, 0.95),
    max: clean.length > 0 ? clean[clean.length - 1]! : 0,
    samples: clean,
  };
}

/** Compute endpoint hangover latency (endpointFiredMs - speechStopMs) from raw receipts. */
export function evaluateReceiptLatencies(receipts: readonly EndpointReceipt[]): LatencyStatsMs {
  const samples: number[] = [];
  for (const r of receipts) {
    if (r.timedOut) continue;
    samples.push(Math.max(0, intMs(r.endpointFiredMs) - intMs(r.speechStopMs)));
  }
  return summarizeLatencies(samples);
}

function spansOverlap(aStart: number, aEnd: number, bStart: number, bEnd: number): boolean {
  return aStart < bEnd && bStart < aEnd;
}

/** Score observed endpoint receipts against ground-truth conversational turns. */
export function evaluateEndpointing(
  turns: readonly IntendedTurn[],
  receipts: readonly EndpointReceipt[],
): EndpointingMetrics {
  const sortedReceipts = [...receipts].sort(
    (a, b) => intMs(a.endpointFiredMs) - intMs(b.endpointFiredMs),
  );

  const turnBounds = turns.map((turn) => {
    let startMs = Infinity;
    let endMs = 0;
    for (const s of turn.spans) {
      const sStart = intMs(s.startMs);
      const sEnd = intMs(s.endMs);
      if (sStart < startMs) startMs = sStart;
      if (sEnd > endMs) endMs = sEnd;
    }
    return {
      turn,
      startMs: Number.isFinite(startMs) ? startMs : 0,
      endMs,
      matched: [] as EndpointReceipt[],
    };
  });

  let falseActivations = 0;
  let timeouts = 0;

  for (const receipt of sortedReceipts) {
    if (receipt.timedOut) timeouts += 1;
    const rStart = intMs(receipt.speechStartMs);
    const rEnd = intMs(receipt.endpointFiredMs);
    let matchedAny = false;
    for (const tb of turnBounds) {
      if (tb.turn.spans.length === 0) continue;
      if (spansOverlap(tb.startMs, tb.endMs, rStart, rEnd)) {
        tb.matched.push(receipt);
        matchedAny = true;
      }
    }
    if (!matchedAny) {
      falseActivations += 1;
    }
  }

  let prematureCutoffs = 0;
  let falseSplits = 0;
  const latencySamples: number[] = [];

  for (const tb of turnBounds) {
    if (tb.turn.spans.length === 0) continue;
    if (tb.matched.length > 1) {
      falseSplits += tb.matched.length - 1;
    }
    for (const r of tb.matched) {
      if (!r.timedOut && intMs(r.endpointFiredMs) < tb.endMs) {
        prematureCutoffs += 1;
      }
    }
    const completed = tb.matched.filter((r) => !r.timedOut && intMs(r.endpointFiredMs) >= tb.endMs);
    const finalReceipt = completed.at(-1);
    if (finalReceipt) {
      latencySamples.push(intMs(finalReceipt.endpointFiredMs) - tb.endMs);
    }
  }

  return {
    turns: turns.length,
    receipts: sortedReceipts.length,
    latencyMs: summarizeLatencies(latencySamples),
    prematureCutoffs,
    falseSplits,
    falseActivations,
    timeouts,
  };
}

/**
 * Simulate VAD endpointing over an integer-ms trace of speech turns and noise blips.
 * Pure integer-ms frame stepping matching Silero/vad-web's 32 ms frame cadence.
 */
export function simulateVadReceipts(
  trace: EndpointTrace,
  config: VadEndpointConfig,
): EndpointReceipt[] {
  const frameMs = Math.max(1, intMs(config.frameMs ?? DEFAULT_VAD_FRAME_MS));
  const minSpeechMs = Math.max(1, intMs(config.minSpeechMs));
  const redemptionMs = Math.max(1, intMs(config.redemptionMs));
  const maxUtteranceMs = config.maxUtteranceMs ? intMs(config.maxUtteranceMs) : 0;

  const activeSpans: SpeechSpan[] = [];
  let maxSpanEnd = 0;
  for (const turn of trace.turns) {
    for (const s of turn.spans) {
      const startMs = intMs(s.startMs);
      const endMs = intMs(s.endMs);
      if (endMs > startMs) {
        activeSpans.push({ startMs, endMs });
        if (endMs > maxSpanEnd) maxSpanEnd = endMs;
      }
    }
  }
  for (const b of trace.noiseBlips ?? []) {
    const startMs = intMs(b.startMs);
    const endMs = intMs(b.endMs);
    if (endMs > startMs) {
      activeSpans.push({ startMs, endMs });
      if (endMs > maxSpanEnd) maxSpanEnd = endMs;
    }
  }

  const horizonMs = Math.max(intMs(trace.durationMs ?? 0), maxSpanEnd + redemptionMs + frameMs * 2);
  const receipts: EndpointReceipt[] = [];

  let state: "idle" | "speaking" = "idle";
  let pendingSpeechMs = 0;
  let candidateStartMs = 0;
  let speechStartMs = 0;
  let lastSpeechStopMs = 0;
  let silenceMs = 0;

  for (let t = 0; t < horizonMs; t += frameMs) {
    const frameEnd = t + frameMs;
    const isActive = activeSpans.some((s) => spansOverlap(s.startMs, s.endMs, t, frameEnd));

    if (state === "idle") {
      if (isActive) {
        if (pendingSpeechMs === 0) candidateStartMs = t;
        pendingSpeechMs += frameMs;
        if (pendingSpeechMs >= minSpeechMs) {
          state = "speaking";
          speechStartMs = candidateStartMs;
          lastSpeechStopMs = frameEnd;
          silenceMs = 0;
          pendingSpeechMs = 0;
        }
      } else {
        pendingSpeechMs = 0;
      }
      continue;
    }

    // state === "speaking"
    if (isActive) {
      lastSpeechStopMs = frameEnd;
      silenceMs = 0;
    } else {
      silenceMs += frameMs;
    }

    if (maxUtteranceMs > 0 && frameEnd - speechStartMs >= maxUtteranceMs) {
      receipts.push({
        speechStartMs,
        speechStopMs: lastSpeechStopMs,
        endpointFiredMs: frameEnd,
        timedOut: true,
      });
      state = "idle";
      pendingSpeechMs = 0;
      silenceMs = 0;
      continue;
    }

    if (!isActive && silenceMs >= redemptionMs) {
      receipts.push({
        speechStartMs,
        speechStopMs: lastSpeechStopMs,
        endpointFiredMs: frameEnd,
        timedOut: false,
      });
      state = "idle";
      pendingSpeechMs = 0;
      silenceMs = 0;
    }
  }

  if (state === "speaking") {
    receipts.push({
      speechStartMs,
      speechStopMs: lastSpeechStopMs,
      endpointFiredMs: horizonMs,
      timedOut: true,
    });
  }

  return receipts;
}

/** Run the endpointing simulation across multiple traces and aggregate all metrics. */
export function runEndpointingBenchmark(
  traces: readonly EndpointTrace[],
  config: VadEndpointConfig,
): EndpointingMetrics {
  const allLatencies: number[] = [];
  let turns = 0;
  let receipts = 0;
  let prematureCutoffs = 0;
  let falseSplits = 0;
  let falseActivations = 0;
  let timeouts = 0;

  for (const trace of traces) {
    const simulated = simulateVadReceipts(trace, config);
    const m = evaluateEndpointing(trace.turns, simulated);
    turns += m.turns;
    receipts += m.receipts;
    prematureCutoffs += m.prematureCutoffs;
    falseSplits += m.falseSplits;
    falseActivations += m.falseActivations;
    timeouts += m.timeouts;
    allLatencies.push(...m.latencyMs.samples);
  }

  return {
    turns,
    receipts,
    latencyMs: summarizeLatencies(allLatencies),
    prematureCutoffs,
    falseSplits,
    falseActivations,
    timeouts,
  };
}
