// v1.1.0 N1c: Welcome page Nous subscription sign-in tests (DOM-free, run via src/ui/welcome_nous.static.test.ts).
import assert from "node:assert/strict";
import { test } from "node:test";

import { FakeDocument } from "../src/kanban/fakedom.ts";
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
  {
    id: "anthropic",
    label: "Anthropic",
    base_url: "https://api.anthropic.com",
    api: "anthropic-messages",
    key_header: "x-api-key",
    key_scheme: "",
    models: [
      { id: "claude-sonnet-4-5", label: "Claude Sonnet 4.5" },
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

function baseRoutes(overrides = {}) {
  return {
    "GET /mission/api/welcome": () => ({
      status: 200,
      body: { name: "Ada", provider: "nous", model: "deepseek/deepseek-v4-flash-0731", done: false, role: "overlord", providers: SAMPLE_PROVIDERS },
    }),
    "GET /ops/setup/provider": () => ({ status: 200, body: { provider: "nous", key_set: false } }),
    "GET /mission/api/flow": () => ({ status: 200, body: { step: "welcome", role: "overlord" } }),
    "GET /mission/api/welcome/models?provider=nous": () => ({
      status: 200,
      body: { provider: "nous", source: "builtin", models: SAMPLE_PROVIDERS[0].models },
    }),
    ...overrides,
  };
}

test("not_configured disables the Sign in with Nous button with its plain line", async () => {
  const { doc, root } = makeWelcomeDom();
  const { fetch } = makeFakeFetch(baseRoutes({
    "GET /ops/setup/nous/status": () => ({
      status: 200,
      body: { state: "not_configured", message: "Nous sign-in is not set up yet; use an API key" },
    }),
  }));

  const ctrl = mountWelcome(root, { doc, fetch, nousPollMs: 0 });
  await ctrl.ready;

  const btn = doc.getElementById("nous-signin-btn");
  const status = doc.getElementById("nous-status");
  assert.ok(btn, "Sign in with Nous button must exist");
  assert.equal(btn.disabled, true);
  assert.equal(status.textContent, "Nous sign-in is not set up yet; use an API key");
});

test("each status renders its plain line (signed_out, pending with plain RFC3339, signed_in, expired)", async () => {
  const cases = [
    {
      payload: { state: "signed_out" },
      expectText: /not signed in/i,
      expectDisabled: false,
    },
    {
      payload: {
        state: "pending",
        user_code: "ABCD-1234",
        verification_url: "https://portal.nousresearch.com/device",
        expires_at: "2026-12-09T10:05:00Z",
      },
      expectText: /waiting/i,
      expectDisabled: false,
      expectCode: "ABCD-1234",
      expectLink: "https://portal.nousresearch.com/device",
    },
    {
      payload: { state: "signed_in" },
      expectText: /signed in/i,
      expectSignOut: true,
    },
    {
      payload: { state: "expired", message: "The code expired. Start sign-in again." },
      expectText: /expired/i,
      expectDisabled: false,
    },
  ];

  for (const c of cases) {
    const { doc, root } = makeWelcomeDom();
    const { fetch } = makeFakeFetch(baseRoutes({
      "GET /ops/setup/nous/status": () => ({ status: 200, body: c.payload }),
    }));
    const ctrl = mountWelcome(root, { doc, fetch, nousPollMs: 0 });
    await ctrl.ready;

    const status = doc.getElementById("nous-status");
    assert.match(status.textContent, c.expectText, `state=${c.payload.state}`);
    const btn = doc.getElementById("nous-signin-btn");
    if (c.expectSignOut) {
      const signOutBtn = doc.getElementById("nous-signout-btn");
      assert.ok(signOutBtn && !signOutBtn.hidden, "sign out button should be visible when signed in");
    } else {
      assert.equal(btn.disabled, c.expectDisabled, `button disabled mismatch for ${c.payload.state}`);
    }
    if (c.expectCode) {
      assert.equal(doc.getElementById("nous-user-code").textContent, c.expectCode);
      const link = doc.getElementById("nous-verify-link");
      assert.equal(link.href, c.expectLink);
      assert.ok(Date.parse(c.payload.expires_at) > 0);
    }
  }
});

test("start shows user code and link (fractional RFC3339 expires_at) and posts JSON {}", async () => {
  const { doc, root } = makeWelcomeDom();
  const { fetch, calls } = makeFakeFetch(baseRoutes({
    "GET /ops/setup/nous/status": () => ({ status: 200, body: { state: "signed_out" } }),
    "POST /ops/setup/nous/start": () => ({
      status: 200,
      body: {
        user_code: "WXYZ-9876",
        verification_url: "https://portal.nousresearch.com/device?code=WXYZ-9876",
        expires_at: "2026-12-09T10:05:00.123456789Z",
      },
    }),
  }));

  const ctrl = mountWelcome(root, { doc, fetch, nousPollMs: 0 });
  await ctrl.ready;

  const btn = doc.getElementById("nous-signin-btn");
  btn.click();
  await ctrl.nousReady();

  const startCall = calls.find((c) => c.method === "POST" && c.url === "/ops/setup/nous/start");
  assert.ok(startCall, "must POST /ops/setup/nous/start");
  assert.deepEqual(startCall.body, {});
  assert.equal(doc.getElementById("nous-user-code").textContent, "WXYZ-9876");
  assert.equal(doc.getElementById("nous-verify-link").href, "https://portal.nousresearch.com/device?code=WXYZ-9876");
  assert.match(doc.getElementById("nous-status").textContent, /waiting/i);
});

test("API key path still works when 'Nous API key' is chosen", async () => {
  const { doc, root } = makeWelcomeDom();
  const navigated = [];
  const { fetch, calls } = makeFakeFetch(baseRoutes({
    "GET /ops/setup/nous/status": () => ({ status: 200, body: { state: "signed_out" } }),
    "POST /ops/setup/provider": (body) => ({ status: 200, body: { ok: true, provider: body.provider, key_set: true } }),
    "PUT /mission/api/welcome": (body) => ({ status: 200, body: { ...body, done: true, providers: SAMPLE_PROVIDERS } }),
  }));

  const ctrl = mountWelcome(root, { doc, fetch, navigate: (u) => navigated.push(u), nousPollMs: 0 });
  await ctrl.ready;

  const keyModeBtn = doc.getElementById("nous-mode-key");
  assert.ok(keyModeBtn, "Nous API key choice button must exist");
  keyModeBtn.click();

  const keyField = doc.getElementById("key-field");
  assert.equal(keyField.hidden, false);
  doc.getElementById("ai-key").value = "sk-nous-api-key-123";
  const ok = await ctrl.submit();
  assert.equal(ok, true);

  const postCall = calls.find((c) => c.method === "POST" && c.url === "/ops/setup/provider");
  assert.equal(postCall.body.provider, "nous");
  assert.equal(postCall.body.key, "sk-nous-api-key-123");
});

test("minion shows 'Sign in on the overlord' and disables sign-in (even when welcome returns role overlord)", async () => {
  const { doc, root } = makeWelcomeDom();
  const { fetch, calls } = makeFakeFetch(baseRoutes({
    "GET /mission/api/welcome": () => ({
      status: 200,
      body: { name: "Minion", provider: "nous", model: "deepseek/deepseek-v4-flash-0731", done: false, role: "overlord", providers: SAMPLE_PROVIDERS },
    }),
    "GET /mission/api/flow": () => ({ status: 200, body: { step: "welcome", role: "minion" } }),
  }));

  const ctrl = mountWelcome(root, { doc, fetch, nousPollMs: 0 });
  await ctrl.ready;

  assert.equal(doc.getElementById("nous-status").textContent, "Sign in on the overlord");
  const btn = doc.getElementById("nous-signin-btn");
  assert.equal(btn.disabled, true);
  assert.equal(calls.some((c) => c.url.includes("/ops/setup/nous")), false);
});

test("sign out posts JSON {} and returns to signed_out; non-nous provider hides Nous section", async () => {
  const { doc, root } = makeWelcomeDom();
  const { fetch, calls } = makeFakeFetch(baseRoutes({
    "GET /ops/setup/nous/status": () => ({ status: 200, body: { state: "signed_in" } }),
    "POST /ops/setup/nous/signout": () => ({ status: 200, body: { ok: true, state: "signed_out" } }),
    "GET /mission/api/welcome/models?provider=anthropic": () => ({
      status: 200,
      body: { provider: "anthropic", source: "builtin", models: SAMPLE_PROVIDERS[1].models },
    }),
  }));

  const ctrl = mountWelcome(root, { doc, fetch, nousPollMs: 0 });
  await ctrl.ready;

  const signOutBtn = doc.getElementById("nous-signout-btn");
  assert.equal(signOutBtn.hidden, false);
  signOutBtn.click();
  await ctrl.nousReady();

  const outCall = calls.find((c) => c.method === "POST" && c.url === "/ops/setup/nous/signout");
  assert.ok(outCall, "must POST /ops/setup/nous/signout");
  assert.deepEqual(outCall.body, {});
  assert.match(doc.getElementById("nous-status").textContent, /not signed in/i);

  ctrl.onProviderChange("anthropic");
  assert.equal(doc.getElementById("nous-auth-section").hidden, true);
  assert.equal(doc.getElementById("key-field").hidden, false);
});
