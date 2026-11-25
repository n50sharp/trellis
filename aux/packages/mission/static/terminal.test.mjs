// T209 Terminal panel tests (DOM-free, run through src/ui/terminal.static.test.ts).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { FakeDocument } from "../src/kanban/fakedom.ts";
import { MAX_OUTPUT_BYTES, PLACEHOLDER_TEXT, mountTerminal } from "./terminal.mjs";

function makeFakeFetch(routes) {
  const calls = [];
  const fetch = async (url, init = {}) => {
    const method = (init.method || "GET").toUpperCase();
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ method, url, body });
    const handler = routes[`${method} ${url}`];
    if (!handler) {
      return { ok: false, status: 404, json: async () => ({ error: { code: "E_NOT_FOUND", message: "not found" } }) };
    }
    const res = await handler(body);
    return {
      ok: res.status >= 200 && res.status < 300,
      status: res.status,
      json: async () => res.body,
    };
  };
  return { fetch, calls };
}

function makeFakeES() {
  const instances = [];
  class FakeEventSource {
    constructor(url) {
      this.url = url;
      this.listeners = new Map();
      this.closed = false;
      instances.push(this);
    }
    addEventListener(type, fn) {
      const list = this.listeners.get(type) ?? [];
      list.push(fn);
      this.listeners.set(type, list);
    }
    emit(type, data = {}) {
      for (const fn of this.listeners.get(type) ?? []) {
        fn({ data: JSON.stringify(data) });
      }
    }
    close() {
      this.closed = true;
    }
  }
  return { FakeEventSource, instances };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

test("terminal.mjs uses ember tokens, textContent only, and exact placeholder", () => {
  const css = readFileSync(new URL("./terminal.css", import.meta.url), "utf8");
  const mjs = readFileSync(new URL("./terminal.mjs", import.meta.url), "utf8");
  assert.match(css, /var\(--bg-2\)/);
  assert.match(css, /var\(--font-mono\)/);
  assert.equal(/\.innerHTML\s*=/.test(mjs), false);
  assert.equal(PLACEHOLDER_TEXT, "Every command waits for your OK and is recorded. Do not type secrets.");
});

test("Enter posts command without running, Run approves once, Cancel denies", async () => {
  const doc = new FakeDocument();
  const slot = doc.createElement("div");
  doc.body.append(slot);

  let decideDelayResolve;
  const rows = [];
  const { fetch, calls } = makeFakeFetch({
    "GET /mission/api/machines": () => ({
      status: 200,
      body: {
        machines: [
          { node_id: "overlord", host: "overlord.example.test", role: "overlord", online: true },
          { node_id: "node-1", host: "node-1.example.test", role: "minion", online: true },
          { node_id: "node-off", host: "off.example.test", role: "minion", online: false },
        ],
      },
    }),
    "GET /mission/api/terminal": () => ({ status: 200, body: { rows } }),
    "GET /ops/stop": () => ({ status: 200, body: { stopped: false } }),
    "POST /mission/api/terminal": (body) => {
      const r = {
        request_id: `t-${rows.length + 1}`,
        node: body.node,
        command: body.command,
        by: "owner@example.test",
        state: "awaiting_approval",
        expires_at: new Date(Date.now() + 120000).toISOString(),
        at: new Date().toISOString(),
      };
      rows.push(r);
      return { status: 200, body: r };
    },
    "POST /mission/api/terminal/t-1/decide": () =>
      new Promise((resolve) => {
        decideDelayResolve = resolve;
      }),
    "POST /mission/api/terminal/t-2/decide": () => ({
      status: 200,
      body: { request_id: "t-2", state: "denied" },
    }),
  });

  const handle = mountTerminal(slot, { doc, fetch, EventSource: null });
  await flush();

  const select = slot.querySelector("#term-machine");
  assert.equal(select.value, "node-1");
  assert.equal(select.querySelectorAll("option").length, 2); // offline machine excluded

  const input = slot.querySelector(".term-input");
  assert.equal(input.placeholder, PLACEHOLDER_TEXT);

  // Enter posts but does NOT run
  input.value = "echo hello";
  input.dispatch("keydown", { key: "Enter" });
  await flush();

  const postCalls = calls.filter((c) => c.method === "POST" && c.url === "/mission/api/terminal");
  assert.equal(postCalls.length, 1);
  assert.deepEqual(postCalls[0].body, { node: "node-1", command: "echo hello" });
  assert.equal(calls.filter((c) => c.url.endsWith("/decide")).length, 0);
  assert.ok(slot.textContent.includes("node-1$ echo hello"));
  assert.ok(slot.textContent.includes("waits for your OK"));

  // Clicking Run twice sends only ONE approve POST
  const runBtn = slot.querySelector(".term-btn-run");
  runBtn.click();
  runBtn.click();
  decideDelayResolve({ status: 200, body: { request_id: "t-1", state: "running" } });
  await flush();

  const approveCalls = calls.filter((c) => c.url === "/mission/api/terminal/t-1/decide");
  assert.equal(approveCalls.length, 1);
  assert.deepEqual(approveCalls[0].body, { decision: "approve" });
  assert.ok(slot.textContent.includes("running"));

  // Machine select sends chosen node (overlord) and Cancel denies
  select.value = "overlord";
  select.dispatch("change");
  input.value = "hostname";
  input.dispatch("keydown", { key: "Enter" });
  await flush();

  assert.deepEqual(calls.filter((c) => c.method === "POST" && c.url === "/mission/api/terminal")[1].body, {
    node: "overlord",
    command: "hostname",
  });

  const cancelBtn = slot.querySelector(".term-btn-cancel");
  cancelBtn.click();
  await flush();

  const denyCalls = calls.filter((c) => c.url === "/mission/api/terminal/t-2/decide");
  assert.equal(denyCalls.length, 1);
  assert.deepEqual(denyCalls[0].body, { decision: "deny" });
  assert.ok(slot.textContent.includes("denied"));

  handle.close();
});

test("output renders via textContent, truncated note at 32 KiB, refused and expired states", async () => {
  const doc = new FakeDocument();
  const slot = doc.createElement("div");
  doc.body.append(slot);

  const bigOut = "x".repeat(MAX_OUTPUT_BYTES + 500);
  const nowMs = Date.parse("2026-11-25T12:00:00.000Z");
  const { FakeEventSource, instances } = makeFakeES();

  let currentRows = [
    {
      request_id: "t-done",
      node: "node-1",
      command: "cat log",
      state: "done",
      exit_code: 0,
      duration_ms: 42,
      output: "<script>alert(1)</script>\n" + bigOut,
      truncated: false,
    },
    {
      request_id: "t-forbid",
      node: "node-1",
      command: "cat ~/.ssh/id_ed25519",
      state: "refused",
      decision: "forbid",
    },
    {
      request_id: "t-stopped",
      node: "node-1",
      command: "ls",
      state: "refused",
      decision: "stopped",
    },
    {
      request_id: "t-exp",
      node: "node-1",
      command: "pwd",
      state: "awaiting_approval",
      expires_at: "2026-11-25T11:59:00.000Z",
    },
  ];

  const { fetch } = makeFakeFetch({
    "GET /mission/api/machines": () => ({
      status: 200,
      body: { machines: [{ node_id: "node-1", role: "minion", online: true }] },
    }),
    "GET /mission/api/terminal": () => ({ status: 200, body: { rows: currentRows } }),
    "GET /ops/stop": () => ({ status: 200, body: { stopped: false } }),
  });

  const handle = mountTerminal(slot, {
    doc,
    fetch,
    EventSource: FakeEventSource,
    now: () => nowMs,
  });
  await flush();

  const pre = slot.querySelector(".term-output");
  assert.ok(pre);
  assert.ok(pre.textContent.startsWith("<script>alert(1)</script>\n"));
  assert.equal(Buffer.byteLength(pre.textContent, "utf8"), MAX_OUTPUT_BYTES);
  for (const el of slot.all()) {
    assert.equal(el.innerHTMLWrites, 0);
  }
  assert.ok(slot.textContent.includes("cut"));
  assert.ok(slot.textContent.includes("exit 0"));
  assert.ok(slot.textContent.includes("42ms"));
  assert.ok(slot.textContent.includes("t-done"));
  assert.ok(slot.textContent.includes("refused by policy"));
  assert.ok(slot.textContent.includes("stopped"));
  assert.ok(slot.textContent.includes("expired"));
  assert.equal(slot.querySelectorAll(".term-btn-run").length, 0);

  // SSE terminal event refreshes rows
  currentRows = [
    ...currentRows,
    { request_id: "t-sse", node: "node-1", command: "uptime", state: "done", exit_code: 0, output: "up 1d\n" },
  ];
  instances[0].emit("terminal", { request_id: "t-sse", state: "done" });
  await flush();
  assert.ok(slot.textContent.includes("up 1d"));

  handle.close();
  assert.equal(instances[0].closed, true);
});

test("stop switch disables input with Stopped line, Up/Down walk history, and error envelope surfaces", async () => {
  const doc = new FakeDocument();
  const slot = doc.createElement("div");
  doc.body.append(slot);

  const { fetch } = makeFakeFetch({
    "GET /mission/api/machines": () => ({
      status: 200,
      body: { machines: [{ node_id: "node-1", role: "minion", online: true }] },
    }),
    "GET /mission/api/terminal": () => ({ status: 200, body: { rows: [] } }),
    "GET /ops/stop": () => ({ status: 200, body: { stopped: true } }),
  });

  const handle = mountTerminal(slot, { doc, fetch, EventSource: null });
  await flush();

  const input = slot.querySelector(".term-input");
  assert.equal(input.disabled, true);
  assert.equal(slot.querySelector(".term-stopped-line").hidden, false);
  assert.ok(slot.textContent.includes("Stopped"));

  // Unstop to test Up/Down history and error envelope
  handle.setStopped(false);
  assert.equal(input.disabled, false);
  assert.equal(slot.querySelector(".term-stopped-line").hidden, true);

  input.value = "first-cmd";
  input.dispatch("keydown", { key: "Enter" });
  await flush();
  // POST /mission/api/terminal was not mocked -> 404 E_NOT_FOUND surfaces error code
  assert.ok(slot.querySelector(".term-error").textContent.includes("E_NOT_FOUND"));

  input.value = "second-cmd";
  input.dispatch("keydown", { key: "Enter" });
  await flush();

  input.value = "draft";
  input.dispatch("keydown", { key: "ArrowUp" });
  assert.equal(input.value, "second-cmd");
  input.dispatch("keydown", { key: "ArrowUp" });
  assert.equal(input.value, "first-cmd");
  input.dispatch("keydown", { key: "ArrowDown" });
  assert.equal(input.value, "second-cmd");
  input.dispatch("keydown", { key: "ArrowDown" });
  assert.equal(input.value, "draft");

  handle.close();
});

test("falls back to sample fixture and shows Sample data tag when backend fails", async () => {
  const doc = new FakeDocument();
  const slot = doc.createElement("div");
  doc.body.append(slot);

  const { fetch } = makeFakeFetch({});
  const handle = mountTerminal(slot, { doc, fetch, EventSource: null });
  await flush();

  const tag = slot.querySelector(".term-sample-tag");
  assert.equal(tag.hidden, false);
  assert.equal(tag.textContent, "Sample data");
  assert.ok(slot.textContent.includes("node-1.example.test"));

  handle.close();
});
