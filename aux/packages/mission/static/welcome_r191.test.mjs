// v1.1.0 R191: Welcome page minion Nous status tests (DOM-free, run via src/ui/welcome_r191.static.test.ts).
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { FakeDocument } from "../src/kanban/fakedom.ts";
import { createMinionUi } from "../src/minionui/ui.ts";
import { mountWelcome } from "./welcome.mjs";

const SAMPLE_PROVIDERS = [
  {
    id: "nous",
    label: "Nous Research",
    base_url: "https://inference-api.nousresearch.com/v1",
    api: "openai-completions",
    key_header: "Authorization",
    key_scheme: "Bearer",
    default: true,
    models: [
      { id: "deepseek/deepseek-v4-flash-0731", label: "DeepSeek V4 Flash" },
    ],
  },
];

function makeWelcomeDom() {
  const doc = new FakeDocument();
  const root = doc.createElement("main");
  root.id = "welcome-root";

  const make = (tag, id, cls = "") => {
    const el = doc.createElement(tag);
    if (id) el.id = id;
    if (cls) el.className = cls;
    el.value = "";
    return el;
  };

  const form = make("form", "welcome-form");
  const sampleTag = make("span", "sample-tag", "sample-tag");
  sampleTag.hidden = true;
  const nameInput = make("input", "name");
  const providerSelect = make("select", "provider");
  const baseUrlLine = make("p", "provider-base-url", "field-hint mono-text");
  const modelSelect = make("select", "model");
  const modelOther = make("input", "model-other");
  modelOther.hidden = true;
  const modelRefresh = make("button", "model-refresh", "btn");
  const modelNote = make("p", "model-note", "field-hint");
  const keyField = make("div", "key-field", "field");
  const keyInput = make("input", "ai-key");
  keyInput.type = "password";
  const keyHint = make("p", "key-hint", "field-hint");
  keyHint.hidden = true;
  keyField.append(keyInput, keyHint);
  const continueBtn = make("button", "continue-btn", "btn pri");
  const errorLine = make("p", "welcome-error", "feedback-line");

  form.append(nameInput, providerSelect, baseUrlLine, modelSelect, modelOther, modelRefresh, modelNote, keyField, continueBtn, errorLine);
  root.append(sampleTag, form);
  doc.body.append(root);
  return { doc, root };
}

function makeFakeFetch(routes) {
  const calls = [];
  const fetch = async (url, init = {}) => {
    const method = (init.method || "GET").toUpperCase();
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ method, url, headers: init.headers || {}, body });
    const handler = routes[`${method} ${url}`];
    if (!handler) {
      return { ok: false, status: 404, async json() { return { error: { code: "E_NOT_FOUND", message: "no route" } }; } };
    }
    const res = await handler(body, init);
    return {
      ok: res.status >= 200 && res.status < 300,
      status: res.status,
      async json() { return res.body; },
    };
  };
  return { fetch, calls };
}

function baseRoutes(role, statusBody) {
  return {
    "GET /mission/api/welcome": () => ({
      status: 200,
      body: {
        name: "Node",
        provider: "nous",
        model: "deepseek/deepseek-v4-flash-0731",
        done: false,
        role,
        ...(role === "minion" && statusBody ? { nous: statusBody } : {}),
        providers: SAMPLE_PROVIDERS,
      },
    }),
    "GET /ops/setup/provider": () => ({ status: 200, body: { provider: "nous", key_set: false } }),
    "GET /mission/api/flow": () => ({ status: 200, body: { step: "welcome", role } }),
    "GET /mission/api/welcome/models?provider=nous": () => ({
      status: 200,
      body: { provider: "nous", source: "builtin", models: SAMPLE_PROVIDERS[0].models },
    }),
    ...(role === "overlord" ? { "GET /ops/setup/nous/status": () => ({ status: 200, body: statusBody }) } : {}),
  };
}

test("minion renders all four Nous states through real ui.ts GET /mission/api/welcome and hides Sign in button", async (t) => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "r191-ui-"));
  t.after(() => fs.rmSync(stateDir, { recursive: true, force: true }));

  let currentNous = { state: "signed_out", line: "Not signed in; sign in on the overlord" };
  const ui = createMinionUi({
    stateDir,
    join: async () => ({ state: "joined", overlord: "ov-1" }),
    nous: async () => currentNous,
    providerSetup: {
      get: async () => ({ provider: "nous", key_set: false }),
      post: async () => ({ ok: true, key_set: false }),
    },
    models: {
      list: async () => ({ provider: "nous", source: "builtin", models: SAMPLE_PROVIDERS[0].models }),
    },
  });

  const server = http.createServer(async (req, res) => {
    if (await ui.handle(req, res)) return;
    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: { code: "E_NOT_FOUND", message: "not found" } }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const port = server.address().port;
  const baseUrl = `http://127.0.0.1:${port}`;

  const cases = [
    { state: "signed_in", line: "Signed in through the overlord", expectText: /Signed in through the overlord/ },
    { state: "waiting_for_overlord", line: "Waiting for the overlord", expectText: /Waiting for the overlord/ },
    { state: "api_key_fallback", line: "Using the API key", expectText: /Using the API key/ },
    { state: "signed_out", line: "Not signed in; sign in on the overlord", expectText: /Not signed in; sign in on the overlord/ },
  ];

  for (const c of cases) {
    currentNous = { state: c.state, line: c.line };
    const calls = [];
    const realFetch = async (url, init = {}) => {
      calls.push({ method: (init.method || "GET").toUpperCase(), url });
      return globalThis.fetch(`${baseUrl}${url}`, init);
    };
    const { doc, root } = makeWelcomeDom();
    const ctrl = mountWelcome(root, { doc, fetch: realFetch, nousPollMs: 0 });
    await ctrl.ready;
    await ctrl.nousReady();

    assert.equal(calls.some((call) => call.url === "/ops/setup/nous/status"), false, `state=${c.state} must not fetch /ops/setup/nous/status`);
    const status = doc.getElementById("nous-status");
    const btn = doc.getElementById("nous-signin-btn");
    assert.match(status.textContent, c.expectText, `state=${c.state} got ${status.textContent}`);
    assert.equal(btn.hidden, true, `state=${c.state} must hide Sign in button`);
    assert.equal(btn.disabled, true, `state=${c.state} must disable Sign in button`);
  }
});

test("overlord still shows Sign in with Nous button when signed_out", async () => {
  const { doc, root } = makeWelcomeDom();
  const { fetch } = makeFakeFetch(baseRoutes("overlord", { state: "signed_out" }));
  const ctrl = mountWelcome(root, { doc, fetch, nousPollMs: 0 });
  await ctrl.ready;
  await ctrl.nousReady();

  const btn = doc.getElementById("nous-signin-btn");
  assert.equal(btn.hidden, false);
  assert.equal(btn.disabled, false);
});
