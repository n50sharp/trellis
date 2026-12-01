#!/usr/bin/env node
// R77 (v0.11.2): speed bench for the voice engine on THIS machine.
//   node scripts/voice-bench.mjs --dir <voice pack folder> [--quick] [--threads N]
// Speaks 3 English and 3 Chinese sentences (--quick: one of each, under 60 s), turns the audio back into 16 kHz and runs it
// through speech-to-text, and prints one JSON object plus one PASS/FAIL line against the targets:
//   - speech-to-text takes at most 0.6 s per 5 s of speech,
//   - the first audio of a one-sentence reply comes within 0.5 s,
//   - the engine uses at most 1 core on average.
// Exit code: 0 PASS, 1 FAIL, 2 cannot run (bad arguments, voice pack not installed).
// Specification references: CHANGELOG.md R77; aux/packages/mission/src/voice/engine.ts (the engine measured here).
import { performance } from "node:perf_hooks";

export const TARGETS = Object.freeze({ stt_ms_per_5s: 600, tts_first_audio_ms: 500, avg_cores: 1 });

export const SENTENCES = Object.freeze({
  en: [
    "Good morning, how can I help you today?",
    "The meeting has been moved to three thirty this afternoon.",
    "Please check the build and tell me which tests failed.",
  ],
  zh: ["你好，今天我能帮你做什么？", "会议已经改到今天下午三点半。", "请检查一下构建，并告诉我哪些测试失败了。"],
});

/** 24 kHz -> 16 kHz (ratio 3:2) by averaging two neighbours then linear interpolation; plenty for a speech-speed check. */
export function resample24kTo16k(pcm) {
  const n = Math.floor((pcm.length * 2) / 3);
  const out = new Int16Array(n);
  for (let i = 0; i < n; i++) {
    const pos = i * 1.5;
    const a = Math.floor(pos);
    const f = pos - a;
    const s0 = ((pcm[a] ?? 0) + (pcm[a - 1] ?? pcm[a] ?? 0)) / 2;
    const s1 = ((pcm[a + 1] ?? pcm[a] ?? 0) + (pcm[a] ?? 0)) / 2;
    out[i] = Math.round(s0 + (s1 - s0) * f);
  }
  return out;
}

/** The PASS/FAIL decision from measured numbers; returns the list of misses (empty = PASS). */
export function judge(m) {
  const misses = [];
  if (m.stt_worst_ms_per_5s > TARGETS.stt_ms_per_5s)
    misses.push(`speech-to-text ${Math.round(m.stt_worst_ms_per_5s)} ms per 5 s of audio (target ${TARGETS.stt_ms_per_5s})`);
  if (m.tts_worst_first_audio_ms > TARGETS.tts_first_audio_ms)
    misses.push(`first audio ${Math.round(m.tts_worst_first_audio_ms)} ms (target ${TARGETS.tts_first_audio_ms})`);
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
  const { createVoiceEngine } = await import("../aux/packages/mission/src/voice/engine.ts");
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
    await engine.tts("Hello.", { onChunk() {} });
    const warmup_ms = Math.round(performance.now() - warmStart);

    const langs = args.quick ? { en: SENTENCES.en.slice(0, 1), zh: SENTENCES.zh.slice(0, 1) } : SENTENCES;
    const rows = [];
    const cpu0 = process.cpuUsage();
    const wall0 = performance.now();
    for (const [lang, list] of Object.entries(langs)) {
      for (const text of list) {
        const chunks = [];
        const t = await engine.tts(text, { lang, onChunk: (pcm) => chunks.push(pcm) });
        const total = chunks.reduce((n, c) => n + c.length, 0);
        const pcm24 = new Int16Array(total);
        let off = 0;
        for (const c of chunks) (pcm24.set(c, off), (off += c.length));
        const audio_s = total / 24000;
        const pcm16 = resample24kTo16k(pcm24);
        const s = await engine.stt(pcm16);
        const sttSeconds = pcm16.length / 16000;
        rows.push({
          lang,
          text,
          tts_first_audio_ms: t.first_audio_ms,
          tts_total_ms: t.ms,
          tts_audio_s: Number(audio_s.toFixed(2)),
          tts_real_time_factor: Number((t.ms / 1000 / audio_s).toFixed(2)),
          stt_ms: s.ms,
          stt_ms_per_5s: Math.round((s.ms * 5) / sttSeconds),
          stt_text: s.text,
          stt_lang: s.lang,
        });
      }
    }
    const wall_ms = performance.now() - wall0;
    const cpu = process.cpuUsage(cpu0);
    const avg_cores = (cpu.user + cpu.system) / 1000 / wall_ms;
    const measured = {
      stt_worst_ms_per_5s: Math.max(...rows.map((r) => r.stt_ms_per_5s)),
      tts_worst_first_audio_ms: Math.max(...rows.map((r) => r.tts_first_audio_ms)),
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
      sentences: rows,
      summary: {
        stt_worst_ms_per_5s: Math.round(measured.stt_worst_ms_per_5s),
        tts_worst_first_audio_ms: Math.round(measured.tts_worst_first_audio_ms),
        tts_worst_real_time_factor: Math.max(...rows.map((r) => r.tts_real_time_factor)),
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
