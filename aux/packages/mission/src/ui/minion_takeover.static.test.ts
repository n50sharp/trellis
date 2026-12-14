// K5 (spec 05-design.md, lease controls): on a minion's page the owner who takes over can always hand back.
// The page frames the canvas page (embed=1) inside a box that scrolls, so the lease bar must not be scrolled
// out of it: not by the app taking the keyboard, and not by a frame taller than the box.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { embedHref } from "../../static/minion-operate.mjs";

const STATIC = new URL("../../static/", import.meta.url);
const CANVAS = new URL("../../../canvas/static/", import.meta.url);
const tick = () => new Promise((r) => setImmediate(r));

function fakeElement(id: string): any {
  const listeners = new Map<string, ((ev: any) => void)[]>();
  return {
    id,
    textContent: "",
    className: "",
    value: "",
    hidden: false,
    disabled: false,
    width: 1280,
    height: 720,
    dataset: {},
    classList: { add() {}, remove() {}, toggle() {} },
    addEventListener: (type: string, fn: (ev: any) => void) => listeners.set(type, [...(listeners.get(type) ?? []), fn]),
    dispatch: (type: string, ev: any = {}) => (listeners.get(type) ?? []).forEach((fn) => fn(ev)),
    appendChild() {},
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 1280, height: 720 }),
    getContext: () => new Proxy({}, { get: () => () => ({ width: 0 }) }),
    focus() {},
  };
}

test("after take over, the lease bar is still shown and Hand back works", async () => {
  const elements = new Map<string, any>();
  const byId = (id: string) => elements.get(id) ?? elements.set(id, fakeElement(id)).get(id);
  const focusCalls: unknown[] = [];
  byId("overlay-canvas").focus = (opts: unknown) => focusCalls.push(opts);
  const order: string[] = [];
  byId("canvas-pane").insertBefore = (a: any, b: any) => order.push(a.id, b.id);

  const ops: string[] = [];
  const pane = { node_id: "n-1", pane_id: "p1", node_name: "me", lease: { state: "agent", holder: "agent" } };
  const g = globalThis as any;
  const saved = { document: g.document, window: g.window, fetch: g.fetch };
  g.document = { getElementById: byId, createElement: () => fakeElement("") };
  g.window = {
    // the URL the minion page puts in its frame
    location: new URL(embedHref("n-1\0p1"), "http://127.0.0.1:4480"),
    setInterval: () => 0,
    requestAnimationFrame: () => 0,
  };
  g.fetch = async (url: string, init?: { body?: string }) => {
    if (url.endsWith("/api/panes")) return { ok: true, json: async () => ({ panes: [pane] }) };
    if (url.endsWith("/lease")) {
      const { op } = JSON.parse(init!.body!);
      ops.push(op);
      const lease = op === "take_over" ? { state: "human", holder: "owner", lease_id: "l1" } : { state: "agent", holder: "agent", lease_id: null };
      return { ok: true, json: async () => ({ ok: true, ...lease }) };
    }
    return new Promise(() => {}); // the frame stream and input: not part of this test
  };

  try {
    await import(new URL("app.mjs?case=k5-takeover", CANVAS).href);
    await tick();

    byId("btn-take-over").dispatch("click");
    await tick();
    assert.equal(byId("lease-state").textContent, "human");
    assert.deepEqual(order, ["lease-controls", "canvas-stage"], "the embedded page shows the bar above the app");
    assert.equal(byId("lease-controls").hidden, false);
    assert.equal(byId("btn-hand-back").disabled, false);

    // using the app gives it the keyboard; a plain focus() would scroll the minion page's box to the app
    byId("overlay-canvas").dispatch("mousedown", { clientX: 10, clientY: 500, button: 0 });
    assert.deepEqual(focusCalls, [{ preventScroll: true }]);

    byId("btn-hand-back").dispatch("click");
    await tick();
    assert.deepEqual(ops, ["take_over", "hand_back"]);
    assert.equal(byId("lease-state").textContent, "agent");
  } finally {
    Object.assign(g, saved);
  }
});

test("a frame taller than the box cannot scroll the lease bar away", () => {
  const rule = (base: URL, file: string, selector: RegExp) =>
    fs.readFileSync(new URL(file, base), "utf8").match(new RegExp(`^${selector.source}\\s*\\{([^}]*)\\}`, "m"))?.[1] ?? "";
  // the frame is never taller than the box, so the framed page scrolls itself, where the bar sticks
  assert.match(rule(STATIC, "minion-operate.css", /\.canvas-view iframe/), /max-height:\s*100%/);
  const bar = rule(CANVAS, "app.css", /body\.embed \.lease-controls/);
  assert.match(bar, /position:\s*sticky/);
  assert.match(bar, /top:\s*0/);
});
