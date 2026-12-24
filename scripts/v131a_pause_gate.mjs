#!/usr/bin/env node
// Talk end-of-turn gate (card t_c2e60fe6, docs/98-v131a-talk-end-of-speech-2s.md). The silence timer lives inside vad-web,
// so a unit test cannot see it: this opens a real Agent Chat page in headless Chrome, serves THIS checkout's voice files
// into it, plays "sentence, silence, sentence" through Chrome's fake microphone and counts the utt frames Talk sends.
//   1.5 s of silence -> exactly 1 utt holding both sentences, status line "Hearing you" through the pause
//   2.4 s of silence -> 2 utts (not 2.0 s: the fake mic's playhead drifts about 100-200 ms against the page clock)
// Chrome's fake mic sometimes drops or stretches audio (a 2.4 s pause has reached vad-web as under 2 s), so each case is
// judged only if the silent frames vad-web itself processed are on the intended side of 2 s; otherwise NOT MEASURED, rerun.
// Reduced from the K63 echo harness (harness repo docs/v1.3.0/k63/echo_e2e.mjs, 163bd76). Chat POSTs are never sent.
//
// usage: node scripts/v131a_pause_gate.mjs <operate.html url> <sentence1.wav> <sentence2.wav> <out dir>
//   env: WORDS="word in sentence 1,word in sentence 2" (default "machines,start"), CHROME, PLAYWRIGHT_DIR, LEAD_S, ONLY=a|b
// exit: 0 both cases as expected, 1 a case failed, 2 a case could not be measured (no ready, no speech, Ryzen busy).
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";

const [pageUrl, wav1, wav2, outDir] = process.argv.slice(2);
if (!outDir) {
  console.error("usage: node scripts/v131a_pause_gate.mjs <operate.html url> <sentence1.wav> <sentence2.wav> <out dir>");
  process.exit(2);
}
const require = createRequire(path.join(
  process.env.PLAYWRIGHT_DIR || path.join(os.homedir(), ".npm/_npx/e41f203b7505f1fb/node_modules"), "/"));
const { chromium } = require("playwright-core");
const STATIC = new URL("../auxiliary/packages/mission/static/", import.meta.url);
const ROUTED_FILES = ["voice.mjs", "voice-echo.mjs", "voice-player.mjs"];
const WORDS = (process.env.WORDS || "machines,start").toLowerCase().split(",");
const RATE = 48000;
// Silence before sentence 1: the fake device starts playing before getUserMedia resolves (7.9 s earlier in a K63 run).
const LEAD_S = Number(process.env.LEAD_S || 30);
const CASES = [
  // seenMs: how much silence vad-web must have processed for the case to say anything about the 2 s window
  { name: "a", pauseS: 1.5, expect: 1, seenMs: [900, 1980] },
  { name: "b", pauseS: 2.4, expect: 2, seenMs: [2100, Infinity] },
].filter((c) => !process.env.ONLY || c.name === process.env.ONLY);

/** Decode to 48 kHz mono PCM16 and cut leading/trailing silence, so the inserted pause is the whole pause. */
function sentence(file) {
  const raw = execFileSync("ffmpeg", ["-v", "error", "-i", file, "-f", "s16le", "-ac", "1", "-ar", String(RATE), "-"],
    { maxBuffer: 64 << 20 });
  const s = new Int16Array(raw.buffer, raw.byteOffset, raw.length >> 1);
  let from = 0, to = s.length;
  while (from < to && Math.abs(s[from]) < 328) from++;
  while (to > from && Math.abs(s[to - 1]) < 328) to--;
  return s.slice(from, to);
}

function writeMicWav(file, parts) {
  const n = parts.reduce((a, p) => a + p.length, 0);
  const b = Buffer.alloc(44 + n * 2);
  b.write("RIFF", 0); b.writeUInt32LE(36 + n * 2, 4); b.write("WAVEfmt ", 8);
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(RATE, 24); b.writeUInt32LE(RATE * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34);
  b.write("data", 36); b.writeUInt32LE(n * 2, 40);
  let at = 44;
  for (const p of parts) { Buffer.from(p.buffer, p.byteOffset, p.length * 2).copy(b, at); at += p.length * 2; }
  fs.writeFileSync(file, b);
}

const init = () => {
  const G = (window.__gate = { frames: [], probs: [], frameMs: null, utts: [], status: [], sockets: [], redemptionMs: null, readyAt: null });
  // Browser voice stub (as K63): "speaks" each line for 2 s, so the 3 s ack cannot reach the real speech engine.
  const q = []; let cur = null; let timer = null;
  const next = () => {
    if (cur || !q.length) return;
    cur = q.shift();
    try { cur.onstart?.({ type: "start" }); } catch {}
    timer = setTimeout(() => { const u = cur; cur = null; try { u.onend?.({ type: "end" }); } catch {} next(); }, 2000);
  };
  Object.defineProperty(window, "speechSynthesis", { configurable: true, value: {
    get speaking() { return !!cur; }, get pending() { return q.length > 0; }, paused: false,
    getVoices: () => [{ lang: "en-US", name: "gate stub", voiceURI: "gate", default: true, localService: true }],
    speak(u) { q.push(u); next(); },
    cancel() {
      clearTimeout(timer);
      const all = (cur ? [cur] : []).concat(q.splice(0)); cur = null;
      for (const u of all) { try { u.onerror?.({ type: "error", error: "interrupted" }); } catch {} }
    },
    pause() {}, resume() {}, addEventListener() {}, removeEventListener() {}, onvoiceschanged: null,
  } });
  const WS = window.WebSocket;
  window.WebSocket = class extends WS {
    constructor(...a) {
      super(...a);
      if (!String(a[0]).includes("/voice")) return;
      G.sockets.push(this);
      this.addEventListener("message", (e) => {
        if (G.readyAt === null && String(e.data).includes('"ready"')) G.readyAt = performance.now();
      });
    }
    send(data) {
      if (G.sockets.includes(this) && typeof data === "string" && data.startsWith("{")) {
        const j = JSON.parse(data);
        if (j.t === "utt") G.utts.push({ t: performance.now(), id: j.id, audioMs: Math.round(atob(j.pcm16).length / 32) });
      }
      return super.send(data);
    }
  };
  let V;
  Object.defineProperty(window, "vad", { configurable: true, get: () => V, set: (v) => {
    V = v;
    const orig = v?.MicVAD?.new?.bind(v.MicVAD);
    if (!orig) return;
    v.MicVAD.new = (o) => {
      G.redemptionMs = o.redemptionMs;
      return orig({ ...o, onFrameProcessed: (p, f) => {
        if (f) G.frameMs = f.length / 16;
        G.probs.push(p.isSpeech);
        if (p.isSpeech >= 0.5) G.frames.push(performance.now());
        return o.onFrameProcessed?.(p, f);
      } });
    };
  } });
  setInterval(() => {
    const text = document.querySelector(".assist-voice-status")?.textContent.trim() ?? "";
    if (G.status.at(-1)?.text !== text) G.status.push({ t: performance.now(), text });
  }, 50);
};

let browser = null;
let page = null;

/** Ryzen allows 2 Talk connections and a socket dropped without a close frame holds its slot: always close first. */
async function shutdown() {
  if (page && !page.isClosed()) {
    await page.evaluate(async () => {
      const open = () => window.__gate.sockets.filter((s) => s.readyState !== 3);
      if (open().length) document.querySelector(".assist-voice-talk")?.click();
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      for (let i = 0; i < 20 && open().length; i++) await wait(100);
      for (const s of open()) s.close(1000);
      for (let i = 0; i < 30 && open().length; i++) await wait(100);
    }).catch((e) => console.log("  close failed:", e.message));
  }
  await browser?.close().catch(() => {});
  browser = page = null;
}
for (const sig of ["SIGINT", "SIGTERM"]) process.once(sig, () => shutdown().finally(() => process.exit(2)));

/** Longest silence between two voiced frames as vad-web counts it: frames under its negative threshold (0.35). */
function silenceSeenMs({ probs, frameMs }) {
  let most = 0, run = null;
  for (const p of probs) {
    if (p >= 0.5) { most = Math.max(most, run ?? 0); run = 0; }
    else if (run !== null && p < 0.35) run++;
  }
  return Math.round(most * frameMs);
}

async function run({ name, pauseS, expect, seenMs }, s1, s2) {
  const mic = path.resolve(outDir, `mic_${name}.wav`);
  const silence = (sec) => new Int16Array(Math.round(sec * RATE));
  writeMicWav(mic, [silence(LEAD_S), s1, silence(pauseS), s2, silence(20)]);
  const talkMs = (s1.length + s2.length) / RATE * 1000 + pauseS * 1000;
  console.log(`case ${name}: sentence ${Math.round(s1.length / 48)} ms, silence ${pauseS * 1000} ms, sentence ${Math.round(s2.length / 48)} ms; expect ${expect} utt`);
  browser = await chromium.launch({
    executablePath: process.env.CHROME || "/usr/bin/google-chrome",
    args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream",
      `--use-file-for-fake-audio-capture=${mic}%noloop`, "--autoplay-policy=no-user-gesture-required"],
  });
  try {
    const ctx = await browser.newContext({ serviceWorkers: "block" });
    await ctx.grantPermissions(["microphone"], { origin: new URL(pageUrl).origin });
    await ctx.addInitScript(init);
    page = await ctx.newPage();
    const texts = [];
    page.on("websocket", (ws) => {
      if (!ws.url().includes("/voice")) return;
      ws.on("framereceived", (f) => {
        const s = String(f.payload);
        if (!s.startsWith("{")) return;
        const j = JSON.parse(s);
        if (j.t === "text") texts.push({ id: j.id, text: j.text });
      });
    });
    let posts = 0;
    await page.route("**/mission/api/assist**", (route) => {
      if (route.request().method() !== "POST") return route.continue();
      posts++;
      return route.fulfill({ status: 202, contentType: "application/json", body: "{}" });
    });
    const routed = new Set();
    for (const f of ROUTED_FILES) {
      const body = fs.readFileSync(new URL(f, STATIC));
      await page.route((u) => u.pathname === "/mission/static/" + f, (route) => {
        routed.add(f);
        return route.fulfill({ status: 200, contentType: "text/javascript", body });
      });
    }
    await page.goto(pageUrl, { waitUntil: "domcontentloaded" });
    const talk = page.locator(".assist-voice-talk").first();
    await talk.waitFor({ state: "visible", timeout: 60000 });
    await talk.click();
    const gate = () => page.evaluate(() => {
      const { sockets, ...rest } = window.__gate;
      return { ...rest, now: performance.now() };
    });
    const deadline = Date.now() + LEAD_S * 1000 + talkMs + 90000;
    let g = await gate();
    // done when speech was heard and nothing has been voiced for 10 s (window + STT + slack)
    while (!(g.frames.length && g.now - g.frames[0] > talkMs + 2000 && g.now - g.frames.at(-1) > 10000)) {
      if (Date.now() > deadline) return { ok: null, why: g.readyAt === null ? "voice never ready" : "no speech heard" };
      await page.waitForTimeout(250);
      g = await gate();
    }
    if (g.readyAt === null || g.frames[0] < g.readyAt + 500) return { ok: null, why: "speech started before voice was ready; raise LEAD_S" };
    if (!routed.has("voice.mjs")) return { ok: null, why: "the page did not load this checkout's voice.mjs" };

    let gapFrom = 0, gapTo = 0;
    for (let i = 1; i < g.frames.length; i++) {
      if (g.frames[i] - g.frames[i - 1] > gapTo - gapFrom) [gapFrom, gapTo] = [g.frames[i - 1], g.frames[i]];
    }
    const rel = (t) => Math.round(t - g.frames[0]);
    // what the status line read from 300 ms into the pause until speech came back
    const before = g.status.filter((s) => s.t <= gapFrom + 300).at(-1);
    const during = [before?.text ?? "", ...g.status.filter((s) => s.t > gapFrom + 300 && s.t < gapTo).map((s) => s.text)];
    console.log(`  served from this checkout: ${[...routed].join(", ")}; redemptionMs handed to vad-web: ${g.redemptionMs}`);
    console.log(`  measured pause: ${Math.round(gapTo - gapFrom)} ms (speech off at +${rel(gapFrom)} ms, on again at +${rel(gapTo)} ms; last voiced frame +${rel(g.frames.at(-1))} ms)`);
    const seen = silenceSeenMs(g);
    console.log(`  silence vad-web processed in the pause: ${seen} ms`);
    console.log(`  status line during the pause: ${JSON.stringify(during)}`);
    for (const u of g.utts) {
      console.log(`  utt ${u.id}: sent ${Math.round(u.t - g.frames.findLast((t) => t < u.t))} ms after the last voiced frame, ${u.audioMs} ms of audio, transcript ${JSON.stringify(texts.find((x) => x.id === u.id)?.text ?? null)}`);
    }
    console.log(`  utt frames: ${g.utts.length} (expected ${expect}); chat POSTs intercepted: ${posts}`);
    if (seen < seenMs[0] || seen > seenMs[1]) return { ok: null, why: `the fake mic delivered a ${seen} ms pause, need ${seenMs.join("-")} ms; rerun` };
    const problems = [];
    if (g.utts.length !== expect) problems.push(`${g.utts.length} utt frames, expected ${expect}`);
    if (expect === 1 && g.utts.length === 1) {
      const heard = (texts.find((x) => x.id === g.utts[0].id)?.text ?? "").toLowerCase();
      for (const w of WORDS) if (!heard.includes(w)) problems.push(`the utt's transcript lacks "${w}"`);
    }
    if (expect === 1 && !during.every((t) => t === "Hearing you")) problems.push(`status during the pause was ${JSON.stringify(during)}, expected "Hearing you"`);
    return { ok: problems.length === 0, why: problems.join("; ") };
  } finally {
    await shutdown();
  }
}

fs.mkdirSync(outDir, { recursive: true });
const s1 = sentence(wav1), s2 = sentence(wav2);
let code = 0;
for (const c of CASES) {
  const r = await run(c, s1, s2).catch((e) => ({ ok: null, why: String(e?.message || e) }));
  console.log(`case ${c.name}: ${r.ok ? "PASS" : r.ok === false ? "FAIL - " + r.why : "NOT MEASURED - " + r.why}\n`);
  if (r.ok === null) code = 2;
  else if (!r.ok && code === 0) code = 1;
}
console.log(code === 0 ? "PAUSE_GATE_OK" : `PAUSE_GATE_FAILED rc=${code}`);
process.exitCode = code;
