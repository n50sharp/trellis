// v1.5.0 ax29: the Team page of a local group in a real headless Chromium, every state of screens 8 to 11a at 1280x800
// and 390x844, and a Tailscale group. Run on Linux or in WSL: node docs/v1.5.0/ax29-shots/shots.mjs [<old packages>]
// (one to three minutes; no network: a server on this machine gives the page and the answers of the core). <old packages> is
// auxiliary/packages of main before ax29 (git archive a68c896c auxiliary/packages): with it the Tailscale group is
// also drawn from the old page, and every element must be the same. Writes <state>-<width>.webp and
// checks.txt next to it; exit code 1 when a check fails. Made after docs/v1.5.0/ax28-shots/shots.mjs.
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const NEW = path.resolve(here, "../../../auxiliary/packages");
const OLD = process.argv[2] && path.resolve(process.argv[2]);
const CHROME =
  process.env.CHROME_HEADLESS_SHELL ||
  fs.globSync(path.join(os.homedir(), ".cache/ms-playwright/chromium_headless_shell-*/chrome-headless-shell-linux64/chrome-headless-shell")).at(-1);
const TYPES = { ".html": "text/html", ".css": "text/css", ".mjs": "text/javascript", ".jpg": "image/jpeg", ".webp": "image/webp", ".svg": "image/svg+xml", ".woff2": "font/woff2" };
const PORT = 4443;

/* ---- the core's answers ---- */

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const ago = (ms) => new Date(Date.now() - ms).toISOString();
const PRINT = "7C1A 93B0 22F4 D0A1 5E6B 0C39 81AA 4F7D 19C2 6B08 E3D5 A410 77BE 9F02 44D1 0FE2";

const LOCAL = {
  owner_login: "owner", authkey_present: false, get_dir_ok: true, overlord_host: "ngom-pc",
  network: "local", name: "ngom-pc", local_name: "ngom-pc.local", addr: "192.168.1.20", subnets: ["192.168.1.0/24"],
  page_fingerprint: PRINT, cert_not_after: "2028-01-25T10:00:00Z",
};
const TAILSCALE = { owner_login: "cheng@example.com", authkey_present: false, get_dir_ok: true, overlord_host: "ngom-pc" };
const PC = { id: "pc", name: "Windows · Edge", added: ago(DAY), last_used: ago(0), last_addr: "192.168.1.20", this_browser: true };
const PHONE = { id: "phone", name: "iPhone · Safari", added: ago(DAY - 5 * MINUTE), last_used: ago(MINUTE), last_addr: "192.168.1.55", this_browser: false };
const member = (n, name, state) => ({ member_id: `m${n}`, name, agent_no: n, state, node_id: state === "joined" ? `node-${n}` : "" });
const LINE = "$f = \"$env:TEMP\\trellis-install.ps1\"; Invoke-WebRequest -UseBasicParsing -Uri 'http://192.168.1.20:4443/get/install.ps1' -OutFile $f; if ((Get-FileHash $f).Hash -eq '…') { & $f }";

/** One fake core per state; a value that is a number is a status with an error, "never" never answers. */
const core = (over = {}) => ({ setup: LOCAL, devices: [PC], members: [], line: "ok", code: 600, remove: "ok", complete: false, ...over });

/* ---- the states ---- */

const DEVICES = "#devices-section";
const MACHINES = ".machines-head";
const STATES = [
  { name: "8a-connection", sees: "Kheira keeps the machines' traffic on your network", tab: "Details | Add machine | Open the main machine's Kheira | Add a device | Sign out" },
  { name: "8b-details", act: (b) => b.click(".conn-toggle"), sees: "Kheira renews it by itself.", tab: "Stop the browser's warning on a device | Hide details | Add machine | Open the main machine's Kheira | Add a device | Sign out" },
  { name: "8c-address-changed", core: { setup: { ...LOCAL, addr: "192.168.1.37", addr_changed_from: "192.168.1.20", addr_changed_at: ago(DAY) } }, sees: "trellisd realm set-address 192.168.1.37" },
  { name: "8d-cannot-read", core: { setup: 503 }, sees: "Kheira could not read how this group is connected." },
  { name: "8e-no-name", core: { setup: { ...LOCAL, local_name: undefined } }, sees: "This machine does not announce its name on the network" },
  { name: "9a-empty", at: MACHINES, sees: "No machines yet." },
  { name: "9b-making", core: { line: "never" }, at: MACHINES, act: (b) => b.click("#add-machine-btn"), sees: "Making the install line…" },
  { name: "9c-line", at: MACHINES, act: async (b) => { await b.click("#add-machine-btn"); await b.sees("Expires:"); await b.click(".copy-btn"); }, sees: "Copied install line to clipboard." },
  { name: "9d-list", core: { members: [member(1, "effibit01", "joined"), member(2, "laptop-2", "request_sent"), member(3, "old-box", "expired")] }, at: MACHINES, sees: "1 joined · 2 not joined yet" },
  { name: "9e-line-error", core: { members: [member(1, "effibit01", "not_sent")], line: 400 }, act: (b) => b.click(".send-btn"), sees: "The install line could not be made: the files for new machines are missing" },
  { name: "10a-one-device", at: DEVICES, sees: "Only this device is signed in." },
  { name: "10b-two-devices", core: { devices: [PC, PHONE] }, at: DEVICES, sees: "A device that is not used for 90 days", tab: "Details | Add machine | Open the main machine's Kheira | Add a device | Sign out | Remove iPhone · Safari" },
  { name: "10c-code", at: DEVICES, act: (b) => b.click("#add-device-btn"), sees: "Works once. Valid for 9 min", holds: "code-box" },
  { name: "10c-code-help", at: DEVICES, act: async (b) => { await b.click("#add-device-btn"); await b.sees("K7QM-R2XD"); await b.click(".more summary"); }, sees: "tap the warning sign in the address bar" },
  { name: "10d-code-ran-out", core: { code: 2 }, at: DEVICES, act: (b) => b.click("#add-device-btn"), sees: "This code has run out. Nobody used it." },
  { name: "10e-new-device", act: async (b) => { await b.click("#add-device-btn"); await b.sees("K7QM-R2XD"); b.core().devices = [PC, { ...PHONE, added: ago(MINUTE + 5000) }]; await b.gone("K7QM-R2XD"); }, at: DEVICES, sees: "A new device signed in just now: iPhone · Safari, from 192.168.1.55. Was that you?" },
  { name: "10f-remove", core: { devices: [PC, PHONE] }, at: DEVICES, act: (b) => b.click(".remove-btn"), sees: "It is signed out at once and needs a new code to come back.", holds: "confirm-cancel" },
  { name: "10g-removing", core: { devices: [PC, PHONE], remove: "never" }, at: DEVICES, act: async (b) => { await b.click(".remove-btn"); await b.click(".confirm-remove"); }, sees: "Removing…" },
  { name: "10g-removed", core: { devices: [PC, PHONE] }, at: DEVICES, act: async (b) => { await b.click(".remove-btn"); await b.click(".confirm-remove"); }, sees: '"iPhone · Safari" is removed and signed out.' },
  { name: "10h-list-error", core: { devices: 503 }, at: DEVICES, sees: "The list of devices could not be read." },
  { name: "10i-code-error", core: { code: 0 }, at: DEVICES, act: (b) => b.click("#add-device-btn"), sees: "A code could not be made. Press Add a device to try again." },
  { name: "11a-about", core: { members: [member(1, "effibit01", "joined")] }, at: MACHINES, act: (b) => b.click(".about-btn"), sees: "sit at effibit01 and open http://127.0.0.1:4480", holds: "about-btn" },
  { name: "7h-focus", core: { devices: [PC, PHONE] }, at: DEVICES, act: (b) => b.tabTo("Add a device"), sees: "Your devices" },
  { name: "12-tailscale-after", core: { setup: TAILSCALE, members: [member(1, "effibit01", "joined")] }, sees: "Paste one so new machines can join your tailnet." },
  ...(OLD ? [{ name: "12-tailscale-before", old: true, core: { setup: TAILSCALE, members: [member(1, "effibit01", "joined")] }, sees: "Paste one so new machines can join your tailnet." }] : []),
];

/** Read once: over a mounted Windows disk every read is slow. */
const files = new Map();

/** One width: its own server and browser. Gives one line per check. */
async function atWidth(width, height, host) {
  const lines = [];
  let now = core(); // the answers of this state
  let packages = NEW;
  let refused = [];
  let doing = ""; // the state being drawn, for an error
  const open = new Set(); // requests without an answer

  const server = http.createServer(async (req, res) => {
    const p = new URL(req.url, "http://x").pathname;
    const json = (status, body) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(body));
    };
    const answer = (v, body) => (typeof v === "number" ? json(v, { ok: false, error: "E_UNAVAILABLE", message: "not now" }) : json(200, body ?? v));
    open.add(p);
    res.on("close", () => open.delete(p));
    let text = "";
    for await (const part of req) text += part;
    const c = now;
    if (p.startsWith("/mission/static/")) {
      const rel = p.slice("/mission/static/".length);
      const file = path.join(packages, rel.startsWith("theme/") ? "canvas/static" : "mission/static", rel);
      if (!files.has(file)) files.set(file, fs.existsSync(file) ? fs.readFileSync(file) : null);
      if (!files.get(file)) return json(404, {});
      res.writeHead(200, { "Content-Type": `${TYPES[path.extname(file)] ?? "application/octet-stream"}; charset=utf-8`, "Cache-Control": "no-store" });
      return res.end(files.get(file));
    }
    // like the core: a POST needs this type (canvasSameOrigin in core/internal/fleetd/canvas.go)
    if (req.method === "POST" && req.headers["content-type"] !== "application/json") {
      refused.push(p);
      return json(403, { error: "E_FORBIDDEN" });
    }
    switch (`${req.method} ${p}`) {
      case "GET /ops/setup": return answer(c.setup);
      case "GET /ops/owner/devices": return c.setup.owner_login === TAILSCALE.owner_login ? json(404, {}) : answer(c.devices, { devices: c.devices });
      case "POST /ops/owner/devices/code": return c.code ? json(200, { code: "K7QMR2XD", expires_at: new Date(Date.now() + c.code * 1000).toISOString() }) : json(503, {});
      case "DELETE /ops/owner/devices/phone":
        if (c.remove === "never") return;
        c.devices = [PC];
        return json(200, { ok: true });
      case "GET /mission/api/team": return json(200, { size: c.members.length, members: c.members });
      case "PUT /mission/api/team":
        c.members = JSON.parse(text).members.map((m, i) => ({ ...member(i + 1, m.name, "not_sent"), ...c.members[i] }));
        return json(200, { size: c.members.length, members: c.members });
      case "POST /ops/setup/install-line":
        if (c.line === "never") return;
        if (c.line !== "ok") return json(c.line, { ok: false, error: "E_BAD_REQUEST", message: "The install line could not be made: the files for new machines are missing on this machine. Run the installer again on the main machine." });
        c.members[0].state = "request_sent";
        return json(200, { os: JSON.parse(text).os, line: LINE, expires_at: new Date(Date.now() + DAY).toISOString() });
      case "GET /mission/api/flow": return json(200, { step: "team", setup_complete: false });
      default: return json(404, { error: { code: "E_NOT_FOUND", message: "not found" } }); // the chat panel's calls: not this card's
    }
  });
  await new Promise((r) => server.listen(PORT, host, r));
  const PAGE = `http://${host}:${PORT}/mission/static/team.html`;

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
    for (const end = Date.now() + 30_000; Date.now() < end; ) {
      if (await run(expression)) return;
      await new Promise((r) => setTimeout(r, 20));
    }
    throw new Error(`${doing}: waited in vain for ${expression}; not answered yet: ${[...open].join(", ") || "nothing"}`);
  };
  const press = async (key) => {
    const k = { key, code: key, windowsVirtualKeyCode: { Tab: 9 }[key] };
    await send("Input.dispatchKeyEvent", { type: "keyDown", ...k });
    await send("Input.dispatchKeyEvent", { type: "keyUp", ...k });
  };
  const has = (words) => `document.body.innerText.replace(/\\s+/g, " ").includes(${JSON.stringify(words)})`;
  const sees = (words) => until(has(words));
  const gone = (words) => until(`!${has(words)}`);
  const click = async (sel) => {
    await until(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); return e && !e.disabled && e.checkVisibility(); })()`);
    await run(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); e.focus(); e.click(); })()`);
  };
  /** What has the focus, in the words of a screen reader, and whether it has a ring. */
  const focused = () => run(`(() => { const e = document.activeElement; if (!e || e === document.body) return null; const s = getComputedStyle(e);
    const ring = (s.outlineStyle === "solid" && parseFloat(s.outlineWidth) >= 2) || s.boxShadow.includes("4px");
    return (e.getAttribute("aria-label") || e.textContent.trim()) + (ring ? "" : " (NO RING)"); })()`);
  /** Tab from the page's own action to the chat panel. */
  const tabWalk = async (stopAt = "") => {
    await run(`document.getElementById("next-btn").focus()`);
    const seen = [];
    for (let i = 0; i < 25; i++) {
      await press("Tab");
      if (!(await run(`Boolean(document.activeElement.closest(".form"))`))) break;
      seen.push(await focused());
      if (seen.at(-1) === stopAt) break;
    }
    return seen.join(" | ");
  };

  const check = (what, ok, detail = "") => lines.push(`${ok ? "ok  " : "FAIL"} ${what}${detail ? `: ${detail}` : ""}`);
  const looks = {};

  try {
    await send("Runtime.enable");
    await send("Page.enable");
    await send("Browser.grantPermissions", { permissions: ["clipboardReadWrite", "clipboardSanitizedWrite"] });
    await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
    await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
    for (const s of STATES) {
      const name = `${s.name}-${width}`;
      doing = name;
      const tailscale = s.name.startsWith("12-");
      now = core(structuredClone(s.core ?? {}));
      packages = s.old ? OLD : NEW;
      refused = [];
      await send("Page.navigate", { url: "about:blank" });
      await until(`location.href === "about:blank"`);
      await send("Page.navigate", { url: PAGE });
      await until(`document.readyState === "complete" && document.querySelector("#pairs .overlord-row") !== null && !document.body.hasAttribute("aria-busy")`);
      await s.act?.({ click, sees, gone, core: () => now, tabTo: (words) => tabWalk(words) });
      await sees(s.sees);
      if (s.at) await run(`document.querySelector(${JSON.stringify(s.at)}).scrollIntoView()`);

      const at = await run(`(() => {
        const mine = [...document.querySelectorAll("#team-root .form a, #team-root .form button, #team-root .form input, #team-root .form summary, #device-notice button, #owner-devices")].filter((e) => e.checkVisibility());
        const words = [...document.querySelectorAll("*")].filter((e) => !["SCRIPT", "STYLE", "LINK"].includes(e.tagName) && e.checkVisibility())
          .flatMap((e) => [...e.getAttributeNames().filter((a) => ["title", "aria-label", "placeholder", "alt"].includes(a)).map((a) => e.getAttribute(a)), ...[...e.childNodes].filter((n) => n.nodeType === 3).map((n) => n.data)]);
        return { wide: document.documentElement.scrollWidth, tall: Math.max(innerHeight, document.documentElement.scrollHeight), words: words.filter((w) => /tailscale|tailnet|tskey|overlord/i.test(w)),
          out: [...document.querySelectorAll(".form *, #device-notice *")].filter((e) => e.checkVisibility() && !e.closest("pre") && e.getBoundingClientRect().right > innerWidth + 0.5).map((e) => e.className || e.tagName),
          low: mine.map((e) => [e.id || e.getAttribute("aria-label") || e.textContent.trim(), e.getBoundingClientRect().height]).filter(([, h]) => h < 40) };
      })()`);
      // the whole page as one screen: a capture beyond the viewport moves some lines by a pixel from run to run
      if (at.tall > height) await send("Emulation.setDeviceMetricsOverride", { width, height: at.tall, deviceScaleFactor: 1, mobile: false });
      const shot = await send("Page.captureScreenshot", { format: "webp", quality: 85 });
      // every visible element with its words, place, size and all its styles. Not the pixels: main's own page differs from itself in them.
      if (tailscale) {
        looks[s.name] = await run(`JSON.stringify([...document.querySelectorAll("body, body *")].filter((e) => e.checkVisibility()).map((e) => {
          const r = e.getBoundingClientRect(), s = getComputedStyle(e);
          return [e.tagName, e.className, e.title, ...[...e.childNodes].filter((n) => n.nodeType === 3 && n.data.trim()).map((n) => n.data.trim()), r.x, r.y, r.width, r.height, ...[...s].map((k) => k + ":" + s.getPropertyValue(k))].join("|");
        }))`);
      }
      if (at.tall > height) await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
      fs.writeFileSync(path.join(here, `${name}.webp`), Buffer.from(shot.data, "base64"));

      if (tailscale) continue; // checked against main's page at the end
      check(`${name}: no sideways scroll`, at.wide <= width && at.out.length === 0, `${at.wide} px ${at.out.join(", ")}`);
      check(`${name}: no word of a Tailscale group`, at.words.length === 0, at.words.join("; "));
      check(`${name}: every POST has its content type`, refused.length === 0, refused.join(", "));
      if (width === 390) check(`${name}: every control at least 40 px high`, at.low.length === 0, at.low.join("; "));
      if (s.holds) check(`${name}: the focus is on ${s.holds}`, await run(`document.activeElement.classList.contains(${JSON.stringify(s.holds)})`), await focused());
      if (s.tab) {
        const walk = await tabWalk();
        check(`${name}: Tab goes`, walk === s.tab, walk);
      }
      if (s.name === "8b-details") {
        // the owner compares the fingerprint: a poll must take neither the selection nor the focus
        await run(`(() => { document.querySelector(".conn-toggle").focus(); const r = document.createRange(); r.selectNodeContents(document.querySelectorAll(".conn-facts .mono")[2]); getSelection().removeAllRanges(); getSelection().addRange(r); })()`);
        await new Promise((r) => setTimeout(r, 3500));
        const kept = await run(`getSelection().toString().trim()`);
        check(`${name}: the selected fingerprint stays over a poll`, kept === PRINT, kept);
      }
      if (s.name === "11a-about") {
        await new Promise((r) => setTimeout(r, 3500));
        check(`${name}: the focus stays over a poll`, (await run(`document.activeElement.className`)).includes("about-btn"), await focused());
      }
      if (s.name === "8d-cannot-read") {
        now.setup = LOCAL;
        await sees("Kheira keeps the machines' traffic on your network");
        check(`${name}: comes back by itself`, true);
      }
      if (s.name === "8a-connection") {
        await click("#owner-devices");
        check(`${name}: the Owner badge goes to Your devices`, await run(`document.activeElement.id === "devices-title" && document.activeElement.getBoundingClientRect().top < innerHeight`), await run(`document.getElementById("owner-devices").title`));
      }
    }
    if (OLD) {
      const [before, after] = ["12-tailscale-before", "12-tailscale-after"].map((n) => JSON.parse(looks[n]));
      const other = after.filter((e, i) => e !== before[i]);
      check(`${width}: a Tailscale group's page is main's: the same ${before.length} elements, words, places, sizes and styles`, before.length === after.length && other.length === 0, other.slice(0, 2).join("; ").slice(0, 300));
    }
    check(`${width}: no error in the page's script`, errors.length === 0, errors.join("; "));
  } finally {
    ws.close();
    chrome.kill();
    server.closeAllConnections();
    server.close();
  }
  return lines;
}

const lines = (await Promise.all([atWidth(1280, 800, "127.0.29.1"), atWidth(390, 844, "127.0.29.2")])).flat();
const failed = lines.filter((l) => l.startsWith("FAIL")).length;
lines.push(`${failed ? "FAILED" : "PASSED"}: ${lines.length - failed} of ${lines.length} checks, ${STATES.length * 2} pictures`);
fs.writeFileSync(path.join(here, "checks.txt"), `${lines.join("\n")}\n`);
console.log(lines.filter((l) => !l.startsWith("ok")).join("\n"));
process.exitCode = failed ? 1 : 0;
