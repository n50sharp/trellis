// v1.2.0 N32 (research/v1.2/03-thermo-nuclear.md item n32): the Operation page's pane picker list, pinned on today's code
// before mountOperate was split into controllers, and the one PaneIndex that now builds it.
// Bridged by src/ui/operate_split.static.test.ts.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { mountOperate } from "./operate.mjs";
import { makeFakeFetch, makeMemoryStorage, makeOperateDom } from "./test-kit.mjs";

const read = (name) => readFileSync(new URL(`./${name}`, import.meta.url), "utf8");
const k = (node, pane) => `${node}\0${pane}`;

// One mission whose panes overlap on purpose: a board pane the owner also opened, an owner pane an agent also lists,
// an agent pane on a minion that the minion lists too, a machine pane that is not on the board, and two minion panes
// with the same title (their entries get the pane id's end).
const ROUTES = {
  "GET /mission/api/missions": () => ({ status: 200, body: { login: "owner@example.test", missions: [{ mission_id: "m-1", objective: "Pin", state: "running" }] } }),
  "GET /mission/api/m-1/kanban": () => ({
    status: 200,
    body: {
      mission_id: "m-1",
      minions: [],
      columns: {
        todo: [],
        assigned: [],
        in_progress: [
          { task_id: "t-1", title: "Board task", minion: "n-local", pane_id: "p-board", state: "in_progress" },
          { task_id: "t-2", title: "Ghost", minion: "n-local", pane_id: "p-ghost", state: "in_progress" },
        ],
        needs_you: [],
        done: [],
      },
    },
  }),
  "GET /api/panes": () => ({
    status: 200,
    body: { panes: [{ pane_id: "p-board", node_id: "n-local", title: "Board pane raw" }, { pane_id: "p-offboard", node_id: "n-local", title: "Off board" }] },
  }),
  "GET /mission/api/missions/m-1/canvas-state": () => ({
    status: 200,
    body: {
      rev: "1",
      slots: { main: "" },
      owner_panes: [{ pane_id: "p-own", node_id: "n-local", title: "Own app" }, { pane_id: "p-board", node_id: "n-local", title: "Own copy of board" }],
      agent_panes: [
        { pane_id: "p-agent", node_id: "n-local", title: "Agent app" },
        { pane_id: "p-own", node_id: "n-local", title: "Agent copy of own" },
        { pane_id: "p-m1a", node_id: "n-m1", title: "Agent on m1" },
      ],
    },
  }),
  "GET /mission/api/machines": () => ({
    status: 200,
    body: {
      machines: [
        { node_id: "n-local", role: "overlord", online: true, name: "local" },
        { node_id: "n-m1", online: true, name: "m1" },
        { node_id: "n-m2", online: true, name: "m2" },
      ],
    },
  }),
  "GET /mission/api/minion-panes?node=n-m1": () => ({
    status: 200,
    body: { panes: [{ pane_id: "p-m1a", title: "Agent on m1 raw" }, { pane_id: "p-m1b", title: "Same" }, { pane_id: "p-m1c", title: "Same" }] },
  }),
  "GET /mission/api/minion-panes?node=n-m2": () => ({ status: 200, body: { panes: [{ pane_id: "p-m2a", title: "Two" }] } }),
};

/** The canvas source list of operate.html (a button and its listbox) added to the test page. */
function withSourceList(doc) {
  const add = (tag, id, parent) => {
    const node = doc.createElement(tag);
    node.id = id;
    parent.append(node);
    return node;
  };
  const wrap = add("div", "canvas-source-select", doc.getElementById("canvas-main"));
  add("span", "canvas-source-label", add("button", "canvas-source-btn", wrap));
  add("div", "canvas-source-list", wrap).hidden = true;
  return doc;
}

async function mountPinned(doc, routes = ROUTES) {
  const { fetch } = makeFakeFetch(routes);
  const none = () => ({});
  const op = mountOperate(doc, {
    fetch,
    EventSource: null,
    sessionStorage: makeMemoryStorage(),
    location: { search: "", hash: "" },
    statePollMs: 0,
    canvasPollMs: 0,
    minionListMs: 0,
    mountStageBar: none,
    mountTerminal: none,
    mountAssist: none,
    mountFlowNav: none,
    mountKanban: none,
    mountStop: none,
  });
  await op.ready;
  return op;
}

/** The picker as data: [value, text] per option, { group, options } per optgroup. */
function pickerTree(select) {
  return select.children.map((c) => (c.tagName === "OPTGROUP" ? { group: c.label, options: pickerTree(c) } : [c.value, c.textContent]));
}

const SELECT_PICKER = [
  ["", "No pane"],
  [k("n-local", "p-board"), "Board task · local"],
  [k("n-local", "p-own"), "Own app · local"],
  [k("n-local", "p-agent"), "Agent app · local"],
  [k("n-m1", "p-m1a"), "Agent on m1 · m1"],
  { group: "m1", options: [[k("n-m1", "p-m1b"), "Same · m1 · p-m1b"], [k("n-m1", "p-m1c"), "Same · m1 · p-m1c"]] },
  { group: "m2", options: [[k("n-m2", "p-m2a"), "Two · m2"]] },
];

const SOURCE_PICKER = [
  ["", "No pane"],
  [k("n-local", "p-board"), "Board task · local"],
  [k("n-local", "p-own"), "Own app · local"],
  [k("n-local", "p-agent"), "Agent app · local"],
  [k("n-local", "p-offboard"), "Off board · local"],
  ["src:terminal:n-local", "Overlord (local) · Terminal"],
  [k("n-m1", "p-m1a"), "Agent on m1 · m1"],
  [k("n-m1", "p-m1b"), "Same · m1 · p-m1b"],
  [k("n-m1", "p-m1c"), "Same · m1 · p-m1c"],
  ["src:terminal:n-m1", "m1 · Terminal"],
  [k("n-m2", "p-m2a"), "Two · m2"],
  ["src:terminal:n-m2", "m2 · Terminal"],
  ["src:tasks", "Assigned tasks"],
  ["src:plan", "Plan"],
];

const SAMPLE_PICKER = [
  ["", "No pane"],
  [k("node-2", "pane-logs"), "Inspect worker metrics · node-2"],
  [k("node-1", "pane-main"), "Check app.example.test dashboard · node-1"],
];

test("N32 pin: the canvas picker lists board, owner and agent panes once each, then each minion's own panes under its name", async () => {
  const doc = makeOperateDom();
  const op = await mountPinned(doc);
  assert.deepEqual(pickerTree(doc.getElementById("pane-picker-main")), SELECT_PICKER);
  op.close();
});

test("N32 pin: with the source list the picker follows it: every machine's panes (off-board ones too), its Terminal, then the mission's tasks and plan", async () => {
  const doc = withSourceList(makeOperateDom());
  const op = await mountPinned(doc);
  assert.deepEqual(pickerTree(doc.getElementById("pane-picker-main")), SOURCE_PICKER);
  op.close();
});

test("N32 pin: sample mode (the missions cannot be read) lists the sample board's panes", async () => {
  const doc = makeOperateDom();
  const op = await mountPinned(doc, {});
  assert.equal(op.state().sampleMode, true);
  assert.deepEqual(pickerTree(doc.getElementById("pane-picker-main")), SAMPLE_PICKER);
  op.close();
});

test("N32: one PaneIndex, built from the page's four pane lists, gives the picker's list on the operate fixtures", async () => {
  const { buildPaneIndex } = await import("./operate-panes.mjs");
  const keys = (panes) => panes.map((p) => k(p.node_id || p.minion || "", p.pane_id));
  const values = (tree) => tree.filter((e) => Array.isArray(e) && e[0]).map((e) => e[0]);

  for (const [doc, routes, picker] of [[makeOperateDom(), ROUTES, SELECT_PICKER], [makeOperateDom(), {}, SAMPLE_PICKER]]) {
    const op = await mountPinned(doc, routes);
    const index = buildPaneIndex(op.state());
    assert.deepEqual(keys(index.forMission), values(picker));
    assert.deepEqual(
      [...index.grouped].map(([node, panes]) => [node, keys(panes)]),
      picker.filter((e) => !Array.isArray(e)).map((g) => [g.options[0][0].split("\0")[0], values(g.options)]),
    );
    assert.deepEqual(keys(index.known), [...values(picker), ...picker.filter((e) => !Array.isArray(e)).flatMap((g) => values(g.options))]);
    op.close();
  }

  const doc = withSourceList(makeOperateDom());
  const op = await mountPinned(doc);
  const index = buildPaneIndex(op.state());
  assert.deepEqual(keys(index.all).sort(), values(SOURCE_PICKER).filter((v) => !v.startsWith("src:")).sort());
  // A key names one pane: the owner's row first, then an agent's, the machine's own, a minion's (the origin says which)
  assert.equal(index.byKey.get(k("n-local", "p-board")).pane.title, "Own copy of board");
  assert.equal(index.byKey.get(k("n-local", "p-own")).origin, "owner");
  assert.equal(index.byKey.get(k("n-m1", "p-m1a")).origin, "agent");
  assert.equal(index.byKey.get(k("n-local", "p-offboard")).origin, "machine");
  assert.equal(index.byKey.get(k("n-m1", "p-m1b")).origin, "minion");
  op.close();
});

test("N32: operate.mjs is under 1,000 lines, patches no prototype, keeps one pane key helper, and its parts are controllers", async () => {
  const src = read("operate.mjs");
  const lines = (src.match(/\n/g) ?? []).length;
  assert.ok(lines < 1000, `operate.mjs has ${lines} lines`);
  assert.doesNotMatch(src, /HTMLCollection/, "no prototype patch at import");
  assert.doesNotMatch(src, /function paneOptionKey/, "the pane key is canvas-slots.mjs paneKeyOf");
  assert.doesNotMatch(src, /typeof opts\.\w+ === "function"/, "the page's options are resolved once");
  for (const [file, name] of [
    ["operate-panes.mjs", "createPanesController"],
    ["operate-startbar.mjs", "createStartBarController"],
    ["operate-drawer.mjs", "createDrawerController"],
    ["operate-reset.mjs", "createResetController"],
  ]) {
    assert.equal(typeof (await import(`./${file}`))[name], "function", `${file} exports ${name}`);
  }
});
