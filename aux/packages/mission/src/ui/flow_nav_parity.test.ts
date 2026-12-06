// R113g: the minion's flow bar (src/minionui/flow-nav.mjs, served under the shared URL by aux-node/src/minion_pages.ts)
// and the shared bar (static/flow-nav.mjs) must agree for a minion: same steps, same links, same done / current / todo
// marks. Until minion_pages.ts stops swapping the file, this keeps the two from drifting apart.
import assert from "node:assert/strict";
import { test } from "node:test";
import { FakeDocument } from "../kanban/fakedom.ts";
// @ts-expect-error plain browser modules, no type declarations
import * as shared from "../../static/flow-nav.mjs";
// @ts-expect-error plain browser modules, no type declarations
import * as minion from "../minionui/flow-nav.mjs";

type Bar = { links: Record<string, { href: string; classList: { contains(c: string): boolean } }>; ready: Promise<void> };

async function mount(mod: { mountFlowNav: (el: unknown, o: unknown) => Bar }, current: string, flow: unknown) {
  const doc = new FakeDocument();
  const slot = doc.createElement("div");
  doc.body.appendChild(slot);
  const bar = mod.mountFlowNav(slot, { doc, css: false, current, fetch: async () => ({ ok: true, json: async () => flow }) });
  await bar.ready;
  return Object.fromEntries(
    Object.entries(bar.links).map(([k, a]) => [k, { href: a.href, done: a.classList.contains("done"), current: a.classList.contains("current"), todo: a.classList.contains("todo") }]),
  );
}

test("for a minion, the shared bar and the minion bar show the same steps and marks", async () => {
  for (const current of ["welcome", "join", "operate"]) {
    for (const flow of [
      { role: "minion", welcome_done: false, join: { state: "pending" }, setup_complete: false },
      { role: "minion", welcome_done: true, join: { state: "joined" }, setup_complete: false },
      { role: "minion", welcome_done: true, join: { state: "joined" }, setup_complete: true },
    ]) {
      assert.deepEqual(await mount(shared, current, flow), await mount(minion, current, flow), `current=${current} flow=${JSON.stringify(flow)}`);
    }
  }
});

test("both bars decide 'done' the same way for the steps a minion has", () => {
  for (const flow of [{}, { welcome_done: true }, { join: { state: "joined" } }, { setup_complete: true }]) {
    const a = shared.stepsDone(flow);
    const b = minion.stepsDone(flow);
    for (const k of ["welcome", "join", "operate"]) assert.equal(a[k], b[k], `${k} for ${JSON.stringify(flow)}`);
  }
});
