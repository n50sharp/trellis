// Review t_8abcdbbb (independent reviewer) repro, turned around by card t_13f3b8df (v1.0.12 item 2): the overlord's Operation page
// (operate.mjs) passes the pane's `source`, and an attached browser-add-on tab always takes the add-on Watch/Learn route.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { FakeDocument } from "../src/kanban/fakedom.ts";
import { mountLearn } from "./learn.mjs";

const flush = () => new Promise((r) => setTimeout(r, 0));
const json = (status, body) => ({ ok: status < 400, status, json: async () => body });
const q = (root, sel) => root.querySelector(sel);

test("operate.mjs getPane passes the pane's `source`; R198-E: the minion page has no Watch/Learn", () => {
  const op = readFileSync(new URL("./operate.mjs", import.meta.url), "utf8");
  const line = op.split("\n").find((l) => l.includes("return { pane_id: key.split"));
  assert.ok(line, "found operate.mjs getPane return");
  assert.equal(/source: pane.source/.test(line), true, `operate.mjs getPane: ${line.trim()}`);
  const mi = readFileSync(new URL("./minion-operate.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(mi, /learn\.mjs|mountLearn/, "R198-E: the minion page mounts no Watch/Learn");
});

test("Watch/Learn on the owner's attached tab posts /browser/learn/watch/start, never the local routes (even with no source given)", async () => {
  const doc = new FakeDocument();
  const slot = doc.createElement("span");
  doc.body.append(slot);
  const calls = [];
  const fetch = async (url, init = {}) => {
    const method = init.method ?? "GET";
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ url, method, body });
    if (url.endsWith("/mode")) return json(200, { mode: "advisor" });
    if (url.endsWith("/learn/skills")) return json(200, { skills: [] });
    if (url.endsWith("/assist/learn-reviews")) return json(200, { messages: [] });
    // what Ryzen answered after the card was approved (chat 2026-12-06T16:47:49Z, same capture path)
    if (url.endsWith("/learn/api/start")) return json(404, { error: { code: "E_NOT_FOUND", message: "cannot look at the app's network: the browser did not answer in 30 s" } });
    if (url.endsWith("/learn/start")) return json(404, { error: { code: "E_NOT_FOUND", message: "cannot look at the app: the browser did not answer in 30 s" } });
    if (url.endsWith("/browser/learn/watch/start")) return json(503, { error: { code: "E_UNAVAILABLE", message: "your browser tab with God's Eye View is not answering" } });
    return json(404, { error: { message: "nope" } });
  };
  // the shape operate.mjs returned before the fix for the attached Edge tab of the evidence (x-225253142-a43f73): no source
  const handle = mountLearn(doc, slot, {
    fetch,
    alwaysShow: true,
    missionId: () => "m1",
    getPane: () => ({ pane_id: "x-225253142-a43f73", label: "God's Eye View", frame: {} }),
    pollMs: 0,
    setInterval: () => 1,
    clearInterval: () => {},
  });
  await flush();
  q(slot, ".learn-toggle").click();
  for (let i = 0; i < 5; i++) await flush();
  const urls = calls.filter((c) => c.method === "POST").map((c) => c.url);
  console.log("POSTs:", JSON.stringify(urls));
  console.log("panel message:", JSON.stringify(q(slot, ".learn-msg")?.textContent ?? ""));
  assert.equal(urls.some((u) => u.endsWith("/browser/learn/watch/start")), true, "uses the add-on route");
  assert.equal(urls.some((u) => u === "/mission/api/learn/api/start"), false, "never the local data-call route");
  assert.equal(urls.some((u) => u === "/mission/api/learn/start"), false, "never the local step route");
  handle.destroy?.();
});
