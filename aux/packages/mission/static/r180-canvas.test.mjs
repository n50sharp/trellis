// R180 items 1, 2, 4 (Kheira v1.0.20; CHANGELOG R180). Cheng 8 Dec (verbatim): "There should only be one canvas and you are making a
// mess out of it." / "it should be nothing is hidden, all should be able to display in the canvas by slection".
// The v1.0.19 Changi run: the agent acted in the owner's Ryzen Chrome tab while the canvas beside the chat showed effibit01's old tab
// (a saved choice); the picker had two entries both called "God's Eye View"; the Ryzen add-on was 1.0.14 and its tab froze.
// Now: the canvas follows the main machine's slot, which moves to the pane the agent acts in (agent_pane); every pane of both machines
// is listed (hidden headless ones too), each named with its machine and "agent is here" / "owner tab" / its session; the canvas asks
// for pictures of the agent's pane; and a tab whose add-on is older than Kheira says so inside the canvas.
import assert from "node:assert/strict";
import { test } from "node:test";

import { FakeDocument } from "../src/kanban/fakedom.ts";
import { isAgentOpenedPane, paneWho } from "./canvas-slots.mjs";
import { extOlderNotice, versionOlder } from "./ext-update.mjs";
import { mountMinionOperate } from "./minion-operate.mjs";
import { mountOperate } from "./operate.mjs";
import { paneLabel } from "./pane-label.mjs";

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
    ["img", "canvas-shot-main"], ["p", "canvas-shot-note-main"], ["p", "canvas-ext-note-main"], ["p", "canvas-agent-note-main"], ["div", "learn-slot-main"], ["div", "open-app-slot-main"]]) add(tag, id);
  return doc;
}

const RYZEN_TAB = "n-ryzen\0x-225253689-cc5072";
const EFF_OLD = "n-eff\0x-128651180-b85548";

test("R180 helpers: the agent's pane counts whoever opened it; labels name machine and who; an older add-on is named", () => {
  const ownerTab = { pane_id: "x-225253689-cc5072", node_id: "n-ryzen", source: "browser_ext", opened_by: "owner", title: "God's Eye View" };
  assert.equal(isAgentOpenedPane(ownerTab), false, "an owner tab nobody's agent uses");
  assert.equal(isAgentOpenedPane(ownerTab, RYZEN_TAB), true, "the owner's tab the agent works in is the agent's pane");
  assert.equal(isAgentOpenedPane({ pane_id: "p", source: "mission_task" }), true);
  assert.deepEqual(paneWho(ownerTab, { agentKey: RYZEN_TAB }), ["owner tab", "agent is here"]);
  assert.deepEqual(paneWho({ pane_id: "p-s", node_id: "n-ryzen", source: "agent", session_name: "Agent Chat" }), ["Agent Chat"]);
  const a = paneLabel(ownerTab, { machine: "ryzen", agentKey: RYZEN_TAB, utc: true });
  const b = paneLabel({ pane_id: "x-128651180-b85548", node_id: "n-eff", source: "browser_ext", opened_by: "owner", title: "God's Eye View" }, { machine: "effibit01", agentKey: RYZEN_TAB, utc: true });
  assert.equal(a, "God's Eye View · ryzen · owner tab · agent is here");
  assert.equal(b, "God's Eye View · effibit01 · owner tab");
  assert.equal(versionOlder("1.0.14", "1.0.19"), true);
  assert.equal(versionOlder("1.0.19", "1.0.19"), false);
  assert.equal(versionOlder("1.0.20", "1.0.19"), false, "a newer add-on is not told to update");
  assert.match(extOlderNotice({ ext_version: "1.0.14", ext_browser: "chrome" }, "1.0.19"), /^This tab's Chrome add-on is 1\.0\.14, Kheira is 1\.0\.19/);
  assert.equal(extOlderNotice({ ext_version: "1.0.19" }, "1.0.19"), "");
  assert.equal(extOlderNotice({ source: "mission_task" }, "1.0.19"), "", "a Kheira pane has no add-on");
});

test("R180 (Operation page): the canvas shows the pane the agent acts in, every pane is listed and named apart, an old add-on is said", async () => {
  const server = {
    slots: { main: EFF_OLD },
    agent_pane: undefined,
    rev: 1,
  };
  const agentPanes = [
    { pane_id: "x-225253689-cc5072", node_id: "n-ryzen", title: "God's Eye View", app: "http://127.0.0.1:42003", url: "http://127.0.0.1:42003/", source: "browser_ext", opened_by: "owner", ext_version: "1.0.14", ext_browser: "chrome" },
    { pane_id: "p-hidden", node_id: "n-ryzen", title: "Orders console", app: "http://127.0.0.1:5000", url: "http://127.0.0.1:5000/", source: "mission_task" },
  ];
  const minionPanes = [
    { pane_id: "x-128651180-b85548", title: "God's Eye View", app: "http://127.0.0.1:42003", url: "http://127.0.0.1:42003/", source: "browser_ext", opened_by: "owner", ext_version: "1.0.19", ext_browser: "chrome" },
    { pane_id: "p-eff-hidden", title: "Billing", app: "http://127.0.0.1:6000", url: "http://127.0.0.1:6000/", source: "mission_task" },
  ];
  const frames = [];
  const embeds = [];
  const doFetch = async (url, init = {}) => {
    const method = (init.method || "GET").toUpperCase();
    const u = new URL(url, "http://x");
    if (u.pathname === "/mission/api/missions") return json(200, { login: "alice", missions: [{ mission_id: "m-1", objective: "Changi", state: "running" }] });
    if (u.pathname === "/mission/api/m-1/kanban") return json(200, { mission_id: "m-1", columns: {}, minions: [] });
    if (u.pathname === "/mission/api/m-1/mode") return json(200, { mode: "operator", scope: "mission" });
    if (u.pathname === "/mission/api/machines") return json(200, { machines: [{ node_id: "n-ryzen", role: "overlord", online: true, name: "ryzen" }, { node_id: "n-eff", name: "effibit01", online: true }] });
    if (u.pathname === "/mission/api/minion-panes") return json(200, { panes: minionPanes });
    if (u.pathname === "/mission/api/minion-panes/frame") {
      frames.push(`${u.searchParams.get("node")}\0${u.searchParams.get("pane_id")}`);
      return json(200, { image: "data:image/jpeg;base64,AA" });
    }
    if (u.pathname === "/mission/api/missions/m-1/canvas-state") {
      if (method === "POST") {
        const b = JSON.parse(init.body);
        if (b.op === "slot") {
          server.slots = { ...server.slots, [b.slot]: b.key };
          // the main machine's rule (state.ts ownerPicks): the owner's pick holds unless it is the agent's pane or ""
          server.owner_pick = Boolean(b.key) && b.key !== server.agent_pane;
        }
        server.rev++;
      }
      return json(200, { rev: `r-${server.rev}`, slots: server.slots, owner_panes: [], agent_panes: agentPanes, ext_current: "1.0.19", ...(server.agent_pane ? { agent_pane: server.agent_pane } : {}), ...(server.owner_pick ? { owner_pick: true } : {}) });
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

  const picker = doc.getElementById("pane-picker-main");
  const note = doc.getElementById("canvas-ext-note-main");
  const options = () => picker.querySelectorAll("option").filter((o) => o.value);
  // nothing hidden: both machines' panes, the hidden headless ones too
  assert.deepEqual(options().map((o) => o.value).sort(), ["n-eff\0p-eff-hidden", EFF_OLD, "n-ryzen\0p-hidden", RYZEN_TAB].sort());
  const labels = options().map((o) => o.textContent);
  assert.equal(new Set(labels).size, labels.length, "no two entries read the same");
  const gev = options().filter((o) => o.textContent.startsWith("God's Eye View"));
  assert.match(gev.find((o) => o.value === RYZEN_TAB).textContent, /^God's Eye View · ryzen · owner tab/);
  assert.match(gev.find((o) => o.value === EFF_OLD).textContent, /^God's Eye View · effibit01 · owner tab/);
  assert.equal(picker.value, EFF_OLD, "before the agent acts: the saved choice");
  assert.equal(note.hidden, true, "effibit01's add-on is current: no notice");

  // the agent acts in the owner's Ryzen tab: the main machine moved the mission's slot there
  server.slots = { main: RYZEN_TAB };
  server.agent_pane = RYZEN_TAB;
  server.rev++;
  await canvasTimers[0]();
  await flush();
  assert.equal(picker.value, RYZEN_TAB, "the canvas shows the pane the agent acts in");
  assert.equal(doc.getElementById("canvas-frame-main").hidden, false);
  assert.equal(embeds.at(-1), RYZEN_TAB, "the live frames asked for are the agent's pane's, not the saved one's");
  assert.match(options().find((o) => o.value === RYZEN_TAB).textContent, /owner tab · agent is here/);
  assert.equal(note.hidden, false, "the tab's add-on is older than Kheira: the canvas says so");
  assert.match(note.textContent, /^This tab's Chrome add-on is 1\.0\.14, Kheira is 1\.0\.19/);

  // the owner picks effibit01's tab: it holds (the agent still works in the same Ryzen tab)
  const agentNote = doc.getElementById("canvas-agent-note-main");
  assert.equal(agentNote.hidden, true, "the canvas shows the agent's pane: no 'agent is working in' line");
  picker.value = EFF_OLD;
  picker.dispatch("change");
  await flush();
  assert.equal(server.slots.main, EFF_OLD);
  assert.equal(server.owner_pick, true);
  await canvasTimers[0]();
  await flush();
  assert.equal(picker.value, EFF_OLD, "the owner's pick holds");
  assert.ok(frames.includes(EFF_OLD), `a minion's tab is watched as pictures of that tab; asked for ${JSON.stringify(frames)}`);
  assert.equal(frames.at(-1), EFF_OLD);
  assert.equal(note.hidden, true);
  assert.equal(agentNote.hidden, false, "the canvas shows the owner's pick, not the agent's pane: a line says where the agent is");
  assert.match(agentNote.textContent, /^The agent is working in God's Eye View · ryzen · owner tab/);

  // Cheng 8 Dec: "Never; your pick stays until you change it": the agent moves to another pane, the pick still holds
  server.agent_pane = "n-ryzen\0p-hidden";
  server.rev++;
  await canvasTimers[0]();
  await flush();
  assert.equal(picker.value, EFF_OLD, "the agent moved to another pane: the owner's pick stays");
  assert.match(agentNote.textContent, /^The agent is working in Orders console/);
  assert.equal(agentNote.hidden, false);

  // the owner picks the agent's own pane: the canvas follows the agent again, and the line goes away
  picker.value = "n-ryzen\0p-hidden";
  picker.dispatch("change");
  await flush();
  assert.equal(server.owner_pick, false);
  await canvasTimers[0]();
  await flush();
  assert.equal(picker.value, "n-ryzen\0p-hidden");
  assert.equal(agentNote.hidden, true);
  op.close();
});

test("R180 (Minion page): the pane the agent acts in is named 'agent is here' and an older add-on is said in the canvas", async () => {
  const doc = new FakeDocument();
  for (const [tag, id] of [["select", "pane-picker"], ["iframe", "canvas-frame"], ["div", "canvas-empty"], ["p", "canvas-ext-note"], ["div", "open-app-slot-main"], ["div", "learn-slot-main"]]) {
    const el = doc.createElement(tag);
    el.id = id;
    doc.body.appendChild(el);
  }
  const panes = [
    { pane_id: "x-1-ab", title: "God's Eye View", source: "browser_ext", opened_by: "owner", ext_version: "1.0.14", ext_browser: "Edge" },
    { pane_id: "p-h", title: "God's Eye View", source: "mission_task" },
  ];
  const doFetch = async (url) => {
    const u = new URL(url, "http://x");
    if (u.pathname === "/mission/api/minion/panes") return json(200, { node_id: "n-eff", node_name: "effibit01", panes, agent_pane: "x-1-ab", ext_current: "1.0.19" });
    if (u.pathname === "/mission/api/minion/canvas") return json(200, { main: "n-eff\0x-1-ab" });
    if (u.pathname === "/mission/api/tasks") return json(200, { tasks: [] });
    if (u.pathname === "/mission/api/flow") return json(200, { join: { state: "joined", overlord: "ryzen" } });
    return json(404, {});
  };
  const m = mountMinionOperate({ doc, fetch: doFetch, pollMs: 0 });
  await m.ready;
  await flush();
  const picker = doc.getElementById("pane-picker");
  const opts = picker.querySelectorAll("option").filter((o) => o.value);
  assert.equal(opts.length, 2, "the hidden headless pane is listed too");
  assert.match(opts.find((o) => o.value === "n-eff\0x-1-ab").textContent, /^God's Eye View · effibit01 · owner tab · agent is here/);
  assert.equal(picker.value, "n-eff\0x-1-ab");
  const note = doc.getElementById("canvas-ext-note");
  assert.equal(note.hidden, false);
  assert.match(note.textContent, /^This tab's Edge add-on is 1\.0\.14, Kheira is 1\.0\.19/);
  m.close();
});
