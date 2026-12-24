// K28: 'Could not compute box model' on an add-on tab heals like a stale ref, then gives a plain next step.
// The fake chrome.debugger rejects DOM.getBoxModel with the REAL error Chrome sent on effibit01 (session event #57655).
import assert from "node:assert/strict";
import { test } from "node:test";

import { DebuggerTabDriver } from "./debugger_driver.ts";

const NO_BOX = '{"code":-32000,"message":"Could not compute box model."}';
const NO_NODE = '{"code":-32000,"message":"Could not find node with given id"}';

type Page = {
  /** backendDOMNodeId of each button on the page, in the order the AX tree lists them. */
  buttons: () => Array<{ id: number; name: string }>;
  /** What DOM.getBoxModel says for a node: undefined = a box, otherwise the error message to reject with. */
  boxError: (id: number) => string | undefined;
};

async function setup(page: Page) {
  const calls = { trees: 0, clicks: 0, boxFor: [] as number[] };
  const chrome = {
    debugger: {
      async attach() {},
      async detach() {},
      async sendCommand(_t: { tabId: number }, method: string, params?: { backendNodeId?: number }) {
        if (method === "Accessibility.getFullAXTree") {
          calls.trees++;
          return {
            nodes: page.buttons().map((b, i) => ({
              nodeId: String(i + 1),
              role: { type: "role", value: "button" },
              name: { type: "computedString", value: b.name },
              backendDOMNodeId: b.id,
              properties: [],
            })),
          };
        }
        if (method === "Runtime.evaluate") return { result: { value: { url: "https://example.com/", title: "T", text: "", viewport: { w: 800, h: 600 }, headings: [] } } };
        if (method === "DOM.getBoxModel") {
          calls.boxFor.push(params!.backendNodeId!);
          const bad = page.boxError(params!.backendNodeId!);
          if (bad) throw new Error(bad);
          return { model: { content: [10, 10, 30, 10, 30, 30, 10, 30] } };
        }
        if (method === "Input.dispatchMouseEvent" && (params as { type?: string }).type === "mousePressed") calls.clicks++;
        return {};
      },
      onDetach: { addListener() {} },
      onEvent: { addListener() {} },
    },
    tabs: { async get(id: number) { return { id, title: "T", url: "https://example.com/" }; }, onRemoved: { addListener() {} }, onUpdated: { addListener() {} } },
  };
  const driver = new DebuggerTabDriver({ chrome: chrome as never, recompress: async (b: string) => b, setTimer: () => 0, clearTimer: () => {} } as never);
  await driver.attachTab(5);
  await driver.snapshot(5); // the agent's own read: binds e1 to the first button
  calls.trees = 0;
  return { driver, calls };
}

const PLAIN =
  "Element e1 has no place on the page right now (hidden or being redrawn), so nothing was clicked or typed. " +
  "Read the page again with pane_snapshot and use the ref it gives, or focus the field with the keyboard (key Tab) and type, or use another element.";

test("K28: no box on the old node, the heal finds the same button with a box: the click runs on it", async () => {
  let redrawn = false;
  const { driver, calls } = await setup({
    buttons: () => [{ id: redrawn ? 12 : 11, name: "Japan" }],
    boxError: (id) => (id === 11 ? NO_BOX : undefined),
  });
  redrawn = true;
  const r = await driver.act(5, { kind: "click", ref: "e1" } as never);
  assert.equal(r.ok, true);
  assert.deepEqual(r.healed, { from: "e1", to: "e2" });
  assert.equal(calls.clicks, 1);
  assert.equal(calls.trees, 1, "one fresh snapshot for the act");
});

test("K28: no box on the old node and on the re-found one: stale_ref with the plain next step, no raw JSON", async () => {
  let redrawn = false;
  const { driver, calls } = await setup({
    buttons: () => [{ id: redrawn ? 12 : 11, name: "Japan" }],
    boxError: () => NO_BOX,
  });
  redrawn = true;
  await assert.rejects(
    () => driver.act(5, { kind: "click", ref: "e1" } as never),
    (err: Error & { code?: string }) => {
      assert.equal(err.code, "stale_ref");
      assert.equal(err.message, PLAIN);
      assert.doesNotMatch(err.message, /-32000|E_INTERNAL|retry the click|\{/);
      return true;
    },
  );
  assert.equal(calls.clicks, 0);
  assert.equal(calls.trees, 1, "at most one heal per act");
});

test("K28: no box and the heal finds no unique button: the same plain next step", async () => {
  let gone = false;
  const { driver, calls } = await setup({
    buttons: () => (gone ? [{ id: 12, name: "Other" }] : [{ id: 11, name: "Japan" }]),
    boxError: () => NO_BOX,
  });
  gone = true;
  await assert.rejects(
    () => driver.act(5, { kind: "type", ref: "e1", text: "Japan" } as never),
    (err: Error & { code?: string }) => err.code === "stale_ref" && err.message === PLAIN,
  );
  assert.equal(calls.trees, 1);
});

test("K28: another CDP error on DOM.getBoxModel is unchanged (rethrown, no heal)", async () => {
  const { driver, calls } = await setup({
    buttons: () => [{ id: 11, name: "Japan" }],
    boxError: () => '{"code":-32000,"message":"Something else broke"}',
  });
  await assert.rejects(
    () => driver.act(5, { kind: "click", ref: "e1" } as never),
    (err: Error & { code?: string }) => err.code === undefined && /Something else broke/.test(err.message),
  );
  assert.equal(calls.trees, 0);
});

test("K28 positive control: 'Could not find node' keeps today's stale path (heal, then pick from the snapshot)", async () => {
  let redrawn = false;
  const healed = await setup({
    buttons: () => [{ id: redrawn ? 12 : 11, name: "Japan" }],
    boxError: (id) => (id === 11 ? NO_NODE : undefined),
  });
  redrawn = true;
  const r = await healed.driver.act(5, { kind: "click", ref: "e1" } as never);
  assert.deepEqual(r.healed, { from: "e1", to: "e2" });

  let gone = false;
  const lost = await setup({
    buttons: () => (gone ? [{ id: 12, name: "Other" }] : [{ id: 11, name: "Japan" }]),
    boxError: () => NO_NODE,
  });
  gone = true;
  await assert.rejects(
    () => lost.driver.act(5, { kind: "click", ref: "e1" } as never),
    (err: Error & { code?: string }) => err.code === "stale_ref" && /is stale and no element has that role and name now\. Pick a ref from this fresh snapshot/.test(err.message),
  );
});
