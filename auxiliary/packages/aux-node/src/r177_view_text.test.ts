// R177 (Changi run on Ryzen v1.0.16, 8 Dec 03:38): God's Eye View writes the map's position as page text ("NORMAL METRO SECTOR 1.35N 104.00E",
// "01°21'04.62\"N 103°59'42.33\"E"), not as a named element. The learn port's view kept only the named elements, so the step check's look never
// saw the readout and refused a search that had moved the map to Changi. The view now carries the page text; the look keeps its readout lines.
import assert from "node:assert/strict";
import { test } from "node:test";
import { learnPanePort } from "./wire_learn.ts";
import { LearnService } from "../../mission/src/learn/index.ts";
import { MemStore } from "../../mission/src/learn/fixture.test-util.ts";

const HUD = [
  "[e7] button \"Back to live at the starting view\"",
  "[e8] combobox \"Search places, layers and things on the map, or ask GEV\" (collapsed, focused)",
  "SUMMARY",
  "NORMAL METRO SECTOR 1.35N 104.00E",
  "ALT 29.9KM",
  "MGRS: 48N UG 8820 4938",
  "01°21'04.62\"N 103°59'42.33\"E",
].join("\n");

test("R177: the pane's view keeps the page text, and the step check's look lists the map's position readout from it", async () => {
  const port = learnPanePort({
    list: () => [{ pane_id: "p1", title: "God's Eye View" }],
    get: () => ({
      app: "http://127.0.0.1:42003",
      actor: {
        driver: { snapshot: async () => ({ url: "http://127.0.0.1:42003/", title: "God's Eye View", viewport: { w: 1280, h: 720 }, text: HUD, refs: [{ ref: "e8", role: "combobox", name: "Search places, layers and things on the map, or ask GEV" }] }) },
        act: async () => ({ ok: true, summary: "ok" }),
      },
      page: { send: async () => {} },
    }),
  });
  const view = await port.view("p1");
  assert.equal(view.text, HUD);
  const svc = new LearnService({ panes: port, store: new MemStore(), settleMs: 0, sleep: async () => {} });
  const lines = await svc.look("p1");
  assert.deepEqual(lines.slice(0, 4), [
    'page "God\'s Eye View"',
    'address "http://127.0.0.1:42003/"',
    'text "NORMAL METRO SECTOR 1.35N 104.00E"',
    'text "01°21\'04.62"N 103°59\'42.33"E"',
  ]);
  assert.ok(lines.includes('combobox "Search places, layers and things on the map, or ask GEV"'));
});
