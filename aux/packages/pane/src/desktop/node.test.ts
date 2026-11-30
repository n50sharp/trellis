// R75-8b: the node's desktop pieces: the package export, one runner and one driver over one layer, the lazy helper layer.
import { test } from "node:test";
import assert from "node:assert/strict";
import { FakeUia, fakeCalculator } from "./fake.ts";
import { createNodeDesktop, desktopSupported, helperLayer, helperMode } from "./node.ts";
import type { UiaOpLike } from "./replay.ts";

const calcRead: UiaOpLike = { name: "read_display", description: "Read the calculator display", params: {}, uia: { window: { name: "Calculator" }, steps: [{ verb: "readname", id: "CalculatorResults" }] } };

test("@trellis/pane exports ./desktop with the runner, the driver and the node factory", async () => {
  const m = await import("@trellis/pane/desktop");
  for (const k of ["DesktopOpRunner", "DesktopDriver", "isDesktopApp", "createNodeDesktop", "desktopSupported", "helperLayer", "UiaHelperHub"]) assert.equal(typeof (m as Record<string, unknown>)[k], "function", k);
});

test("one node desktop: the runner and the driver share the layer and the refresh hook", async () => {
  const uia = new FakeUia();
  uia.addWindow(fakeCalculator());
  let refreshed = 0;
  let closed = 0;
  const d = createNodeDesktop({ layer: () => uia, ops: () => [calcRead], sleep: async () => undefined, refresh: async () => void refreshed++, close: async () => void closed++ });
  await d.refresh?.();
  const r = await d.runner.asAppOpHost().call({ agentId: "a", app: "desktop:calculator", op: "read_display", args: {} });
  assert.equal(r.ok, true);
  const s = await d.driver.snapshot({ name: "Calculator" });
  assert.match(s.text, /num7Button/);
  await d.close();
  assert.deepEqual([refreshed, closed], [1, 1]);
});

test("helperLayer starts the helper once, on first use, and again after a failed start", async () => {
  const uia = new FakeUia() as unknown as { alive: boolean };
  uia.alive = true;
  let starts = 0;
  let stops = 0;
  let fail = true;
  const h = helperLayer({
    mode: "direct",
    start: async () => {
      starts++;
      if (fail) throw new Error("no console user");
      return { client: uia as never, stop: async () => void stops++ };
    },
  });
  assert.equal(starts, 0, "nothing starts until a desktop call");
  assert.equal(await h.layer(), undefined, "a failed start is a clean no desktop");
  fail = false;
  assert.equal(await h.layer(), uia);
  assert.equal(await h.layer(), uia);
  assert.equal(starts, 2);
  await h.close();
  assert.equal(stops, 1);
  assert.equal(desktopSupported("linux"), false);
  assert.equal(helperMode({ USERNAME: "SERVER$" }), undefined);
});
