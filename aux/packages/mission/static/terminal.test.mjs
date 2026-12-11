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

// R38: the agents' tool calls, live in the Terminal panel.
function callsRig(calls, extra = {}) {
  const doc = new FakeDocument();
  const slot = doc.createElement("div");
  doc.body.append(slot);
  const decisions = [];
  const { fetch, calls: sent } = makeFakeFetch({
    "GET /mission/api/machines": () => ({ status: 200, body: { machines: [{ node_id: "node-1", role: "minion", online: true }] } }),
    "GET /mission/api/terminal": () => ({ status: 200, body: { rows: extra.rows ?? [] } }),
    "GET /ops/stop": () => ({ status: 200, body: { stopped: false } }),
    "GET /mission/api/terminal/calls": () => ({ status: 200, body: { calls } }),
    "GET /mission/api/terminal/calls?lite=1": () => ({ status: 200, body: { calls } }),
    "GET /mission/api/terminal/calls?lite=1&after=c3": () => ({ status: 200, body: { calls: [] } }),
    "GET /mission/api/terminal/calls?mission=m1": () => ({ status: 200, body: { calls } }),
    "GET /mission/api/terminal/calls?mission=m1&lite=1": () => ({ status: 200, body: { calls } }),
    "GET /mission/api/terminal/calls?mission=m1&lite=1&after=c3": () => ({ status: 200, body: { calls: [] } }),
    "POST /mission/api/terminal/calls/c2/decide": (body) => { decisions.push(body); return { status: 200, body: { call_id: "c2", state: body.decision === "approve" ? "running" : "denied" } }; },
  });
  return { doc, slot, fetch, sent, decisions };
}

const CALLS = [
  { call_id: "c1", node: "node-1", agent: "worker", tool: "bash", args_summary: "ls -la", state: "ok", excerpt: "total 0", result: "total 0\nfile-a\nfile-b", at: "2026-11-28T10:00:01.000Z", seq: 1 },
  { call_id: "c2", node: "node-1", agent: "worker", tool: "bash", args_summary: "rm -rf build", state: "waiting", approval_id: "ap-1", excerpt: "", result: "", at: "2026-11-28T10:00:02.000Z", seq: 2 },
  { call_id: "c3", node: "node-1", agent: "scout", tool: "read", args_summary: "/etc/x", state: "failed", excerpt: "ENOENT", result: "ENOENT: no such file", at: "2026-11-28T10:00:03.000Z", seq: 3 },
];

test("R38: every tool call is a line with time, agent, tool, args, status; the result expands", async () => {
  const { slot, doc, fetch } = callsRig(CALLS);
  const h = mountTerminal(slot, { doc, fetch, EventSource: null });
  await flush();
  const lines = slot.querySelectorAll(".term-call");
  assert.equal(lines.length, 3);
  const first = lines[0].textContent;
  for (const part of ["10:00:01", "worker", "bash", "ls -la", "ok", "total 0"]) assert.ok(first.includes(part), `missing ${part}`);
  assert.ok(lines[1].textContent.includes("waits for your OK"));
  assert.ok(lines[2].textContent.includes("failed"));
  assert.ok(!slot.textContent.includes("file-b"), "full result is collapsed");
  lines[0].querySelector(".term-call-excerpt").click();
  assert.ok(slot.textContent.includes("file-b"), "expanded to the full result");
  h.close();
});

test("R38: Approve and Deny on a waiting call post the decision to the call route; others have no buttons", async () => {
  const { slot, doc, fetch, sent, decisions } = callsRig(CALLS);
  const h = mountTerminal(slot, { doc, fetch, EventSource: null });
  await flush();
  const lines = slot.querySelectorAll(".term-call");
  assert.equal(lines[0].querySelectorAll(".term-btn").length, 0);
  assert.equal(lines[1].querySelectorAll(".term-btn").length, 2);
  lines[1].querySelector(".term-btn-run").click();
  await flush();
  assert.deepEqual(decisions, [{ decision: "approve" }]);
  assert.equal(sent.filter((c) => c.url === "/mission/api/terminal/calls/c2/decide").length, 1);
  assert.ok(slot.querySelectorAll(".term-call")[1].textContent.includes("running"));
  assert.equal(slot.querySelectorAll(".term-call")[1].querySelectorAll(".term-btn").length, 0);
  h.close();
});

test("R38: the filter toggles Commands only / All tool calls; the SSE terminal event reloads the calls; mission is sent", async () => {
  const rows = [{ request_id: "t-1", node: "node-1", command: "hostname", state: "done", exit_code: 0, output: "h\n", at: "2026-11-28T10:00:00.000Z" }];
  const { slot, doc, fetch, sent } = callsRig(CALLS, { rows });
  const { FakeEventSource, instances } = makeFakeES();
  const h = mountTerminal(slot, { doc, fetch, EventSource: FakeEventSource, getMission: () => "m1" });
  await flush();
  assert.ok(sent.some((c) => c.url === "/mission/api/terminal/calls?mission=m1&lite=1"));
  assert.equal(slot.querySelectorAll(".term-call").length, 3);
  assert.equal(slot.querySelectorAll(".term-cmd").length, 1);
  const filter = slot.querySelector("#term-filter");
  assert.equal(filter.value, "all");
  filter.value = "commands";
  filter.dispatch("change", {});
  assert.equal(slot.querySelectorAll(".term-call").length, 0);
  assert.equal(slot.querySelectorAll(".term-cmd").length, 1);
  const before = sent.length;
  instances[0].emit("terminal", { request_id: "c9", state: "running" });
  await flush();
  assert.equal(sent.filter((c) => c.url.startsWith("/mission/api/terminal/calls")).length, sent.slice(0, before).filter((c) => c.url.startsWith("/mission/api/terminal/calls")).length, "Commands only does not poll the calls");
  filter.value = "all";
  filter.dispatch("change", {});
  await flush();
  assert.equal(slot.querySelectorAll(".term-call").length, 3);
  h.close();
});

test("R38 rework: the Operation page mounts with missionId only; the calls request is scoped to it", async () => {
  const { slot, doc, fetch, sent } = callsRig(CALLS, { rows: [] });
  const { FakeEventSource } = makeFakeES();
  const h = mountTerminal(slot, { doc, fetch, EventSource: FakeEventSource, missionId: "m1" });
  await flush();
  assert.ok(sent.some((c) => c.url === "/mission/api/terminal/calls?mission=m1&lite=1"));
  h.close?.();
});

test("R38 rework: callsOnly (minion page) shows the machine's tool calls, no command form, no sample data", async () => {
  const { slot, doc, fetch, sent } = callsRig(CALLS);
  const h = mountTerminal(slot, { doc, fetch, EventSource: null, callsOnly: true, stopRoute: null });
  await flush();
  assert.equal(slot.querySelectorAll(".term-call").length, 3);
  assert.equal(slot.querySelector(".term-form").hidden, true);
  assert.equal(slot.querySelector(".term-sample-tag").hidden, true);
  assert.ok(!sent.some((c) => c.url === "/mission/api/machines" || c.url === "/mission/api/terminal"));
  h.close?.();
});

test("R82-C3: poll sends ?after=<newest>&lite=1, appends new row without rebuilding other DOM nodes, caps at 200", async () => {
  const doc = new FakeDocument();
  const slot = doc.createElement("div");
  doc.body.append(slot);
  const timers = [];
  const allCalls = Array.from({ length: 200 }, (_, i) => ({
    call_id: `c${i + 1}`,
    node: "node-1",
    agent: "worker",
    tool: "bash",
    args_summary: `cmd ${i + 1}`,
    state: "ok",
    excerpt: `ok ${i + 1}`,
    at: `2026-11-30T10:00:${String(i % 60).padStart(2, "0")}.000Z`,
    seq: i + 1,
  }));

  const { fetch, calls: sent } = makeFakeFetch({
    "GET /mission/api/terminal/calls?lite=1": () => ({ status: 200, body: { calls: allCalls } }),
    "GET /mission/api/terminal/calls?lite=1&after=c200": () => ({ status: 200, body: { calls: [] } }),
    "GET /mission/api/terminal/calls?after=c200&lite=1": () => ({ status: 200, body: { calls: [] } }),
  });

  const h = mountTerminal(slot, {
    doc,
    fetch,
    EventSource: null,
    callsOnly: true,
    stopRoute: null,
    setInterval: (fn) => { timers.push(fn); return timers.length; },
    clearInterval: () => {},
  });
  await flush();

  const initialNodes = slot.querySelectorAll(".term-call");
  assert.equal(initialNodes.length, 200);
  const node2 = initialNodes[1];
  const node200 = initialNodes[199];

  // Idle poll returns empty and leaves DOM nodes intact
  await timers[0]();
  await flush();
  assert.equal(slot.querySelectorAll(".term-call").length, 200);
  assert.equal(slot.querySelectorAll(".term-call")[1], node2);

  // Now simulate a new call arriving on the next poll
  const { fetch: fetch2, calls: sent2 } = makeFakeFetch({
    "GET /mission/api/terminal/calls?lite=1": () => ({ status: 200, body: { calls: allCalls.slice(0, 2) } }),
    "GET /mission/api/terminal/calls?lite=1&after=c2": () => ({
      status: 200,
      body: { calls: [{ call_id: "c3", node: "node-1", agent: "worker", tool: "read", args_summary: "/x", state: "ok", excerpt: "data", at: "2026-11-30T10:01:00.000Z", seq: 3 }] },
    }),
    "GET /mission/api/terminal/calls?after=c2&lite=1": () => ({
      status: 200,
      body: { calls: [{ call_id: "c3", node: "node-1", agent: "worker", tool: "read", args_summary: "/x", state: "ok", excerpt: "data", at: "2026-11-30T10:01:00.000Z", seq: 3 }] },
    }),
  });
  const slot2 = doc.createElement("div");
  doc.body.append(slot2);
  const timers2 = [];
  const h2 = mountTerminal(slot2, {
    doc,
    fetch: fetch2,
    EventSource: null,
    callsOnly: true,
    stopRoute: null,
    setInterval: (fn) => { timers2.push(fn); return timers2.length; },
    clearInterval: () => {},
  });
  await flush();
  const n1 = slot2.querySelectorAll(".term-call")[0];
  const n2 = slot2.querySelectorAll(".term-call")[1];
  await timers2[0]();
  await flush();
  const afterNodes = slot2.querySelectorAll(".term-call");
  assert.equal(afterNodes.length, 3);
  assert.equal(afterNodes[0], n1, "first DOM node preserved");
  assert.equal(afterNodes[1], n2, "second DOM node preserved");
  assert.ok(sent2.some((c) => c.url.includes("after=c2") && c.url.includes("lite=1")));
  assert.ok(node200);
  h.close?.();
  h2.close?.();
});

test("R82-C3: Show result fetches GET /mission/api/terminal/calls/<id> once and caches full result", async () => {
  const doc = new FakeDocument();
  const slot = doc.createElement("div");
  doc.body.append(slot);
  const liteCalls = [
    { call_id: "c1", node: "node-1", agent: "worker", tool: "bash", args_summary: "ls", state: "ok", excerpt: "total 0", at: "2026-11-30T10:00:01.000Z", seq: 1 },
  ];
  const { fetch, calls: sent } = makeFakeFetch({
    "GET /mission/api/terminal/calls?lite=1": () => ({ status: 200, body: { calls: liteCalls } }),
    "GET /mission/api/terminal/calls/c1": () => ({ status: 200, body: { call: { ...liteCalls[0], result: "total 0\nfull-file-list" } } }),
  });
  const h = mountTerminal(slot, { doc, fetch, EventSource: null, callsOnly: true, stopRoute: null });
  await flush();

  const btn = () => slot.querySelector(".term-call-excerpt");
  assert.ok(!slot.textContent.includes("full-file-list"));
  btn().click();
  await flush();
  assert.ok(slot.textContent.includes("full-file-list"));
  assert.equal(sent.filter((c) => c.url === "/mission/api/terminal/calls/c1").length, 1);

  // Collapse and re-expand: must NOT fetch again
  btn().click();
  assert.ok(!slot.textContent.includes("full-file-list"));
  btn().click();
  await flush();
  assert.ok(slot.textContent.includes("full-file-list"));
  assert.equal(sent.filter((c) => c.url === "/mission/api/terminal/calls/c1").length, 1);
  h.close?.();
});

test("R82-C3: running call is re-fetched by id on poll and updates in place", async () => {
  const doc = new FakeDocument();
  const slot = doc.createElement("div");
  doc.body.append(slot);
  let settled = false;
  const timers = [];
  const { fetch, calls: sent } = makeFakeFetch({
    "GET /mission/api/terminal/calls?lite=1": () => ({
      status: 200,
      body: { calls: [{ call_id: "c1", node: "node-1", agent: "worker", tool: "bash", args_summary: "sleep 1", state: "running", excerpt: "", at: "2026-11-30T10:00:01.000Z", seq: 1 }] },
    }),
    "GET /mission/api/terminal/calls?lite=1&after=c1": () => ({ status: 200, body: { calls: [] } }),
    "GET /mission/api/terminal/calls?after=c1&lite=1": () => ({ status: 200, body: { calls: [] } }),
    "GET /mission/api/terminal/calls/c1?lite=1": () => ({
      status: 200,
      body: { call: { call_id: "c1", node: "node-1", agent: "worker", tool: "bash", args_summary: "sleep 1", state: settled ? "ok" : "running", excerpt: settled ? "done!" : "", at: "2026-11-30T10:00:01.000Z", seq: 1 } },
    }),
  });
  const h = mountTerminal(slot, {
    doc,
    fetch,
    EventSource: null,
    callsOnly: true,
    stopRoute: null,
    setInterval: (fn) => { timers.push(fn); return timers.length; },
    clearInterval: () => {},
  });
  await flush();
  const rowNode = slot.querySelector(".term-call");
  assert.equal(rowNode.dataset.state, "running");

  settled = true;
  await timers[0]();
  await flush();
  assert.equal(slot.querySelector(".term-call"), rowNode, "row DOM node updated in place");
  assert.equal(rowNode.dataset.state, "ok");
  assert.ok(rowNode.textContent.includes("done!"));
  assert.ok(sent.some((c) => c.url === "/mission/api/terminal/calls/c1?lite=1"));
  h.close?.();
});

// R83 (v0.11.2): Clear in the Terminal header, the clear point that survives a reload, and the "<N> older calls hidden" line.
function memStore() {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => void m.set(k, String(v)), removeItem: (k) => void m.delete(k), map: m };
}

test("R83: Clear empties the list on screen, remembers the newest call id, and a reload asks with ?after=<clear point>", async () => {
  const store = memStore();
  const { slot, doc, fetch, sent } = callsRig(CALLS);
  const h = mountTerminal(slot, { doc, fetch, EventSource: null, callsOnly: true, stopRoute: null, storage: store, clearKey: "page-a" });
  await flush();
  assert.equal(slot.querySelectorAll(".term-call").length, 3);
  const btn = slot.querySelector(".term-clear");
  assert.ok(btn, "Clear button in the header");
  assert.equal(btn.textContent, "Clear");
  btn.click();
  await flush();
  assert.equal(slot.querySelectorAll(".term-call").length, 0, "0 rows after Clear");
  assert.ok([...store.map.values()].some((v) => v.includes("c3")), "the newest call id is the clear point");
  h.close();

  // reload: a new mount over the same storage only asks for what came after c3
  const rig2 = callsRig(CALLS);
  const h2 = mountTerminal(rig2.slot, { doc: rig2.doc, fetch: rig2.fetch, EventSource: null, callsOnly: true, stopRoute: null, storage: store, clearKey: "page-a" });
  await flush();
  assert.ok(rig2.sent.some((c) => c.url === "/mission/api/terminal/calls?lite=1&after=c3"), "reload asks ?after=<clear point>");
  assert.equal(rig2.slot.querySelectorAll(".term-call").length, 0);
  h2.close();

  // another page (another key) is not cleared
  const rig3 = callsRig(CALLS);
  const h3 = mountTerminal(rig3.slot, { doc: rig3.doc, fetch: rig3.fetch, EventSource: null, callsOnly: true, stopRoute: null, storage: store, clearKey: "page-b" });
  await flush();
  assert.equal(rig3.slot.querySelectorAll(".term-call").length, 3);
  h3.close();
});

test("R83: more than 200 calls: the newest 200 show and the top says how many older calls are hidden; none while under the cap", async () => {
  const many = Array.from({ length: 230 }, (_, i) => ({ call_id: `m${i + 1}`, node: "node-1", agent: "worker", tool: "bash", args_summary: `cmd ${i + 1}`, state: "ok", excerpt: "", at: "2026-12-01T10:00:00.000Z", seq: i + 1 }));
  const { slot, doc, fetch } = callsRig(many);
  const h = mountTerminal(slot, { doc, fetch, EventSource: null, callsOnly: true, stopRoute: null, storage: memStore() });
  await flush();
  assert.equal(slot.querySelectorAll(".term-call").length, 200);
  const note = slot.querySelector(".term-hidden-note");
  assert.ok(note);
  assert.equal(note.textContent, "30 older calls hidden");
  h.close();
  const small = callsRig(CALLS);
  const h2 = mountTerminal(small.slot, { doc: small.doc, fetch: small.fetch, EventSource: null, callsOnly: true, stopRoute: null, storage: memStore() });
  await flush();
  assert.equal(small.slot.querySelector(".term-hidden-note"), null);
  h2.close();
});

test("expiryTimer skips GET /terminal/calls when container or ancestor is hidden and resumes when unhidden", async () => {
  const doc = new FakeDocument();
  const panel = doc.createElement("section");
  panel.id = "terminal-panel";
  const slot = doc.createElement("div");
  panel.append(slot);
  doc.body.append(panel);

  const timers = [];
  const cleared = [];
  const { fetch, calls: sent } = makeFakeFetch({
    "GET /mission/api/terminal/calls?lite=1": () => ({ status: 200, body: { calls: CALLS } }),
    "GET /mission/api/terminal/calls?lite=1&after=c3": () => ({ status: 200, body: { calls: [] } }),
    "GET /mission/api/terminal/calls?after=c3&lite=1": () => ({ status: 200, body: { calls: [] } }),
  });

  const h = mountTerminal(slot, {
    doc,
    fetch,
    EventSource: null,
    callsOnly: true,
    stopRoute: null,
    setInterval: (fn) => {
      timers.push(fn);
      return timers.length;
    },
    clearInterval: (id) => {
      cleared.push(id);
    },
  });
  await flush();
  assert.equal(timers.length, 2, "the 30 s calls tick and the 1 s restore check (D106 review)");

  const callGets = () => sent.filter((c) => c.method === "GET" && (c.url === "/mission/api/terminal/calls" || c.url.startsWith("/mission/api/terminal/calls?")));
  const baseline = callGets().length;
  assert.ok(baseline >= 1);

  // Ancestor hidden -> expiryTimer skips polling
  panel.hidden = true;
  await timers[0]();
  await flush();
  assert.equal(callGets().length, baseline, "ancestor hidden skips GET /terminal/calls");

  // Container itself hidden -> expiryTimer skips polling
  panel.hidden = false;
  slot.hidden = true;
  await timers[0]();
  await flush();
  assert.equal(callGets().length, baseline, "container hidden skips GET /terminal/calls");

  // Unhidden -> expiryTimer resumes polling
  slot.hidden = false;
  await timers[0]();
  await flush();
  assert.equal(callGets().length, baseline + 1, "unhidden resumes GET /terminal/calls");

  h.close();
  assert.deepEqual(cleared, [1, 2]);
});

test("R198-D: mountTerminal handle exposes setNode(nodeId) which switches #term-machine and posts commands to that node", async () => {
  const doc = new FakeDocument();
  const slot = doc.createElement("div");
  doc.body.append(slot);

  const { fetch, calls } = makeFakeFetch({
    "GET /mission/api/machines": () => ({
      status: 200,
      body: {
        machines: [
          { node_id: "overlord", host: "ryzen", role: "overlord", online: true },
          { node_id: "node-1", host: "effibit01", role: "minion", online: true },
        ],
      },
    }),
    "GET /mission/api/terminal": () => ({ status: 200, body: { rows: [] } }),
    "GET /ops/stop": () => ({ status: 200, body: { stopped: false } }),
    "POST /mission/api/terminal": (body) => ({
      status: 200,
      body: {
        request_id: "t-setnode",
        node: body.node,
        command: body.command,
        state: "awaiting_approval",
        expires_at: new Date(Date.now() + 120000).toISOString(),
        at: new Date().toISOString(),
      },
    }),
  });

  const handle = mountTerminal(slot, { doc, fetch, EventSource: null });
  await flush();

  const select = slot.querySelector("#term-machine");
  const input = slot.querySelector(".term-input");
  assert.equal(select.value, "node-1");

  assert.equal(typeof handle.setNode, "function", "handle exposes setNode");
  handle.setNode("overlord");
  assert.equal(select.value, "overlord");

  input.value = "uname -a";
  input.dispatch("keydown", { key: "Enter" });
  await flush();

  const posts = calls.filter((c) => c.method === "POST" && c.url === "/mission/api/terminal");
  assert.equal(posts.length, 1);
  assert.deepEqual(posts[0].body, { node: "overlord", command: "uname -a" });

  handle.setNode("node-1");
  assert.equal(select.value, "node-1");
  input.value = "pwd";
  input.dispatch("keydown", { key: "Enter" });
  await flush();
  const posts2 = calls.filter((c) => c.method === "POST" && c.url === "/mission/api/terminal");
  assert.equal(posts2.length, 2);
  assert.deepEqual(posts2[1].body, { node: "node-1", command: "pwd" });

  handle.close();
});
