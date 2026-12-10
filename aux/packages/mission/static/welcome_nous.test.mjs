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

test("minion reads nous from GET /mission/api/welcome, hides sign-in button, and skips /ops/setup/nous/status", async () => {
  const cases = [
    {
      state: "signed_in",
      line: "Signed in through the overlord",
      match: /Signed in through the overlord/,
    },
    {
      state: "signed_out",
      line: "Not signed in; sign in on the overlord",
      match: /not signed in.*overlord/i,
    },
    {
      state: "expired",
      line: "Waiting for the overlord",
      match: /Waiting for the overlord/i,
    },
    {
      state: "waiting_for_overlord",
      line: "Waiting for the overlord",
      match: /Waiting for the overlord/i,
    },
  ];

  for (const c of cases) {
    const { doc, root } = makeWelcomeDom();
    const { fetch, calls } = makeFakeFetch(baseRoutes({
      "GET /mission/api/welcome": () => ({
        status: 200,
        body: {
          name: "Minion",
          provider: "nous",
          model: "deepseek/deepseek-v4-flash-0731",
          done: false,
          role: "minion",
          nous: { state: c.state, line: c.line },
          providers: SAMPLE_PROVIDERS,
        },
      }),
      "GET /mission/api/flow": () => ({ status: 200, body: { step: "welcome", role: "minion" } }),
    }));

    const ctrl = mountWelcome(root, { doc, fetch, nousPollMs: 0 });
    await ctrl.ready;
    await ctrl.nousReady();

    assert.equal(calls.some((call) => call.method === "GET" && call.url === "/ops/setup/nous/status"), false);
    const statusText = doc.getElementById("nous-status").textContent;
    assert.match(statusText, c.match, `state=${c.state} got ${statusText}`);
    const btn = doc.getElementById("nous-signin-btn");
    assert.equal(btn.hidden, true, `state=${c.state} should hide #nous-signin-btn`);
    assert.equal(btn.disabled, true, `state=${c.state} should disable #nous-signin-btn`);
  }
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

// v1.1.0 N1f: plan-limit, "sign in again" and API key fallback lines. They come from the overlord's fleet.status
// (degraded "nous" / "nous_plan", served by GET /mission/api/machines on the overlord row) and never carry a token.

const PLAN_LINE = "Nous plan limit reached; resets at 2026-12-09 15:00 UTC";
const FALLBACK_LINE = "Using your Nous API key (fallback)";
const EXPIRED_LINE = "Nous sign-in expired: sign in again";

function machinesRoute(overlordDegraded, minionDegraded = []) {
  return {
    "GET /mission/api/machines": () => ({
      status: 200,
      body: {
        machines: [
          { node_id: "n-local", role: "overlord", state: "active", online: true, degraded: overlordDegraded },
          { node_id: "n-m1", role: "minion", state: "active", online: true, degraded: minionDegraded },
        ],
      },
    }),
  };
}

function noticeText(doc) {
  const el = doc.getElementById("nous-notice");
  assert.ok(el, "the Nous notice element must exist");
  return el.hidden ? "" : el.textContent;
}

test("nousNoticeLines reads only the overlord's Nous lines", async () => {
  const { nousNoticeLines } = await import("./welcome.mjs");
  const body = machinesRoute(
    [{ what: "heartbeat", detail: "late" }, { what: "nous_plan", detail: PLAN_LINE }, { what: "nous", detail: FALLBACK_LINE }],
    [{ what: "nous", detail: "waiting for the overlord" }],
  )["GET /mission/api/machines"]().body;
  assert.deepEqual(nousNoticeLines(body), [FALLBACK_LINE, PLAN_LINE]);
  assert.deepEqual(nousNoticeLines(null), []);
  assert.deepEqual(nousNoticeLines({ machines: "x" }), []);
});

test("the plan-limit line shows the reset time while signed in", async () => {
  const { doc, root } = makeWelcomeDom();
  const { fetch } = makeFakeFetch(baseRoutes({
    "GET /ops/setup/nous/status": () => ({ status: 200, body: { state: "signed_in" } }),
    ...machinesRoute([{ what: "nous_plan", detail: PLAN_LINE }]),
  }));
  const ctrl = mountWelcome(root, { doc, fetch, nousPollMs: 0 });
  await ctrl.ready;
  await ctrl.nousReady();

  assert.match(noticeText(doc), /Nous plan limit reached; resets at 2026-12-09 15:00 UTC/);
  assert.equal(doc.getElementById("nous-signout-btn").hidden, false);
  assert.match(doc.getElementById("nous-status").textContent, /signed in/i);
});

test("an expired sign-in says 'Nous sign-in expired: sign in again' with the Sign in button", async () => {
  const { doc, root } = makeWelcomeDom();
  const { fetch } = makeFakeFetch(baseRoutes({
    "GET /ops/setup/nous/status": () => ({ status: 200, body: { state: "expired" } }),
  }));
  const ctrl = mountWelcome(root, { doc, fetch, nousPollMs: 0 });
  await ctrl.ready;
  await ctrl.nousReady();

  assert.equal(doc.getElementById("nous-status").textContent, EXPIRED_LINE);
  const btn = doc.getElementById("nous-signin-btn");
  assert.equal(btn.hidden, false);
  assert.equal(btn.disabled, false);
  assert.equal(noticeText(doc), "");
});

test("on the API key fallback the page says so, also in API key mode, and offers Sign in", async () => {
  const { doc, root } = makeWelcomeDom();
  const { fetch } = makeFakeFetch(baseRoutes({
    "GET /ops/setup/nous/status": () => ({
      status: 200,
      body: { state: "expired", message: "The Nous sign-in ended: the Nous portal refused the saved sign-in (invalid_grant); sign in again on the overlord" },
    }),
    ...machinesRoute([{ what: "nous", detail: `${EXPIRED_LINE}. ${FALLBACK_LINE}` }]),
  }));
  const ctrl = mountWelcome(root, { doc, fetch, nousPollMs: 0 });
  await ctrl.ready;
  await ctrl.nousReady();

  assert.match(noticeText(doc), /Nous sign-in expired: sign in again/);
  assert.match(noticeText(doc), /Using your Nous API key \(fallback\)/);
  assert.equal(doc.getElementById("nous-signin-btn").hidden, false);

  doc.getElementById("nous-mode-key").click();
  assert.match(noticeText(doc), /Using your Nous API key \(fallback\)/);
});

test("no key stored: the plain 'agents are stopped' line; nothing from a minion row or another check", async () => {
  const { doc, root } = makeWelcomeDom();
  const stopped = `${EXPIRED_LINE}. No Nous API key is stored, so agents are stopped`;
  const { fetch } = makeFakeFetch(baseRoutes({
    "GET /ops/setup/nous/status": () => ({ status: 200, body: { state: "expired" } }),
    ...machinesRoute([{ what: "policy", detail: "no policy bundle" }, { what: "nous", detail: stopped }],
      [{ what: "nous", detail: "waiting for the overlord" }]),
  }));
  const ctrl = mountWelcome(root, { doc, fetch, nousPollMs: 0 });
  await ctrl.ready;
  await ctrl.nousReady();

  assert.equal(noticeText(doc), stopped);
});

test("a minion never asks for the overlord's Nous lines", async () => {
  const { doc, root } = makeWelcomeDom();
  const { fetch, calls } = makeFakeFetch(baseRoutes({
    "GET /mission/api/flow": () => ({ status: 200, body: { step: "welcome", role: "minion" } }),
    ...machinesRoute([{ what: "nous", detail: FALLBACK_LINE }]),
  }));
  const ctrl = mountWelcome(root, { doc, fetch, nousPollMs: 0 });
  await ctrl.ready;
  await ctrl.nousReady();

  assert.equal(calls.some((c) => c.url === "/mission/api/machines"), false);
  assert.equal(noticeText(doc), "");
});
