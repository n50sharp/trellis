// The Operation page's Settings menu: the six mission items removed by 2fa05cfe come back, with their confirm
// dialogs, and a disabled item says why in one line.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { mountOperate } from "./operate.mjs";
import { makeFakeFetch, makeMemoryStorage, makeOperateDom, waitFor, sleep } from "./test-kit.mjs";

const API = "/mission/api/missions";
const ok = (body = {}) => ({ status: 200, body });
const M = (mission_id, text, state, archived = false) => ({ mission_id, text, state, archived, created_at: "2026-12-01T10:00:00Z" });
// Shown first: "m 1". Clean up would archive 2 (m3, m4); Delete all archived would delete 3 (a1, a2, a4).
const ALL = [
  M("m 1", "Alpha job", "planned"), M("m2", "Bravo job", "running"), M("m3", "Charlie job", "planned"), M("m4", "Delta job", "done"),
  M("a1", "Echo job", "done", true), M("a2", "Foxtrot job", "failed", true), M("a3", "Golf job", "running", true), M("a4", "Hotel job", "done", true),
];

/** A mounted page over a small stateful mission API; `fail` makes every mission change answer 500. */
async function mount(t, { missions = ALL, fail = false } = {}) {
  let list = missions.map((m) => ({ ...m }));
  const change = (apply) => () => {
    if (fail) return { status: 500, body: { error: { code: "E_INTERNAL", message: "disk is full" } } };
    apply();
    return ok();
  };
  const { fetch, calls } = makeFakeFetch({
    "GET /ops/stop": () => ok({ stopped: false }),
    "GET /mission/api/approvals": () => ok({ approvals: [] }),
    [`GET ${API}`]: () => ok({ login: "cheng", missions: list }),
    [`GET ${API}?include_archived=1`]: () => ok({ login: "cheng", missions: list }),
    [`POST ${API}/m%201/archive`]: change(() => (list = list.map((m) => (m.mission_id === "m 1" ? { ...m, archived: true } : m)))),
    [`DELETE ${API}/m%201`]: change(() => (list = list.filter((m) => m.mission_id !== "m 1"))),
    [`POST ${API}/cleanup`]: change(() => {}),
    [`POST ${API}/delete-archived`]: change(() => (list = list.filter((m) => !m.archived))),
  });
  const doc = makeOperateDom();
  const went = [];
  const op = mountOperate(doc, {
    fetch, EventSource: null, sessionStorage: makeMemoryStorage(), location: { search: "", hash: "" }, statePollMs: 0,
    navigate: (url) => went.push(url),
  });
  t.after(() => op.close());
  await op.ready;
  const $ = (id) => doc.getElementById(id);
  const changes = () => calls.filter((c) => c.method !== "GET" && c.url.startsWith(API));
  const openMenu = () => $("operate-menu").hidden && $("menu-toggle-btn").click();
  const openDialog = async (item, kind) => {
    openMenu();
    $(item).click();
    await waitFor(() => !$(`${kind}-dialog-backdrop`).hidden, `${kind} dialog opens`, 800);
  };
  return { doc, $, op, calls, changes, went, openMenu, openDialog };
}

test("operate.html: the Settings menu has the six mission items in order, and their dialogs", () => {
  const html = readFileSync(new URL("./operate.html", import.meta.url), "utf8");
  const items = [
    ["button", "menu-settings-missions", "Missions"], ["a", "menu-new-mission", "New mission"],
    ["button", "menu-archive-mission-btn", "Archive this mission"], ["button", "menu-cleanup-missions-btn", "Clean up old missions..."],
    ["button", "menu-delete-mission-btn", "Delete this mission..."], ["button", "menu-delete-archived-btn", "Delete all archived..."],
  ];
  const at = ["operate-menu", "menu-drawer-btn", ...items.map((i) => i[1]), "menu-settings-team"].map((id) => html.indexOf(`id="${id}"`));
  assert.ok(at.every((pos, i) => pos > (at[i - 1] ?? -1)), `menu order ${at}`);
  for (const [tag, id, label] of items) {
    const inner = html.match(new RegExp(`<${tag}\\b[^>]*id="${id}"[^>]*>([\\s\\S]*?)</${tag}>`))?.[1];
    assert.equal(inner?.replace(/<[^>]*>/g, "").trim(), label, `${tag}#${id}`);
  }
  assert.match(html, /<a\b(?=[^>]*id="menu-new-mission")[^>]*href="\.\/mission-setup\.html\?new=1"/);
  for (const k of ["archive", "cleanup", "delete"]) {
    assert.match(html, new RegExp(`<[^>]*id="${k}-dialog-backdrop"[^>]*\\shidden\\b`), `${k} backdrop starts hidden`);
    for (const part of ["dialog-title", "dialog-message", "dialog-error", "cancel-btn", "confirm-btn"]) assert.ok(html.includes(`id="${k}-${part}"`), `${k}-${part}`);
  }
});

test("Missions opens the setup page for the shown mission and closes the menu", async (t) => {
  const p = await mount(t);
  p.openMenu();
  p.$("menu-settings-missions").click();
  assert.deepEqual(p.went, ["./mission-setup.html?mission=m%201"]);
  assert.equal(p.$("operate-menu").hidden, true);
});

const ACTIONS = [
  { name: "Archive this mission", item: "menu-archive-mission-btn", kind: "archive", says: /Alpha job/, call: ["POST", `${API}/m%201/archive`], leaves: true },
  { name: "Delete this mission", item: "menu-delete-mission-btn", kind: "delete", says: /Alpha job/, call: ["DELETE", `${API}/m%201`], leaves: true },
  { name: "Clean up old missions", item: "menu-cleanup-missions-btn", kind: "cleanup", says: /\b2\b/, call: ["POST", `${API}/cleanup`], body: { keep: ["m 1"] } },
  { name: "Delete all archived", item: "menu-delete-archived-btn", kind: "delete", says: /\b3\b/, call: ["POST", `${API}/delete-archived`], title: "Delete all archived" },
];

for (const a of ACTIONS) {
  test(`${a.name}: asks first; Cancel and Escape send nothing; OK sends it and reads the list again`, async (t) => {
    const p = await mount(t);
    const backdrop = p.$(`${a.kind}-dialog-backdrop`);
    for (const close of [() => p.$(`${a.kind}-cancel-btn`).click(), () => p.doc.body.dispatch("keydown", { key: "Escape" })]) {
      await p.openDialog(a.item, a.kind);
      close();
      assert.equal(backdrop.hidden, true);
    }
    await p.openDialog(a.item, a.kind);
    assert.match(p.$(`${a.kind}-dialog-message`).textContent, a.says);
    if (a.title) assert.equal(p.$("delete-dialog-title").textContent, a.title);
    if (a.name === "Delete all archived") assert.ok(p.calls.some((c) => c.method === "GET" && c.url === `${API}?include_archived=1`));
    assert.deepEqual(p.changes(), [], "nothing sent before OK");
    const lists = () => p.calls.filter((c) => c.method === "GET" && c.url === API).length;
    const before = lists();
    p.$(`${a.kind}-confirm-btn`).click();
    await waitFor(() => backdrop.hidden && lists() > before, "dialog closes and the list is read again", 800);
    assert.deepEqual(p.changes().map((c) => [c.method, c.url]), [a.call]);
    if (a.body) assert.deepEqual(p.changes()[0].body, a.body);
    if (a.leaves) await waitFor(() => p.op.state().selectedId && p.op.state().selectedId !== "m 1", "another mission is shown", 800);
  });

  test(`${a.name}: a server error stays in the dialog`, async (t) => {
    const p = await mount(t, { fail: true });
    await p.openDialog(a.item, a.kind);
    p.$(`${a.kind}-confirm-btn`).click();
    const error = p.$(`${a.kind}-dialog-error`);
    await waitFor(() => error.textContent.includes("disk is full"), "the error shows", 800);
    assert.equal(error.hidden, false);
    assert.equal(p.$(`${a.kind}-dialog-backdrop`).hidden, false);
  });
}

test("with nothing to clean up or delete, OK is disabled", async (t) => {
  const p = await mount(t, { missions: [ALL[0], ALL[1]] });
  for (const [item, kind] of [["menu-cleanup-missions-btn", "cleanup"], ["menu-delete-archived-btn", "delete"]]) {
    await p.openDialog(item, kind);
    assert.equal(p.$(`${kind}-confirm-btn`).disabled, true, kind);
    p.$(`${kind}-cancel-btn`).click();
  }
});

/** A disabled item says why, on the button and as its tooltip. */
function assertOff(p, id, reason) {
  const btn = p.$(id);
  assert.equal(btn.disabled, true, `${id} disabled`);
  assert.ok(btn.textContent.includes(reason), `${id} text: "${btn.textContent}"`);
  assert.ok(String(btn.getAttribute("title")).includes(reason), `${id} title: "${btn.getAttribute("title")}"`);
}
const assertOn = (p, ...ids) => ids.forEach((id) => assert.equal(p.$(id).disabled, false, `${id} usable`));

test("No mission: Missions, Archive and Delete are off with the reason; the rest stays usable", async (t) => {
  const p = await mount(t);
  await p.op.selectMission("");
  p.openMenu();
  const off = ["menu-settings-missions", "menu-archive-mission-btn", "menu-delete-mission-btn"];
  for (const id of off) assertOff(p, id, "Pick a mission first.");
  assertOn(p, "menu-new-mission", "menu-cleanup-missions-btn", "menu-delete-archived-btn");
  for (const id of off) p.$(id).click();
  await sleep(20);
  for (const kind of ["archive", "delete"]) assert.equal(p.$(`${kind}-dialog-backdrop`).hidden, true, kind);
  assert.deepEqual(p.went, []);
});

test("an archived mission: Missions and Archive are off, Delete stays", async (t) => {
  const p = await mount(t);
  await p.op.selectMission("a1");
  p.openMenu();
  assertOff(p, "menu-settings-missions", "This mission is archived.");
  assertOff(p, "menu-archive-mission-btn", "This mission is already archived.");
  assertOn(p, "menu-delete-mission-btn");
});

test("a running mission: Delete is off", async (t) => {
  const p = await mount(t);
  await p.op.selectMission("m2");
  p.openMenu();
  assertOff(p, "menu-delete-mission-btn", "It is running. Stop it first.");
});
