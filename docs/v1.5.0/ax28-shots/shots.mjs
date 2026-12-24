// v1.5.0 ax28: the sign-in page in a real headless Chromium, every state of screens 4, 6 and 7 at 1280x800 and 390x844.
// Run: node docs/v1.5.0/ax28-shots/shots.mjs   (under a minute; no network: a server on 127.0.0.1 gives the page and
// the answers of the core). Both widths run at once, each with its own server and browser, because the answer of the
// core is set per state. Writes <state>-<width>.webp and checks.txt next to it; exit code 1 when a check fails.
// Like the core, the server gives a browser that is not signed in only the open files; any other request is a failure.
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const packages = path.resolve(here, "../../../auxiliary/packages");
const cache = path.join(os.homedir(), ".cache/ms-playwright");
const CHROME =
  process.env.CHROME_HEADLESS_SHELL ||
  fs.globSync(path.join(cache, "chromium_headless_shell-*/chrome-headless-shell-linux64/chrome-headless-shell")).at(-1);

const S = "/mission/static/";
const FILES = {
  [`${S}signin.html`]: ["mission/static/signin.html", "text/html; charset=utf-8"],
  [`${S}signin.css`]: ["mission/static/signin.css", "text/css; charset=utf-8"],
  [`${S}signin.mjs`]: ["mission/static/signin.mjs", "text/javascript; charset=utf-8"],
  [`${S}theme/ember.css`]: ["canvas/static/theme/ember.css", "text/css; charset=utf-8"],
  [`${S}theme/assets/startup.jpg`]: ["canvas/static/theme/assets/startup.jpg", "image/jpeg"],
};
const UA = {
  windows: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36 Edg/142.0.0.0",
  iphone: "Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Mobile/15E148 Safari/604.1",
  android: "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Mobile Safari/537.36",
};

/* ---- the states ---- */

const HELP = "No signed-in device at hand?";
const CERT = "Stop the browser's warning on this device";
const STATES = [
  { name: "4a-owner", hash: "#owner", sees: "This browser shows in Team > Your devices as Windows · Edge.", tab: "Continue | Using a phone or another computer too?" },
  { name: "4c-link", hash: "#link", sees: "This link does not work any more", tab: "I have a code" },
  { name: "6a-cert-windows", hash: "#cert", sees: "3FA9C1D2 0B7E44A1 9C03D5E6 F2A81B77 40CE9D15", tab: "Windows | Get the certificate | Back to Kheira" },
  { name: "6b-cert-iphone", hash: "#cert", ua: "iphone", sees: "Use Safari for these steps.", tab: "iPhone, iPad | Get the certificate | Back to Kheira" },
  { name: "6c-cert-android", hash: "#cert", ua: "android", sees: "The names of the menus differ", tab: "Android | Get the certificate | Back to Kheira" },
  { name: "6a-cert-signed-out", act: (b) => b.openHelp("cert-more"), sees: "3FA9C1D2", tab: `Code | Sign in | ${HELP} | ${CERT} | Windows | Get the certificate` },
  { name: "7a-signed-out", sees: "This Kheira has an owner.", tab: `Code | Sign in | ${HELP} | ${CERT}` },
  { name: "7b-checking", signin: "never", act: (b) => b.enter("k7qmr2xd"), sees: "Signing in…" },
  { name: "7c-wrong", signin: [403, { tries_left: 4 }], act: (b) => b.enter(" k7qm r2xo "), sees: "That code is not right. 4 tries left for this code." },
  { name: "7d-dead", signin: [410, {}], act: (b) => b.enter("K7QM-R2XD"), sees: "This code does not work any more." },
  { name: "7e-too-many", signin: [429, {}, { "Retry-After": "59" }], act: (b) => b.enter("K7QM-R2XD"), sees: "Sign in (in 5" },
  { name: "7f-help", act: (b) => b.openHelp("help"), sees: "It prints an owner link that works once." },
  { name: "7g-out", hash: "#out", sees: "This device is signed out." },
  { name: "7h-focus", act: async (b) => { await b.press("Tab"); await b.send("Input.insertText", { text: "k7qmr2xd" }); await b.press("Tab"); }, sees: "This Kheira has an owner." },
  { name: "7i-no-answer", signin: "cut", act: (b) => b.enter("K7QM-R2XD"), sees: "Kheira did not answer." },
];
const TYPED = { "7b-checking": "K7QM-R2XD", "7c-wrong": "K7QM-R2XO", "7d-dead": "K7QM-R2XD", "7e-too-many": "K7QM-R2XD", "7h-focus": "K7QM-R2XD", "7i-no-answer": "K7QM-R2XD" };

/** One width: its own server and browser. Gives one line per check. */
async function atWidth(width, height) {
  const lines = [];

  /* ---- the page and the core's answers ---- */

  let signin; // the answer to POST /ops/owner/signin: [status, body, headers], "never" or "cut"
  let asked = [];
  const server = http.createServer((req, res) => {
    const p = new URL(req.url, "http://x").pathname;
    const json = (status, body, headers = {}) => {
      res.writeHead(status, { "Content-Type": "application/json", ...headers });
      res.end(JSON.stringify(body));
    };
    asked.push(`${req.method} ${p}`);
    if (req.method === "GET" && FILES[p]) {
      res.writeHead(200, { "Content-Type": FILES[p][1], "Cache-Control": "no-cache" });
      return res.end(fs.readFileSync(path.join(packages, FILES[p][0])));
    }
    if (p === "/ca.json") return json(200, { name: "Kheira (ngom-pc)", sha1: "3fa9 c1d2 0b7e 44a1 9c03 d5e6 f2a8 1b77 40ce 9d15" });
    if (p === "/ops/owner/devices") return json(200, { devices: [{ id: "a", name: "Windows · Edge", this_browser: true }] });
    if (p === "/ops/owner/signin" && signin === "cut") return res.destroy();
    if (p === "/ops/owner/signin" && signin === "never") return;
    if (p === "/ops/owner/signin" && req.headers["content-type"] === "application/json") return json(...signin);
    json(401, { error: "E_UNAUTHENTICATED" });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const PAGE = `http://127.0.0.1:${server.address().port}${S}signin.html`;

  /* ---- Chromium ---- */

  const chrome = spawn(CHROME, ["--no-sandbox", "--disable-gpu", "--remote-debugging-port=0", "about:blank"], { stdio: ["ignore", "ignore", "pipe"] });
  const debug = await new Promise((resolve, reject) => {
    let out = "";
    chrome.stderr.on("data", (d) => {
      out += d;
      const m = /DevTools listening on ws:\/\/([^/]+)/.exec(out);
      if (m) resolve(m[1]);
    });
    chrome.on("exit", (c) => reject(new Error(`chrome exited ${c}: ${out}`)));
  });
  const target = (await (await fetch(`http://${debug}/json/list`)).json()).find((t) => t.type === "page");
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener("open", r));
  const waiting = new Map();
  const errors = [];
  let id = 0;
  ws.addEventListener("message", (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id) waiting.get(m.id)(m.result);
    else if (m.method === "Runtime.exceptionThrown") errors.push(m.params.exceptionDetails.exception?.description);
  });
  const send = (method, params = {}) => new Promise((r) => (waiting.set(++id, r), ws.send(JSON.stringify({ id, method, params }))));
  const run = async (expression) => {
    const r = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(`${expression}: ${r.exceptionDetails.exception?.description}`);
    return r.result.value;
  };
  const until = async (expression) => {
    for (const end = Date.now() + 10_000; Date.now() < end; ) {
      if (await run(expression)) return;
      await new Promise((r) => setTimeout(r, 20));
    }
    throw new Error(`waited in vain for ${expression}`);
  };
  const KEYS = { Tab: 9, Enter: 13, ArrowLeft: 37, ArrowRight: 39 };
  const press = async (key) => {
    const k = { key, code: key, windowsVirtualKeyCode: KEYS[key], ...(key === "Enter" && { text: "\r" }) };
    await send("Input.dispatchKeyEvent", { type: "keyDown", ...k });
    await send("Input.dispatchKeyEvent", { type: "keyUp", ...k });
  };
  const sees = (words) => until(`document.body.innerText.replace(/\\s+/g, " ").includes(${JSON.stringify(words)})`);
  const enter = async (code) => {
    await run(`document.getElementById("code").focus()`);
    await send("Input.insertText", { text: code });
    await press("Enter");
  };
  const openHelp = (i) => run(`document.querySelector("#${i} summary").click()`);
  /** Tab from the top of the page to its end: what gets the focus, and whether each has the ring. */
  const tabWalk = async () => {
    await run(`document.activeElement.blur(), scrollTo(0, 0)`);
    const seen = [];
    for (let i = 0; i < 12; i++) {
      await press("Tab");
      const at = await run(`(() => { const e = document.activeElement; const s = getComputedStyle(e);
        return e === document.body ? null : (e.id === "code" ? "Code" : e.textContent.trim()) + (s.outlineStyle === "solid" && s.outlineWidth === "2px" ? "" : " (NO RING)"); })()`);
      if (!at || at === seen[0]) break;
      seen.push(at);
    }
    return seen.join(" | ");
  };

  const check = (what, ok, detail = "") => {
    lines.push(`${ok ? "ok  " : "FAIL"} ${what}${detail ? `: ${detail}` : ""}`);
  };

  try {
    await send("Runtime.enable");
    await send("Page.enable");
    await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
    for (const s of STATES) {
      const name = `${s.name}-${width}`;
      signin = s.signin;
      asked = [];
      await send("Emulation.setUserAgentOverride", { userAgent: UA[s.ua ?? "windows"] });
      await send("Page.navigate", { url: "about:blank" });
      await until(`location.href === "about:blank"`);
      await send("Page.navigate", { url: PAGE + (s.hash ?? "") });
      await until(`document.readyState === "complete" && document.title !== "Kheira beta · Sign in"`);
      await s.act?.({ send, press, enter, openHelp });
      await sees(s.sees);

      const at = await run(`(() => {
        const controls = [...document.querySelectorAll("a, button, input, summary")].filter((e) => e.checkVisibility());
        return { wide: document.documentElement.scrollWidth, tall: Math.max(innerHeight, document.documentElement.scrollHeight), code: document.getElementById("code").value,
          low: controls.map((e) => [e.id || e.textContent.trim(), e.getBoundingClientRect().height]).filter(([, h]) => h < 40) };
      })()`);
      const shot = await send("Page.captureScreenshot", { format: "webp", quality: 85, captureBeyondViewport: true, clip: { x: 0, y: 0, width, height: at.tall, scale: 1 } });
      fs.writeFileSync(path.join(here, `${name}.webp`), Buffer.from(shot.data, "base64"));

      check(`${name}: no sideways scroll`, at.wide <= width, `${at.wide} px`);
      if (width === 390) check(`${name}: every control at least 40 px high`, at.low.length === 0, at.low.join("; "));
      if (TYPED[s.name]) check(`${name}: the field has ${TYPED[s.name]}`, at.code === TYPED[s.name], at.code);
      if (s.name === "7h-focus") {
        const ring = await run(`(() => { const s = getComputedStyle(document.activeElement); return document.activeElement.id + " " + s.outlineStyle + " " + s.outlineWidth; })()`);
        check(`${name}: Sign in has the ring`, ring === "signin-btn solid 2px", ring);
      }
      if (s.tab) {
        const walk = await tabWalk();
        check(`${name}: Tab goes`, walk === s.tab, walk);
      }
      if (s.name === "6a-cert-windows") {
        await run(`document.getElementById("tab-windows").focus()`);
        const went = [];
        for (const key of ["ArrowRight", "ArrowRight", "ArrowRight", "ArrowLeft"]) {
          await press(key);
          went.push(await run(`document.activeElement.textContent + (document.getElementById(document.activeElement.getAttribute("aria-controls")).checkVisibility() ? "" : " (NOT SHOWN)")`));
        }
        check(`${name}: Right, Right, Right, Left`, went.join(" | ") === "iPhone, iPad | Android | Windows | Android", went.join(" | "));
      }
      const extra = asked.filter((a) => !FILES[a.slice(4)] && a !== "GET /ca.json" && a !== "POST /ops/owner/signin" && !(s.hash === "#owner" && a === "GET /ops/owner/devices"));
      check(`${name}: asks for nothing else`, extra.length === 0, extra.join(", "));
    }

    // the right code: the browser goes to / and the core sends it on
    signin = [200, { ok: true }];
    await send("Page.navigate", { url: "about:blank" });
    await until(`location.href === "about:blank"`);
    await send("Page.navigate", { url: PAGE });
    await until(`document.title !== "Kheira beta · Sign in" && document.readyState === "complete"`);
    await enter("k7qmr2xd");
    await until(`location.pathname === "/"`);
    check(`${width}: the right code opens /`, true);
    check(`${width}: no error in the page's script`, errors.length === 0, errors.join("; "));
  } finally {
    ws.close();
    chrome.kill();
    server.closeAllConnections();
    server.close();
  }
  return lines;
}

const lines = (await Promise.all([atWidth(1280, 800), atWidth(390, 844)])).flat();
const failed = lines.filter((l) => l.startsWith("FAIL")).length;
lines.push(`${failed ? "FAILED" : "PASSED"}: ${lines.length - failed} of ${lines.length} checks, ${STATES.length * 2} pictures`);
fs.writeFileSync(path.join(here, "checks.txt"), `${lines.join("\n")}\n`);
console.log(lines.filter((l) => !l.startsWith("ok")).join("\n"));
process.exitCode = failed ? 1 : 0;
