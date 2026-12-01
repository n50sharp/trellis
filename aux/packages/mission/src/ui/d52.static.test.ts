import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { spawn } from "node:child_process";
import { test } from "node:test";

const STATIC_DIR = path.resolve(import.meta.dirname, "../../static");
const CHROME = "/opt/trellis/chrome-headless-shell/chrome-headless-shell-linux64/chrome-headless-shell";

test("D52(b+c): operate.html and operate.css satisfy non-overlapping topbar and detached stale-pane strip", () => {
  const html = fs.readFileSync(path.join(STATIC_DIR, "operate.html"), "utf8");
  const css = fs.readFileSync(path.join(STATIC_DIR, "operate.css"), "utf8");

  // D52(b): menu-drawer-btn exists in operate-menu for narrow screens
  assert.match(html, /id="menu-drawer-btn"/);
  assert.match(css, /\.topbar-brand\s*\{[^}]*flex:\s*0\s+0\s+auto/);
  assert.match(css, /#drawer-toggle-btn\s*\{\s*display:\s*none/s);

  // D52(c): #stale-panes-main is outside .panel-header
  assert.match(html, /id="stale-panes-main"/);
  assert.match(css, /\.stale-panes\s*\{/);
});

const hasChrome = fs.existsSync(CHROME);

test("D52(b+c) headless: no topbar overlaps at 1440x900 or 390x844 and stale-pane strip sits under canvas header", { skip: !hasChrome }, async () => {
  const MIME = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".mjs": "application/javascript; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8",
  };
  const JUDGEMENT = {
    state: "judging",
    waiting_for_owner: true,
    summary: "1 of 2 goals met; waiting on owner review.",
    rows: [
      { goal: "Checkout completes", verdict: "met", note: "Order #1042 created" },
      { goal: "Receipt email queued", verdict: "unknown", note: "SMTP sandbox not checked" },
    ],
  };
  const MISSION = {
    mission_id: "m-d52-test",
    objective: "Testrun 7: Verify checkout flow across ryzen and effibit01 with long objective name",
    state: "judging",
    stage: "judge",
    mode: "auto",
    archived: false,
    goals: ["Checkout completes", "Receipt email queued"],
  };
  const PANES = [
    {
      pane_id: "pane-stale-1",
      source: "mission_task",
      mission_id: "m-old-999",
      mission_name: "Old test mission",
      node_id: "ryzen",
      minion: "ryzen",
      title: "VAOS Console :51763",
      url: "http://127.0.0.1:51763/console",
      app: "console",
      kind: "browser",
    },
  ];

  const server = http.createServer((req, res) => {
    const urlPath = (req.url || "/").split("?")[0];
    if (urlPath.startsWith("/mission/api/") || urlPath.startsWith("/api/") || urlPath.startsWith("/ops/")) {
      res.setHeader("Content-Type", "application/json");
      if (urlPath.endsWith("/missions") || urlPath === "/mission/api/missions") {
        res.end(JSON.stringify({ login: "cheng@tailnet", missions: [MISSION], selected_id: MISSION.mission_id }));
        return;
      }
      if (urlPath.endsWith("/judgement")) {
        res.end(JSON.stringify(JUDGEMENT));
        return;
      }
      if (urlPath.includes("/missions/m-d52-test") && !urlPath.includes("canvas-state")) {
        res.end(JSON.stringify({ mission: MISSION }));
        return;
      }
      if (urlPath.includes("/canvas-state")) {
        res.end(JSON.stringify({ rev: "r-1", slots: {}, owner_panes: [], agent_panes: PANES }));
        return;
      }
      if (urlPath.includes("/machines")) {
        res.end(JSON.stringify({ machines: [{ node_id: "ryzen", name: "ryzen", online: true, status: "online" }] }));
        return;
      }
      if (urlPath.includes("/minion-panes")) {
        res.end(JSON.stringify({ panes: PANES }));
        return;
      }
      if (urlPath.includes("/panes")) {
        res.end(JSON.stringify({ panes: [] }));
        return;
      }
      if (urlPath.includes("/approvals")) {
        res.end(JSON.stringify({ approvals: [{ id: "a1", status: "pending" }] }));
        return;
      }
      if (urlPath.includes("/flow")) {
        res.end(JSON.stringify({ role: "overlord", setup_complete: true, step: "operate", owner_login: "cheng@tailnet" }));
        return;
      }
      if (urlPath.includes("/events") || urlPath.includes("/stream")) {
        res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
        res.write(": ok\n\n");
        return;
      }
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    let rel = urlPath.replace(/^\/mission\//, "/").replace(/^\/+/, "");
    if (!rel || rel === "/") rel = "operate.html";
    const filePath = path.join(STATIC_DIR, rel);
    if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
      res.setHeader("Content-Type", MIME[path.extname(filePath)] || "application/octet-stream");
      fs.createReadStream(filePath).pipe(res);
      return;
    }
    res.statusCode = 404;
    res.end("Not found");
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  const userDataDir = fs.mkdtempSync("/tmp/d52-test-chrome-");
  const proc = spawn(CHROME, [
    "--headless",
    "--no-sandbox",
    "--disable-gpu",
    "--remote-debugging-port=0",
    `--user-data-dir=${userDataDir}`,
    "about:blank",
  ], { stdio: ["ignore", "pipe", "pipe"] });

  try {
    const wsUrl = await new Promise<string>((resolve, reject) => {
      let buf = "";
      const onData = (chunk: Buffer) => {
        buf += chunk.toString();
        const m = buf.match(/DevTools listening on (ws:\/\/[^\s]+)/);
        if (m) resolve(m[1]);
      };
      proc.stderr.on("data", onData);
      proc.stdout.on("data", onData);
      proc.on("exit", (code) => reject(new Error(`chrome exited ${code}: ${buf}`)));
    });
    const targets = (await (await fetch(wsUrl.replace(/^ws:/, "http:").replace(/\/devtools\/browser\/.*$/, "/json/list"))).json()) as Array<{ type: string; webSocketDebuggerUrl: string }>;
    const pageTarget = targets.find((t) => t.type === "page")!;
    const ws = new WebSocket(pageTarget.webSocketDebuggerUrl);
    let nextId = 0;
    const pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
    await new Promise<void>((resolve, reject) => {
      ws.addEventListener("open", () => resolve());
      ws.addEventListener("error", () => reject(new Error("ws error")));
      ws.addEventListener("message", (ev) => {
        const msg = JSON.parse(String(ev.data));
        if (msg.id && pending.has(msg.id)) {
          const p = pending.get(msg.id)!;
          pending.delete(msg.id);
          if (msg.error) p.reject(new Error(JSON.stringify(msg.error)));
          else p.resolve(msg.result);
        }
      });
    });
    const send = (method: string, params: Record<string, unknown> = {}) => {
      const id = ++nextId;
      return new Promise<any>((resolve, reject) => {
        pending.set(id, { resolve, reject });
        ws.send(JSON.stringify({ id, method, params }));
      });
    };

    await send("Page.enable");
    await send("Runtime.enable");
    const pageUrl = `http://127.0.0.1:${port}/mission/operate.html`;

    for (const [w, h] of [[1440, 900], [390, 844]] as const) {
      await send("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 1, mobile: w < 600 });
      await send("Page.navigate", { url: pageUrl });
      const evalLayout = () => send("Runtime.evaluate", {
        returnByValue: true,
        expression: `(() => {
          const rect = (el) => {
            if (!el) return null;
            const r = el.getBoundingClientRect();
            const cs = getComputedStyle(el);
            if (cs.display === "none" || cs.visibility === "hidden" || el.hidden || (r.width === 0 && r.height === 0)) return null;
            return { x: r.left, y: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
          };
          const controls = [
            ["brand-h1", document.querySelector(".topbar-brand h1")],
            ["mission-state", document.getElementById("mission-state")],
            ["sample-tag", document.getElementById("sample-tag")],
            ["picker-label", document.querySelector(".topbar .picker-label")],
            ["mission-picker", document.getElementById("mission-picker")],
            ["goal-check-slot", document.getElementById("goal-check-slot")],
            ["show-archived-toggle", document.querySelector(".topbar .show-archived-toggle")],
            ["refresh-missions-btn", document.getElementById("refresh-missions-btn")],
            ["new-mission-btn", document.getElementById("new-mission-btn")],
            ["drawer-toggle-btn", document.getElementById("drawer-toggle-btn")],
            ["owner-login", document.getElementById("owner-login")],
            ["menu-toggle-btn", document.getElementById("menu-toggle-btn")],
          ].map(([name, el]) => ({ name, rect: rect(el) })).filter((c) => c.rect !== null);
          const overlapsOf = (items) => {
            const out = [];
            for (let i = 0; i < items.length; i++) {
              for (let j = i + 1; j < items.length; j++) {
                const a = items[i].rect, b = items[j].rect;
                if (a.x < b.right && a.right > b.x && a.y < b.bottom && a.bottom > b.y) {
                  out.push([items[i].name, items[j].name]);
                }
              }
            }
            return out;
          };
          const overlaps = overlapsOf(controls);
          const stageItems = [
            ...Array.from(document.querySelectorAll(".stagebar .stage-bar-btn")).map((el, i) => ({ name: "stage-btn-" + i + ":" + el.textContent?.trim(), rect: rect(el) })),
            ...Array.from(document.querySelectorAll(".stagebar .summary-item")).map((el, i) => ({ name: "summary-" + i + ":" + el.textContent?.trim(), rect: rect(el) })),
            ...Array.from(document.querySelectorAll("#stop-slot button")).map((el, i) => ({ name: "stop-" + i, rect: rect(el) })),
          ].filter((c) => c.rect !== null);
          const stageOverlaps = overlapsOf(stageItems);
          const mainHeader = document.querySelector("#canvas-main .panel-header");
          const mainH2 = document.querySelector("#canvas-main .panel-header h2");
          const canvasHeaderItems = [
            { name: "main-h2", rect: rect(mainH2) },
            ...Array.from(document.querySelectorAll("#canvas-main .canvas-controls > select, #canvas-main .canvas-controls .btn")).map((el, i) => ({ name: "canvas-ctrl-" + i, rect: rect(el) })),
          ].filter((c) => c.rect !== null);
          const canvasHeaderOverlaps = overlapsOf(canvasHeaderItems);
          const staleWrap = document.querySelector(".stale-panes");
          return {
            overlaps,
            stageOverlaps,
            stageCount: stageItems.length,
            canvasHeaderOverlaps,
            hasGoalCheck: controls.some((c) => c.name === "goal-check-slot"),
            staleInsideHeader: Boolean(mainHeader && staleWrap && mainHeader.contains(staleWrap)),
            staleRect: rect(staleWrap),
            staleHidden: staleWrap?.hidden ?? null,
            staleHtml: staleWrap?.innerHTML ?? null,
            pickerOpts: document.querySelectorAll("#pane-picker-main option").length,
            headerRect: rect(mainHeader),
            h2Truncated: mainH2 ? mainH2.scrollWidth > mainH2.clientWidth : false,
          };
        })()`,
      });
      let v: any = null;
      const deadline = Date.now() + 5000;
      while (Date.now() < deadline) {
        const res = await evalLayout();
        v = res.result.value;
        if (v?.hasGoalCheck && v?.staleRect && v?.stageCount > 0) break;
        await new Promise((r) => setTimeout(r, 100));
      }
      assert.equal(v.hasGoalCheck, true, `goal-check pill visible at ${w}x${h}`);
      assert.deepEqual(v.overlaps, [], `no topbar overlaps at ${w}x${h}: ${JSON.stringify(v.overlaps)}`);
      assert.ok(v.stageCount > 0, `stagebar items rendered at ${w}x${h}`);
      assert.deepEqual(v.stageOverlaps, [], `no stagebar overlaps at ${w}x${h}: ${JSON.stringify(v.stageOverlaps)}`);
      assert.deepEqual(v.canvasHeaderOverlaps, [], `no Main Canvas header overlaps at ${w}x${h}: ${JSON.stringify(v.canvasHeaderOverlaps)}`);
      assert.equal(v.staleInsideHeader, false, `stale-panes not inside header at ${w}x${h}`);
      assert.ok(v.staleRect && v.headerRect && v.staleRect.y >= v.headerRect.bottom - 1, `stale-panes sits under header at ${w}x${h}: ${JSON.stringify({ staleRect: v.staleRect, staleHidden: v.staleHidden, staleHtml: v.staleHtml, pickerOpts: v.pickerOpts, headerRect: v.headerRect })}`);
      assert.equal(v.h2Truncated, false, `Main Canvas title is not truncated at ${w}x${h}`);
    }
    ws.close();
  } finally {
    proc.kill();
    server.close();
    // Chrome may still be flushing its profile right after kill(); a cleanup
    // race (ENOTEMPTY) must not fail the layout check. Retry, then give up quietly.
    try {
      fs.rmSync(userDataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    } catch {
      /* leftover temp profile is harmless */
    }
  }
});
