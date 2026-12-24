// The one page kit (v1.2 card N30, research/v1.2/03-thermo-nuclear.md): DOM builder, stylesheet link, navigate.
// The "page stylesheet" rows pin what each page did with its own copy (they passed on the old code).
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";

// Under node the pages are file: URLs, and a stylesheet link is only made for a served page: load them as served.
const BASE = "http://kit.test/mission/static/";
registerHooks({
  resolve(specifier, context, next) {
    const served = specifier.startsWith(BASE) || (context.parentURL?.startsWith(BASE) && specifier.startsWith("."));
    return served ? { url: new URL(specifier, context.parentURL).href, shortCircuit: true } : next(specifier, context);
  },
  load(url, context, next) {
    if (!url.startsWith(BASE)) return next(url, context);
    return { format: "module", source: readFileSync(new URL(`./${url.slice(BASE.length)}`, import.meta.url), "utf8"), shortCircuit: true };
  },
});
const served = (name) => import(BASE + name);

/** A document that can hold stylesheet links and nothing else, so a page stops right after linking its CSS. */
function cssDoc(links = []) {
  const get = (link, name) => link.attrs[name] ?? link[name];
  const find = (selector) => {
    const [, name, op, want] = /^(?:link)?\[([\w-]+)(?:(\*?=)"([^"]*)")?\]$/.exec(selector);
    return links.find((l) => {
      const have = get(l, name);
      return have !== undefined && (op === undefined || (op === "=" ? have === want : have.includes(want)));
    }) ?? null;
  };
  const head = { append: (l) => links.push(l), querySelector: find };
  return {
    links,
    head,
    querySelector: find,
    createElement(tag) {
      if (tag !== "link") throw new Error("stop after the stylesheet");
      return { attrs: {}, setAttribute(k, v) { this.attrs[k] = String(v); } };
    },
    seen: () => links.map((l) => [get(l, "rel"), get(l, "href"), ...Object.keys(l.attrs).filter((k) => k.startsWith("data-")).map((k) => `${k}=${l.attrs[k]}`)]),
  };
}
const link = (css, attr) => ["stylesheet", BASE + css, ...(attr ? [`${attr}=1`] : [])];

const PAGES = [
  ["audit-tab.mjs", (m, doc) => m.renderAudit({ ownerDocument: doc }), [link("audit.css", "data-audit-css")]],
  ["rules-tab.mjs", (m, doc) => m.renderRules({ ownerDocument: doc }), [link("rules.css", "data-rules-css")]],
  ["terminal.mjs", (m, doc) => m.mountTerminal({}, { doc }), [link("terminal.css", "data-terminal-css")]],
  ["learn.mjs", (m, doc) => m.mountLearn(doc, {}), [link("learn.css", "data-trellis-learn-css")]],
  ["memory.mjs", (m, doc) => m.mountMemory(doc, {}), [link("memory.css", "data-trellis-memory-css")]],
  ["stop.mjs", (m, doc) => m.mountStop({}, { doc }), [link("stop.css", "data-trellis-stop-css")]],
  ["mode.mjs", (m, doc) => m.renderModeChip({ ownerDocument: doc }), [link("mode.css", "data-trellis-mode-css")]],
  ["stage-bar.mjs", (m, doc) => m.mountStageBar({}, { doc }), [link("stage-bar.css", "data-trellis-stage-bar-css"), link("mode.css", "data-trellis-mode-css"), link("loading.css", "data-trellis-loading-css")]],
  ["loading.mjs", (m, doc) => m.createPageLoader(doc), [link("loading.css", "data-trellis-loading-css")]],
  ["startup.mjs", (m, doc) => m.initStartupScreen({ doc, storage: null, fetchFn: null }), [link("startup.css")]],
  ["floating.mjs", (m, doc) => m.mountFloating(doc, { panel: {} }), [link("floating.css", "data-kh-floating-css")]],
  ["assist-panel.mjs", (m, doc) => m.mountAssist({ ownerDocument: doc }, {}), [link("voice.css", "data-trellis-voice-css"), link("chat.css", "data-trellis-chat-css")]],
];

for (const [file, mount, want] of PAGES) {
  test(`page stylesheet: ${file} links its CSS once`, async () => {
    const page = await served(file);
    const doc = cssDoc();
    for (let i = 0; i < 2; i++) {
      try {
        mount(page, doc);
      } catch {
        // the fake document cannot build the page itself
      }
    }
    assert.deepEqual(doc.seen(), want);
  });
}

test("page stylesheet: startup.css already linked by the page's HTML is not linked again", async () => {
  const { initStartupScreen } = await served("startup.mjs");
  const doc = cssDoc([{ attrs: { rel: "stylesheet", href: "./startup.css" } }]);
  try {
    initStartupScreen({ doc, storage: null, fetchFn: null });
  } catch {
    // the fake document cannot build the page itself
  }
  assert.equal(doc.links.length, 1);
});

test("node: one element with a class and plain text", async () => {
  const { node } = await served("page-kit.mjs");
  const doc = { createElement: (tag) => ({ tag }) };
  assert.deepEqual(node(doc, "p", "a b", "<b>hi</b>"), { tag: "p", className: "a b", textContent: "<b>hi</b>" });
  assert.deepEqual(node(doc, "span", "", 0), { tag: "span", textContent: "0" });
  for (const empty of [undefined, null, ""]) assert.deepEqual(node(doc, "div", undefined, empty), { tag: "div" });
});

test("ensureCss: one link per file, and none for a page that is not served or has no head", async () => {
  const { ensureCss } = await served("page-kit.mjs");
  const doc = cssDoc();
  for (const css of ["a.css", "b.css", "a.css"]) ensureCss(doc, css, `data-${css[0]}`);
  assert.deepEqual(doc.seen(), [link("a.css", "data-a"), link("b.css", "data-b")]);
  const local = await import("./page-kit.mjs"); // file: URL, as in the other page tests
  local.ensureCss(doc, "c.css", "data-c");
  ensureCss({ createElement: doc.createElement }, "c.css");
  ensureCss(null, "c.css");
  assert.equal(doc.links.length, 2);
});

test("navigate: assigns the location, sets href without assign, and does nothing without a location", async () => {
  const { navigate } = await served("page-kit.mjs");
  const had = Object.getOwnPropertyDescriptor(globalThis, "location");
  const set = (value) => Object.defineProperty(globalThis, "location", { value, configurable: true, writable: true });
  try {
    const seen = [];
    set({ assign: (url) => seen.push(url) });
    navigate("/a");
    assert.deepEqual(seen, ["/a"]);
    set({ href: "/" });
    navigate("/b");
    assert.equal(globalThis.location.href, "/b");
    set(undefined);
    assert.doesNotThrow(() => navigate("/c"));
  } finally {
    if (had) Object.defineProperty(globalThis, "location", had);
    else delete globalThis.location;
  }
});

test("no page module keeps a private copy of the kit", () => {
  assert.ok(existsSync(new URL("./page-kit.mjs", import.meta.url)));
  const copy = /^(export )?function (el|node|makeEl|ensureCss|ensureStylesheet|defaultNavigate|navigate)\(/m;
  // operate.mjs, goal-check.mjs and counts.mjs build inside their own closures or under other names.
  const pages = readdirSync(new URL(".", import.meta.url)).filter((f) => f.endsWith(".mjs") && !f.endsWith(".test.mjs") && f !== "page-kit.mjs");
  assert.deepEqual(pages.filter((f) => copy.test(readFileSync(new URL(`./${f}`, import.meta.url), "utf8"))), []);
});
