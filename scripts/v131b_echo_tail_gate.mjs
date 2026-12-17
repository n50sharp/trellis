// v1.3.1 echo-TAIL repro harness (card t_22447816). Reproduction only: no product code is changed.
// Adapted from docs/v1.3.0/k63/echo_e2e.mjs (harness repo): real Agent Chat page in headless Chromium against the
// Ryzen overlord (real STT), fake mic = lead silence + marker tone + the reply's echo (-26 dBFS) + a TAIL (the
// reply's last words) D seconds after the reply's nominal playback end. speechSynthesis is a stub that "speaks"
// each sentence for its WAV length. Chat POSTs are intercepted and never sent.
//   (a) K63's 3-sentence reply, real STT, echo at -26 dBFS
//   (b) tail WAV at 0.3 / 0.8 / 1.5 / 2.2 / 3.0 s after nominal playback end (one browser per delay, one at a time)
//   (c) guard instrumented: this worktree's voice.mjs is served as-is, voice-echo.mjs is served through a PATCHED
//       COPY (built in memory, the file on disk is untouched) that logs every capture into window.__echoLog;
//       every synth.cancel is logged with its offset from speak() and the sentence that was playing
//   (d) GET /mission/api/assist?screen=operate (page.request) after each run: owner messages starting <=10 s after an
//       agent message, compared with the last words of the reply
// usage: node scripts/v131b_echo_tail_gate.mjs [--delays 0.3,0.8,1.5,2.2,3.0] [--url <operate.html>] [--out <dir>]
// env: FIXTURES=<dir with s1.wav s2.wav s3.wav s3tail.wav> (default: harness repo docs/v1.3.0/k60)
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire("/home/ngom/.npm/_npx/e41f203b7505f1fb/node_modules/");
const { chromium } = require("playwright-core");
const HERE = path.dirname(fileURLToPath(import.meta.url));
const STATIC = path.resolve(HERE, "../aux/packages/mission/static");
const arg = (n, d) => { const i = process.argv.indexOf("--" + n); return i > 0 ? process.argv[i + 1] : d; };
const PAGE_URL = arg("url", "https://trellis-overlord-ryzen.taile6e66b.ts.net/mission/static/operate.html");
const DELAYS = arg("delays", "0.3,0.8,1.5,2.2,3.0").split(",").map(Number);
const OUT = arg("out", path.join(process.env.TMPDIR || "/tmp", "v131b_echo_tail"));
const FIX = process.env.FIXTURES || "/home/ngom/fleet-workspaces/trellis-harness/docs/v1.3.0/k60";
const CHROME = "/home/ngom/.cache/ms-playwright/chromium-1243/chrome-linux64/chrome";
fs.mkdirSync(OUT, { recursive: true });

const SENTS = [ // K63's reply: sentence, WAV duration ms
  ["The mission is running on two machines.", 2183, "s1.wav"],
  ["The last step finished at three fifteen, and the report is saved in the shared folder.", 4621, "s2.wav"],
  ["Do you want me to start the next card now?", 2299, "s3.wav"],
];
const GAP_MS = 150, REPLY_MS = SENTS.reduce((a, s) => a + s[1], 0) + GAP_MS * (SENTS.length - 1); // 9403
const ECHO_DELAY_MS = 250; // echo reaches the mic this long after speak() (K63 "-26 dBFS, 250 ms")
const LEAD_S = 45, TONE_BEFORE_S = 3, LEVEL_DBFS = -26, SR = 48000;
const LAST_WORDS = "start the next card now";

// ---------- fake-mic WAV (pure node; same recipe as k60/mkwav.py) ----------
function loadWav(p) { // 16-bit mono PCM, any rate -> float at 48 kHz (linear resample)
  const b = fs.readFileSync(p); let o = 12, rate = 22050, data = null;
  while (o + 8 <= b.length) { const id = b.toString("ascii", o, o + 4), n = b.readUInt32LE(o + 4);
    if (id === "fmt ") rate = b.readUInt32LE(o + 12); if (id === "data") { data = b.subarray(o + 8, o + 8 + n); break; } o += 8 + n + (n & 1); }
  const f = new Float32Array(data.length / 2); for (let i = 0; i < f.length; i++) f[i] = data.readInt16LE(i * 2) / 32768;
  const r = SR / rate, out = new Float32Array(Math.floor(f.length * r));
  for (let i = 0; i < out.length; i++) out[i] = f[Math.min(Math.floor(i / r), f.length - 1)];
  return out;
}
function toLevel(x) { let s = 0, n = 0; for (const v of x) if (Math.abs(v) > 1e-3) { s += v * v; n++; }
  const g = 10 ** (LEVEL_DBFS / 20) / Math.sqrt(s / n); return x.map((v) => Math.max(-1, Math.min(1, v * g))); }
let seed = 60; const rnd = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296;
const gauss = () => Math.sqrt(-2 * Math.log(rnd() + 1e-12)) * Math.cos(2 * Math.PI * rnd());
function buildWav(tailDelayS, outPath) {
  const parts = SENTS.map(([, , f]) => loadWav(path.join(FIX, f)));
  const gap = Math.floor(GAP_MS / 1000 * SR), len = parts.reduce((a, p) => a + p.length, 0) + gap * 2;
  const reply = new Float32Array(len); let o = 0; for (const p of parts) { reply.set(p, o); o += p.length + gap; }
  const rep = toLevel(reply), tail = toLevel(loadWav(path.join(FIX, "s3tail.wav")));
  // page's nominal playback end = speak() + REPLY_MS; echo of the reply starts ECHO_DELAY_MS after speak()
  const echoStart = Math.floor(LEAD_S * SR), natEnd = echoStart + Math.floor((REPLY_MS - ECHO_DELAY_MS) / 1000 * SR);
  const tailStart = natEnd + Math.floor(tailDelayS * SR), total = tailStart + tail.length + 8 * SR;
  const sig = new Float32Array(total); for (let i = 0; i < total; i++) sig[i] = gauss() * 10 ** (-60 / 20);
  const toneAt = Math.floor((LEAD_S - TONE_BEFORE_S) * SR);
  for (let i = 0; i < 0.3 * SR; i++) sig[toneAt + i] += 0.1 * Math.sin(2 * Math.PI * 1000 * i / SR);
  rep.forEach((v, i) => { sig[echoStart + i] += v; }); tail.forEach((v, i) => { sig[tailStart + i] += v; });
  const pcm = Buffer.alloc(total * 2); for (let i = 0; i < total; i++) pcm.writeInt16LE(Math.round(Math.max(-1, Math.min(1, sig[i])) * 32767), i * 2);
  const h = Buffer.alloc(44); h.write("RIFF", 0); h.writeUInt32LE(36 + pcm.length, 4); h.write("WAVEfmt ", 8); h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22); h.writeUInt32LE(SR, 24); h.writeUInt32LE(SR * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write("data", 36); h.writeUInt32LE(pcm.length, 40);
  fs.writeFileSync(outPath, Buffer.concat([h, pcm]));
  return { tailMs: Math.round(tail.length / SR * 1000), tailStartFileS: tailStart / SR };
}

// ---------- (c) instrumented copy of voice-echo.mjs (in memory; every replace must match or we abort) ----------
function patchedEcho() {
  let s = fs.readFileSync(path.join(STATIC, "voice-echo.mjs"), "utf8");
  const sub = (from, to) => { if (!s.includes(from)) throw new Error("voice-echo.mjs changed, patch anchor missing: " + from.slice(0, 50)); s = s.replace(from, to); };
  sub("      const t = now();\n      spans = spans.filter(", "      const t = now(); window.__echoLog?.push({ ev: \"audible\", text: text.slice(0, 40), at: t, perf: Math.round(performance.now()) });\n      spans = spans.filter(");
  sub("        span.endedAt ??= now();\n", "        if (span.endedAt === null) window.__echoLog?.push({ ev: \"audible.end\", text: text.slice(0, 40), at: now(), perf: Math.round(performance.now()) });\n        span.endedAt ??= now();\n");
  sub("      return (transcript) => {\n        const chars = normalize(transcript);", "      const __inner = (transcript) => {\n        const chars = normalize(transcript);");
  sub("normalize([heard, ...queued].join(\" \")));\n      };\n", `normalize([heard, ...queued].join(" ")));
      };
      const perfAtCapture = Math.round(performance.now());
      return (transcript) => {
        const r = __inner(transcript);
        const a = normalize(transcript), b = normalize(heard);
        const whole = a.length && b.length ? similarity(a, b) : 0;
        let win = 0; if (a.length >= MIN_FRAGMENT_LENGTH) for (let i = 0; i <= b.length - a.length; i++) win = Math.max(win, similarity(a, b.slice(i, i + a.length)));
        const e = { ev: "capture", startAt, barged, inHold, heardLen: heard.length, similarity: +Math.max(whole, win).toFixed(3),
          simWhole: +whole.toFixed(3), simWindow: +win.toFixed(3), shortPhrase: a.length ? isShortPhrase(a) : null,
          transcript, dropped: r, perfAtCapture, perfAtTranscript: Math.round(performance.now()) };
        window.__echoLog?.push(e); try { window.__v131log?.("echoLog " + JSON.stringify(e)); } catch {}
        return r;
      };
`);
  return Buffer.from(s);
}

// ---------- page init: speech stub + instrumentation (K63 init + cancel offsets + ws tx/rx) ----------
const init = (SENTS) => {
  window.__echoLog = []; const L = (window.__k60log = []);
  const T = () => Math.round(performance.now());
  const push = (ev, x = {}) => { L.push({ t: T(), ev, ...x });
    if (ev !== "lvl" && ev !== "p") try { window.__v131log?.(ev + " " + JSON.stringify(x).slice(0, 220)); } catch {} };
  const dur = new Map(SENTS.map(([t, d]) => [t, d]));
  const q = []; let cur = null; let timer = null;
  const next = () => {
    if (cur || !q.length) return;
    cur = q.shift(); push("synth.start", { text: cur.text.slice(0, 40) });
    try { cur.onstart?.({ type: "start" }); } catch (e) { push("err", { m: "onstart " + e }); }
    timer = setTimeout(() => { const u = cur; cur = null; push("synth.end", { text: u.text.slice(0, 40) });
      try { u.onend?.({ type: "end" }); } catch (e) { push("err", { m: String(e) }); }
      timer = setTimeout(next, 150); }, dur.get(cur.text) ?? 2000);
  };
  const stub = {
    get speaking() { return !!cur; }, get pending() { return q.length > 0; }, paused: false,
    getVoices: () => [{ lang: "en-US", name: "stub", voiceURI: "stub", default: true, localService: true }],
    speak(u) { push("synth.speak", { text: String(u.text).slice(0, 40) }); q.push(u); next(); },
    cancel() { // (c) every cancel: offset from speak() and the sentence that was playing
      push("synth.cancel", { off: window.__k60speakAt ? Math.round(performance.now() - window.__k60speakAt) : null, playing: cur ? cur.text.slice(0, 40) : null, queued: q.length });
      clearTimeout(timer); const all = (cur ? [cur] : []).concat(q.splice(0)); cur = null;
      for (const u of all) { try { u.onerror?.({ type: "error", error: "interrupted" }); } catch {} }
    },
    pause() {}, resume() {}, addEventListener() {}, removeEventListener() {}, onvoiceschanged: null,
  };
  Object.defineProperty(window, "speechSynthesis", { value: stub, configurable: true });
  const WS = window.WebSocket;
  window.WebSocket = class extends WS {
    constructor(...a) { super(...a); const u = String(a[0]);
      this.addEventListener("close", (e) => push("ws.close", { url: u.slice(-30), code: e.code, reason: e.reason }));
      this.addEventListener("message", (e) => { try { const j = JSON.parse(String(e.data)); if (j.t === "text" || j.t === "error") push("ws.rx", { mt: j.t, id: j.id, text: j.text, msg: j.message }); } catch {} }); }
    send(d) { try { const j = typeof d === "string" ? JSON.parse(d) : null; if (j && j.t === "utt") push("ws.tx.utt", { id: j.id, bytes: String(j.pcm16 || "").length }); } catch {} return super.send(d); }
  };
  const md = navigator.mediaDevices; const gum = md.getUserMedia.bind(md);
  md.getUserMedia = async (c) => { const s = await gum(c); window.__k60gum = performance.now(); push("gum");
    try { const ac = new AudioContext(); const an = ac.createAnalyser(); an.fftSize = 2048; ac.createMediaStreamSource(s).connect(an); const buf = new Float32Array(2048);
      setInterval(() => { an.getFloatTimeDomainData(buf); let e = 0; for (const x of buf) e += x * x;
        const db = 10 * Math.log10(e / buf.length + 1e-12); if (db > -50) push("lvl", { db: Math.round(db) }); }, 32); } catch (e) { push("err", { m: "analyser " + e }); }
    return s; };
  let V;
  Object.defineProperty(window, "vad", { configurable: true, get: () => V, set: (v) => {
    V = v; const orig = v?.MicVAD?.new?.bind(v.MicVAD); if (!orig) return;
    v.MicVAD.new = (o) => { const w = { ...o };
      w.onFrameProcessed = (p, f) => { if (p?.isSpeech >= 0.3) push("p", { p: +p.isSpeech.toFixed(2) }); return o.onFrameProcessed?.(p, f); };
      w.onSpeechStart = () => { push("vad.start"); return o.onSpeechStart?.(); };
      w.onSpeechRealStart = () => { push("vad.realstart"); return o.onSpeechRealStart?.(); };
      w.onVADMisfire = () => { push("vad.misfire"); return o.onVADMisfire?.(); };
      w.onSpeechEnd = (a) => { push("vad.end", { ms: Math.round(a.length / 16) }); return o.onSpeechEnd?.(a); };
      return orig(w); };
  } });
};

// ---------- one run ----------
async function runOne(delayS) {
  const tag = "tail_" + String(delayS).replace(".", "p");
  const wav = path.join(OUT, tag + ".wav"); const wi = buildWav(delayS, wav);
  const t0 = Date.now(), node = [];
  const log = (...a) => { const l = String(Date.now() - t0).padStart(6) + "ms " + a.join(" "); node.push(l); console.log(`[${tag}] ` + l); };
  const browser = await chromium.launch({ executablePath: CHROME, args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream",
    `--use-file-for-fake-audio-capture=${wav}%noloop`, "--autoplay-policy=no-user-gesture-required"] });
  const ctx = await browser.newContext({ serviceWorkers: "block" });
  await ctx.grantPermissions(["microphone"], { origin: new URL(PAGE_URL).origin });
  await ctx.exposeFunction("__v131log", (s) => log("page", s));
  await ctx.addInitScript(init, SENTS);
  const page = await ctx.newPage();
  const posts = [], frames = [];
  page.on("pageerror", (e) => log("pageerror", e.message));
  page.on("crash", () => log("PAGE CRASH"));
  page.on("websocket", (ws) => { if (!ws.url().includes("/voice")) return;
    ws.on("framesent", (f) => { const s = String(f.payload); const j = s.startsWith("{") ? JSON.parse(s) : {}; frames.push({ ms: Date.now() - t0, dir: "->", t: j.t, id: j.id }); });
    ws.on("close", () => frames.push({ ms: Date.now() - t0, dir: "x" }));
    ws.on("framereceived", (f) => frames.push({ ms: Date.now() - t0, dir: "<-", s: String(f.payload).slice(0, 300) })); });
  await page.route("**/mission/api/assist**", async (route) => { const req = route.request();
    if (req.method() === "POST") { posts.push({ ms: Date.now() - t0, body: req.postData() || "" }); log("INTERCEPTED chat POST (not sent):", (req.postData() || "").slice(0, 200));
      return route.fulfill({ status: 202, contentType: "application/json", body: "{}" }); }
    return route.continue(); });
  // this worktree's voice.mjs as-is; voice-echo.mjs = instrumented copy of this worktree's file
  const bodies = { "voice.mjs": fs.readFileSync(path.join(STATIC, "voice.mjs")), "voice-echo.mjs": patchedEcho() };
  const routed = [];
  for (const f of Object.keys(bodies)) await page.route((u) => u.pathname === "/mission/static/" + f, (r) => { routed.push(f); return r.fulfill({ status: 200, contentType: "text/javascript", body: bodies[f] }); });

  const before = await assist(page);
  await page.goto(PAGE_URL, { waitUntil: "domcontentloaded" });
  const talk = page.locator(".assist-voice-talk").first();
  await talk.waitFor({ state: "visible", timeout: 60000 }); await talk.click(); log("clicked Talk");
  const readyBy = Date.now() + 120000;
  while (!frames.some((f) => f.dir === "<-" && f.s?.includes('"ready"')) && Date.now() < readyBy) {
    if (frames.some((f) => f.dir === "x")) { log("NO READY: voice socket closed"); await browser.close(); return { tag, delayS, error: "no-ready (socket closed)" }; }
    await page.waitForTimeout(200); }
  if (!frames.some((f) => f.dir === "<-" && f.s?.includes('"ready"'))) { log("NO READY in 120 s"); await browser.close(); return { tag, delayS, error: "no-ready (timeout)" }; }
  const TONE_AT_S = LEAD_S - TONE_BEFORE_S; let toneT = null; const toneBy = Date.now() + 60000;
  while (toneT === null && Date.now() < toneBy) { toneT = await page.evaluate(() => { const e = window.__k60log.find((x) => x.ev === "lvl" && x.db > -40); return e ? e.t : null; }); if (toneT === null) await page.waitForTimeout(100); }
  log("tone at page ms", toneT);
  const sched = await page.evaluate(({ SENTS, toneT, TONE_AT_S, LEAD_S, ECHO_DELAY_MS }) => {
    if (toneT === null) return { ok: false, why: "no tone" };
    const at = toneT + (LEAD_S - TONE_AT_S) * 1000 - ECHO_DELAY_MS; const wait = at - performance.now();
    if (wait < 300) return { ok: false, wait };
    setTimeout(() => { window.__k60speakAt = performance.now(); for (const [t] of SENTS) window.speechSynthesis.speak(new SpeechSynthesisUtterance(t)); }, wait);
    return { ok: true, wait: Math.round(wait) };
  }, { SENTS, toneT, TONE_AT_S, LEAD_S, ECHO_DELAY_MS });
  log("schedule", JSON.stringify(sched));
  if (!sched.ok) { await browser.close(); return { tag, delayS, error: "schedule " + JSON.stringify(sched) }; }
  await page.waitForTimeout(sched.wait + REPLY_MS + delayS * 1000 + wi.tailMs + 12000);
  const pg = await page.evaluate(() => ({ k60: window.__k60log, echoLog: window.__echoLog, speakAt: window.__k60speakAt }));
  const after = await assist(page);
  await talk.click().catch(() => {}); await page.waitForTimeout(500);
  await browser.close();
  const res = analyse({ tag, delayS, wi, pg, posts, before, after, routed });
  res.node = node; fs.writeFileSync(path.join(OUT, `run_${tag}.json`), JSON.stringify({ ...res, k60: pg.k60, echoLog: pg.echoLog, speakAt: pg.speakAt, postsRaw: posts, assistRaw: { before, after }, wi }, null, 1));
  return res;
}

async function assist(page) { // (d) same cookies as the page (page.request shares the context's cookie jar)
  try { const r = await page.request.get(new URL("/mission/api/assist?screen=operate", PAGE_URL).href); const j = await r.json(); return j.messages || []; }
  catch (e) { return { error: String(e) }; }
}
const norm = (s) => String(s || "").toLowerCase().replace(/[^\p{L}\p{N} ]+/gu, " ").replace(/\s+/g, " ").trim();
function ownerAfterAgent(msgs) { // owner messages starting <= 10 s after an agent message, vs the reply's last words
  if (!Array.isArray(msgs)) return { error: msgs.error, list: [] };
  const list = [];
  for (const m of msgs) { if (m.role !== "owner") continue; const at = Date.parse(m.at);
    const prev = [...msgs].filter((a) => a.role === "agent" && Date.parse(a.at) <= at).sort((a, b) => Date.parse(b.at) - Date.parse(a.at))[0];
    if (!prev || at - Date.parse(prev.at) > 10000) continue;
    const t = norm(m.text), lw = LAST_WORDS.split(" ");
    list.push({ at: m.at, afterAgentMs: at - Date.parse(prev.at), text: m.text, matchesLastWords: lw.filter((w) => t.split(" ").includes(w)).length >= 2 || t.includes("card now") }); }
  return { total: msgs.length, list };
}

function analyse({ tag, delayS, wi, pg, posts, before, after, routed }) {
  const ev = pg.k60, sp = pg.speakAt, natEnd = sp + REPLY_MS; // nominal playback end (page perf ms)
  const rel = (t) => Math.round(t - natEnd);
  const cancels = ev.filter((e) => e.ev === "synth.cancel" && e.off !== null).map((e) => ({ off: e.off, playing: e.playing, queued: e.queued }));
  const cancelAt = ev.find((e) => e.ev === "synth.cancel" && e.playing)?.t ?? null;
  const synthEnd = ev.filter((e) => e.ev === "synth.end").map((e) => e.text);
  const utts = ev.filter((e) => e.ev === "ws.tx.utt");
  const rxText = ev.filter((e) => e.ev === "ws.rx" && e.mt === "text");
  const caps = pg.echoLog.filter((e) => e.ev === "capture"); // in transcript-arrival order (== utt order, STT is serial)
  // VAD segments in order: the i-th vad.end is the i-th utt. start = last vad.start before that end.
  const vs = ev.filter((e) => e.ev === "vad.start"), ve = ev.filter((e) => e.ev === "vad.end");
  const segs = ve.map((e) => { const st = [...vs].reverse().find((s) => s.t <= e.t); return { startRel: st ? rel(st.t) : null, endRel: rel(e.t), ms: e.ms }; });
  const tailStartRel = Math.round(delayS * 1000); // nominal: tail audio starts here relative to nominal playback end
  const norm2 = (s) => norm(s);
  const mapped = caps.map((c, i) => {
    const heard = rxText.find((x) => x.id === utts[i]?.id)?.text ?? c.transcript ?? null;
    const seg = segs[i] ?? null;
    // the tail has its OWN utt only if that segment began at/after the tail's nominal start (-200 ms VAD pad/misc)
    const own = !!seg && seg.startRel !== null && seg.startRel >= tailStartRel - 200;
    const endsWithTail = /card now\W+card now\W*$/i.test(String(heard || "").trim());
    return { utt: utts[i]?.id ?? null, sentRelNatEndMs: utts[i] ? rel(utts[i].t) : null, seg, ownTailUtt: own, heard, barged: c.barged, inHold: c.inHold,
      heardLen: c.heardLen, similarity: c.similarity, simWhole: c.simWhole, simWindow: c.simWindow, shortPhrase: c.shortPhrase, dropped: c.dropped,
      posted: posts.some((p) => norm2(p.body ?? JSON.stringify(p)).includes(norm2(c.transcript))), tailMergedIntoReplySegment: !own && endsWithTail };
  });
  const tailRow = mapped.find((m) => m.ownTailUtt) ?? null;
  // mic level (after Chrome's processing) > -50 dBFS, contiguous blocks, rel to nominal playback end: where the echo and the tail REALLY landed
  const micBlocks = []; for (const e of ev.filter((x) => x.ev === "lvl" && x.t > sp - 3000)) { const b = micBlocks[micBlocks.length - 1];
    if (b && e.t - b[1] < 400) b[1] = e.t; else micBlocks.push([e.t, e.t]); }
  return { tag, delayS, tailMs: wi.tailMs, routed: [...new Set(routed)], replyMs: REPLY_MS, cancelRelNatEndMs: cancelAt ? rel(cancelAt) : null,
    cancels, synthEnd, segments: segs, micBlocksRelNatEndMs: micBlocks.map(([a, b]) => [rel(a), rel(b)]), uttCount: utts.length, postsCount: posts.length, captures: mapped, tailRow,
    assist: { before: Array.isArray(before) ? before.length : before, after: Array.isArray(after) ? after.length : after, ownerAfterAgent: ownerAfterAgent(after) } };
}

// ---------- sweep ----------
const results = [];
const RE = arg("reanalyze", null);
if (RE) for (const d of DELAYS) { // offline: same analyse() over the saved raw page log, no browser
  const j = JSON.parse(fs.readFileSync(path.join(RE, `run_tail_${String(d).replace(".", "p")}.json`), "utf8"));
  results.push(analyse({ tag: j.tag, delayS: d, wi: j.wi, pg: { k60: j.k60, echoLog: j.echoLog, speakAt: j.speakAt }, posts: j.postsRaw, before: j.assistRaw.before, after: j.assistRaw.after, routed: j.routed }));
}
else for (const d of DELAYS) {
  console.log(`\n===== tail delay ${d}s ${new Date().toTimeString().slice(0, 8)} =====`);
  try { results.push(await runOne(d)); } catch (e) { console.log("RUN FAILED", e); results.push({ delayS: d, error: String(e) }); }
  await new Promise((r) => setTimeout(r, 3000));
}
const L = [];
L.push("| delay (s after nominal playback end) | utt frame for the tail? | what STT heard | barged? | inHold | similarity | posted? |", "|---|---|---|---|---|---|---|");
const row = (d, u, why) => `| ${d} | ${why} | "${u.heard}" | ${u.barged} | ${u.inHold} | ${u.similarity} (whole ${u.simWhole}, window ${u.simWindow}, shortPhrase ${u.shortPhrase}) | ${u.posted ? "**POSTED**" : "dropped (guard=" + u.dropped + ")"} |`;
for (const r of results) {
  if (r.error) { L.push(`| ${r.delayS} | RUN ERROR: ${r.error} | | | | | |`); continue; }
  if (r.tailRow) { L.push(row(r.delayS, r.tailRow, `**yes** (${r.tailRow.utt}, speech start +${r.tailRow.seg.startRel} ms, sent +${r.tailRow.sentRelNatEndMs} ms)`)); continue; }
  const c = r.captures[r.captures.length - 1];
  L.push(c ? row(r.delayS, c, `**no separate utt**: ${r.uttCount} utt total, VAD segs ${JSON.stringify(r.segments.map((x) => [x.startRel, x.endRel]))}; tail ${r.captures.some((x) => x.tailMergedIntoReplySegment) ? "MERGED into the reply's utt (STT ends 'card now card now')" : "not heard"}`) : `| ${r.delayS} | no utt at all | - | - | - | - | no |`);
}
L.push("", "Cancels, utt/segments and (d) assist history:", "", "| delay | synth.cancel (offset from speak, playing) | cancel vs nominal end | utts | chat POSTs | mic-level blocks (>-50 dBFS) rel nominal end, ms | owner msgs <=10s after an agent msg (of total; matching last words) |", "|---|---|---|---|---|---|---|");
for (const r of results) { if (r.error) continue;
  L.push(`| ${r.delayS} | ${r.cancels.map((c) => `+${c.off} ms (${(c.playing || "none").slice(0, 25)})`).join("; ") || "none"} | ${r.cancelRelNatEndMs} ms | ${r.uttCount} | ${r.postsCount} | ${JSON.stringify(r.micBlocksRelNatEndMs.filter((b) => b[1] > -3000))} | ${r.assist.ownerAfterAgent.list.length} of ${r.assist.after} (${r.assist.ownerAfterAgent.list.filter((m) => m.matchesLastWords).length} match) |`); }
fs.writeFileSync(path.join(OUT, "table.md"), L.join("\n") + "\n");
console.log("\n" + L.join("\n") + "\n\nartifacts: " + OUT);
