import assert from "node:assert/strict";
import { test } from "node:test";
import { FakeDocument } from "../src/kanban/fakedom.ts";
import { createRestartController, waitForReconnect } from "./restart.mjs";

function makeRestartDom() {
  const doc = new FakeDocument();
  const add = (tag, id, cls = "") => {
    const el = doc.createElement(tag);
    el.id = id;
    if (cls) el.className = cls;
    doc.body.appendChild(el);
    return el;
  };
  const d = {
    doc,
    auxBtn: add("button", "menu-restart-aux-btn"),
    allBtn: add("button", "menu-restart-all-btn"),
    backdrop: add("div", "restart-dialog-backdrop"),
    title: add("h2", "restart-dialog-title"),
    message: add("p", "restart-dialog-message"),
    error: add("p", "restart-dialog-error"),
    nodeWrap: add("div", "restart-node-wrap"),
    nodeSelect: add("select", "restart-node-select"),
    cancelBtn: add("button", "restart-cancel-btn"),
    confirmBtn: add("button", "restart-confirm-btn"),
  };
  d.backdrop.hidden = true;
  d.error.hidden = true;
  return d;
}

test("restart menu opens confirm dialog, posts target + node, shows loading, and reconnects", async () => {
  const d = makeRestartDom();
  const calls = [];
  let healthAttempts = 0;
  let reconnected = false;

  const ctl = createRestartController({
    ...d,
    healthUrl: "/mission/api/missions",
    initialDelayMs: 0,
    pollMs: 1,
    timeoutMs: 500,
    setTimer: (fn) => setTimeout(fn, 0),
    onReconnected: () => {
      reconnected = true;
    },
    fetch: async (url, init = {}) => {
      calls.push({ url, method: init.method || "GET", body: init.body ? JSON.parse(init.body) : null });
      if (url === "/ops/restart" && (!init.method || init.method === "GET")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ ok: true, nodes: [{ node_id: "m-1", host: "minion-1", state: "active" }] }),
        };
      }
      if (url === "/ops/restart" && init.method === "POST") {
        return { ok: true, status: 200, json: async () => ({ ok: true, target: "all" }) };
      }
      if (url === "/mission/api/missions") {
        healthAttempts += 1;
        if (healthAttempts < 3) {
          throw new Error("connection refused");
        }
        return { ok: true, status: 200, json: async () => ({ missions: [] }) };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    },
  });

  d.allBtn.click();
  assert.equal(d.backdrop.hidden, false);
  assert.match(d.title.textContent, /Restart Trellis/);

  await ctl.confirm();
  assert.equal(reconnected, true);
  assert.equal(healthAttempts, 3);
  assert.equal(d.backdrop.hidden, true);
  assert.ok(calls.some((c) => c.url === "/ops/restart" && c.method === "POST" && c.body?.target === "all"));
});

test("restart dialog shows probation 409 error and stays open", async () => {
  const d = makeRestartDom();
  const ctl = createRestartController({
    ...d,
    initialDelayMs: 0,
    fetch: async (url, init = {}) => {
      if (init.method === "POST") {
        return {
          ok: false,
          status: 409,
          json: async () => ({ error: "E_CONFLICT", message: "restart refused: upgrade probation is active" }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ ok: true, nodes: [] }) };
    },
  });

  await ctl.open("aux");
  await ctl.confirm();
  assert.equal(d.backdrop.hidden, false);
  assert.equal(d.error.hidden, false);
  assert.match(d.error.textContent, /probation is active/);
  assert.equal(d.confirmBtn.disabled, false);
});

test("waitForReconnect retries through errors until 200 OK", async () => {
  let n = 0;
  const ok = await waitForReconnect({
    healthUrl: "/ops/restart",
    initialDelayMs: 0,
    intervalMs: 1,
    timeoutMs: 200,
    setTimer: (fn) => setTimeout(fn, 0),
    fetch: async () => {
      n += 1;
      if (n < 2) return { ok: false, status: 503 };
      return { ok: true, status: 200 };
    },
  });
  assert.equal(ok, true);
  assert.equal(n, 2);
});

test("restart dialog treats POST network reset as restart started and reconnects", async () => {
  const d = makeRestartDom();
  let healthAttempts = 0;
  let reconnected = false;

  const ctl = createRestartController({
    ...d,
    healthUrl: "/ops/restart",
    initialDelayMs: 0,
    pollMs: 1,
    timeoutMs: 500,
    setTimer: (fn) => setTimeout(fn, 0),
    onReconnected: () => {
      reconnected = true;
    },
    fetch: async (url, init = {}) => {
      if (url === "/ops/restart" && init.method === "POST") {
        throw new TypeError("Failed to fetch");
      }
      if (url === "/ops/restart") {
        healthAttempts += 1;
        if (healthAttempts < 3) {
          throw new Error("connection refused");
        }
        return { ok: true, status: 200, json: async () => ({ ok: true, role: "minion" }) };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    },
  });

  await ctl.open("aux");
  await ctl.confirm();
  assert.equal(reconnected, true);
  assert.equal(healthAttempts, 3);
  assert.equal(d.backdrop.hidden, true);
  assert.equal(d.error.hidden, true);
});
