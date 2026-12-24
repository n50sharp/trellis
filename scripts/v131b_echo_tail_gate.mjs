// Release gate for v1.3.1 Talk (card t_20a11b02, docs/99-v131b-talk-echo-tail.md): the end of the agent's own spoken
// reply, heard back through the mic, must not be posted as the owner's turn and must not cut the reply.
//
// A copy of the K63 harness (harness repo docs/v1.3.0/k63/echo_e2e.mjs): the real Ryzen Agent Chat page in headless
// Chromium, this worktree's voice files served with page.route, a fake mic fed from a WAV, speechSynthesis stubbed to
// "speak" each sentence for the length of its WAV, real VAD and real STT. Chat POSTs are intercepted and never sent.
//
// usage: node scripts/v131b_echo_tail_gate.mjs [run ...]      (no run names = the whole gate)
// exit:  0 every run passed; 1 a tail was posted, an echo cut the reply, or the owner / control run regressed;
//        2 a run could not be measured (no voice slot, no tone, the tail never reached STT).
// env:   V131B_OUT  where WAVs, logs and run JSON go (default: <tmp>/v131b-gate)
//        V131B_URL  the overlord page (default: Ryzen)
//        V131B_DOCS the harness repo's docs/v1.3.0, for the K60 speech WAVs and the K63 slot probe
import { createRequire } from "node:module";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const require = createRequire(process.env.V131B_MODULES || "/home/ngom/.npm/_npx/e41f203b7505f1fb/node_modules/");
const { chromium } = require("playwright-core");
const CHROME = process.env.V131B_CHROME || "/home/ngom/.cache/ms-playwright/chromium-1243/chrome-linux64/chrome";
const PAGE_URL = process.env.V131B_URL || "https://trellis-overlord-ryzen.tail0abc12.ts.net/mission/static/operate.html";
const DOCS = process.env.V131B_DOCS || "/home/ngom/fleet-workspaces/trellis-harness/docs/v1.3.0";
const OUT = process.env.V131B_OUT || path.join(os.tmpdir(), "v131b-gate");
const STATIC = path.resolve(import.meta.dirname, "../auxiliary/packages/mission/static");
fs.mkdirSync(OUT, { recursive: true });

const SENTS = [
  ["The mission is running on two machines.", 2183],
  ["The last step finished at three fifteen, and the report is saved in the shared folder.", 4621],
  ["Do you want me to start the next card now?", 2299],
];
const GAP_MS = 150;
const REPLY_MS = SENTS.reduce((n, [, ms]) => n + ms, 0) + GAP_MS * (SENTS.length - 1);
const ECHO_DBFS = -26;

// kind tail: the mic is silent while the reply plays, then hears its last words ("card now") `delay` ms after playback
// ended (negative: while the last sentence is still playing). kind echo / owner: `clips` reach the mic `delay` ms after
// speak().
const RUNS = [
  { name: "tail_+0.3", kind: "tail", delay: 300 },
  { name: "tail_+0.8", kind: "tail", delay: 800 },
  { name: "tail_+1.5", kind: "tail", delay: 1500 },
  { name: "tail_+2.2", kind: "tail", delay: 2200 },
  { name: "tail_+3.0", kind: "tail", delay: 3000 },
  { name: "tail_-0.6", kind: "tail", delay: -600 },
  { name: "echo_full", kind: "echo", delay: 250, clips: ["s1.wav", "s2.wav", "s3.wav"] },
  { name: "echo_cut", kind: "echo", delay: 0, clips: ["s1cut.wav"] },
  { name: "owner", kind: "owner", delay: 1500, clips: ["o1.wav"] },
  { name: "none", kind: "none", delay: 0, clips: [] },
];

// ---- fake mic WAV: -60 dBFS room floor, marker tones, speech at ECHO_DBFS (port of k60/mkwav.py, plus a second tone)
const SR = 48000;
const AT_S = 58; // where the speech (or the tail) starts in the file
const TONE1_BEFORE_S = { tail: 16, echo: 3, owner: 3, none: 3 };
// Tail runs only: a second tone just before playback should end. The fake mic's clock runs slow by a varying amount,
// so the stub holds its last sentence open until it hears this tone, then ends it (tone - end) = 450 ms or more later.
const tone2BeforeS = (run) => Math.max(run.delay / 1000 + 0.45, 0.6);
function loadWav(file) {
  const b = fs.readFileSync(file);
  let off = 12, rate = 0;
  while (b.toString("ascii", off, off + 4) !== "data") {
    if (b.toString("ascii", off, off + 4) === "fmt ") rate = b.readUInt32LE(off + 12);
    off += 8 + b.readUInt32LE(off + 4);
  }
  const n = b.readUInt32LE(off + 4) >> 1, ratio = SR / rate, out = new Float32Array(Math.floor(n * ratio));
  for (let i = 0; i < out.length; i++) out[i] = b.readInt16LE(off + 8 + 2 * Math.min(Math.floor(i / ratio), n - 1)) / 32768;
  return out;
}
function makeMic(run) {
  const clips = (run.kind === "tail" ? ["s3tail.wav"] : run.clips).map((f) => loadWav(path.join(DOCS, "k60", f)));
  const gap = Math.round((GAP_MS / 1000) * SR);
  const speech = new Float32Array(clips.reduce((n, c) => n + c.length, 0) + gap * Math.max(clips.length - 1, 0));
  let at = 0;
  for (const c of clips) { speech.set(c, at); at += c.length + gap; }
  let e = 0, voiced = 0;
  for (const x of speech) if (Math.abs(x) > 1e-3) { e += x * x; voiced++; }
  const gain = voiced ? 10 ** (ECHO_DBFS / 20) / Math.sqrt(e / voiced) : 0;
  const sig = new Float32Array(AT_S * SR + speech.length + 40 * SR);
  let seed = 60;
  const rand = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) + 1) / 4294967297;
  for (let i = 0; i < sig.length; i++) sig[i] = 0.001 * Math.sqrt(-2 * Math.log(rand())) * Math.cos(2 * Math.PI * rand());
  for (let i = 0; i < speech.length; i++) sig[AT_S * SR + i] += speech[i] * gain;
  const tone = (atS, lenS) => {
    for (let i = 0; i < lenS * SR; i++) sig[Math.round(atS * SR) + i] += 0.1 * Math.sin((2 * Math.PI * 1000 * i) / SR);
  };
  tone(AT_S - TONE1_BEFORE_S[run.kind], 0.3);
  if (run.kind === "tail") tone(AT_S - tone2BeforeS(run), 0.12); // shorter than the 250 ms barge-in counter
  const buf = Buffer.alloc(44 + 2 * sig.length);
  buf.write("RIFF", 0); buf.writeUInt32LE(36 + 2 * sig.length, 4); buf.write("WAVEfmt ", 8);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22); buf.writeUInt32LE(SR, 24); buf.writeUInt32LE(2 * SR, 28);
  buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34); buf.write("data", 36); buf.writeUInt32LE(2 * sig.length, 40);
  for (let i = 0; i < sig.length; i++) buf.writeInt16LE(Math.round(Math.max(-1, Math.min(1, sig[i])) * 32767), 44 + 2 * i);
  const file = path.join(OUT, `mic_${run.name}.wav`);
  fs.writeFileSync(file, buf);
  return file;
}

// ---- the echo guard as served to the page: the real module, plus a log line for every capture
function instrumentedEchoModule() {
  const src = fs.readFileSync(path.join(STATIC, "voice-echo.mjs"), "utf8");
  const marker = "export function createEchoGuard(";
  if (!src.includes(marker)) throw new Error("voice-echo.mjs no longer exports createEchoGuard");
  return src.replace(marker, "function __createEchoGuard(") + `
export function createEchoGuard(now) {
  const guard = __createEchoGuard(now);
  const seen = [];
  const between = (from, to) =>
    seen.filter((s) => s.startedAt <= to && (s.endedAt ?? Infinity) >= from).map((s) => s.text).join(" ");
  const best = (t, heard) => {
    const a = normalize(t), b = normalize(heard);
    if (!a.length || !b.length) return 0;
    let top = similarity(a, b);
    for (let i = 0; i + a.length <= b.length; i++) top = Math.max(top, similarity(a, b.slice(i, i + a.length)));
    return +top.toFixed(2);
  };
  return {
    ...guard,
    audible(text) {
      const span = { text, startedAt: now(), endedAt: null };
      seen.push(span);
      const close = guard.audible(text);
      return () => { span.endedAt ??= now(); close(); };
    },
    capture(startAt, queued, ...rest) {
      const check = guard.capture(startAt, queued, ...rest);
      const barged = queued !== null;
      const heard = between(startAt - (barged ? 5000 : 3000), startAt);
      const inHold = !barged && between(startAt - 2000, startAt) !== "";
      return (transcript) => {
        const dropped = check(transcript);
        const row = { startAt: Math.round(startAt), barged, inHold, heardLen: heard.length,
          similarity: best(transcript, heard), transcript, dropped };
        (window.__echoLog ??= []).push(row);
        window.__v131log?.("echo " + JSON.stringify(row));
        return dropped;
      };
    },
  };
}
`;
}

// ---- in the page, before any of its scripts
const init = ({ SENTS, GAP_MS }) => {
  const L = (window.__gateLog = []);
  const push = (ev, x = {}) => {
    L.push({ t: Math.round(performance.now()), ev, ...x });
    if (ev !== "lvl") try { window.__v131log?.(ev + " " + JSON.stringify(x).slice(0, 200)); } catch {}
  };
  const dur = new Map(SENTS);
  const last = SENTS.at(-1)[0];
  const q = []; let cur = null; let timer = null;
  const next = () => {
    if (cur || !q.length) return;
    cur = q.shift();
    push("synth.start", { text: cur.text });
    try { cur.onstart?.({ type: "start" }); } catch (e) { push("err", { m: "onstart " + e }); }
    const began = performance.now();
    const tick = () => {
      const end = (cur.text === last && window.__gateEndAt) || began + (dur.get(cur.text) ?? 2000);
      if (performance.now() < end) { timer = setTimeout(tick, Math.min(25, end - performance.now())); return; }
      const u = cur; cur = null; push("synth.end", { text: u.text });
      try { u.onend?.({ type: "end" }); } catch (e) { push("err", { m: String(e) }); }
      timer = setTimeout(next, GAP_MS);
    };
    tick();
  };
  const stub = {
    get speaking() { return !!cur; }, get pending() { return q.length > 0; }, paused: false,
    getVoices: () => [{ lang: "en-US", name: "gate stub", voiceURI: "gate", default: true, localService: true }],
    speak(u) { q.push(u); next(); },
    cancel() {
      if (!cur && !q.length) return;
      push("synth.cancel", { playing: cur ? cur.text : null, queued: q.length });
      clearTimeout(timer);
      const all = (cur ? [cur] : []).concat(q.splice(0)); cur = null;
      for (const u of all) { try { u.onerror?.({ type: "error", error: "interrupted" }); } catch {} }
    },
    pause() {}, resume() {}, addEventListener() {}, removeEventListener() {}, onvoiceschanged: null,
  };
  Object.defineProperty(window, "speechSynthesis", { value: stub, configurable: true });
  const WS = window.WebSocket;
  window.__gateSockets = [];
  window.WebSocket = class extends WS {
    constructor(...a) {
      super(...a);
      if (String(a[0]).includes("/voice")) window.__gateSockets.push(this);
    }
  };
  const md = navigator.mediaDevices; const gum = md.getUserMedia.bind(md);
  md.getUserMedia = async (c) => {
    const s = await gum(c); push("gum");
    const ac = new AudioContext(); const an = ac.createAnalyser(); an.fftSize = 2048;
    ac.createMediaStreamSource(s).connect(an); const buf = new Float32Array(2048);
    setInterval(() => {
      an.getFloatTimeDomainData(buf); let e = 0; for (const x of buf) e += x * x;
      const db = 10 * Math.log10(e / buf.length + 1e-12); if (db > -50) push("lvl", { db: Math.round(db) });
    }, 32);
    return s;
  };
  let V;
  Object.defineProperty(window, "vad", { configurable: true, get: () => V, set: (v) => {
    V = v; const orig = v?.MicVAD?.new?.bind(v.MicVAD); if (!orig) return;
    v.MicVAD.new = (o) => orig({ ...o,
      onSpeechStart: () => { push("vad.start"); return o.onSpeechStart?.(); },
      onVADMisfire: () => { push("vad.misfire"); return o.onVADMisfire?.(); },
      onSpeechEnd: (a) => { push("vad.end", { ms: Math.round(a.length / 16) }); return o.onSpeechEnd?.(a); } });
  } });
};

let live = null; // the open browser, so a signal can still close the voice socket with a close frame
async function closeBrowser() {
  if (!live) return;
  const { browser, page } = live; live = null;
  try {
    await page.evaluate(() => { for (const s of window.__gateSockets || []) try { s.close(1000); } catch {} });
    await page.waitForTimeout(800);
  } catch {}
  await browser.close().catch(() => {});
}
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => void closeBrowser().then(() => process.exit(2)));

class Unmeasured extends Error {}

async function history(page) {
  try {
    const res = await page.request.get(new URL("/mission/api/assist?screen=operate", PAGE_URL).href);
    const { messages = [] } = await res.json();
    const out = [];
    let agent = null;
    for (const m of messages) {
      if (m.role === "agent") agent = m;
      else if (m.role === "owner" && agent) {
        const afterS = (new Date(m.at) - new Date(agent.at)) / 1000;
        if (afterS >= 0 && afterS <= 10)
          out.push({ at: m.at, afterS, owner: String(m.text).slice(0, 160), replyEnd: String(agent.text).trim().split(/\s+/).slice(-6).join(" ") });
      }
    }
    return { messages: messages.length, ownerWithin10s: out };
  } catch (e) {
    return { error: String(e) };
  }
}

async function measure(run) {
  const wav = makeMic(run);
  const t0 = Date.now();
  const lines = [];
  const log = (...a) => lines.push(String(Date.now() - t0).padStart(6) + "ms " + a.join(" "));
  const browser = await chromium.launch({ executablePath: CHROME, handleSIGINT: false, handleSIGTERM: false,
    args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream",
      `--use-file-for-fake-audio-capture=${wav}%noloop`, "--autoplay-policy=no-user-gesture-required"] });
  const ctx = await browser.newContext({ serviceWorkers: "block" });
  const page = await ctx.newPage();
  live = { browser, page };
  const posts = [], frames = [];
  try {
    await ctx.grantPermissions(["microphone"], { origin: new URL(PAGE_URL).origin });
    await ctx.exposeFunction("__v131log", (s) => log("page", s));
    await ctx.addInitScript(init, { SENTS, GAP_MS });
    page.on("websocket", (ws) => {
      if (!ws.url().includes("/voice")) return;
      ws.on("framesent", (f) => { const s = String(f.payload); frames.push({ ms: Date.now() - t0, dir: "->", s: s.slice(0, 80) }); log("ws ->", s.slice(0, 80)); });
      ws.on("framereceived", (f) => { const s = String(f.payload); frames.push({ ms: Date.now() - t0, dir: "<-", s: s.slice(0, 400) }); log("ws <-", s.slice(0, 240)); });
      ws.on("close", () => { frames.push({ ms: Date.now() - t0, dir: "x", s: "" }); log("ws CLOSED"); });
    });
    await page.route("**/mission/api/assist**", (route) => {
      const req = route.request();
      if (req.method() !== "POST") return route.continue();
      posts.push(req.postData() || "");
      log("INTERCEPTED chat POST (not sent):", (req.postData() || "").slice(0, 240));
      return route.fulfill({ status: 202, contentType: "application/json", body: "{}" });
    });
    const served = {
      "voice.mjs": fs.readFileSync(path.join(STATIC, "voice.mjs")),
      "voice-player.mjs": fs.readFileSync(path.join(STATIC, "voice-player.mjs")),
      "voice-echo.mjs": instrumentedEchoModule(),
    };
    const routed = new Set();
    for (const [f, body] of Object.entries(served))
      await page.route((u) => u.pathname === "/mission/static/" + f, (route) => { routed.add(f);
        return route.fulfill({ status: 200, contentType: "text/javascript", body }); });
    await page.goto(PAGE_URL, { waitUntil: "domcontentloaded" });
    const talk = page.locator(".assist-voice-talk").first();
    await talk.waitFor({ state: "visible", timeout: 60000 });
    await talk.click();
    const readyBy = Date.now() + 45000;
    while (!frames.some((f) => f.dir === "<-" && f.s.includes('"ready"'))) {
      if (frames.some((f) => f.dir === "x") || Date.now() > readyBy) throw new Unmeasured("voice socket never became ready");
      await page.waitForTimeout(200);
    }
    if (!routed.has("voice.mjs") || !routed.has("voice-echo.mjs")) throw new Unmeasured("the page did not load this worktree's voice files");

    const findTone = async (after, byMs) => {
      const by = Date.now() + byMs;
      while (Date.now() < by) {
        const t = await page.evaluate((a) => window.__gateLog.find((x) => x.ev === "lvl" && x.t > a && x.db > -40)?.t ?? null, after);
        if (t !== null) return t;
        await page.waitForTimeout(50);
      }
      throw new Unmeasured(`no marker tone after page ms ${after}`);
    };
    const tone1 = await findTone(0, 75000);
    const speechAt = tone1 + TONE1_BEFORE_S[run.kind] * 1000; // page ms at which the file's speech should play
    const beforeSpeech = run.kind === "tail" ? REPLY_MS + run.delay : run.delay;
    const wait = await page.evaluate(({ at, SENTS, hold }) => {
      if (hold) window.__gateEndAt = Infinity;
      const wait = at - performance.now();
      if (wait < 300) return wait;
      setTimeout(() => {
        window.__gateSpeakAt = performance.now();
        for (const [t] of SENTS) window.speechSynthesis.speak(new SpeechSynthesisUtterance(t));
      }, wait);
      return wait;
    }, { at: speechAt - beforeSpeech, SENTS, hold: run.kind === "tail" });
    if (wait < 300) throw new Unmeasured(`too late to schedule the reply (${Math.round(wait)} ms)`);
    let tone2 = null;
    if (run.kind === "tail") {
      tone2 = await findTone(tone1 + 8000, wait + 40000);
      await page.evaluate((end) => { window.__gateEndAt = end; }, tone2 + tone2BeforeS(run) * 1000 - run.delay);
      await page.waitForTimeout(tone2BeforeS(run) * 1000 + 16000);
    } else {
      await page.waitForTimeout(wait + run.delay + REPLY_MS + 14000);
    }

    const got = await page.evaluate(() => ({ log: window.__gateLog, speakAt: window.__gateSpeakAt, echo: window.__echoLog || [] }));
    const chatHistory = await history(page);
    await closeBrowser();

    const rel = (t) => Math.round(t - got.speakAt);
    const cancel = got.log.find((e) => e.ev === "synth.cancel");
    const lastEnd = got.log.findLast((e) => e.ev === "synth.end" && e.text === SENTS.at(-1)[0]);
    let landedMs = null;
    if (run.kind === "tail") {
      const onset = got.log.find((e) => e.ev === "lvl" && e.t > tone2 + 350 && e.db > -35);
      const end = lastEnd?.t ?? tone2 + tone2BeforeS(run) * 1000 - run.delay;
      if (onset) landedMs = Math.round(onset.t - end);
    }
    const utts = frames.filter((f) => f.dir === "->" && f.s.includes('"utt"')).length;
    const heard = frames.filter((f) => f.dir === "<-" && f.s.includes('"text"')).map((f) => { try { return JSON.parse(f.s).text; } catch { return f.s; } });
    const res = {
      name: run.name, kind: run.kind, askedMs: run.delay, landedMs, utts, heard, captures: got.echo,
      posts: posts.map((p) => { try { return JSON.parse(p).text ?? p; } catch { return p; } }),
      cancel: cancel ? { atMs: rel(cancel.t), playing: cancel.playing, queued: cancel.queued } : null,
      chatHistory, events: got.log.filter((e) => e.ev !== "lvl").map((e) => ({ ...e, t: rel(e.t) })),
    };
    fs.writeFileSync(path.join(OUT, `run_${run.name}.json`), JSON.stringify(res, null, 1));
    return res;
  } finally {
    await closeBrowser();
    fs.writeFileSync(path.join(OUT, `log_${run.name}.txt`), lines.join("\n") + "\n");
  }
}

function failures(res) {
  const out = [];
  const posted = res.posts.map((p) => JSON.stringify(p)).join(", ");
  if (res.kind === "owner") {
    if (res.posts.length !== 1) out.push(`owner interruption posted ${res.posts.length} times, expected 1`);
    else if (!/wait|stop/i.test(res.posts[0])) out.push(`owner run posted something else: ${posted}`);
    if (!res.cancel) out.push("owner interruption did not cut the reply");
    return out;
  }
  if (res.posts.length) out.push(`${res.kind === "none" ? "control" : "the agent's own reply"} was posted as the owner's turn: ${posted}`);
  if (res.cancel) out.push(`reply cut with no owner speech: synth.cancel at +${res.cancel.atMs} ms during "${res.cancel.playing}"`);
  return out;
}

async function probeSlot() {
  const { stdout } = await promisify(execFile)(process.execPath, [path.join(DOCS, "k63/wsprobe.mjs"), "quick"], { timeout: 45000 });
  return stdout.includes('"ready"');
}

const wanted = process.argv.slice(2);
const runs = wanted.length ? RUNS.filter((r) => wanted.includes(r.name)) : RUNS;
if (!runs.length || (wanted.length && runs.length !== wanted.length)) {
  console.error(`unknown run; known: ${RUNS.map((r) => r.name).join(" ")}`);
  process.exit(2);
}
const rows = [];
let failed = 0, unmeasured = 0;
for (const run of runs) {
  if (!(await probeSlot().catch(() => false))) {
    console.log(`UNMEASURED ${run.name}: Ryzen's voice server gave no free slot (wsprobe quick)`);
    unmeasured++;
    break;
  }
  let res = null, why = "";
  for (let attempt = 1; attempt <= 3 && !res; attempt++) {
    try {
      const r = await measure(run);
      if (run.kind === "tail" && (r.utts === 0 || r.landedMs === null)) why = "the tail never became an utterance";
      else if (run.kind === "tail" && Math.abs(r.landedMs - run.delay) > 350) why = `the tail landed ${r.landedMs} ms after playback end, asked ${run.delay}`;
      else res = r;
    } catch (e) {
      why = e instanceof Unmeasured ? e.message : String(e?.stack || e);
    }
    if (!res) console.log(`  retry ${run.name} (attempt ${attempt}): ${why}`);
    if (!res) await new Promise((r) => setTimeout(r, 3000));
  }
  if (!res) { console.log(`UNMEASURED ${run.name}: ${why}`); unmeasured++; continue; }
  const bad = failures(res);
  if (bad.length) failed++;
  console.log(`${bad.length ? "FAIL" : "PASS"} ${run.name}${bad.map((b) => "\n     " + b).join("")}`);
  const c = res.captures.at(-1);
  rows.push(`| ${run.name} | ${res.landedMs ?? "-"} | ${res.utts ? "yes" : "no"} | ${res.heard.map((t) => `"${t}"`).join(" / ") || "-"} | ${c ? c.barged : "-"} | ${c ? c.inHold : "-"} | ${c ? c.similarity : "-"} | ${res.posts.length ? res.posts.map((p) => `YES "${p.split("\n").at(-1)}"`).join(" / ") : "no"} | ${res.cancel ? `+${res.cancel.atMs} ms, "${(res.cancel.playing || "").slice(0, 28)}"` : "no"} | ${bad.length ? "FAIL" : "PASS"} |`);
  if (run === runs[0] && res.chatHistory) console.log("  chat history:", JSON.stringify(res.chatHistory));
}
const table = ["| run | tail landed (ms after end) | utt | STT heard | barged | inHold | similarity | posted | synth.cancel | verdict |",
  "|---|---|---|---|---|---|---|---|---|---|", ...rows].join("\n");
fs.writeFileSync(path.join(OUT, "table.md"), table + "\n");
console.log("\n" + table);
const code = failed ? 1 : unmeasured ? 2 : 0;
console.log(`\n${runs.length} runs, ${failed} failed, ${unmeasured} unmeasured -> exit ${code}`);
process.exit(code);
