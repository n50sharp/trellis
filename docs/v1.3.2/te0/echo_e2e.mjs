// K60 echo reproduction (t_3ab95119). Real Ryzen Agent Chat page, headless Chromium, fake mic = lead silence + the
// TTS reply itself (the echo). The browser voice (speechSynthesis) is a stub that "speaks" each sentence for the
// exact length of its WAV, so voice.mjs sees the same speaking timeline the echo in the mic follows, DELAY ms later.
// Instrumentation only (no product code changed): VAD callbacks + mic level after Chrome's audio processing.
// The chat POST the transcript triggers is intercepted and NOT sent (no agent turn).
// usage: node echo_e2e.mjs <page url> <mic.wav> <lead_s> <delay_ms> <out.json>
import { createRequire } from "node:module";
import fs from "node:fs";
const require = createRequire("/home/ngom/.npm/_npx/e41f203b7505f1fb/node_modules/");
const { chromium } = require("playwright-core");
const [pageUrl, wav, leadS, delayMs, outPath] = process.argv.slice(2);
const SENTS = [
  ["The mission is running on two machines.", 2183],
  ["The last step finished at three fifteen, and the report is saved in the shared folder.", 4621],
  ["Do you want me to start the next card now?", 2299],
];
const t0 = Date.now();
const node = [];
const log = (...a) => { const l = String(Date.now() - t0).padStart(6) + "ms " + a.join(" "); node.push(l); console.log(l); };

const init = (SENTS) => {
  const L = (window.__k60log = []);
  const T = () => Math.round(performance.now());
  const push = (ev, x = {}) => { L.push({ t: T(), ev, ...x });
    // K63: mirror page events to the node log live, so a run killed mid-way still shows what the page saw.
    if (ev !== "lvl" && ev !== "p") try { window.__k63log?.(ev + " " + JSON.stringify(x).slice(0, 200)); } catch {} };
  // --- browser voice stub: sequential queue, per-sentence duration, 150 ms gap, cancel -> onerror "interrupted"
  const dur = new Map(SENTS);
  const q = []; let cur = null; let timer = null;
  const next = () => {
    if (cur || !q.length) return;
    cur = q.shift();
    push("synth.start", { text: cur.text.slice(0, 40) });
    // K63: real speechSynthesis fires onstart when audio begins; the v13p echo guard arms on it (voice.mjs u.onstart).
    try { cur.onstart?.({ type: "start" }); } catch (e) { push("err", { m: "onstart " + e }); }
    // PLAY_IN_PAGE spike: play the sentence through the page's own WebAudio output (as all three Hermes stacks do),
    // so Chrome's echo canceller has a far-end reference. Off by default (= speechSynthesis, outside the page).
    if (window.__k60wav) {
      const b64 = window.__k60wav[SENTS.findIndex(([t]) => t === cur.text)];
      if (b64) { const ac = (window.__k60ac ??= new AudioContext()); const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
        ac.decodeAudioData(bytes.buffer).then((buf) => { const s = ac.createBufferSource(); s.buffer = buf; s.connect(ac.destination); s.start();
          push("page.play", { ms: Math.round(buf.duration * 1000), ctx: ac.state }); window.__k60src = s; }).catch((e) => push("err", { m: "play " + e })); }
    }
    timer = setTimeout(() => {
      const u = cur; cur = null; push("synth.end", { text: u.text.slice(0, 40) });
      try { u.onend?.({ type: "end" }); } catch (e) { push("err", { m: String(e) }); }
      timer = setTimeout(next, 150);
    }, dur.get(cur.text) ?? 2000);
  };
  const stub = {
    get speaking() { return !!cur; }, get pending() { return q.length > 0; }, paused: false,
    getVoices: () => [{ lang: "en-US", name: "K60 stub", voiceURI: "k60", default: true, localService: true }],
    speak(u) { push("synth.speak", { text: String(u.text).slice(0, 40) }); q.push(u); next(); },
    cancel() {
      push("synth.cancel", { playing: cur ? cur.text.slice(0, 40) : null, queued: q.length });
      clearTimeout(timer); const all = (cur ? [cur] : []).concat(q.splice(0)); cur = null;
      for (const u of all) { try { u.onerror?.({ type: "error", error: "interrupted" }); } catch {} }
    },
    pause() {}, resume() {}, addEventListener() {}, removeEventListener() {}, onvoiceschanged: null,
  };
  Object.defineProperty(window, "speechSynthesis", { value: stub, configurable: true });
  // K63: log the voice socket's close code/reason (1013 E_BUSY = server already has MAX_VOICE_CONNECTIONS).
  const WS = window.WebSocket;
  window.WebSocket = class extends WS {
    constructor(...a) { super(...a); const u = String(a[0]);
      this.addEventListener("close", (e) => push("ws.close", { url: u.slice(-30), code: e.code, reason: e.reason, clean: e.wasClean }));
      this.addEventListener("error", () => push("ws.error", { url: u.slice(-30) })); }
  };
  // --- mic: time of capture start + level after Chrome's processing (echoCancellation/NS/AGC as voice.mjs asks)
  const md = navigator.mediaDevices; const gum = md.getUserMedia.bind(md);
  md.getUserMedia = async (c) => {
    const s = await gum(c); window.__k60gum = performance.now(); push("gum", { constraints: JSON.stringify(c) });
    try {
      const tr = s.getAudioTracks()[0]; push("track.settings", { s: JSON.stringify(tr.getSettings()) });
      const ac = new AudioContext(); const an = ac.createAnalyser(); an.fftSize = 2048;
      ac.createMediaStreamSource(s).connect(an); const buf = new Float32Array(2048);
      setInterval(() => { an.getFloatTimeDomainData(buf); let e = 0; for (const x of buf) e += x * x;
        const db = 10 * Math.log10(e / buf.length + 1e-12); if (db > -50) push("lvl", { db: Math.round(db) }); }, 32);
    } catch (e) { push("err", { m: "analyser " + e }); }
    return s;
  };
  // --- vad-web: wrap MicVAD.new callbacks (frames logged only when p >= 0.3)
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

const browser = await chromium.launch({ dumpio: true,
  logger: process.env.PWLOG ? { isEnabled: () => true, log: (n, s, m) => log("pw", n, String(m).slice(0, 300)) } : undefined,
  executablePath: "/home/ngom/.cache/ms-playwright/chromium-1243/chrome-linux64/chrome",
  args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream",
    `--use-file-for-fake-audio-capture=${wav}%noloop`, "--autoplay-policy=no-user-gesture-required"],
});
const ctx = await browser.newContext({ serviceWorkers: "block" });
await ctx.grantPermissions(["microphone"], { origin: new URL(pageUrl).origin });
await ctx.exposeFunction("__k63log", (s) => log("page", s));
await ctx.addInitScript(init, SENTS);
if (process.env.PLAY_IN_PAGE) {
  const wavs = ["s1.wav", "s2.wav", "s3.wav"].map((f) => fs.readFileSync(new URL(f, import.meta.url)).toString("base64"));
  await ctx.addInitScript((w) => { window.__k60wav = w; }, wavs);
}
const page = await ctx.newPage();
page.setDefaultTimeout(150000); // te0: Playwright 30 s defaults fail on a loaded box
const posts = []; const frames = []; const ui = [];
page.on("pageerror", (e) => log("pageerror", e.message));
page.on("crash", () => log("PAGE CRASH"));
page.on("close", () => log("PAGE CLOSE"));
page.on("framenavigated", (f) => { if (f === page.mainFrame()) log("NAV", f.url()); });
page.on("console", (m) => log("console", m.type(), m.text().slice(0, 200)));
page.on("requestfailed", (r) => log("reqfail", r.url().slice(0, 120), r.failure()?.errorText));
browser.on("disconnected", () => log("BROWSER DISCONNECTED"));
ctx.on("close", () => log("CONTEXT CLOSE"));
page.on("websocket", (ws) => {
  if (!ws.url().includes("/voice")) return;
  ws.on("framesent", (f) => { const s = String(f.payload); const j = s.startsWith("{") ? JSON.parse(s) : {};
    frames.push({ ms: Date.now() - t0, dir: "->", t: j.t, id: j.id, bytes: s.length }); log("ws ->", s.slice(0, 60)); });
  ws.on("close", () => { frames.push({ ms: Date.now() - t0, dir: "x" }); log("ws CLOSED"); });
  ws.on("framereceived", (f) => { const s = String(f.payload); frames.push({ ms: Date.now() - t0, dir: "<-", s: s.slice(0, 300) }); log("ws <-", s.slice(0, 200)); });
});
await page.route("**/mission/api/assist**", async (route) => {
  const req = route.request();
  if (req.method() === "POST") { posts.push(req.postData() || ""); log("INTERCEPTED chat POST (not sent):", (req.postData() || "").slice(0, 200));
    return route.fulfill({ status: 202, contentType: "application/json", body: "{}" }); }
  return route.continue();
});
// te0: LOCAL_VAD_ASSETS=<dir> serves the voice detector files (bundle.min.js, silero_vad_v5.onnx, the 11 MB ort wasm...) from disk.
// Over the tailnet the wasm alone took 28 s to 190 s, and the fake mic file starts playing at launch, so a slow download
// moved the page past the marker tone. Same bytes as the server's /mission/api/voice/assets/<name>; nothing else changes.
if (process.env.LOCAL_VAD_ASSETS) {
  const types = { js: "text/javascript", mjs: "text/javascript", wasm: "application/wasm", onnx: "application/octet-stream" };
  await page.route((u) => u.pathname.startsWith("/mission/api/voice/assets/"), (route) => {
    const name = new URL(route.request().url()).pathname.split("/").pop();
    const fp = process.env.LOCAL_VAD_ASSETS + "/" + name;
    if (!fs.existsSync(fp)) return route.continue();
    log("local vad asset", name);
    return route.fulfill({ status: 200, contentType: types[name.split(".").pop()] || "application/octet-stream", body: fs.readFileSync(fp) });
  });
}
// K63: BRANCH_STATIC=<dir> serves the branch voice.mjs + voice-echo.mjs (voice-echo.mjs imports nothing; voice-player.mjs
// is byte-identical to 1.2.10) instead of the installed files. Unset = installed baseline.
const routed = [];
if (process.env.BRANCH_STATIC) for (const f of ["voice.mjs", "voice-echo.mjs"]) {
  const body = fs.readFileSync(process.env.BRANCH_STATIC + "/" + f);
  await page.route((u) => u.pathname === "/mission/static/" + f, (route) => { routed.push(f); log("routed branch file", f, body.length);
    return route.fulfill({ status: 200, contentType: "text/javascript", body }); });
}
await page.goto(pageUrl, { waitUntil: "domcontentloaded", timeout: 150000 }); // te0: 30 s default is too short on a loaded box
const talk = page.locator(".assist-voice-talk").first();
await talk.waitFor({ state: "visible", timeout: 60000 });
await talk.click(); log("clicked Talk");
const readyBy = Date.now() + Number(process.env.READY_MS || 400000); // te0: READY_MS lets a loaded box wait longer for VAD load + voice ready
while (!frames.some((f) => f.dir === "<-" && f.s?.includes('"ready"')) && Date.now() < readyBy) {
  if (frames.some((f) => f.dir === "x")) { log("NO READY: voice socket closed before ready"); await browser.close(); process.exit(5); }
  await page.waitForTimeout(200);
}
if (!frames.some((f) => f.dir === "<-" && f.s?.includes('"ready"'))) { log("NO READY in " + (Number(process.env.READY_MS || 400000) / 1000) + " s"); await browser.close(); process.exit(5); }
// The fake device starts playing the file before getUserMedia resolves (7.9 s earlier in run 1), so find the
// playhead from the marker tone at TONE_AT_S in the file (first mic level > -40 dBFS after ready).
const TONE_AT_S = Number(leadS) - Number(process.env.TONE_BEFORE || 3);
let toneT = null; const toneBy = Date.now() + Number(process.env.TONE_WAIT_MS || 200000); // te0: LEAD=150 puts the tone ~90 s after ready
while (toneT === null && Date.now() < toneBy) {
  toneT = await page.evaluate(() => { const e = window.__k60log.find((x) => x.ev === "lvl" && x.db > -40); return e ? e.t : null; });
  if (toneT === null) await page.waitForTimeout(100);
}
log("tone at page ms", toneT);
if (toneT === null) log("no tone: page k60 log", JSON.stringify(await page.evaluate(() => ({ n: window.__k60log.length, now: Math.round(performance.now()), gum: Math.round(window.__k60gum), lvl: window.__k60log.filter((x) => x.ev === "lvl").length, maxdb: Math.max(-200, ...window.__k60log.filter((x) => x.ev === "lvl").map((x) => x.db)), last: window.__k60log.slice(-3) }))));
const sched = await page.evaluate(({ leadS, delayMs, SENTS, toneT, TONE_AT_S }) => {
  if (toneT === null) return { ok: false, why: "no tone" };
  const at = toneT + (leadS - TONE_AT_S) * 1000 - delayMs; const wait = at - performance.now();
  if (wait < 300) return { ok: false, wait };
  window.__k60echoAt = at + delayMs;
  setTimeout(() => { window.__k60speakAt = performance.now();
    for (const [t] of SENTS) window.speechSynthesis.speak(new SpeechSynthesisUtterance(t)); }, wait);
  return { ok: true, wait: Math.round(wait), echoAt: Math.round(at + delayMs), gum: Math.round(window.__k60gum), toneT };
}, { leadS: Number(leadS), delayMs: Number(delayMs), SENTS, toneT, TONE_AT_S });
log("schedule", JSON.stringify(sched));
if (!sched.ok) { await browser.close(); process.exit(4); }
const until = Date.now() + sched.wait + 9402 + Number(delayMs) + 12000;
let last = "";
while (Date.now() < until) {
  const s = await page.evaluate(() => { const e = document.querySelector(".assist-voice-status"); return e ? `${e.dataset.voiceState}|${e.textContent}` : "none"; });
  if (s !== last) { ui.push({ ms: Date.now() - t0, s }); log("ui", s); last = s; }
  await page.waitForTimeout(100);
}
const k60 = await page.evaluate(() => ({ log: window.__k60log, speakAt: window.__k60speakAt, gum: window.__k60gum }));
const chat = await page.evaluate(() => [...document.querySelectorAll("#assist-panel [class*=msg], #assist-panel [class*=bubble]")].map((e) => e.className + ": " + e.textContent.slice(0, 120)).slice(-8));
await talk.click().catch(() => {});
await browser.close();
fs.writeFileSync(outPath, JSON.stringify({ wav, leadS: +leadS, delayMs: +delayMs, sched, k60, posts, frames, ui, chat, routed, node }, null, 1));
log("wrote", outPath);
