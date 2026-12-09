// v1.1.0 C16 (docs/78-v110-design.md 5.2, 5.4, 5.7, 6.5): Read-only Skill health view in Learn panel + Memory Skills list.
// Covers all 6 fixture states (working, broken_after_working + held, broken_after_working + needs_attention, never_worked,
// retired, untested), zero <button> elements inside .learn-health-panel, lazy what_changed fetch on <details> open,
// Memory skill badges, and a D33 headless Chrome check at 1440x900.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { test } from "node:test";

import { FakeDocument } from "../src/kanban/fakedom.ts";
import { mountLearn } from "./learn.mjs";
import { mountMemory } from "./memory.mjs";

const flush = () => new Promise((r) => setTimeout(r, 0));
const json = (status, body) => ({ ok: status < 400, status, json: async () => body });

function collectButtons(root) {
  const out = [];
  const walk = (el) => {
    if (!el) return;
    if (String(el.tagName || "").toUpperCase() === "BUTTON") out.push(el);
    for (const c of el.children ?? []) walk(c);
  };
  walk(root);
  return out;
}

function sixFixtureHealth() {
  return [
    {
      skill: "deploy-site",
      title: "Deploy site",
      state: "working",
      runs: 12,
      good_runs: 12,
      bad_runs: 0,
      last_run_at: "2026-12-09T10:00:00Z",
      last_good_run: "r-deploy-12",
      first_bad_run: null,
      held: false,
      needs_attention: false,
    },
    {
      skill: "sync-orders",
      title: "Sync orders",
      state: "broken_after_working",
      runs: 21,
      good_runs: 5,
      bad_runs: 16,
      last_run_at: "2026-12-09T11:00:00Z",
      last_good_run: "r-sync-5",
      first_bad_run: "r-sync-6",
      held: true,
      held_since: "2026-12-09T10:30:00Z",
      needs_attention: false,
      cause: "Login button missing after app update",
      action: "rollback",
      groups_summary: "14x the same way, 2 other ways",
      chat_words: "tell Kheira: roll back sync-orders",
    },
    {
      skill: "export-csv",
      title: "Export CSV",
      state: "broken_after_working",
      runs: 8,
      good_runs: 6,
      bad_runs: 2,
      last_run_at: "2026-12-09T09:00:00Z",
      last_good_run: "r-csv-6",
      first_bad_run: "r-csv-7",
      held: false,
      needs_attention: true,
      cause: "Export dialog moved to Settings",
      action: "needs_attention",
      groups_summary: "2x the same way",
      chat_words: "tell Kheira: repair export-csv",
    },
    {
      skill: "draft-invoice",
      title: "Draft invoice",
      state: "never_worked",
      runs: 4,
      good_runs: 0,
      bad_runs: 4,
      last_run_at: "2026-12-08T15:00:00Z",
      last_good_run: null,
      first_bad_run: "r-inv-1",
      held: false,
      needs_attention: false,
      cause: "It never worked.",
      action: "needs_attention",
    },
    {
      skill: "legacy-import",
      title: "Legacy import",
      state: "retired",
      runs: 9,
      good_runs: 7,
      bad_runs: 2,
      last_run_at: "2026-12-01T12:00:00Z",
      last_good_run: "r-leg-7",
      first_bad_run: "r-leg-8",
      held: false,
      retired: true,
      needs_attention: false,
      chat_words: "tell Kheira: restore skill legacy-import",
    },
    {
      skill: "check-alerts",
      title: "Check alerts",
      state: "untested",
      runs: 0,
      good_runs: 0,
      bad_runs: 0,
      last_run_at: null,
      last_good_run: null,
      first_bad_run: null,
      held: false,
      needs_attention: false,
    },
  ];
}

function sixFixtureLearnSkills() {
  return sixFixtureHealth().map((h) => ({
    id: h.skill,
    name: h.title,
    title: h.title,
    steps: 3,
    app: { name: "Console", origin: "http://app.local" },
  }));
}

function fixtureDetailsMap() {
  const list = sixFixtureHealth();
  return {
    "sync-orders": {
      skill: list[1],
      runs: [
        { run_id: "r-sync-6", at: "2026-12-09T10:05:00Z", result: "failed", via: "agent", error_text: "Button #submit missing" },
        { run_id: "r-sync-5", at: "2026-12-09T09:00:00Z", result: "worked", via: "agent" },
      ],
      groups: [
        { fp: "fp-1", count: 14, error_text: "Button #submit missing", failed_step: 2 },
        { fp: "fp-2", count: 2, error_text: "Timeout", failed_step: 3 },
      ],
      what_changed: [
        "skill steps changed (hash a1b2 -> c3d4)",
        "app version changed (1.4.0 -> 1.5.0)",
      ],
      review: {
        first_bad_run: "r-sync-6",
        cause: "Login button missing after app update",
        action: "rollback",
      },
      chat_words: "tell Kheira: roll back sync-orders",
    },
  };
}

test("C16: Learn panel shows health badges on Learned skills and Skill health panel, lazy what_changed, and 0 buttons in .learn-health-panel", async () => {
  const doc = new FakeDocument();
  const slot = doc.createElement("span");
  doc.body.append(slot);
  const calls = [];
  const healthList = sixFixtureHealth();
  const learnSkills = sixFixtureLearnSkills();
  const detailsMap = fixtureDetailsMap();

  const fetch = async (url, init = {}) => {
    const method = init.method || "GET";
    calls.push({ method, url });
    if (url.endsWith("/mode")) return json(200, { mode: "advisor" });
    if (url.endsWith("/learn/skills")) return json(200, { skills: learnSkills, ops: [] });
    if (url.endsWith("/skills/health")) {
      return json(200, { skills: healthList, chat_hint: "To act on a skill, tell Kheira in chat." });
    }
    const detailMatch = /\/skills\/health\/([^/?]+)$/.exec(url);
    if (detailMatch) {
      const name = decodeURIComponent(detailMatch[1]);
      if (detailsMap[name]) return json(200, detailsMap[name]);
      const summary = healthList.find((s) => s.skill === name);
      if (summary) return json(200, { skill: summary, runs: [], groups: [], what_changed: ["no recorded changes"], review: null, chat_words: summary.chat_words || "" });
      return json(404, { error: { code: "E_NOT_FOUND", message: "unknown skill" } });
    }
    if (url.endsWith("/assist/learn-reviews")) return json(200, { messages: [] });
    if (url.includes("/learn/api/status")) return json(200, { learning: false, sessions: [] });
    return json(404, { error: { code: "E_NOT_FOUND", message: "not found" } });
  };

  mountLearn(doc, slot, { apiBase: "/mission/api", fetch, alwaysShow: true });
  slot.querySelector(".learn-toggle").click();
  await flush();
  await flush();

  const skillsList = slot.querySelector(".learn-list");
  assert.ok(skillsList, "Learned skills list exists");
  const skillsText = skillsList.textContent;
  for (const label of ["working", "broken after working", "on hold", "needs you", "never worked", "retired", "untested"]) {
    assert.ok(skillsText.includes(label), `Learned skills list shows "${label}"`);
  }

  const healthPanel = slot.querySelector(".learn-health-panel");
  assert.ok(healthPanel, "Skill health panel exists");
  assert.equal(collectButtons(healthPanel).length, 0, "Skill health panel has zero <button> elements");

  const healthText = healthPanel.textContent;
  for (const expected of [
    "working",
    "broken after working",
    "on hold",
    "needs you",
    "never worked",
    "retired",
    "untested",
    "r-sync-5",
    "r-sync-6",
    "Login button missing after app update",
    "14x the same way, 2 other ways",
    "tell Kheira: roll back sync-orders",
  ]) {
    assert.ok(healthText.includes(expected), `Skill health panel shows "${expected}"`);
  }

  const syncDetails = healthPanel.querySelector(".learn-health-changed");
  assert.ok(syncDetails, "<details class='learn-health-changed'> exists");
  syncDetails.open = true;
  syncDetails.dispatch("toggle");
  await flush();
  await flush();

  assert.ok(calls.some((c) => c.method === "GET" && c.url.includes("/mission/api/skills/health/sync-orders")), "opening details fetches detail endpoint");
  assert.ok(syncDetails.textContent.includes("skill steps changed (hash a1b2 -> c3d4)"), "renders what_changed line 1");
  assert.ok(syncDetails.textContent.includes("app version changed (1.4.0 -> 1.5.0)"), "renders what_changed line 2");
  assert.equal(collectButtons(healthPanel).length, 0, "still zero <button> elements after expanding details");
});

test("C16: Memory panel Skills list shows the same health badges (working, broken after working, never worked, retired, on hold, needs you)", async () => {
  const doc = new FakeDocument();
  const slot = doc.createElement("span");
  doc.body.append(slot);

  const memorySkills = [
    { ref: "skill:deploy-site", text: "Deploy site", source: "overlord · skill", state: "active", health_state: "working" },
    { ref: "skill:sync-orders", text: "Sync orders", source: "overlord · skill", state: "active", health_state: "broken_after_working", held: true },
    { ref: "skill:export-csv", text: "Export CSV", source: "overlord · skill", state: "active", health_state: "broken_after_working", needs_attention: true },
    { ref: "skill:draft-invoice", text: "Draft invoice", source: "overlord · skill", state: "active", health_state: "never_worked" },
    { ref: "skill:legacy-import", text: "Legacy import", source: "overlord · archived skill", state: "archived", health_state: "retired" },
    { ref: "skill:check-alerts", text: "Check alerts", source: "overlord · skill", state: "active", health_state: "untested" },
  ];

  const fetch = async (url) => {
    const p = new URL(url, "http://ui.local").pathname;
    if (p.endsWith("/memory")) return json(200, { lists: ["items", "notes", "skills", "changes"], line: "Deleted memories stop being used." });
    if (p.endsWith("/memory/items")) return json(200, { items: [] });
    if (p.endsWith("/memory/notes")) return json(200, { notes: [] });
    if (p.endsWith("/memory/skills")) return json(200, { skills: memorySkills });
    if (p.endsWith("/memory/changes")) return json(200, { changes: [] });
    return json(404, { error: { code: "E_NOT_FOUND", message: "not found" } });
  };

  mountMemory(doc, slot, { apiBase: "/mission/api", fetch });
  slot.querySelector(".memory-toggle").click();
  await flush();
  await flush();

  const panel = slot.querySelector(".memory-panel");
  assert.ok(panel, "Memory panel exists");
  assert.equal(collectButtons(panel).length, 0, "Memory panel remains strictly read-only");
  const text = panel.textContent;
  for (const label of ["working", "broken after working", "never worked", "retired", "on hold", "needs you"]) {
    assert.ok(text.includes(label), `Memory Skills list shows "${label}"`);
  }
});

const CHROME_PATH = "/opt/trellis/chrome-headless-shell/chrome-headless-shell-linux64/chrome-headless-shell";
test("C16 D33 headless Chrome 1440x900: renders 6 skill health badges, groups_summary, chat_words, what_changed, and 0 buttons", { skip: !fs.existsSync(CHROME_PATH) }, async () => {
  const staticDir = import.meta.dirname;
  const MIME = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".mjs": "application/javascript; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8",
  };
  const mission = {
    mission_id: "m-c16-test",
    objective: "Verify skill health view",
    state: "paused",
    stage: "run",
    mode: "advisor",
    archived: false,
  };
  const healthList = sixFixtureHealth();
  const learnSkills = sixFixtureLearnSkills();
  const detailsMap = fixtureDetailsMap();

  const server = http.createServer((req, res) => {
    const urlPath = (req.url || "/").split("?")[0];
    if (urlPath.startsWith("/mission/api/") || urlPath.startsWith("/api/") || urlPath.startsWith("/ops/")) {
      res.setHeader("Content-Type", "application/json");
      if (urlPath === "/mission/api/missions") {
        res.end(JSON.stringify({ login: "cheng@tailnet", missions: [mission], selected_id: mission.mission_id }));
        return;
      }
      if (urlPath === "/mission/api/missions/m-c16-test") {
        res.end(JSON.stringify({ mission }));
        return;
      }
      if (urlPath === "/mission/api/missions/m-c16-test/mode") {
        res.end(JSON.stringify({ mode: "advisor" }));
        return;
      }
      if (urlPath === "/mission/api/learn/skills") {
        res.end(JSON.stringify({ skills: learnSkills, ops: [] }));
        return;
      }
      if (urlPath === "/mission/api/skills/health") {
        res.end(JSON.stringify({ skills: healthList, chat_hint: "To act on a skill, tell Kheira in chat." }));
        return;
      }
      const dm = /^\/mission\/api\/skills\/health\/([^/]+)$/.exec(urlPath);
      if (dm) {
        const name = decodeURIComponent(dm[1]);
        const detail = detailsMap[name] ?? {
          skill: healthList.find((s) => s.skill === name),
          runs: [],
          groups: [],
          what_changed: ["no recorded changes"],
          review: null,
          chat_words: "",
        };
        res.end(JSON.stringify(detail));
        return;
      }
      if (urlPath === "/mission/api/assist/learn-reviews") {
        res.end(JSON.stringify({ messages: [] }));
        return;
      }
      if (urlPath.includes("/learn/api/status")) {
        res.end(JSON.stringify({ learning: false, sessions: [] }));
        return;
      }
      if (urlPath.includes("/canvas-state")) {
        res.end(JSON.stringify({ rev: "r-1", slots: {}, owner_panes: [], agent_panes: [] }));
        return;
      }
      if (urlPath.includes("/machines")) {
        res.end(JSON.stringify({ machines: [{ node_id: "effibit01", name: "effibit01", online: true, status: "online" }] }));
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
      res.end(JSON.stringify({}));
      return;
    }
    const rel = urlPath.replace(/^\/mission\//, "").replace(/^\/+/, "") || "operate.html";
    const canvasStaticDir = path.resolve(staticDir, "../../canvas/static");
    const candidate = rel.startsWith("theme/") ? path.resolve(canvasStaticDir, rel) : path.resolve(staticDir, rel);
    const allowedRoot = rel.startsWith("theme/") ? canvasStaticDir : staticDir;
    if (!candidate.startsWith(allowedRoot) || !fs.existsSync(candidate) || !fs.statSync(candidate).isFile()) {
      res.writeHead(404);
      res.end("Not found");
      return;
    }
    res.setHeader("Content-Type", MIME[path.extname(candidate)] || "application/octet-stream");
    res.end(fs.readFileSync(candidate));
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const userDataDir = fs.mkdtempSync("/tmp/c16-test-chrome-");
  const proc = spawn(CHROME_PATH, [
    "--headless",
    "--no-sandbox",
    "--disable-gpu",
    "--remote-debugging-port=0",
    `--user-data-dir=${userDataDir}`,
    "about:blank",
  ], { stdio: ["ignore", "pipe", "pipe"] });

  try {
    const wsUrl = await new Promise((resolve, reject) => {
      let buf = "";
      const onData = (chunk) => {
        buf += chunk.toString();
        const m = buf.match(/DevTools listening on (ws:\/\/[^\s]+)/);
        if (m) resolve(m[1]);
      };
      proc.stderr.on("data", onData);
      proc.stdout.on("data", onData);
      proc.on("exit", (code) => reject(new Error(`chrome exited ${code}: ${buf}`)));
    });
    const targets = await (await fetch(wsUrl.replace(/^ws:/, "http:").replace(/\/devtools\/browser\/.*$/, "/json/list"))).json();
    const pageTarget = targets.find((t) => t.type === "page");
    const ws = new WebSocket(pageTarget.webSocketDebuggerUrl);
    let nextId = 0;
    const pending = new Map();
    await new Promise((resolve, reject) => {
      ws.addEventListener("open", () => resolve());
      ws.addEventListener("error", () => reject(new Error("ws error")));
      ws.addEventListener("message", (ev) => {
        const msg = JSON.parse(String(ev.data));
        if (msg.id && pending.has(msg.id)) {
          const p = pending.get(msg.id);
          pending.delete(msg.id);
          if (msg.error) p.reject(new Error(JSON.stringify(msg.error)));
          else p.resolve(msg.result);
        }
      });
    });
    const send = (method, params = {}) => {
      const id = ++nextId;
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        ws.send(JSON.stringify({ id, method, params }));
      });
    };

    await send("Page.enable");
    await send("Runtime.enable");
    await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    await send("Page.navigate", { url: `http://127.0.0.1:${port}/mission/operate.html` });

    let opened = false;
    for (let attempt = 0; attempt < 30; attempt++) {
      await new Promise((r) => setTimeout(r, 80));
      const res = await send("Runtime.evaluate", {
        returnByValue: true,
        expression: `(() => {
          const btn = document.querySelector(".learn-toggle");
          if (!btn || btn.closest("[hidden]")) return false;
          btn.click();
          return true;
        })()`,
      });
      if (res?.result?.value) {
        opened = true;
        break;
      }
    }
    assert.ok(opened, "Watch/Learn toggle became visible and clicked");

    let panelState = null;
    for (let attempt = 0; attempt < 30; attempt++) {
      await new Promise((r) => setTimeout(r, 80));
      const res = await send("Runtime.evaluate", {
        returnByValue: true,
        expression: `(() => {
          const panel = document.querySelector(".learn-health-panel");
          if (!panel || !panel.textContent.includes("sync-orders")) return null;
          const det = panel.querySelector("details.learn-health-changed");
          if (det && !det.open) {
            det.querySelector("summary")?.click();
            return null;
          }
          if (det && !det.textContent.includes("skill steps changed")) return null;
          return {
            text: panel.textContent,
            detailsText: det ? det.textContent : "",
            buttonCount: panel.querySelectorAll("button").length,
          };
        })()`,
      });
      if (res?.result?.value) {
        panelState = res.result.value;
        break;
      }
    }
    assert.ok(panelState, "Skill health panel rendered and expanded details");
    assert.equal(panelState.buttonCount, 0, "0 <button> elements in .learn-health-panel");
    for (const expected of [
      "working",
      "broken after working",
      "on hold",
      "needs you",
      "never worked",
      "retired",
      "untested",
      "14x the same way, 2 other ways",
      "tell Kheira: roll back sync-orders",
    ]) {
      assert.ok(panelState.text.includes(expected), `Chrome rendered "${expected}"`);
    }
    assert.ok(panelState.detailsText.includes("skill steps changed (hash a1b2 -> c3d4)"), "Chrome rendered what_changed");
    ws.close();
  } finally {
    proc.kill("SIGKILL");
    server.close();
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
});
