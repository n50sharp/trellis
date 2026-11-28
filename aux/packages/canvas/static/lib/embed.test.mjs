import assert from "node:assert/strict";
import { test } from "node:test";
import { chooseEmbedPane, parseEmbed, pickEmbedPane } from "./embed.mjs";

test("parseEmbed parses empty, node+pane, bare pane, and embed flag", () => {
  assert.deepEqual(parseEmbed(""), { pane: null, embed: false });
  assert.deepEqual(parseEmbed(undefined), { pane: null, embed: false });
  assert.deepEqual(parseEmbed("?embed=1"), { pane: null, embed: true });
  assert.deepEqual(parseEmbed("?pane=node-1%00pane-9"), {
    pane: { node: "node-1", pane: "pane-9" },
    embed: false,
  });
  assert.deepEqual(parseEmbed("?pane=pane-9&embed=0"), {
    pane: { node: "", pane: "pane-9" },
    embed: false,
  });
  assert.deepEqual(parseEmbed("?pane=node-1%00pane-9&embed=1"), {
    pane: { node: "node-1", pane: "pane-9" },
    embed: true,
  });
});

test("pickEmbedPane resolves exact node+pane or bare pane from list", () => {
  const panes = [
    { node_id: "m-1", pane_id: "p-01" },
    { node_id: "m-2", pane_id: "p-02" },
  ];
  assert.equal(pickEmbedPane(null, panes), null);
  assert.equal(pickEmbedPane({ node: "m-2", pane: "p-02" }, panes), panes[1]);
  assert.equal(pickEmbedPane({ node: "", pane: "p-02" }, panes), panes[1]);
  assert.equal(pickEmbedPane({ node: "m-1", pane: "p-02" }, panes), null);
  assert.equal(pickEmbedPane({ node: "", pane: "missing" }, panes), null);
});

function makeFakeDom() {
  const elements = new Map();
  const makeClassList = () => {
    const classes = new Set();
    return {
      add(c) {
        classes.add(c);
      },
      remove(c) {
        classes.delete(c);
      },
      toggle(c, force) {
        if (force === undefined) {
          if (classes.has(c)) classes.delete(c);
          else classes.add(c);
          return classes.has(c);
        }
        if (force) classes.add(c);
        else classes.delete(c);
        return Boolean(force);
      },
      contains(c) {
        return classes.has(c);
      },
    };
  };

  const makeEl = (id) => ({
    id,
    value: "",
    textContent: "",
    className: "",
    disabled: false,
    dataset: {},
    children: [],
    classList: makeClassList(),
    listeners: new Map(),
    addEventListener(type, fn) {
      const list = this.listeners.get(type) ?? [];
      list.push(fn);
      this.listeners.set(type, list);
    },
    appendChild(child) {
      this.children.push(child);
      return child;
    },
    insertBefore(child, ref) {
      const idx = this.children.indexOf(ref);
      if (idx >= 0) this.children.splice(idx, 0, child);
      else this.children.push(child);
      return child;
    },
    getContext() {
      return {
        clearRect() {},
        save() {},
        restore() {},
        fillRect() {},
        strokeRect() {},
        beginPath() {},
        moveTo() {},
        lineTo() {},
        arc() {},
        stroke() {},
        fillText() {},
        measureText: () => ({ width: 20 }),
        setTransform() {},
        setLineDash() {},
        translate() {},
        drawImage() {},
      };
    },
    getBoundingClientRect() {
      return { left: 0, top: 0, width: 1280, height: 720 };
    },
    focus() {},
  });

  const body = makeEl("body");
  const document = {
    body,
    getElementById(id) {
      let el = elements.get(id);
      if (!el) {
        el = makeEl(id);
        elements.set(id, el);
      }
      return el;
    },
    createElement(tag) {
      return makeEl(tag);
    },
  };
  // Pre-seed canvas-stage inside canvas-pane so insertBefore can place lease-controls before it.
  document.getElementById("canvas-pane").appendChild(document.getElementById("canvas-stage"));
  return { document, elements };
}

async function runAppWithSearch(caseTag, search) {
  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  const prevFetch = globalThis.fetch;

  const { document, elements } = makeFakeDom();
  const fetchedUrls = [];
  const controllers = [];

  const posted = [];
  globalThis.document = document;
  globalThis.window = {
    location: { origin: "http://localhost:8080", pathname: "/canvas/", search },
    devicePixelRatio: 1,
    setInterval: () => 1,
    requestAnimationFrame: () => 1,
    parent: {
      postMessage(msg, targetOrigin) {
        posted.push({ msg, targetOrigin });
      },
    },
  };
  elements.get("canvas-pane").getBoundingClientRect = () => ({ height: 615.2 });
  globalThis.fetch = async (url) => {
    fetchedUrls.push(String(url));
    if (String(url).endsWith("/api/panes")) {
      return new Response(
        JSON.stringify({
          login: "owner@example.test",
          panes: [
            { node_id: "m-1", node_name: "alpha", pane_id: "p-01", lease: { state: "agent", holder: "agent" } },
            { node_id: "m-2", node_name: "beta", pane_id: "p-02", lease: { state: "agent", holder: "agent" } },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (String(url).endsWith("/steps")) {
      return new Response(JSON.stringify({ steps: [] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    if (String(url).endsWith("/stream")) {
      const stream = new ReadableStream({
        start(controller) {
          controllers.push(controller);
        },
      });
      return new Response(stream, { status: 200 });
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  };

  try {
    await import(new URL(`../app.mjs?embedTest=${caseTag}`, import.meta.url).href);
    await new Promise((r) => setTimeout(r, 25));
    return { document, elements, fetchedUrls, posted };
  } finally {
    for (const c of controllers) {
      try {
        c.close();
      } catch {
        // already closed
      }
    }
    globalThis.fetch = prevFetch;
    if (prevWindow === undefined) delete globalThis.window;
    else globalThis.window = prevWindow;
    if (prevDocument === undefined) delete globalThis.document;
    else globalThis.document = prevDocument;
  }
}

test("app.mjs sets body.embed and selects ?pane=<node>%00<pane> on startup", async () => {
  const { document, elements, fetchedUrls, posted } = await runAppWithSearch("node-pane-embed", "?pane=m-2%00p-02&embed=1");
  assert.equal(document.body.classList.contains("embed"), true);
  assert.equal(elements.get("pane-picker").value, "m-2\0p-02");
  assert.ok(fetchedUrls.some((u) => u.includes("/canvas/m-2/p-02/stream")));
  assert.ok(elements.get("canvas-pane").children.includes(elements.get("lease-controls")));
  assert.ok(posted.some((p) => p.msg?.type === "trellis-canvas-height" && p.msg.height === 616));
});

test("app.mjs selects bare ?pane=<pane> without setting embed class", async () => {
  const { document, elements, fetchedUrls } = await runAppWithSearch("bare-pane", "?pane=p-02");
  assert.equal(document.body.classList.contains("embed"), false);
  assert.equal(elements.get("pane-picker").value, "m-2\0p-02");
  assert.ok(fetchedUrls.some((u) => u.includes("/canvas/m-2/p-02/stream")));
});

test("app.mjs without query defaults to first pane and no embed class", async () => {
  const { document, elements, fetchedUrls } = await runAppWithSearch("default", "");
  assert.equal(document.body.classList.contains("embed"), false);
  assert.equal(elements.get("pane-picker").value, "m-1\0p-01");
  assert.ok(fetchedUrls.some((u) => u.includes("/canvas/m-1/p-01/stream")));
});

test("chooseEmbedPane: a named pane wins even when unlisted; no named pane keeps the old selection / first pane", () => {
  const panes = [
    { node_id: "m-1", pane_id: "p-01" },
    { node_id: "m-2", pane_id: "p-02" },
  ];
  // listed: the list entry itself
  assert.equal(chooseEmbedPane({ node: "m-2", pane: "p-02" }, panes, ""), panes[1]);
  // listed, but the page had selected another pane before: the named one still wins
  assert.equal(chooseEmbedPane({ node: "m-2", pane: "p-02" }, panes, "m-1\0p-01"), panes[1]);
  // not listed yet (owner Open app): the named pane, never panes[0]
  const fresh = chooseEmbedPane({ node: "m-1", pane: "p-new" }, panes, "m-1\0p-01");
  assert.equal(fresh.node_id, "m-1");
  assert.equal(fresh.pane_id, "p-new");
  assert.equal(fresh.unlisted, true);
  assert.equal(chooseEmbedPane({ node: "m-1", pane: "p-new" }, [], "").pane_id, "p-new");
  // no named pane: current selection, else first, else null
  assert.equal(chooseEmbedPane(null, panes, "m-2\0p-02"), panes[1]);
  assert.equal(chooseEmbedPane(null, panes, ""), panes[0]);
  assert.equal(chooseEmbedPane({ node: "", pane: "p-02" }, panes, ""), panes[1]);
  assert.equal(chooseEmbedPane(null, [], ""), null);
});
