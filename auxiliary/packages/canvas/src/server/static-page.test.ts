import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const STATIC_DIR = path.resolve(fileURLToPath(new URL("../../static", import.meta.url)));

test("static page assets exist, app.mjs never uses innerHTML, and every button is wired to a route", () => {
  const htmlPath = path.join(STATIC_DIR, "index.html");
  const jsPath = path.join(STATIC_DIR, "app.mjs");
  const cssPath = path.join(STATIC_DIR, "app.css");

  assert.ok(fs.existsSync(htmlPath), "static/index.html must exist");
  assert.ok(fs.existsSync(jsPath), "static/app.mjs must exist");
  assert.ok(fs.existsSync(cssPath), "static/app.css must exist");

  const html = fs.readFileSync(htmlPath, "utf8");
  const js = fs.readFileSync(jsPath, "utf8");
  const css = fs.readFileSync(cssPath, "utf8");

  // Strict text-only rendering: zero HTML-injection sinks in app.mjs
  assert.equal(/innerHTML/i.test(js), false, "app.mjs must never reference innerHTML");
  assert.equal(/outerHTML/i.test(js), false, "app.mjs must never reference outerHTML");
  assert.equal(/insertAdjacentHTML/i.test(js), false, "app.mjs must never use insertAdjacentHTML");
  assert.equal(/document\.write/i.test(js), false, "app.mjs must never use document.write");

  assert.match(js, /\.textContent\b/, "app.mjs must render DOM text via textContent");
  assert.match(js, /\.fillText\b/, "app.mjs must render canvas text via fillText");
  assert.match(js, /\bcreateImageBitmap\b/, "app.mjs must decode frames via createImageBitmap");

  // Imports all wave-1 logic modules
  assert.match(js, /\.\/lib\/stream-parser\.mjs/);
  assert.match(js, /\.\/lib\/overlay-scheduler\.mjs/);
  assert.match(js, /\.\/lib\/step-list\.mjs/);
  assert.match(js, /\.\/lib\/input-batcher\.mjs/);

  // Required page elements in index.html
  for (const id of [
    "pane-picker",
    "frame-canvas",
    "overlay-canvas",
    "tasks-region",
    "chat-region",
    "steps-list",
    "approval-card",
    "approval-what",
    "approval-class",
    "approval-label",
    "approval-origin",
    "approval-expiry",
    "lease-holder",
    "handback-note",
    "chat-feed",
  ]) {
    assert.ok(html.includes(`id="${id}"`), `index.html missing element #${id}`);
  }

  // v1.2.0 N33: the chat box shipped disabled and did nothing; the activity feed stays, the form is gone
  assert.doesNotMatch(html, /chat-form|chat-input|chat-label|btn-chat-send|chat arrives with missions/);
  assert.doesNotMatch(js, /chatForm|chatInput|btnChatSend|chat-form|chat-input|btn-chat-send/);
  assert.doesNotMatch(css, /\.chat-form|\.chat-label|\.chat-input-row/);
  assert.match(css, /\.chat-feed/);

  // Two stacked canvases styled in app.css
  assert.match(css, /#frame-canvas/);
  assert.match(css, /#overlay-canvas/);

  // Extract every <button ... id="..."> in index.html and verify app.mjs wires each to a route/handler
  const buttonIds = Array.from(html.matchAll(/<button\b[^>]*\bid="([^"]+)"/g)).map((m) => m[1]);
  assert.ok(buttonIds.length >= 7, `expected at least 7 buttons in index.html, got ${buttonIds.length}`);

  const expectedButtonIds = [
    "refresh-panes-btn",
    "btn-take-over",
    "btn-hand-back",
    "btn-pause",
    "btn-resume",
    "btn-approve",
    "btn-deny",
  ];
  for (const id of expectedButtonIds) {
    assert.ok(buttonIds.includes(id), `expected button #${id} in index.html`);
  }

  for (const id of buttonIds) {
    assert.ok(js.includes(id), `app.mjs must wire button #${id}`);
  }

  // Verify required route wiring in app.mjs
  assert.match(js, /\/api\/panes/);
  assert.match(js, /\/steps/);
  assert.match(js, /\/stream/);
  assert.match(js, /\/lease/);
  assert.match(js, /\/input/);
  assert.match(js, /\/canvas\/approvals\//);
});

function encodeStreamMsg(header: Record<string, unknown>, body: Uint8Array = new Uint8Array(0)): Uint8Array {
  const hdrBytes = new TextEncoder().encode(JSON.stringify(header));
  const out = new Uint8Array(4 + hdrBytes.byteLength + body.byteLength);
  new DataView(out.buffer).setUint32(0, hdrBytes.byteLength, false);
  out.set(hdrBytes, 4);
  out.set(body, 4 + hdrBytes.byteLength);
  return out;
}

interface FakeEl {
  id: string;
  textContent: string;
  className: string;
  value: string;
  disabled: boolean;
  width: number;
  height: number;
  scrollTop: number;
  scrollHeight: number;
  dataset: Record<string, string>;
  children: FakeEl[];
  classList: { add: () => void; remove: () => void; toggle: () => void };
  listeners: Map<string, Array<(ev: unknown) => void>>;
  addEventListener: (type: string, fn: (ev: unknown) => void) => void;
  dispatch: (type: string, ev?: unknown) => void;
  appendChild: (child: FakeEl) => FakeEl;
  getContext: () => Record<string, unknown>;
  getBoundingClientRect: () => { left: number; top: number; width: number; height: number };
  focus: () => void;
}

function makeFakeDom() {
  const elements = new Map<string, FakeEl>();
  const makeEl = (id: string): FakeEl => {
    let text = "";
    const el: FakeEl = {
      id,
      get textContent() {
        return text;
      },
      set textContent(v: string) {
        text = String(v);
        el.children = [];
      },
      className: "",
    value: "",
    disabled: false,
    width: 1280,
    height: 720,
    scrollTop: 0,
    scrollHeight: 0,
    dataset: {},
    children: [],
    classList: { add() {}, remove() {}, toggle() {} },
    listeners: new Map(),
    addEventListener(type, fn) {
      const list = this.listeners.get(type) ?? [];
      list.push(fn);
      this.listeners.set(type, list);
    },
    dispatch(type, ev = {}) {
      for (const fn of this.listeners.get(type) ?? []) {
        fn(ev);
      }
    },
    appendChild(child) {
      this.children.push(child);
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
  };
  return el;
  };

  const document = {
    getElementById(id: string) {
      let el = elements.get(id);
      if (!el) {
        el = makeEl(id);
        elements.set(id, el);
      }
      return el;
    },
    createElement(tag: string) {
      return makeEl(tag);
    },
  };

  return { document, elements };
}

async function withFakeBrowser(
  caseTag: string,
  fetchImpl: (url: string, init?: RequestInit) => Promise<Response>,
  run: (ctx: { elements: Map<string, FakeEl> }) => Promise<void>,
  search = "",
) {
  const prevWindow = (globalThis as Record<string, unknown>).window;
  const prevDocument = (globalThis as Record<string, unknown>).document;
  const prevFetch = globalThis.fetch;

  const { document, elements } = makeFakeDom();
  (globalThis as Record<string, unknown>).document = document;
  (globalThis as Record<string, unknown>).window = {
    location: { pathname: "/canvas", search },
    devicePixelRatio: 1,
    setInterval: () => 1,
    requestAnimationFrame: () => 1,
  };
  globalThis.fetch = fetchImpl as typeof fetch;

  try {
    const appUrl = new URL(`../../static/app.mjs?${caseTag}`, import.meta.url).href;
    await import(appUrl);
    await run({ elements });
  } finally {
    globalThis.fetch = prevFetch;
    if (prevWindow === undefined) {
      delete (globalThis as Record<string, unknown>).window;
    } else {
      (globalThis as Record<string, unknown>).window = prevWindow;
    }
    if (prevDocument === undefined) {
      delete (globalThis as Record<string, unknown>).document;
    } else {
      (globalThis as Record<string, unknown>).document = prevDocument;
    }
  }
}

test("app.mjs preserves lease_id when lease overlay omits it and sends input batches without login or seq", async () => {
  const requests: Array<{ url: string; body: Record<string, unknown> | null }> = [];
  let pushStreamMsg: ((chunk: Uint8Array) => void) | null = null;
  let closeStream: (() => void) | null = null;

  await withFakeBrowser(
    "case=lease-and-input",
    async (url, init) => {
      const body = typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : null;
      requests.push({ url, body });

      if (url.endsWith("/api/panes")) {
        return new Response(
          JSON.stringify({
            login: "cheng@example.com",
            panes: [
              {
                node_id: "m-1",
                node_name: "alpha",
                pane_id: "p-01",
                lease: { state: "agent", holder: "agent" },
                step: 0,
                updated_at: new Date().toISOString(),
                pending_approval: null,
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.endsWith("/steps")) {
        return new Response(JSON.stringify({ steps: [] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.endsWith("/stream")) {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            pushStreamMsg = (chunk) => controller.enqueue(chunk);
            closeStream = () => controller.close();
          },
        });
        return new Response(stream, { status: 200 });
      }
      if (url.endsWith("/lease")) {
        return new Response(
          JSON.stringify({
            ok: true,
            state: "human",
            holder: "cheng@example.com",
            lease_id: "l-takeover-1",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    },
    async ({ elements }) => {
      // Let initial refreshPanes + openPaneStream settle
      await new Promise((r) => setTimeout(r, 20));
      assert.ok(pushStreamMsg, "stream should be opened");

      // Click take over -> sets lease_id = "l-takeover-1"
      elements.get("btn-take-over")!.dispatch("click");
      await new Promise((r) => setTimeout(r, 20));

      // Conforming lease overlay item omits optional lease_id
      pushStreamMsg!(
        encodeStreamMsg({
          kind: "live.overlay",
          pane_id: "p-01",
          body_len: 0,
          overlay: {
            item: "lease",
            t_ms: 100,
            state: "human",
            holder: "cheng@example.com",
            event_id: "ev-lease-2",
          },
        }),
      );
      await new Promise((r) => setTimeout(r, 20));

      // Trigger mouse + key input -> batcher flushes after 50 ms
      const overlay = elements.get("overlay-canvas")!;
      overlay.dispatch("mousedown", { clientX: 100, clientY: 200, button: 0, detail: 1 });
      overlay.dispatch("keydown", {
        key: "a",
        code: "KeyA",
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        shiftKey: false,
        preventDefault() {},
      });

      await new Promise((r) => setTimeout(r, 90));
      closeStream!();

      const inputPosts = requests.filter((r) => r.url.split("?")[0].endsWith("/input"));
      assert.ok(inputPosts.length >= 1, "human input must still be captured and POSTed");
      assert.ok(inputPosts[0].url.includes("?lease_id=l-takeover-1"), "core reads lease_id from the query");
      const batch = inputPosts[0].body!;
      assert.equal(batch.lease_id, "l-takeover-1");
      assert.equal(batch.pane_id, "p-01");
      assert.equal("login" in batch, false, "client input batch must not carry self-asserted login");
      assert.equal("seq" in batch, false, "client input batch must not carry client seq");
      assert.ok(Array.isArray(batch.events) && (batch.events as unknown[]).length >= 2);
    },
  );
});

test("app.mjs shows Input refused in lease feedback when input POST is rejected", async () => {
  const requests: Array<{ url: string; body: Record<string, unknown> | null }> = [];
  let pushStreamMsg: ((chunk: Uint8Array) => void) | null = null;
  let closeStream: (() => void) | null = null;

  await withFakeBrowser(
    "case=input-refused",
    async (url, init) => {
      const body = typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : null;
      requests.push({ url, body });

      if (url.endsWith("/api/panes")) {
        return new Response(
          JSON.stringify({
            login: "cheng@example.com",
            panes: [
              {
                node_id: "m-1",
                node_name: "alpha",
                pane_id: "p-01",
                lease: { state: "agent", holder: "agent" },
                step: 0,
                updated_at: new Date().toISOString(),
                pending_approval: null,
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.endsWith("/steps")) {
        return new Response(JSON.stringify({ steps: [] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.endsWith("/stream")) {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            pushStreamMsg = (chunk) => controller.enqueue(chunk);
            closeStream = () => controller.close();
          },
        });
        return new Response(stream, { status: 200 });
      }
      if (url.includes("/input")) {
        return new Response(
          JSON.stringify({ error: "E_CONFLICT", message: "canvas: lease_id is not this login's current lease" }),
          { status: 409, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.endsWith("/lease")) {
        return new Response(
          JSON.stringify({
            ok: true,
            state: "human",
            holder: "cheng@example.com",
            lease_id: "l-takeover-1",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    },
    async ({ elements }) => {
      // Let initial refreshPanes + openPaneStream settle
      await new Promise((r) => setTimeout(r, 20));
      assert.ok(pushStreamMsg, "stream should be opened");

      // Click take over -> sets lease_id = "l-takeover-1"
      elements.get("btn-take-over")!.dispatch("click");
      await new Promise((r) => setTimeout(r, 20));

      // Conforming lease overlay item omits optional lease_id
      pushStreamMsg!(
        encodeStreamMsg({
          kind: "live.overlay",
          pane_id: "p-01",
          body_len: 0,
          overlay: {
            item: "lease",
            t_ms: 100,
            state: "human",
            holder: "cheng@example.com",
            event_id: "ev-lease-2",
          },
        }),
      );
      await new Promise((r) => setTimeout(r, 20));

      // Trigger mouse + key input -> batcher flushes after 50 ms
      const overlay = elements.get("overlay-canvas")!;
      overlay.dispatch("mousedown", { clientX: 100, clientY: 200, button: 0, detail: 1 });
      overlay.dispatch("keydown", {
        key: "a",
        code: "KeyA",
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        shiftKey: false,
        preventDefault() {},
      });

      await new Promise((r) => setTimeout(r, 90));
      closeStream!();

      assert.ok(requests.some((r) => r.url.includes("/input?lease_id=")), "input must be posted");
      assert.match(elements.get("lease-feedback")!.textContent, /Input refused/);
    },
  );
});

test("app.mjs derives resume op from hydrated paused lease holder history rather than defaulting to agent", async () => {
  const leaseOps: Array<Record<string, unknown>> = [];

  await withFakeBrowser(
    "case=resume-hydrated-human",
    async (url, init) => {
      if (url.endsWith("/api/panes")) {
        return new Response(
          JSON.stringify({
            login: "cheng@example.com",
            panes: [
              {
                node_id: "m-1",
                node_name: "alpha",
                pane_id: "p-paused-human",
                lease: {
                  state: "paused",
                  holder: "cheng@example.com",
                  lease_id: "l-paused-1",
                },
                step: 1,
                updated_at: new Date().toISOString(),
                pending_approval: null,
              },
              {
                node_id: "m-1",
                node_name: "alpha",
                pane_id: "p-paused-agent",
                lease: {
                  state: "paused",
                  holder: "paused",
                  paused_from: "agent",
                },
                step: 1,
                updated_at: new Date().toISOString(),
                pending_approval: null,
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.endsWith("/steps")) {
        return new Response(JSON.stringify({ steps: [] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.endsWith("/stream")) {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.close();
          },
        });
        return new Response(stream, { status: 200 });
      }
      if (url.endsWith("/lease")) {
        const body = JSON.parse(String(init?.body || "{}")) as Record<string, unknown>;
        leaseOps.push(body);
        return new Response(
          JSON.stringify({
            ok: true,
            state: body.op === "resume_human" ? "human" : "agent",
            holder: body.op === "resume_human" ? "cheng@example.com" : "agent",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    },
    async ({ elements }) => {
      await new Promise((r) => setTimeout(r, 20));
      // First pane is hydrated as already paused by human (no paused_from, holder is human login)
      elements.get("btn-resume")!.dispatch("click");
      await new Promise((r) => setTimeout(r, 20));
      assert.equal(leaseOps[0]?.op, "resume_human");

      // Switch to second pane hydrated as paused from agent
      const picker = elements.get("pane-picker")!;
      picker.value = "m-1\0p-paused-agent";
      picker.dispatch("change");
      await new Promise((r) => setTimeout(r, 20));
      elements.get("btn-resume")!.dispatch("click");
      await new Promise((r) => setTimeout(r, 20));
      assert.equal(leaseOps[1]?.op, "resume_agent");
    },
  );
});

test("app.mjs unwraps nested live.overlay action items so kind survives for StepListModel and OverlayScheduler", async () => {
  let pushStreamMsg: ((chunk: Uint8Array) => void) | null = null;
  let closeStream: (() => void) | null = null;

  await withFakeBrowser(
    "case=overlay-action-kind",
    async (url) => {
      if (url.endsWith("/api/panes")) {
        return new Response(
          JSON.stringify({
            login: "cheng@example.com",
            panes: [
              {
                node_id: "m-1",
                node_name: "alpha",
                pane_id: "p-01",
                lease: { state: "agent", holder: "agent" },
                step: 3,
                updated_at: new Date().toISOString(),
                pending_approval: null,
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.endsWith("/steps")) {
        return new Response(
          JSON.stringify({
            steps: [
              {
                event_id: "ev-type-3",
                pane_id: "p-01",
                step: 3,
                t_ms: 150,
                actor: "agent",
                kind: "type",
                tier: "ax",
                label: 'textbox "Search"',
                summary: "s",
                chars: 5,
                secret: false,
                irreversible: false,
                result: "ok",
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.endsWith("/stream")) {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            pushStreamMsg = (chunk) => controller.enqueue(chunk);
            closeStream = () => controller.close();
          },
        });
        return new Response(stream, { status: 200 });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    },
    async ({ elements }) => {
      await new Promise((r) => setTimeout(r, 20));
      assert.ok(pushStreamMsg, "stream should be opened");

      // Re-deliver same event_id via live.overlay + a new live action
      pushStreamMsg!(
        encodeStreamMsg({
          kind: "live.overlay",
          pane_id: "p-01",
          body_len: 0,
          overlay: {
            item: "action",
            event_id: "ev-type-3",
            step: 3,
            t_ms: 150,
            actor: "agent",
            kind: "type",
            tier: "ax",
            label: 'textbox "Search"',
            summary: "s",
            chars: 5,
            secret: false,
            irreversible: false,
            result: "ok",
          },
        }),
      );
      pushStreamMsg!(
        encodeStreamMsg({
          kind: "live.overlay",
          pane_id: "p-01",
          body_len: 0,
          overlay: {
            item: "action",
            event_id: "ev-click-4",
            step: 4,
            t_ms: 200,
            actor: "agent",
            kind: "click",
            tier: "ax",
            point: { x: 40, y: 80 },
            label: 'button "Go"',
            summary: "c",
            secret: false,
            irreversible: false,
            result: "ok",
          },
        }),
      );
      await new Promise((r) => setTimeout(r, 20));
      closeStream!();

      const stepsList = elements.get("steps-list")!;
      const stepTexts = stepsList.children.map((li) => li.children[0]?.textContent ?? "");
      assert.deepEqual(stepTexts, [
        "3. Typed 5 characters into Search",
        "4. Clicked Go",
      ]);
    },
  );
});

test("embed ?pane= shows the requested pane even when /api/panes does not list it yet (owner Open app), never another pane", async () => {
  const streams: string[] = [];
  await withFakeBrowser(
    "case=embed-unlisted-pane",
    async (url) => {
      if (url.endsWith("/api/panes")) {
        // only the older pane is known to the canvas cache: a freshly opened owner pane has published nothing yet
        return new Response(
          JSON.stringify({
            login: "cheng@example.com",
            panes: [{ node_id: "m-1", node_name: "alpha", pane_id: "p-old", lease: { state: "agent", holder: "agent" }, step: 0, updated_at: new Date().toISOString(), pending_approval: null }],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.endsWith("/steps")) return new Response(JSON.stringify({ steps: [] }), { status: 200 });
      if (url.endsWith("/stream")) {
        streams.push(url);
        return new Response(new ReadableStream<Uint8Array>({ start() {} }), { status: 200 });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    },
    async ({ elements }) => {
      await new Promise((r) => setTimeout(r, 30));
      assert.deepEqual(streams, ["/canvas/m-1/p-new/stream"], "the requested pane is streamed, the other listed pane is not");
      assert.equal(elements.get("pane-picker")!.value, "m-1\u0000p-new");
    },
    "?pane=m-1%00p-new&embed=1",
  );
});

test("app.mjs trusts the class the pane list sends with a pending approval (no second copy of the guess there)", async () => {
  await withFakeBrowser(
    "case=hydrated-approval-class",
    async (url) => {
      if (url.endsWith("/api/panes")) {
        return new Response(
          JSON.stringify({
            login: "cheng@example.com",
            panes: [
              {
                node_id: "m-1",
                node_name: "alpha",
                pane_id: "p-01",
                lease: { state: "agent", holder: "agent" },
                step: 2,
                updated_at: new Date().toISOString(),
                pending_approval: {
                  approval_request_id: "apr-1",
                  event_id: "ev-1",
                  step: 2,
                  kind: "click",
                  summary: "Delete everything",
                  class: "pay",
                  expires_at: new Date(Date.now() + 60_000).toISOString(),
                },
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.endsWith("/steps")) return new Response(JSON.stringify({ steps: [] }), { status: 200 });
      if (url.endsWith("/stream")) return new Response(new ReadableStream<Uint8Array>({ start() {} }), { status: 200 });
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    },
    async ({ elements }) => {
      await new Promise((r) => setTimeout(r, 30));
      assert.equal(elements.get("approval-class")!.textContent, "pay");
    },
  );
  const js = fs.readFileSync(path.join(STATIC_DIR, "app.mjs"), "utf8");
  assert.doesNotMatch(js, /inferApprovalClass\(p\)/);
});

test("R72 Watch me: app.mjs shows each input batch to the learn service before delivering it, only for the Operation page's session", () => {
  const js = fs.readFileSync(path.join(STATIC_DIR, "app.mjs"), "utf8");
  assert.match(js, /from "\.\/lib\/learn-tap\.mjs"/);
  // the session id comes from the parent page (same origin, parent window) and is cleared with on:false
  assert.match(js, /ev\.origin !== window\.location\.origin \|\| ev\.source !== window\.parent \|\| ev\.data\?\.type !== "trellis-learn"/);
  assert.match(js, /ev\.data\.on === false \? "" : String\(ev\.data\.session \|\| ""\)/);
  // the tap runs in sendInputBatch before the POST to /input
  const send = js.slice(js.indexOf("async function sendInputBatch"));
  assert.ok(send.indexOf("learnTap.tap(wireBatch.events)") > 0 && send.indexOf("learnTap.tap(wireBatch.events)") < send.indexOf("/input?lease_id="));
  const lib = fs.readFileSync(path.join(STATIC_DIR, "lib", "learn-tap.mjs"), "utf8");
  assert.doesNotMatch(lib, /innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
  assert.match(lib, /\/mission\/api\/learn/);
});
