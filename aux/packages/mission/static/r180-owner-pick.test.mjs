// R180 part A (Cheng 8 Dec: "Never; your pick stays until you change it"): on both pages the owner's pick of a pane for the one canvas
// holds while the agent opens new panes or moves to another one; a small line says where the agent works when the canvas shows
// another pane; picking the agent's own pane lets the canvas follow the agent again. Both pages have exactly one canvas and one picker.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { FakeDocument } from "../src/kanban/fakedom.ts";
import { mountMinionOperate } from "./minion-operate.mjs";
import { mountOperate } from "./operate.mjs";

const flush = () => new Promise((r) => setTimeout(r, 15));
const json = (status, body) => ({ ok: status < 400, status, json: async () => body });
const read = (name) => readFileSync(new URL(name, import.meta.url), "utf8");

function makeMemoryStorage() {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) };
}

test("R180 part A: each page has exactly one canvas frame, one pane picker and one 'agent is working in' line", () => {
  const op = read("./operate.html");
  assert.equal((op.match(/<iframe\b[^>]*\bid="canvas-frame-[a-z]+"/g) ?? []).length, 1, "Operation page: one canvas frame");
  assert.equal((op.match(/<select\b[^>]*\bid="pane-picker-[a-z]+"/g) ?? []).length, 1, "Operation page: one pane picker");
  assert.equal((op.match(/\bid="canvas-agent-note-main"/g) ?? []).length, 1);
  const mi = read("./minion-operate.html");
  assert.equal((mi.match(/<iframe\b/g) ?? []).length, 1, "minion page: one canvas frame");
  assert.equal((mi.match(/<select\b[^>]*\bid="pane-picker"/g) ?? []).length, 1, "minion page: one pane picker");
  assert.equal((mi.match(/<select\b[^>]*\bid="pane-picker[^"]*"/g) ?? []).length, 1);
  assert.equal((mi.match(/\bid="canvas-agent-note"/g) ?? []).length, 1);
  assert.doesNotMatch(mi, /canvas-second|pane-picker-second/);
});

test("R180 part A: the canvas poll asks every 2 s while a mission runs (opts.canvasLivePollMs), else every canvasPollMs", () => {
  const src = read("./operate.mjs");
  assert.match(src, /canvasLivePollMs \?\? 2000/);
  assert.match(src, /getIntervalMs: canvasEvery/);
  assert.match(src, /state\.missions\.some\(\(m\) => m\?\.state === "running"\)/);
});

// ---- Operation page ----
const OWN = "n-ryzen\0p-own";
const AG1 = "n-ryzen\0p-ag1";
const AG2 = "n-ryzen\0p-ag2";
const ownerPane = { pane_id: "p-own", node_id: "n-ryzen", app: "https://own.test", url: "https://own.test/", title: "own.test", source: "owner_open_app" };
const ag1 = { pane_id: "p-ag1", node_id: "n-ryzen", app: "https://helper.test", url: "https://helper.test/", title: "helper.test", source: "mission_task", agent_id: "helper" };
const ag2 = { pane_id: "p-ag2", node_id: "n-ryzen", app: "https://own.test", url: "https://own.test/two", title: "second.test", source: "mission_task", agent_id: "helper" };

function makeOperateDom() {
  const doc = new FakeDocument();
  for (const [tag, id] of [["select", "mission-picker"], ["select", "pane-picker-main"], ["iframe", "canvas-frame-main"], ["div", "canvas-empty-main"],
    ["img", "canvas-shot-main"], ["p", "canvas-shot-note-main"], ["p", "canvas-ext-note-main"], ["p", "canvas-agent-note-main"], ["div", "learn-slot-main"], ["div", "open-app-slot-main"]]) {
    const el = doc.createElement(tag);
    el.id = id;
    doc.body.appendChild(el);
  }
  return doc;
}

test("R180 part A (Operation page): with owner_pick in the served view a new agent pane or a moved agent never switches the picker; the note says where the agent is", async () => {
  const server = { slots: { main: OWN }, owner_pick: true, agent_pane: AG1, agentPanes: [ag1], rev: 1 };
  const posts = [];
  const doFetch = async (url, init = {}) => {
    const method = (init.method || "GET").toUpperCase();
    const u = new URL(url, "http://x");
    if (u.pathname === "/mission/api/missions") return json(200, { login: "alice", missions: [{ mission_id: "m-1", objective: "Pick", state: "running" }] });
    if (u.pathname === "/mission/api/m-1/kanban") return json(200, { mission_id: "m-1", columns: {}, minions: [] });
    if (u.pathname === "/mission/api/m-1/mode") return json(200, { mode: "operator", scope: "mission" });
    if (u.pathname === "/mission/api/machines") return json(200, { machines: [{ node_id: "n-ryzen", role: "overlord", online: true, name: "ryzen" }] });
    if (u.pathname === "/mission/api/minion-panes") return json(200, { panes: [] });
    if (u.pathname === "/mission/api/missions/m-1/canvas-state") {
      if (method === "POST") {
        const b = JSON.parse(init.body);
        posts.push(b);
        if (b.op === "slot") {
          server.slots = { ...server.slots, [b.slot]: b.key };
          server.owner_pick = Boolean(b.key) && b.key !== server.agent_pane;
        }
        server.rev++;
      }
      return json(200, {
        rev: `r-${server.rev}`, slots: server.slots, owner_panes: [ownerPane], agent_panes: server.agentPanes, ext_current: "1.0.20",
        agent_pane: server.agent_pane, ...(server.owner_pick ? { owner_pick: true } : {}),
      });
    }
    if (u.pathname.startsWith("/canvas/")) return { ok: true, status: 200, text: async () => "<html></html>" };
    return json(404, {});
  };
  const doc = makeOperateDom();
  const canvasTimers = [];
  const op = mountOperate(doc, {
    fetch: doFetch, EventSource: null, sessionStorage: makeMemoryStorage(), location: { search: "?mission=m-1", hash: "" },
    canvasSetInterval: (fn) => (canvasTimers.push(fn), canvasTimers.length), canvasClearInterval: () => {},
    shotSetInterval: () => 1, shotClearInterval: () => {}, minionListMs: 0,
  });
  await op.ready;
  await flush();
  const picker = doc.getElementById("pane-picker-main");
  const frame = doc.getElementById("canvas-frame-main");
  const note = doc.getElementById("canvas-agent-note-main");
  const poll = async () => { for (const t of canvasTimers) await t(); await flush(); };

  assert.equal(doc.body.querySelectorAll("iframe").length, 1, "one canvas frame");
  assert.equal(doc.body.querySelectorAll("select").filter((s) => String(s.id).startsWith("pane-picker")).length, 1, "one pane picker");
  assert.equal(picker.value, OWN);
  assert.match(frame.src, /pane=n-ryzen%00p-own/);
  assert.equal(note.hidden, false, "the canvas shows the owner's pick: a line says where the agent works");
  assert.match(note.textContent, /^The agent is working in .*helper\.test/);

  // the agent opens a new pane of the same app and moves there: the owner's pick holds
  server.agentPanes = [ag1, ag2];
  server.agent_pane = AG2;
  server.rev++;
  await poll();
  assert.equal(picker.value, OWN, "never; the pick stays until the owner changes it");
  assert.match(frame.src, /pane=n-ryzen%00p-own/);
  assert.match(note.textContent, /^The agent is working in .*second\.test/);
  assert.equal(note.hidden, false);
  assert.deepEqual(posts.filter((p) => p.op === "slot"), [], "the page never posts a pick of its own");

  // the owner picks the agent's pane: the pick is the agent's, so the canvas follows the agent again and the line goes away
  picker.value = AG2;
  picker.dispatch("change");
  await flush();
  assert.equal(server.owner_pick, false);
  await poll();
  assert.equal(picker.value, AG2);
  assert.equal(note.hidden, true, "the canvas shows the agent's pane: no line");
  assert.equal(note.textContent, "");

  // following again: the main machine moves the slot with the agent
  server.agentPanes = [ag1, ag2];
  server.agent_pane = AG1;
  server.slots = { main: AG1 };
  server.rev++;
  await poll();
  assert.equal(picker.value, AG1, "no owner pick: the canvas follows the agent");
  assert.equal(note.hidden, true);
  op.close();
});

// ---- minion page ----
test("R180 part A (minion page): the owner's pick holds against new agent panes, the line names where the agent works, picking the agent's pane follows again", async () => {
  const doc = new FakeDocument();
  for (const [tag, id] of [["select", "pane-picker"], ["iframe", "canvas-frame"], ["div", "canvas-empty"], ["p", "canvas-ext-note"], ["p", "canvas-agent-note"], ["div", "open-app-slot-main"], ["div", "learn-slot-main"]]) {
    const el = doc.createElement(tag);
    el.id = id;
    doc.body.appendChild(el);
  }
  const X1 = "n-eff\0x-1-ab";
  const tab = { pane_id: "x-1-ab", title: "God's Eye View", app: "http://a.test", url: "http://a.test/", source: "browser_ext", opened_by: "owner", ext_version: "1.0.20", ext_browser: "chrome" };
  const billing = { pane_id: "p-bill", title: "Billing", app: "http://b.test", url: "http://b.test/", source: "mission_task" };
  const orders = { pane_id: "p-ord", title: "Orders", app: "http://a.test", url: "http://a.test/orders", source: "mission_task" };
  const more = { pane_id: "p-more", title: "More", app: "http://a.test", url: "http://a.test/more", source: "mission_task" };
  const server = { panes: [tab, billing], agent_pane: "p-bill", main: X1, owner_pick: true };
  const posts = [];
  const doFetch = async (url, init = {}) => {
    const u = new URL(url, "http://x");
    if (u.pathname === "/mission/api/minion/panes") return json(200, { node_id: "n-eff", node_name: "effibit01", panes: server.panes, agent_pane: server.agent_pane, ext_current: "1.0.20" });
    if (u.pathname === "/mission/api/minion/canvas") {
      if ((init.method || "GET").toUpperCase() === "POST") {
        const b = JSON.parse(init.body);
        posts.push(b);
        server.main = b.key;
        const idOf = (k) => k.slice(k.indexOf("\0") + 1);
        server.owner_pick = Boolean(b.key) && idOf(b.key) !== server.agent_pane;
        return json(200, { ok: true });
      }
      return json(200, { main: server.main, ...(server.owner_pick ? { owner_pick: true } : {}) });
    }
    if (u.pathname === "/mission/api/tasks") return json(200, { tasks: [] });
    if (u.pathname === "/mission/api/flow") return json(200, { join: { state: "joined", overlord: "ryzen" } });
    return json(404, {});
  };
  const m = mountMinionOperate({ doc, fetch: doFetch, pollMs: 0 });
  await m.ready;
  await flush();
  const picker = doc.getElementById("pane-picker");
  const note = doc.getElementById("canvas-agent-note");
  assert.equal(doc.body.querySelectorAll("iframe").length, 1, "one canvas frame");
  assert.equal(doc.body.querySelectorAll("select").length, 1, "one pane picker");
  assert.equal(picker.value, X1);
  assert.equal(note.hidden, false);
  assert.match(note.textContent, /^The agent is working in Billing/);

  // a new agent pane of the same app appears and the agent moves there: the owner's pick holds
  server.panes = [tab, billing, orders];
  server.agent_pane = "p-ord";
  await m.refresh();
  await flush();
  assert.equal(picker.value, X1, "the owner's pick stays");
  assert.match(note.textContent, /^The agent is working in Orders/);
  assert.equal(note.hidden, false);

  // the machine's canvas follows the agent (no owner pick): the page shows its pane and the line goes away
  server.main = "n-eff\0p-ord";
  server.owner_pick = false;
  await m.refresh();
  await flush();
  assert.equal(picker.value, "n-eff\0p-ord");
  assert.equal(note.hidden, true);
  assert.equal(note.textContent, "");

  // the owner picks the tab: it holds against yet another new agent pane
  picker.value = X1;
  picker.dispatch("change");
  await flush();
  assert.deepEqual(posts.at(-1), { key: X1 });
  assert.equal(server.owner_pick, true);
  server.panes = [tab, billing, orders, more];
  server.agent_pane = "p-more";
  await m.refresh();
  await flush();
  assert.equal(picker.value, X1);
  assert.match(note.textContent, /^The agent is working in More/);

  // the owner picks the agent's own pane: following again
  picker.value = "n-eff\0p-more";
  picker.dispatch("change");
  await flush();
  assert.equal(server.owner_pick, false);
  await m.refresh();
  await flush();
  assert.equal(note.hidden, true);
  m.close();
});
