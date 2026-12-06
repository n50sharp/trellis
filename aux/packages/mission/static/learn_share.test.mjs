// R134 SHARE-3: the skills page asks where to delete a shared skill, and says where each skill came from.
import assert from "node:assert/strict";
import { test } from "node:test";
import { mountLearn } from "./learn.mjs";
import { FakeDocument } from "../src/kanban/fakedom.ts";

const flush = async () => {
  for (let i = 0; i < 6; i++) await new Promise((r) => setImmediate(r));
};
const SKILL = { id: "learned-quakes", title: "Quake Map: earthquakes today", name: "earthquakes today", app: { name: "Quake Map", origin: "http://q" }, steps: 1, made_on: "effibit01", made_by: "source", share_note: "kept local version, the shared one failed here: no answer" };

async function page(list) {
  const doc = new FakeDocument();
  const slot = doc.createElement("span");
  doc.body.append(slot);
  const calls = [];
  const json = (data) => ({ ok: true, status: 200, json: async () => data });
  const fetch = async (url, init) => {
    calls.push({ url, method: init?.method ?? "GET" });
    if (url.endsWith("/learn/skills")) return json(list);
    if (init?.method === "DELETE") return json({ ok: true });
    return json({});
  };
  const handle = mountLearn(doc, slot, { fetch, alwaysShow: true, missionId: () => "m1", getPane: () => null, pollMs: 0, win: { location: { origin: "http://ui" } } });
  await handle.refresh();
  slot.querySelector(".learn-toggle").click();
  await flush();
  const q = (sel) => slot.querySelector(sel);
  const deletes = () => calls.filter((c) => c.method === "DELETE").map((c) => c.url);
  return { slot, q, deletes, handle };
}

test("a shared skill shows where it was made, 'from code' and why the local copy was kept; waiting skills are listed", async () => {
  const p = await page({ skills: [SKILL], sharing: true, waiting: [{ skill: "learned-other", title: "Other App: open it", reason: "waiting for the app on this machine", made_on: "ryzen" }] });
  assert.equal(p.q(".learn-made-on").textContent, "made on effibit01");
  assert.equal(p.q(".learn-from-code").textContent, "from code");
  assert.match(p.q(".learn-share-note").textContent, /^kept local version/);
  const waiting = p.q(".learn-item-waiting");
  assert.match(waiting.textContent, /Other App: open it/);
  assert.match(waiting.textContent, /made on ryzen/);
  assert.match(waiting.textContent, /waiting for the app on this machine/);
  p.handle.destroy();
});

for (const [button, scope] of [[".learn-delete-all", "all"], [".learn-delete-here", "here"]]) {
  test(`Delete on a shared skill asks the plain question; ${scope} sends scope=${scope}`, async () => {
    const p = await page({ skills: [SKILL], sharing: true, waiting: [] });
    p.q(".learn-delete").click();
    await flush();
    assert.equal(p.q(".learn-delete-question").textContent, "Remove from this machine only, or from every machine?");
    assert.deepEqual(p.deletes(), [], "nothing is deleted before the answer");
    p.q(button).click();
    await flush();
    assert.deepEqual(p.deletes(), [`/mission/api/learn/skills/learned-quakes?scope=${scope}`]);
    p.handle.destroy();
  });
}

test("Cancel deletes nothing; a node that does not share still asks 'Really delete?'", async () => {
  const p = await page({ skills: [SKILL], sharing: true, waiting: [] });
  p.q(".learn-delete").click();
  p.q(".learn-delete-cancel").click();
  await flush();
  assert.equal(p.q(".learn-delete-ask"), null);
  assert.deepEqual(p.deletes(), []);
  p.handle.destroy();

  const alone = await page({ skills: [SKILL] });
  alone.q(".learn-delete").click();
  assert.equal(alone.q(".learn-delete").textContent, "Really delete?");
  alone.q(".learn-delete").click();
  await flush();
  assert.deepEqual(alone.deletes(), ["/mission/api/learn/skills/learned-quakes"]);
  alone.handle.destroy();
});
