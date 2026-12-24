#!/usr/bin/env node
// R77 (v0.11.2): speed bench for the voice engine on THIS machine. R90: speech-to-text only (the node no longer speaks).
//   node scripts/voice-bench.mjs --dir <voice pack folder> [--quick] [--threads N]
// Runs three 5 s speech-like clips (--quick: one, under 60 s) through speech-to-text and prints one JSON object plus one
// PASS/FAIL line against the targets:
//   - speech-to-text takes at most 0.6 s per 5 s of speech,
//   - the engine uses at most 1 core on average.
// The clips are synthetic (a voiced buzz with a speech-like rhythm), so the numbers measure speed, not accuracy.
// Exit code: 0 PASS, 1 FAIL, 2 cannot run (bad arguments, voice pack not installed).
// Specification references: CHANGELOG.md R77, R90; auxiliary/packages/mission/src/voice/engine.ts (the engine measured here).
import { performance } from "node:perf_hooks";

export const TARGETS = Object.freeze({ stt_ms_per_5s: 600, avg_cores: 1 });

/** `seconds` of 16 kHz mono 16-bit audio: a 120 Hz voiced buzz with vowel-like bands, switched on and off like speech. */
export function speechLikeClip(seconds, seed = 1) {
  const rate = 16000;
  const out = new Int16Array(Math.round(seconds * rate));
  let phase = 0;
  for (let i = 0; i < out.length; i++) {
    const t = i / rate;
    const word = Math.max(0, Math.sin(2 * Math.PI * 1.8 * t + seed)) ** 0.5; // about two bursts a second
    const f0 = 120 + 20 * Math.sin(2 * Math.PI * 0.7 * t);
    phase += (2 * Math.PI * f0) / rate;
    let v = 0;
    for (let h = 1; h <= 12; h++) v += Math.sin(h * phase) / h;
    out[i] = Math.round(v * word * 5000);
  }
  return out;
}

/** The PASS/FAIL decision from measured numbers; returns the list of misses (empty = PASS). */
export function judge(m) {
  const misses = [];
  if (m.stt_worst_ms_per_5s > TARGETS.stt_ms_per_5s)
    misses.push(`speech-to-text ${Math.round(m.stt_worst_ms_per_5s)} ms per 5 s of audio (target ${TARGETS.stt_ms_per_5s})`);
  if (m.avg_cores > TARGETS.avg_cores) misses.push(`${m.avg_cores.toFixed(2)} cores on average (target ${TARGETS.avg_cores})`);
  return misses;
}

function parseArgs(argv) {
  const a = { dir: "", quick: false, threads: 2 };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--dir") a.dir = argv[++i] ?? "";
    else if (argv[i] === "--quick") a.quick = true;
    else if (argv[i] === "--threads") a.threads = Number(argv[++i]);
    else return null;
  }
  if (!a.dir || !Number.isInteger(a.threads) || a.threads < 1) return null;
  return a;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args) {
    console.error("usage: voice-bench.mjs --dir <voice pack folder> [--quick] [--threads N]");
    return 2;
  }
  const { createVoiceEngine } = await import("../auxiliary/packages/mission/src/voice/engine.ts");
  const loadStart = performance.now();
  let engine;
  try {
    engine = await createVoiceEngine(args.dir, { numThreads: args.threads });
  } catch (e) {
    console.error(`voice-bench: ${e.message}`);
    return 2;
  }
  const load_ms = Math.round(performance.now() - loadStart);
  try {
    // Warm up once (first call pays one-off setup) and report it, so the numbers below are steady-state.
    const warmStart = performance.now();
    await engine.stt(speechLikeClip(1));
    const warmup_ms = Math.round(performance.now() - warmStart);

    const clips = args.quick ? 1 : 3;
    const rows = [];
    const cpu0 = process.cpuUsage();
    const wall0 = performance.now();
    for (let n = 0; n < clips; n++) {
      const pcm16 = speechLikeClip(5, n + 1);
      const s = await engine.stt(pcm16);
      const sttSeconds = pcm16.length / 16000;
      rows.push({
        clip: n + 1,
        audio_s: sttSeconds,
        stt_ms: s.ms,
        stt_ms_per_5s: Math.round((s.ms * 5) / sttSeconds),
        stt_text: s.text,
        stt_lang: s.lang,
      });
    }
    const wall_ms = performance.now() - wall0;
    const cpu = process.cpuUsage(cpu0);
    const avg_cores = (cpu.user + cpu.system) / 1000 / wall_ms;
    const measured = {
      stt_worst_ms_per_5s: Math.max(...rows.map((r) => r.stt_ms_per_5s)),
      avg_cores,
    };
    const misses = judge(measured);
    const result = {
      node: process.version,
      platform: `${process.platform}-${process.arch}`,
      threads_asked: args.threads,
      quick: args.quick,
      load_ms,
      warmup_ms,
      clips: rows,
      summary: {
        stt_worst_ms_per_5s: Math.round(measured.stt_worst_ms_per_5s),
        avg_cores: Number(avg_cores.toFixed(2)),
        peak_rss_mb: Math.round(process.resourceUsage().maxRSS / 1024),
        measured_wall_s: Number((wall_ms / 1000).toFixed(1)),
      },
      targets: TARGETS,
    };
    console.log(JSON.stringify(result, null, 2));
    console.log(misses.length === 0 ? "PASS" : `FAIL: ${misses.join("; ")}`);
    return misses.length === 0 ? 0 : 1;
  } finally {
    await engine.close();
  }
}

import { fileURLToPath } from "node:url";
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().then((code) => process.exit(code), (e) => (console.error(e), process.exit(2)));
}
