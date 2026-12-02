// D66 (v0.11.7) real-browser check: serves the real Operation page (mission static) and the real canvas server
// (aux/packages/canvas, fake core) over plain HTTP/1.1, opens a new mission whose two canvas slots point at closed
// panes in headless Chromium (chrome-headless-shell), and prints every request still pending after 10 s.
// Run: node docs/ux/v0117/d66-check.mjs   (no network, no remote machine; writes d66-operation-1440x900.png next to it)
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../../..");
const missionStatic = path.join(root, "aux/packages/mission/static");
const CHROME = process.env.CHROME_HEADLESS_SHELL || "/opt/trellis/chrome-headless-shell/chrome-headless-shell-linux64/chrome-headless-shell";
const WAIT_MS = Number(process.env.D66_WAIT_MS || 10000);

const { createCanvasRoutes } = await import(pathToFileURL(path.join(root, "aux/packages/canvas/src/server/index.ts")).href);
const core = {
  fleetStatus: async () => ({ nodes: [{ node_id: "n1", host: "ryzen-demo" }] }),
  publishWatch: async () => true,
  subscribeLive: async () => ({ close() {} }),
};
const canvas = createCanvasRoutes({ core, watchIntervalMs: 5000 });

const MIME = { ".html": "text/html", ".mjs": "text/javascript", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".json": "application/json" };
const json = (res, status, body) => { res.writeHead(status, { "Content-Type": "application/json" }); res.end(JSON.stringify(body)); };
const missions = [{ mission_id: "m-1", objective: "Check the sales page", state: "running", created_at: "2026-12-02T10:00:00Z" }];

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://x");
  const p = url.pathname;
  if (p === "/mission/api/stream") {
    res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store" });
    res.write(": open\n\n");
    return; // held open, like the real page stream
  }
  if (p === "/mission/api/missions") return json(res, 200, { login: "owner@example.test", missions });
  if (/^\/mission\/api\/m-1\/kanban$/.test(p)) return json(res, 200, { mission_id: "m-1", columns: {}, minions: [] });
  if (p === "/ops/stop") return json(res, 200, { stopped: false });
  if (p === "/mission/api/approvals") return json(res, 200, { approvals: [] });
  if (p.startsWith("/mission/api/")) return json(res, 404, { error: { code: "E_NOT_FOUND", message: "not found" } });
  if (p.startsWith("/mission/")) {
    const rel = decodeURIComponent(p.slice("/mission/".length)) || "operate.html";
    const file = path.join(missionStatic, rel);
    if (!file.startsWith(missionStatic) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end("no"); }
    res.writeHead(200, { "Content-Type": MIME[path.extname(file)] || "application/octet-stream" });
    return res.end(fs.readFileSync(file));
  }
  await canvas.handle(req, res); // /canvas/..., /api/panes
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const origin = `http://127.0.0.1:${server.address().port}`;

const chrome = spawn(CHROME, ["--no-sandbox", "--disable-gpu", "--remote-debugging-port=0", "about:blank"], { stdio: ["ignore", "ignore", "pipe"] });
const wsUrl = await new Promise((resolve, reject) => {
  let buf = "";
  chrome.stderr.on("data", (d) => { buf += d; const m = /DevTools listening on (ws:\/\/\S+)/.exec(buf); if (m) resolve(m[1]); });
  chrome.on("exit", (c) => reject(new Error(`chrome exited ${c}`)));
});
const port = new URL(wsUrl).port;
const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
const page = targets.find((t) => t.type === "page");
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener("open", r));
let id = 0;
const waiting = new Map();
const pending = new Map(); // requestId -> {url, type, at}
const seenAll = [];
ws.addEventListener("message", (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && waiting.has(m.id)) { waiting.get(m.id)(m); waiting.delete(m.id); return; }
  if (m.method === "Network.requestWillBeSent") {
    const e = { url: m.params.request.url.replace(origin, ""), type: m.params.type, at: Date.now() };
    pending.set(m.params.requestId, e);
    seenAll.push(e);
  } else if (m.method === "Network.loadingFinished" || m.method === "Network.loadingFailed") {
    pending.delete(m.params.requestId);
  }
});
const send = (method, params = {}) => new Promise((resolve) => { const i = ++id; waiting.set(i, resolve); ws.send(JSON.stringify({ id: i, method, params })); });

await send("Network.enable");
await send("Page.enable");
await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
const seed = `
  if (location.pathname.startsWith("/mission/")) {
    const own = [
      { pane_id: "x-closed-1", node_id: "n1", node_name: "ryzen-demo", title: "Closed tab one", app: "closed tab one" },
      { pane_id: "x-closed-2", node_id: "n1", node_name: "ryzen-demo", title: "Closed tab two", app: "closed tab two" },
    ];
    sessionStorage.setItem("trellis.operate.openapps.m-1", JSON.stringify(own));
    sessionStorage.setItem("trellis.operate.pane.m-1.main", "n1\\u0000x-closed-1");
    sessionStorage.setItem("trellis.operate.pane.m-1.second", "n1\\u0000x-closed-2");
  }`;
await send("Page.addScriptToEvaluateOnNewDocument", { source: seed });
const t0 = Date.now();
await send("Page.navigate", { url: `${origin}/mission/operate.html?mission=m-1` });

await new Promise((r) => setTimeout(r, WAIT_MS));
const stillPending = [...pending.values()];
const evalIn = async (expression) => (await send("Runtime.evaluate", { expression, returnByValue: true })).result?.result?.value;
const state = await evalIn(`JSON.stringify({
  connectingNote: /Connecting\\.\\.\\. Trellis is slow to answer/.test(document.body.innerText) && !!document.querySelector(".trellis-progress-note:not([hidden])"),
  bodyHasSlowNote: document.body.innerText.includes("Trellis is slow to answer"),
  mainFrame: { hidden: document.getElementById("canvas-frame-main").hidden, src: document.getElementById("canvas-frame-main").getAttribute("src") || "" },
  secondFrame: { hidden: document.getElementById("canvas-frame-second").hidden, src: document.getElementById("canvas-frame-second").getAttribute("src") || "" },
  mainPicker: document.getElementById("pane-picker-main").value,
  secondPicker: document.getElementById("pane-picker-second").value,
})`);
const shot = await send("Page.captureScreenshot", { format: "png" });
const png = path.join(here, "d66-operation-1440x900.png");
fs.writeFileSync(png, Buffer.from(shot.result.data, "base64"));

const lines = [];
lines.push(`D66 real-browser check (HTTP/1.1, headless Chromium), waited ${WAIT_MS} ms after opening the Operation page for a new mission`);
lines.push(`requests made: ${seenAll.length}; streams opened to /mission/api/stream: ${seenAll.filter((r) => r.url === "/mission/api/stream").length}`);
lines.push(`canvas stream requests: ${seenAll.filter((r) => /\/stream$/.test(r.url) && r.url !== "/mission/api/stream").map((r) => r.url).join(", ") || "none"}`);
lines.push(`pending after ${WAIT_MS} ms (${stillPending.length}):`);
for (const r of stillPending) lines.push(`  - ${r.type} ${r.url}`);
lines.push(`page state: ${state}`);
const onlyPageStream = stillPending.length === 1 && stillPending[0].url === "/mission/api/stream";
const noNote = !JSON.parse(state).bodyHasSlowNote;
lines.push(`RESULT: ${onlyPageStream && noNote ? "PASS" : "FAIL"} (only the page stream pending: ${onlyPageStream}; no 'Connecting...' note: ${noNote})`);
const out = lines.join("\n");
console.log(out);
fs.writeFileSync(path.join(here, "d66-check.txt"), out + "\n");

ws.close();
chrome.kill();
server.closeAllConnections?.();
server.close();
canvas.close();
process.exit(onlyPageStream && noNote ? 0 : 1);
