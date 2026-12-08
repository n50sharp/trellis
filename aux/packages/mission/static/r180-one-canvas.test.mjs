// R180 item 6 (Cheng 8 Dec: "Remove the second canvas"): the Operation page shows ONE canvas. The picker still lists every pane
// (nothing hidden), an older saved canvas state that names a second slot loads without error and the second slot is never shown or posted.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { FakeDocument } from "../src/kanban/fakedom.ts";
import { mountOperate } from "./operate.mjs";

const flush = () => new Promise((r) => setTimeout(r, 15));
const json = (status, body) => ({ ok: status < 400, status, json: async () => body });

function makeMemoryStorage() {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) };
}

function makeOperateDom() {
  const doc = new FakeDocument();
  const add = (tag, id) => {
    const el = doc.createElement(tag);
    el.id = id;
    doc.body.appendChild(el);
    return el;
  };
  for (const [tag, id] of [["select", "mission-picker"], ["select", "pane-picker-main"], ["iframe", "canvas-frame-main"], ["div", "canvas-empty-main"],
    ["img", "canvas-shot-main"], ["p", "canvas-shot-note-main"], ["p", "canvas-ext-note-main"], ["div", "learn-slot-main"], ["div", "open-app-slot-main"]]) add(tag, id);
  return doc;
}

test("R180 item 6: operate.html has one canvas panel, one canvas iframe, one pane picker and no canvas-second", () => {
  const html = readFileSync(new URL("./operate.html", import.meta.url), "utf8");
  assert.equal((html.match(/<iframe\b[^>]*\bid="canvas-frame-[a-z]+"/g) ?? []).length, 1, "one canvas iframe");
  assert.match(html, /<iframe\b[^>]*\bid="canvas-frame-main"/);
  assert.equal((html.match(/<select\b[^>]*\bid="pane-picker-[a-z]+"/g) ?? []).length, 1, "one pane picker");
  assert.match(html, /<select\b[^>]*\bid="pane-picker-main"/);
  assert.equal((html.match(/class="[^"]*\bcanvas-panel\b[^"]*"/g) ?? []).length, 1, "one canvas panel");
  assert.doesNotMatch(html, /canvas-second|pane-picker-second|canvas-frame-second|-slot-second|canvas-shot-second|canvas-empty-second/);
  const css = readFileSync(new URL("./operate.css", import.meta.url), "utf8");
  assert.doesNotMatch(css, /canvas-second/);
});

const K1 = "n-ryzen\0p-own";
const K2 = "n-ryzen\0p-agent";
const KMIN = "n-eff\0p-min";

test("R180 item 6: an old saved canvas state with a second slot loads, shows the main pane in the one picker, and never posts a second slot; every pane stays listed", async () => {
  const posts = [];
  const embeds = [];
  const ownerPane = { pane_id: "p-own", node_id: "n-ryzen", url: "https://own.test/", title: "own.test", source: "owner_open_app" };
  const agentPane = { pane_id: "p-agent", node_id: "n-ryzen", app: "https://helper.test", url: "https://helper.test/", title: "helper.test", source: "mission_task", agent_id: "helper" };
  const minionPane = { pane_id: "p-min", title: "Billing", app: "http://127.0.0.1:6000", url: "http://127.0.0.1:6000/", source: "mission_task" };
  const doFetch = async (url, init = {}) => {
    const method = (init.method || "GET").toUpperCase();
    const u = new URL(url, "http://x");
    if (u.pathname === "/mission/api/missions") return json(200, { login: "alice", missions: [{ mission_id: "m-1", objective: "One", state: "running" }] });
    if (u.pathname === "/mission/api/m-1/kanban") return json(200, { mission_id: "m-1", columns: {}, minions: [] });
    if (u.pathname === "/mission/api/m-1/mode") return json(200, { mode: "operator", scope: "mission" });
    if (u.pathname === "/mission/api/machines") return json(200, { machines: [{ node_id: "n-ryzen", role: "overlord", online: true, name: "ryzen" }, { node_id: "n-eff", name: "effibit01", online: true }] });
    if (u.pathname === "/mission/api/minion-panes") return json(200, { panes: [minionPane] });
    if (u.pathname === "/mission/api/missions/m-1/canvas-state") {
      if (method === "POST") posts.push(JSON.parse(init.body));
      // what an older Kheira saved: both slots
      return json(200, { rev: "r-1", slots: { main: K1, second: K2 }, owner_panes: [ownerPane], agent_panes: [agentPane] });
    }
    if (u.pathname.startsWith("/canvas/")) {
      embeds.push(u.searchParams.get("pane"));
      return { ok: true, status: 200, text: async () => "<html></html>" };
    }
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
  // a poll later nothing changes and nothing throws
  for (const t of canvasTimers) await t();
  await flush();

  const picker = doc.getElementById("pane-picker-main");
  assert.equal(doc.getElementById("pane-picker-second"), null, "there is no second picker");
  assert.equal(doc.getElementById("canvas-frame-second"), null, "there is no second frame");
  assert.equal(picker.value, K1, "the one picker shows the main slot's pane");
  const frame = doc.getElementById("canvas-frame-main");
  assert.equal(frame.hidden, false);
  assert.match(frame.src, /pane=n-ryzen%00p-own/);
  assert.ok(!embeds.some((e) => e && e.includes("p-agent")), "the old second slot's pane is not loaded in any frame");
  assert.deepEqual(posts.filter((p) => p.slot === "second"), [], "a second slot is never posted");
  assert.deepEqual(posts.filter((p) => p.op === "slot" && p.slot !== "main"), []);

  // nothing hidden: the owner's pane, the agent's pane and a minion's pane are all options
  const values = picker.querySelectorAll("option").map((o) => o.value);
  for (const k of [K1, K2, KMIN]) assert.ok(values.includes(k), `the picker lists ${JSON.stringify(k)}; got ${JSON.stringify(values)}`);
  op.close();
});
