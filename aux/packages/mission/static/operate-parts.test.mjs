// N31: pins today's behaviour of the parts the overlord Operation page (mountOperate) and the minion page (mountMinionOperate)
// are about to share: "Connect my browser", the add-on update banner, the mission list, the "needs you" chip, the canvas source list.
// Everything is driven through the two mount functions. Both pages get a plain FakeDocument, so the pages' document handlers sit on
// <body> and a click bubbles to them unless an element stops it.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { FakeDocument } from "../src/kanban/fakedom.ts";
import { mountMinionOperate } from "./minion-operate.mjs";
import { mountOperate } from "./operate.mjs";
import { MISSIONS_WAITING } from "./talk-to.mjs";
import { declsFor, makeFakeFetch, makeFakeWindow, makeMemoryStorage, makeOperateDom, sleep, waitFor } from "./test-kit.mjs";

const add = (doc, tag, id, parent = doc.body, hidden = false) => {
  const el = doc.createElement(tag);
  el.id = id;
  el.hidden = hidden;
  el.value = "";
  parent.appendChild(el);
  return el;
};

/** The header mission button with its list, the chip with its list, the source button with its list, the update banner. */
function addSharedParts(doc) {
  const select = add(doc, "div", "mission-select");
  add(doc, "button", "mission-picker", select);
  add(doc, "span", "mission-select-name", select);
  add(doc, "div", "mission-list", doc.body, true);
  add(doc, "button", "needs-you-chip", doc.body, true);
  add(doc, "div", "needs-you-list", doc.body, true);
  const source = add(doc, "div", "canvas-source-select");
  add(doc, "span", "canvas-source-label", add(doc, "button", "canvas-source-btn", source));
  add(doc, "div", "canvas-source-list", doc.body, true);
  add(doc, "div", "ext-update-banner", doc.body, true);
}

function overlordDom() {
  const doc = makeOperateDom();
  doc.getElementById("mission-picker").remove();
  addSharedParts(doc);
  return doc;
}

function minionDom() {
  const doc = new FakeDocument();
  const tags = {
    span: ["minion-stop-slot", "link-state", "owner-login", "mode-chip", "browser-timer", "tasks-count"],
    button: ["menu-btn", "menu-connect-browser-btn", "reset-btn", "browser-new-btn", "browser-close-btn", "reset-cancel", "reset-confirm"],
    ul: ["tasks-list", "browser-tabs"],
    p: ["tasks-empty", "tasks-older-note", "browser-status", "browser-error", "reset-error"],
    code: ["browser-address", "browser-ticket"],
    a: ["browser-download"],
    select: ["pane-picker"],
    iframe: ["canvas-frame"],
    div: ["assist-slot", "canvas-empty", "stop-banner"],
  };
  for (const [tag, ids] of Object.entries(tags)) for (const id of ids) add(doc, tag, id);
  for (const [tag, id] of [["nav", "menu"], ["div", "browser-dialog-backdrop"], ["div", "reset-dialog"], ["div", "stop-confirm-overlay"]]) add(doc, tag, id, doc.body, true);
  addSharedParts(doc);
  return doc;
}

const MISSIONS = [
  { mission_id: "m1", name: "Alpha", state: "running" },
  { mission_id: "m2", name: "Beta", state: "planned" },
  { mission_id: "m3", name: "Gamma", state: "blocked" },
];
const PANES = [{ pane_id: "p-1", node_id: "n-1", node_name: "box", title: "Inbox", url: "https://mail.example/", source: "browser_ext" }];
const TICKET = { ticket: "ABCD-2345", ttl_s: 30, address: "https://node.example", download: "/get/x.zip" };
const ok = (body) => () => ({ status: 200, body });

const PAGES = [
  {
    name: "overlord",
    dom: overlordDom,
    menuBtn: "menu-toggle-btn",
    menu: "operate-menu",
    ticketFallback: "HTTP 500",
    routes: () => ({
      "GET /mission/api/missions": ok({ login: "owner@example.test", missions: MISSIONS }),
      "GET /api/panes": ok({ panes: PANES }),
      "GET /mission/api/machines": ok({ machines: [{ node_id: "n-1", name: "box", role: "overlord", online: true }] }),
      "GET /ops/stop": ok({ stopped: false }),
      "GET /mission/api/approvals": ok({ approvals: [] }),
    }),
    mount: mountOperate,
    opts: { EventSource: null, location: { search: "", hash: "" }, feedSetInterval: () => 0, feedClearInterval: () => {} },
    selected: (page) => page.state().selectedId,
  },
  {
    name: "minion",
    dom: minionDom,
    menuBtn: "menu-btn",
    menu: "menu",
    ticketFallback: "Ticket failed (500)",
    routes: () => ({
      "GET /mission/api/minion/tasks": ok({ tasks: [] }),
      "GET /mission/api/flow": ok({ login: "sam", join: { state: "none" } }),
      "GET /mission/api/minion/missions": ok({ missions: MISSIONS }),
      "GET /mission/api/minion/panes": ok({ node_id: "n-1", node_name: "box", panes: PANES }),
    }),
    mount: (doc, opts) => mountMinionOperate({ doc, ...opts }),
    opts: { pollMs: 0 },
    selected: (page) => page.state().pickedId,
  },
];

async function open(kind, routes = {}) {
  const doc = kind.dom();
  const byId = (id) => doc.getElementById(id);
  const win = makeFakeWindow();
  const intervals = [];
  const clock = { now: 1_000_000 };
  const { fetch, calls } = makeFakeFetch({ ...kind.routes(), "POST /mission/api/browser/ticket": ok(TICKET), "GET /mission/api/browser/status": ok({ connected: false, tabs: [] }), ...routes }, { anyGet: true });
  const focused = [];
  for (const id of ["mission-picker", "mission-list"]) byId(id).focus = () => focused.push(id);
  const page = kind.mount(doc, {
    ...kind.opts,
    fetch,
    window: win,
    sessionStorage: makeMemoryStorage(),
    now: () => clock.now,
    setInterval: (fn, ms) => (intervals.push({ fn, ms, live: true }), intervals.length),
    clearInterval: (id) => {
      if (intervals[id - 1]) intervals[id - 1].live = false;
    },
    mountAssist: () => ({ close() {}, setMission: async () => {}, ready: Promise.resolve() }),
  });
  await page.ready;
  await sleep(10);
  return { kind, doc, byId, win, page, calls, intervals, clock, focused };
}

const waiting = (ctx, ...ids) =>
  ctx.win.dispatchEvent(new CustomEvent(MISSIONS_WAITING, { detail: { missions: ids.map((id) => ({ missionId: id, name: MISSIONS.find((m) => m.mission_id === id).name })) } }));

async function openDialog(ctx) {
  ctx.byId(ctx.kind.menuBtn).click();
  ctx.byId("menu-connect-browser-btn").click();
  await sleep(10);
}

const dialogTimers = (ctx) => ctx.intervals.filter((i) => i.live && (i.ms === 1000 || i.ms === 3000));

const key = (el, k) => el.dispatch("keydown", { key: k });

for (const kind of PAGES) {
  describe(`${kind.name}: Connect my browser`, () => {
    test("opens from the menu, shows the ticket and counts it down", async () => {
      const ctx = await open(kind);
      const { byId } = ctx;
      assert.equal(byId("browser-dialog-backdrop").hidden, true);
      await openDialog(ctx);
      assert.equal(byId("browser-dialog-backdrop").hidden, false);
      assert.equal(byId(kind.menu).hidden, true);
      assert.ok(ctx.calls.some((c) => c.method === "POST" && c.url === "/mission/api/browser/ticket"));
      assert.ok(ctx.calls.some((c) => c.method === "GET" && c.url === "/mission/api/browser/status"));
      assert.equal(byId("browser-ticket").textContent, "ABCD-2345");
      assert.equal(byId("browser-address").textContent, "https://node.example");
      assert.equal(byId("browser-download").href, "/get/x.zip");
      assert.equal(byId("browser-timer").textContent, "valid for 30 s");
      assert.equal(byId("browser-status").textContent, "Waiting for the extension.");
      assert.deepEqual(dialogTimers(ctx).map((i) => i.ms).sort(), [1000, 3000]);
      ctx.clock.now += 31_000;
      dialogTimers(ctx).find((i) => i.ms === 1000).fn();
      assert.equal(byId("browser-timer").textContent, "expired: choose New ticket");
      assert.equal(byId("browser-ticket").textContent, "—");
      ctx.page.close();
    });

    test("polls status and tabs, keeps them when a poll fails, and New ticket replaces the ticket", async () => {
      let status = { status: 200, body: { connected: false, tabs: [] } };
      let n = 0;
      const ctx = await open(kind, {
        "GET /mission/api/browser/status": () => status,
        "POST /mission/api/browser/ticket": () => ({ status: 200, body: { ...TICKET, ticket: n++ ? "WXYZ-6789" : "ABCD-2345" } }),
      });
      const { byId } = ctx;
      await openDialog(ctx);
      const poll = dialogTimers(ctx).find((i) => i.ms === 3000);
      status = { status: 200, body: { connected: true, browser: "Chrome 140", tabs: [{ title: "Inbox", url: "https://mail.example/" }, { title: "Docs", url: "https://docs.example/" }] } };
      await poll.fn();
      await sleep(10);
      const check = () => {
        assert.equal(byId("browser-status").textContent, "Connected (Chrome 140): 2 tabs attached.");
        assert.deepEqual(byId("browser-tabs").children.map((li) => li.textContent), ["Inbox · https://mail.example/", "Docs · https://docs.example/"]);
      };
      check();
      status = { status: 500, body: {} };
      await poll.fn();
      await sleep(10);
      check();
      byId("browser-new-btn").click();
      await sleep(10);
      assert.equal(byId("browser-ticket").textContent, "WXYZ-6789");
      ctx.page.close();
    });

    test("Close and a click on the backdrop hide it and stop both timers; a click inside does not", async () => {
      const ctx = await open(kind);
      const backdrop = ctx.byId("browser-dialog-backdrop");
      await openDialog(ctx);
      ctx.byId("browser-close-btn").click();
      assert.equal(backdrop.hidden, true);
      assert.equal(dialogTimers(ctx).length, 0);
      await openDialog(ctx);
      const inner = ctx.doc.createElement("section");
      backdrop.append(inner);
      inner.click();
      assert.equal(backdrop.hidden, false);
      assert.equal(dialogTimers(ctx).length, 2);
      backdrop.click();
      assert.equal(backdrop.hidden, true);
      assert.equal(dialogTimers(ctx).length, 0);
      ctx.page.close();
    });

    test("a ticket error shows the server's message, else this page's own status text", async () => {
      for (const [body, want] of [[{ error: { message: "x" } }, "x"], [{}, kind.ticketFallback]]) {
        const ctx = await open(kind, { "POST /mission/api/browser/ticket": () => ({ status: 500, body }) });
        await openDialog(ctx);
        assert.equal(ctx.byId("browser-error").textContent, want);
        assert.equal(ctx.byId("browser-error").hidden, false);
        ctx.page.close();
      }
    });
  });

  describe(`${kind.name}: add-on update banner`, () => {
    const old = { connected: true, browser: "Chrome 140", ext_version: "1.0.1", current_ext_version: "1.0.2", tabs: [] };
    const sentence = "Your Chrome add-on is 1.0.1, Kheira is 1.0.2: open Chrome's extensions page and press Reload on the Kheira add-on, or get the new one here";

    test("shows the sentence with a download link", async () => {
      for (const [download, href] of [[undefined, "/get/trellis-browser-ext.zip"], ["/get/new.zip", "/get/new.zip"]]) {
        const ctx = await open(kind, { "GET /mission/api/browser/status": ok({ ...old, download }) });
        const banner = ctx.byId("ext-update-banner");
        await waitFor(() => !banner.hidden, "banner");
        assert.equal(banner.textContent, sentence);
        const link = banner.querySelector("a");
        assert.equal(link.textContent, "here");
        assert.equal(link.href, href);
        assert.equal(link.getAttribute("download"), "");
        ctx.page.close();
      }
    });

    test("hidden and empty when not connected or up to date", async () => {
      for (const status of [{ ...old, connected: false }, { ...old, ext_version: "1.0.2" }]) {
        const ctx = await open(kind, { "GET /mission/api/browser/status": ok(status) });
        const banner = ctx.byId("ext-update-banner");
        assert.equal(banner.hidden, true);
        assert.equal(banner.textContent, "");
        ctx.page.close();
      }
    });
  });

  describe(`${kind.name}: mission list`, () => {
    const rows = (ctx) => ctx.byId("mission-list").querySelectorAll("[role=option]");
    const active = (ctx) => {
      const all = rows(ctx);
      const on = all.map((r, i) => (r.classList.contains("is-active") ? i : -1)).filter((i) => i >= 0);
      assert.equal(on.length, 1);
      assert.equal(ctx.byId("mission-list").getAttribute("aria-activedescendant"), all[on[0]].id);
      return on[0];
    };
    const assertOpen = (ctx, isOpen) => {
      assert.equal(ctx.byId("mission-list").hidden, !isOpen);
      assert.equal(ctx.byId("mission-picker").getAttribute("aria-expanded"), String(isOpen));
      assert.equal(ctx.byId("mission-picker").classList.contains("is-open"), isOpen);
    };
    const beta = kind.name === "overlord" ? 1 : 2;

    test("ArrowDown and Enter on the picker open it", async () => {
      for (const k of ["ArrowDown", "Enter"]) {
        const ctx = await open(kind);
        key(ctx.byId("mission-picker"), k);
        assertOpen(ctx, true);
        assert.equal(active(ctx), 0);
        ctx.page.close();
      }
    });

    test("arrows wrap, Home and End jump", async () => {
      const ctx = await open(kind);
      key(ctx.byId("mission-picker"), "ArrowDown");
      const list = ctx.byId("mission-list");
      const last = rows(ctx).length - 1;
      assert.equal(last, kind.name === "overlord" ? 4 : 3);
      key(list, "ArrowUp");
      assert.equal(active(ctx), last);
      key(list, "ArrowDown");
      assert.equal(active(ctx), 0);
      key(list, "End");
      assert.equal(active(ctx), last);
      key(list, "Home");
      assert.equal(active(ctx), 0);
      ctx.page.close();
    });

    test("Enter picks the active mission", async () => {
      const ctx = await open(kind);
      key(ctx.byId("mission-picker"), "ArrowDown");
      for (let i = 0; i < beta; i++) key(ctx.byId("mission-list"), "ArrowDown");
      key(ctx.byId("mission-list"), "Enter");
      await waitFor(() => kind.selected(ctx.page) === "m2", "Beta picked");
      assertOpen(ctx, false);
      await sleep(10);
      ctx.page.close();
    });

    test("Escape closes with focus back on the picker; Tab closes without moving focus", async () => {
      const ctx = await open(kind);
      const list = ctx.byId("mission-list");
      key(ctx.byId("mission-picker"), "ArrowDown");
      ctx.focused.length = 0;
      key(list, "Escape");
      assertOpen(ctx, false);
      assert.equal(list.getAttribute("aria-activedescendant"), "");
      assert.deepEqual(ctx.focused, ["mission-picker"]);
      key(ctx.byId("mission-picker"), "ArrowDown");
      ctx.focused.length = 0;
      key(list, "Tab");
      assertOpen(ctx, false);
      assert.deepEqual(ctx.focused, []);
      ctx.page.close();
    });

    test("first-letter type-ahead", async () => {
      const ctx = await open(kind);
      const list = ctx.byId("mission-list");
      key(ctx.byId("mission-picker"), "ArrowDown");
      key(list, "g");
      const gamma = beta + 1;
      assert.equal(active(ctx), gamma);
      key(list, "b");
      assert.equal(active(ctx), beta);
      // overlord: only mission rows match (not "Show done..."); minion: every row, "This machine" included
      key(list, "s");
      assert.equal(active(ctx), beta);
      key(list, "t");
      assert.equal(active(ctx), kind.name === "overlord" ? beta : 0);
      ctx.page.close();
    });
  });

  describe(`${kind.name}: needs-you chip`, () => {
    const listRows = (ctx) => ctx.byId("needs-you-list").querySelectorAll("button");

    test("one waiting mission: text, title, and a click opens it", async () => {
      const ctx = await open(kind);
      const chip = ctx.byId("needs-you-chip");
      assert.equal(chip.hidden, true);
      waiting(ctx, "m2");
      assert.equal(chip.hidden, false);
      assert.equal(chip.textContent, "1 needs you");
      assert.equal(chip.getAttribute("title"), "Open the chat of Beta: it waits for you");
      assert.equal(chip.getAttribute("aria-haspopup"), "false");
      chip.click();
      await waitFor(() => kind.selected(ctx.page) === "m2", "Beta opened");
      await sleep(10);
      ctx.page.close();
    });

    test("two waiting: a click toggles the list; a row closes it and opens the mission", async () => {
      const ctx = await open(kind);
      const chip = ctx.byId("needs-you-chip");
      const list = ctx.byId("needs-you-list");
      waiting(ctx, "m2", "m3");
      assert.equal(chip.textContent, "2 need you");
      assert.equal(chip.getAttribute("title"), "Missions waiting for you");
      assert.equal(chip.getAttribute("aria-haspopup"), "true");
      chip.click();
      assert.equal(list.hidden, false);
      assert.equal(chip.getAttribute("aria-expanded"), "true");
      assert.deepEqual(listRows(ctx).map((b) => b.textContent), ["Beta · waiting for you", "Gamma · waiting for you"]);
      chip.click();
      assert.equal(list.hidden, true);
      assert.equal(chip.getAttribute("aria-expanded"), "false");
      chip.click();
      listRows(ctx)[1].click();
      assert.equal(list.hidden, true);
      await waitFor(() => kind.selected(ctx.page) === "m3", "Gamma opened");
      await sleep(10);
      ctx.page.close();
    });

    test(`an open list is ${kind.name === "minion" ? "" : "not "}redrawn when the waiting set changes`, async () => {
      const ctx = await open(kind);
      waiting(ctx, "m2", "m3");
      ctx.byId("needs-you-chip").click();
      waiting(ctx, "m1", "m2", "m3");
      assert.equal(ctx.byId("needs-you-chip").textContent, "3 need you");
      assert.equal(ctx.byId("needs-you-list").hidden, false);
      assert.equal(listRows(ctx).length, kind.name === "minion" ? 3 : 2);
      waiting(ctx, "m2");
      assert.equal(ctx.byId("needs-you-list").hidden, true);
      ctx.page.close();
    });

    test(`picker, chip and needs-row clicks ${kind.name === "minion" ? "leave an open source list open" : "close an open source list"}`, async () => {
      const stays = kind.name === "minion";
      const ctx = await open(kind);
      const sourceList = ctx.byId("canvas-source-list");
      const reopen = () => {
        if (sourceList.hidden) ctx.byId("canvas-source-btn").click();
        assert.equal(sourceList.hidden, false);
      };
      waiting(ctx, "m2", "m3");
      reopen();
      ctx.byId("mission-picker").click();
      assert.equal(sourceList.hidden, !stays);
      reopen();
      ctx.byId("needs-you-chip").click();
      assert.equal(sourceList.hidden, !stays);
      reopen();
      listRows(ctx)[0].click();
      assert.equal(sourceList.hidden, !stays);
      await sleep(20);
      ctx.page.close();
    });
  });

  describe(`${kind.name}: canvas source list`, () => {
    const isOpen = (ctx, open_) => {
      assert.equal(ctx.byId("canvas-source-list").hidden, !open_);
      assert.equal(ctx.byId("canvas-source-btn").getAttribute("aria-expanded"), String(open_));
      assert.equal(ctx.byId("canvas-source-btn").classList.contains("is-open"), open_);
    };
    const items = (ctx) => ctx.byId("canvas-source-list").querySelectorAll("[role=option]");

    test("the button opens and closes it, ArrowDown opens it", async () => {
      const ctx = await open(kind);
      const btn = ctx.byId("canvas-source-btn");
      btn.click();
      isOpen(ctx, true);
      btn.click();
      isOpen(ctx, false);
      key(btn, "ArrowDown");
      isOpen(ctx, true);
      ctx.page.close();
    });

    test("groups and items", async () => {
      const ctx = await open(kind);
      await waitFor(() => items(ctx).some((b) => b.textContent.includes("Inbox")), "pane listed");
      const groups = ctx.byId("canvas-source-list").querySelectorAll(".canvas-source-group");
      assert.ok(groups.length >= 2);
      for (const g of groups) {
        assert.equal(g.getAttribute("role"), "group");
        assert.equal(g.getAttribute("aria-label"), g.querySelector(".canvas-source-group-label").textContent);
      }
      for (const b of items(ctx)) {
        assert.equal(b.tagName, "BUTTON");
        assert.ok(b.classList.contains("canvas-source-item"));
        assert.ok(b.getAttribute("data-key"));
        assert.ok(b.querySelector(".canvas-source-item-label").textContent);
        assert.match(b.getAttribute("aria-selected"), /^(true|false)$/);
      }
      const terminal = items(ctx).find((b) => b.textContent.includes("Terminal"));
      assert.equal(terminal.querySelector(".canvas-source-item-label").textContent, "Terminal");
      assert.equal(terminal.querySelector(".canvas-source-badge").textContent, "live commands");
      ctx.page.close();
    });

    test("clicking an item closes the list and shows that source", async () => {
      const ctx = await open(kind);
      await waitFor(() => items(ctx).some((b) => b.textContent.includes("Terminal")), "items listed");
      const terminal = items(ctx).find((b) => b.textContent.includes("Terminal"));
      const wanted = terminal.getAttribute("data-key");
      const group = terminal.parentNode.getAttribute("aria-label");
      ctx.byId("canvas-source-btn").click();
      terminal.click();
      isOpen(ctx, false);
      await sleep(10);
      assert.equal(ctx.byId("canvas-source-label").textContent, `${group} · Terminal`);
      assert.deepEqual(items(ctx).filter((b) => b.getAttribute("aria-selected") === "true").map((b) => b.getAttribute("data-key")), [wanted]);
      ctx.page.close();
    });
  });
}

describe("shared parts", () => {
  const url = (name) => new URL(`./${name}`, import.meta.url);
  const read = (name) => readFileSync(url(name), "utf8");
  const modules = ["browser-connect.mjs", "mission-list.mjs", "canvas-source-list.mjs"];
  const files = [...modules, "operate-shell.css"];

  test("both pages import the shared modules and the minion banner copy is gone", () => {
    for (const f of files) assert.ok(existsSync(url(f)), `missing static/${f}`);
    for (const page of ["operate.mjs", "minion-operate.mjs"]) {
      for (const m of modules) assert.match(read(page), new RegExp(`from "\\./${m.replace(".", "\\.")}"`), `${page} does not import ${m}`);
    }
    assert.doesNotMatch(read("minion-operate.mjs"), /function renderExtUpdateBanner\b/);
  });

  test("both pages link operate-shell.css before their own sheet", () => {
    for (const [html, own] of [["operate.html", "./operate.css"], ["minion-operate.html", "./minion-operate.css"]]) {
      const text = read(html);
      const shell = text.indexOf("./operate-shell.css");
      assert.ok(shell >= 0 && shell < text.indexOf(own), `${html} must link operate-shell.css before ${own}`);
    }
  });

  test("the minion page server lists the new files", () => {
    const ts = readFileSync(new URL("../../aux-node/src/minion_pages.ts", import.meta.url), "utf8");
    for (const f of files) assert.ok(ts.includes(`"${f}": "${f}"`), `PAGES lacks ${f}`);
  });

  test("the shared rules live in operate-shell.css only", () => {
    const css = (name) => read(name).replace(/\/\*[\s\S]*?\*\//g, "");
    for (const selector of [".browser-steps", ".canvas-source-btn", ".ext-update-banner"]) {
      assert.ok(existsSync(url("operate-shell.css")), "missing static/operate-shell.css");
      assert.ok(declsFor(css("operate-shell.css"), selector).length > 0, `operate-shell.css lacks ${selector}`);
      for (const own of ["operate.css", "minion-operate.css"]) assert.equal(declsFor(css(own), selector).length, 0, `${own} still has ${selector}`);
    }
  });
});
