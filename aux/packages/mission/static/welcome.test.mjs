// T202 welcome page tests (DOM-free, run through src/ui/welcome.static.test.ts).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { FakeDocument } from "../src/kanban/fakedom.ts";
import { ISOLATION_COPY, ISOLATION_LOSS_LIST, OTHER_MODEL_VALUE, STORED_KEY_HINT, mountWelcome } from "./welcome.mjs";

const SAMPLE_PROVIDERS = [
  {
    id: "anthropic",
    label: "Anthropic",
    base_url: "https://api.anthropic.com",
    api: "anthropic-messages",
    key_header: "x-api-key",
    key_scheme: "",
    models: [
      { id: "claude-sonnet-4-5", label: "Claude Sonnet 4.5" },
      { id: "claude-opus-4-5", label: "Claude Opus 4.5" },
    ],
  },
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
      { id: "hermes-4-70b", label: "Hermes 4 70B" },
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
  const modelNote = make("p", "model-note", "field-hint");
  const keyInput = make("input", "ai-key");
  keyInput.type = "password";
  const keyHint = make("p", "key-hint", "field-hint");
  keyHint.hidden = true;
  const continueBtn = make("button", "continue-btn", "btn pri");
  const errorLine = make("p", "welcome-error", "feedback-line");

  const isolationSection = make("div", "isolation-section", "field isolation-box");
  const isolationStatus = make("p", "isolation-status", "field-hint");
  const isolationOn = make("button", "isolation-on", "btn");
  const isolationOff = make("button", "isolation-off", "btn");
  const isolationConfirm = make("div", "isolation-confirm", "isolation-confirm");
  isolationConfirm.hidden = true;
  const isolationConfirmTitle = make("p", "isolation-confirm-title", "isolation-confirm-title");
  const isolationLossList = make("ul", "isolation-loss-list", "isolation-loss-list");
  const isolationPlatformNote = make("p", "isolation-platform-note", "field-hint");
  const isolationConfirmOff = make("button", "isolation-confirm-off", "btn");
  const isolationCancelOff = make("button", "isolation-cancel-off", "btn");
  const isolationRestart = make("div", "isolation-restart", "isolation-restart");
  isolationRestart.hidden = true;
  const isolationRestartNote = make("p", "isolation-restart-note", "field-hint");
  const isolationRestartBtn = make("button", "isolation-restart-btn", "btn");
  isolationConfirm.append(isolationConfirmTitle, isolationLossList, isolationPlatformNote, isolationConfirmOff, isolationCancelOff);
  isolationRestart.append(isolationRestartNote, isolationRestartBtn);
  isolationSection.append(isolationStatus, isolationOn, isolationOff, isolationConfirm, isolationRestart);

  form.append(nameInput, providerSelect, baseUrlLine, modelSelect, modelOther, modelNote, keyInput, keyHint, isolationSection, continueBtn, errorLine);
  root.append(sampleTag, form);
  const flowSlot = make("div", "flow-slot");
  doc.body.append(flowSlot, root);
  return { doc, root };
}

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
    const res = await handler(body, calls);
    return {
      ok: res.status >= 200 && res.status < 300,
      status: res.status,
      json: async () => res.body,
    };
  };
  return { fetch, calls };
}

test("welcome.mjs and welcome.html use textContent only, link ember.css first, and include #flow-slot", () => {
  const js = readFileSync(new URL("./welcome.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(js, /innerHTML|outerHTML|insertAdjacentHTML|localStorage/);
  const html = readFileSync(new URL("./welcome.html", import.meta.url), "utf8");
  assert.doesNotMatch(html, /ryzen/i);
  assert.doesNotMatch(js, /ryzen/i);

  const emberIdx = html.indexOf("./theme/ember.css");
  const welcomeCssIdx = html.indexOf("./welcome.css");
  assert.notEqual(emberIdx, -1, "must link ./theme/ember.css");
  assert.notEqual(welcomeCssIdx, -1, "must link ./welcome.css");
  assert.ok(emberIdx < welcomeCssIdx, "theme/ember.css must come before welcome.css");
  assert.match(html, /<div\s+id="flow-slot"\s*><\/div>/);
  assert.match(html, /<label\s+for="name">Name your assistant<\/label>/);
  assert.match(html, /id="name"[\s\S]*?placeholder="e\.g\. Overlord"/);
  assert.match(html, /class="field-hint">Every reply starts with this name\.</);
  assert.match(html, /id="ai-key"[^>]*type="password"[^>]*autocomplete="off"/);
});

test("model list follows provider, Nous is first and selected, and base URL updates", async () => {
  const { doc, root } = makeWelcomeDom();
  const { fetch } = makeFakeFetch({
    "GET /mission/api/welcome": () => ({
      status: 200,
      body: { name: "", provider: "", model: "", base_url: "", api: "", done: false, providers: SAMPLE_PROVIDERS },
    }),
    "GET /ops/setup/provider": () => ({
      status: 200,
      body: { provider: "", base_url: "", key_set: false },
    }),
    "GET /mission/api/flow": () => ({
      status: 200,
      body: { login: "alice@example.test", step: "welcome", welcome_done: false, mission_id: null, team: { size: 0, joined: 0 }, machines_online: 1 },
    }),
  });

  const ctrl = mountWelcome(root, { doc, fetch, navigate: () => {} });
  await ctrl.ready;

  const providerSelect = doc.getElementById("provider");
  const providerValues = providerSelect.children.map((o) => o.value);
  assert.deepEqual(providerValues, ["nous", "anthropic"]);
  assert.equal(providerSelect.value, "nous");
  assert.equal(doc.getElementById("provider-base-url").textContent, "https://inference-api.nousresearch.com/v1");

  const modelSelect = doc.getElementById("model");
  assert.deepEqual(
    modelSelect.children.map((o) => o.value),
    ["deepseek/deepseek-v4-flash-0731", "hermes-4-70b", OTHER_MODEL_VALUE],
  );
  assert.equal(modelSelect.value, "deepseek/deepseek-v4-flash-0731");

  providerSelect.value = "anthropic";
  providerSelect.dispatch("change");
  assert.equal(doc.getElementById("provider-base-url").textContent, "https://api.anthropic.com");
  assert.deepEqual(
    modelSelect.children.map((o) => o.value),
    ["claude-sonnet-4-5", "claude-opus-4-5", OTHER_MODEL_VALUE],
  );
  assert.equal(modelSelect.value, "claude-sonnet-4-5");

  modelSelect.value = OTHER_MODEL_VALUE;
  modelSelect.dispatch("change");
  assert.equal(doc.getElementById("model-other").hidden, false);
});

test("empty name is blocked without network calls", async () => {
  const { doc, root } = makeWelcomeDom();
  const { fetch, calls } = makeFakeFetch({
    "GET /mission/api/welcome": () => ({
      status: 200,
      body: { name: "", provider: "", model: "", base_url: "", api: "", done: false, providers: SAMPLE_PROVIDERS },
    }),
    "GET /ops/setup/provider": () => ({ status: 200, body: { key_set: false } }),
    "GET /mission/api/flow": () => ({ status: 200, body: { step: "welcome" } }),
  });

  const ctrl = mountWelcome(root, { doc, fetch, navigate: () => {} });
  await ctrl.ready;
  const countBefore = calls.length;

  doc.getElementById("name").value = "   ";
  const ok = await ctrl.submit();
  assert.equal(ok, false);
  assert.equal(calls.length, countBefore);
  assert.match(doc.getElementById("welcome-error").textContent, /name your assistant/i);
});

test("Continue posts provider first (with key), clears key input, then puts welcome, then navigates", async () => {
  const { doc, root } = makeWelcomeDom();
  const navigated = [];
  const secretKey = "sk-test-secret-value-123";
  const { fetch, calls } = makeFakeFetch({
    "GET /mission/api/welcome": () => ({
      status: 200,
      body: { name: "", provider: "", model: "", base_url: "", api: "", done: false, providers: SAMPLE_PROVIDERS },
    }),
    "GET /ops/setup/provider": () => ({ status: 200, body: { key_set: false } }),
    "POST /ops/setup/provider": (body) => {
      assert.equal(body.key, secretKey);
      return { status: 200, body: { ok: true, key_set: true } };
    },
    "PUT /mission/api/welcome": (body) => {
      assert.equal("key" in body, false);
      return {
        status: 200,
        body: { name: body.name, provider: body.provider, model: body.model, done: true, providers: SAMPLE_PROVIDERS },
      };
    },
    "GET /mission/api/flow": () => ({
      status: 200,
      body: { step: "mission", welcome_done: true },
    }),
  });

  const ctrl = mountWelcome(root, { doc, fetch, navigate: (url) => navigated.push(url) });
  await ctrl.ready;

  doc.getElementById("name").value = "Alice";
  doc.getElementById("ai-key").value = secretKey;
  const ok = await ctrl.submit();
  assert.equal(ok, true);

  // Key cleared from input and never written anywhere in the DOM
  assert.equal(doc.getElementById("ai-key").value, "");
  assert.equal(root.textContent.includes(secretKey), false);
  assert.equal(root.all().reduce((n, e) => n + e.innerHTMLWrites, 0), 0);

  // Order: POST /ops/setup/provider before PUT /mission/api/welcome
  const mutating = calls.filter((c) => c.method === "POST" || c.method === "PUT");
  assert.equal(mutating.length, 2);
  assert.equal(mutating[0].method, "POST");
  assert.equal(mutating[0].url, "/ops/setup/provider");
  assert.deepEqual(mutating[0].body, {
    provider: "nous",
    base_url: "https://inference-api.nousresearch.com/v1",
    api: "openai-completions",
    model: "deepseek/deepseek-v4-flash-0731",
    key_header: "Authorization",
    key_scheme: "Bearer",
    key: secretKey,
  });
  assert.equal(mutating[1].method, "PUT");
  assert.equal(mutating[1].url, "/mission/api/welcome");
  assert.deepEqual(mutating[1].body, {
    name: "Alice",
    provider: "nous",
    model: "deepseek/deepseek-v4-flash-0731",
  });

  assert.deepEqual(navigated, ["/mission/static/mission-setup.html"]);
});

test("stored key shows keep-it line, omits key on empty submit, and clears key even on provider error", async () => {
  const { doc, root } = makeWelcomeDom();
  let failProvider = false;
  const { fetch, calls } = makeFakeFetch({
    "GET /mission/api/welcome": () => ({
      status: 200,
      body: {
        name: "Alice",
        provider: "anthropic",
        model: "custom/my-model",
        base_url: "https://api.anthropic.com",
        api: "anthropic-messages",
        done: true,
        providers: SAMPLE_PROVIDERS,
      },
    }),
    "GET /ops/setup/provider": () => ({
      status: 200,
      body: { provider: "anthropic", base_url: "https://api.anthropic.com", key_set: true },
    }),
    "GET /mission/api/flow": () => ({
      status: 200,
      body: { step: "team", welcome_done: true },
    }),
    "POST /ops/setup/provider": () => {
      if (failProvider) {
        return { status: 400, body: { error: { code: "E_BAD_REQUEST", message: "bad key" } } };
      }
      return { status: 200, body: { ok: true, key_set: true } };
    },
    "PUT /mission/api/welcome": (body) => ({
      status: 200,
      body: { name: body.name, provider: body.provider, model: body.model, done: true, providers: SAMPLE_PROVIDERS },
    }),
  });

  const navigated = [];
  const ctrl = mountWelcome(root, { doc, fetch, navigate: (u) => navigated.push(u) });
  await ctrl.ready;

  assert.equal(doc.getElementById("name").value, "Alice");
  assert.equal(doc.getElementById("provider").value, "anthropic");
  assert.equal(doc.getElementById("model").value, OTHER_MODEL_VALUE);
  assert.equal(doc.getElementById("model-other").hidden, false);
  assert.equal(doc.getElementById("model-other").value, "custom/my-model");
  assert.equal(doc.getElementById("ai-key").value, "");
  assert.equal(doc.getElementById("key-hint").hidden, false);
  assert.equal(doc.getElementById("key-hint").textContent, STORED_KEY_HINT);

  // Submit with empty key -> key omitted from POST /ops/setup/provider
  assert.equal(await ctrl.submit(), true);
  const postCall = calls.find((c) => c.method === "POST" && c.url === "/ops/setup/provider");
  assert.equal("key" in postCall.body, false);
  assert.deepEqual(navigated, ["/mission/static/team.html"]);

  // On provider error, key input is still cleared and PUT is not called
  failProvider = true;
  doc.getElementById("ai-key").value = "sk-should-clear";
  const putCountBefore = calls.filter((c) => c.method === "PUT").length;
  assert.equal(await ctrl.submit(), false);
  assert.equal(doc.getElementById("ai-key").value, "");
  assert.equal(calls.filter((c) => c.method === "PUT").length, putCountBefore);
  assert.equal(doc.getElementById("welcome-error").textContent, "bad key");
});

test("falls back to built-in sample fixture and shows Sample data tag when backend is unavailable", async () => {
  const { doc, root } = makeWelcomeDom();
  const { fetch } = makeFakeFetch({});

  const ctrl = mountWelcome(root, { doc, fetch, navigate: () => {} });
  await ctrl.ready;

  assert.equal(doc.getElementById("sample-tag").hidden, false);
  assert.equal(doc.getElementById("sample-tag").textContent, "Sample data");
  assert.equal(doc.getElementById("provider").value, "nous");
  assert.equal(doc.getElementById("provider-base-url").textContent, "https://inference-api.nousresearch.com/v1");
  assert.equal(doc.getElementById("model").value, "deepseek/deepseek-v4-flash-0731");
  assert.equal(doc.getElementById("welcome-error").textContent, "");
});

test("when setup_complete is true, welcome acts as settings: prefilled, Save button, Done link, no step nav, never navigates into flow", async () => {
  const { doc, root } = makeWelcomeDom();
  const navigated = [];
  const { fetch, calls } = makeFakeFetch({
    "GET /mission/api/welcome": () => ({
      status: 200,
      body: {
        name: "Alice",
        provider: "nous",
        model: "hermes-4-70b",
        done: true,
        providers: SAMPLE_PROVIDERS,
      },
    }),
    "GET /ops/setup/provider": () => ({
      status: 200,
      body: { provider: "nous", key_set: true },
    }),
    "GET /mission/api/flow": () => ({
      status: 200,
      body: { step: "operate", setup_complete: true, welcome_done: true },
    }),
    "POST /ops/setup/provider": () => ({
      status: 200,
      body: { ok: true, key_set: true },
    }),
    "PUT /mission/api/welcome": (body) => ({
      status: 200,
      body: { name: body.name, provider: body.provider, model: body.model, done: true, providers: SAMPLE_PROVIDERS },
    }),
  });

  const ctrl = mountWelcome(root, { doc, fetch, navigate: (u) => navigated.push(u) });
  await ctrl.ready;

  assert.equal(doc.getElementById("name").value, "Alice");
  assert.equal(doc.getElementById("continue-btn").textContent, "Save");
  const backLink = doc.getElementById("back-to-operate-btn");
  assert.ok(backLink, "Done link must exist");
  assert.equal(backLink.hidden, false);
  assert.equal(backLink.textContent, "Done", "R198-F: a plain Done back to Operation");
  assert.equal(backLink.href, "/mission/static/operate.html");
  assert.equal(doc.getElementById("flow-slot").hidden, true, "R198-F: no wizard step nav once setup is complete");

  doc.getElementById("name").value = "Alice Updated";
  const ok = await ctrl.submit();
  assert.equal(ok, true);
  assert.deepEqual(navigated, [], "must not navigate into setup flow when setup_complete is true");
  assert.equal(doc.getElementById("welcome-error").textContent, "Saved.");
  assert.equal(calls.some((c) => c.method === "PUT" && c.url === "/mission/api/welcome"), true);
});

const BASE_ROUTES = () => ({
  "GET /mission/api/welcome": () => ({ status: 200, body: { name: "", provider: "nous", model: "hermes-4-70b", base_url: "", api: "", done: false, providers: SAMPLE_PROVIDERS } }),
  "GET /ops/setup/provider": () => ({ status: 200, body: { provider: "", key_set: true } }),
  "GET /mission/api/flow": () => ({ status: 200, body: { step: "welcome", setup_complete: false } }),
});

test("R27 + R198-F: the Nous picker lists the full live list with limits, keeps the saved model; no Refresh list, the list loads on open and on provider change", async () => {
  const { doc, root } = makeWelcomeDom();
  const live = ["x/one", "x/two", "hermes-4-70b", "x/four"];
  const { fetch, calls } = makeFakeFetch({
    ...BASE_ROUTES(),
    "GET /mission/api/welcome/models?provider=nous": () => ({ status: 200, body: { provider: "nous", source: "cache", fetched_at: "2026-11-27T10:00:00Z", message: "", models: live.map((id, i) => ({ id, label: id, ...(i === 0 ? { context_window: 200000 } : {}) })) } }),
    "GET /mission/api/welcome/models?provider=anthropic": () => ({ status: 200, body: { provider: "anthropic", source: "live", message: "", models: [{ id: "claude-x", label: "Claude X" }] } }),
  });
  const ctrl = mountWelcome(root, { doc, fetch, navigate: () => {} });
  await ctrl.ready;
  await ctrl.modelsReady();
  const sel = doc.getElementById("model");
  assert.deepEqual(sel.children.map((o) => o.value), ["x/one", "x/two", "hermes-4-70b", "x/four", OTHER_MODEL_VALUE]);
  assert.equal(sel.value, "hermes-4-70b", "the saved model stays selected");
  assert.match(sel.children[0].textContent, /x\/one/);
  assert.match(sel.children[0].textContent, /200k/, "a reported context window is shown, an unreported one is not guessed");
  assert.doesNotMatch(sel.children[1].textContent, /\dk/);
  assert.equal(doc.getElementById("model-refresh"), null);

  const modelGets = () => calls.filter((c) => c.method === "GET" && c.url.startsWith("/mission/api/welcome/models")).map((c) => c.url);
  assert.deepEqual(modelGets(), ["/mission/api/welcome/models?provider=nous"], "loaded once on open");
  const provider = doc.getElementById("provider");
  provider.value = "anthropic";
  provider.dispatch("change");
  await ctrl.modelsReady();
  assert.deepEqual(sel.children.map((o) => o.value), ["claude-x", OTHER_MODEL_VALUE]);
  assert.deepEqual(modelGets(), ["/mission/api/welcome/models?provider=nous", "/mission/api/welcome/models?provider=anthropic"]);
  assert.ok(!modelGets().some((u) => u.includes("refresh=1")), "the page never asks for a forced refresh");
});

test("R198-F: welcome.html has no Refresh list button and says when the list loads", () => {
  const html = readFileSync(new URL("./welcome.html", import.meta.url), "utf8");
  assert.doesNotMatch(html, /model-refresh/);
  assert.doesNotMatch(html, /Refresh list/);
  assert.match(html, /Model list loads on open and when you change provider\./);
  const js = readFileSync(new URL("./welcome.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(js, /model-refresh|modelRefresh/);
});

test("R198-F: the wizard step nav shows while setup is not complete", async () => {
  const { doc, root } = makeWelcomeDom();
  const { fetch } = makeFakeFetch(BASE_ROUTES());
  const ctrl = mountWelcome(root, { doc, fetch, navigate: () => {} });
  await ctrl.ready;
  assert.equal(doc.getElementById("flow-slot").hidden, false);
  assert.equal(doc.getElementById("back-to-operate-btn")?.hidden ?? true, true);
});

test("R198-F: the AI key is sent only by Save: provider, model and isolation changes never carry it", async () => {
  const { doc, root } = makeWelcomeDom();
  const { fetch, calls } = makeFakeFetch({
    ...BASE_ROUTES(),
    "GET /mission/api/flow": () => ({ status: 200, body: { step: "operate", setup_complete: true } }),
    "POST /ops/setup/provider": () => ({ status: 200, body: { ok: true, key_set: true } }),
    "PUT /mission/api/welcome": (body) => ({ status: 200, body: { ...body, done: true, providers: SAMPLE_PROVIDERS } }),
    "POST /mission/api/welcome/isolation": () => ({ status: 200, body: { state: "on", configured: "on", restart_needed: false } }),
  });
  const ctrl = mountWelcome(root, { doc, fetch, navigate: () => {} });
  await ctrl.ready;
  await ctrl.modelsReady();
  doc.getElementById("name").value = "Overlord";
  const key = doc.getElementById("ai-key");
  key.value = "sk-secret-123";
  key.dispatch("input");
  key.dispatch("blur");
  const provider = doc.getElementById("provider");
  provider.value = "anthropic";
  provider.dispatch("change");
  await ctrl.modelsReady();
  const model = doc.getElementById("model");
  model.value = "claude-opus-4-5";
  model.dispatch("change");
  doc.getElementById("isolation-on").click();
  await new Promise((r) => setTimeout(r, 10));

  const carried = () => calls.filter((c) => JSON.stringify(c.body ?? "").includes("sk-secret-123") || c.url.includes("sk-secret-123"));
  assert.deepEqual(carried(), [], "nothing sent the key before Save");
  assert.equal(calls.filter((c) => c.method === "POST" && c.url === "/ops/setup/provider").length, 0);
  assert.equal(key.value, "sk-secret-123", "the typed key waits for Save");

  assert.equal(await ctrl.submit(), true);
  const posts = calls.filter((c) => c.method === "POST" && c.url === "/ops/setup/provider");
  assert.equal(posts.length, 1);
  assert.equal(posts[0].body.key, "sk-secret-123");
  assert.equal(carried().length, 1, "only the Save call carried it");
  assert.equal(key.value, "", "and the box is cleared after Save");
});

test("R27: when the list call fails the preset list stays and the page says why in plain words", async () => {
  const { doc, root } = makeWelcomeDom();
  const { fetch } = makeFakeFetch({
    ...BASE_ROUTES(),
    "GET /mission/api/welcome/models?provider=nous": () => ({ status: 200, body: { provider: "nous", source: "builtin", fetched_at: null, message: "No working Nous Research key is stored yet (HTTP 401). Showing the built-in list.", models: [{ id: "deepseek/deepseek-v4-flash-0731", label: "DeepSeek V4 Flash" }] } }),
  });
  const ctrl = mountWelcome(root, { doc, fetch, navigate: () => {} });
  await ctrl.ready;
  await ctrl.modelsReady();
  assert.match(doc.getElementById("model-note").textContent, /No working Nous Research key/);
  // the saved model is not in the built-in list: it becomes the "other" entry rather than being dropped
  assert.equal(doc.getElementById("model").value, OTHER_MODEL_VALUE);
  assert.equal(doc.getElementById("model-other").value, "hermes-4-70b");
});

test("R27: a failing list endpoint (404/offline) leaves the picker on the provider presets", async () => {
  const { doc, root } = makeWelcomeDom();
  const { fetch } = makeFakeFetch({ ...BASE_ROUTES() });
  const ctrl = mountWelcome(root, { doc, fetch, navigate: () => {} });
  await ctrl.ready;
  await ctrl.modelsReady();
  assert.deepEqual(doc.getElementById("model").children.map((o) => o.value), ["deepseek/deepseek-v4-flash-0731", "hermes-4-70b", OTHER_MODEL_VALUE]);
  assert.match(doc.getElementById("model-note").textContent, /built-in/i);
});

test("D7: stale model name maps loosely on live list; no-match shows plain warning; builtin changes nothing", async () => {
  // 1. Stale name "Deepseek v4.1 flash" maps to "deepseek/deepseek-v4-flash-0731"
  {
    const { doc, root } = makeWelcomeDom();
    const { fetch } = makeFakeFetch({
      "GET /mission/api/welcome": () => ({ status: 200, body: { name: "Ada", provider: "nous", model: "Deepseek v4.1 flash", base_url: "", api: "", done: true, providers: SAMPLE_PROVIDERS } }),
      "GET /ops/setup/provider": () => ({ status: 200, body: { provider: "nous", key_set: true } }),
      "GET /mission/api/flow": () => ({ status: 200, body: { step: "operate", setup_complete: true } }),
      "GET /mission/api/welcome/models?provider=nous": () => ({
        status: 200,
        body: {
          provider: "nous",
          source: "live",
          fetched_at: "2026-11-28T00:00:00Z",
          message: "",
          models: [
            { id: "deepseek/deepseek-v4-flash-0731", label: "DeepSeek V4 Flash", context_window: 1_000_000 },
            { id: "nousresearch/hermes-4-70b", label: "Hermes 4 70B", context_window: 131_072 },
          ],
        },
      }),
    });
    const ctrl = mountWelcome(root, { doc, fetch, navigate: () => {} });
    await ctrl.ready;
    await ctrl.modelsReady();
    assert.equal(doc.getElementById("model").value, "deepseek/deepseek-v4-flash-0731");
    assert.equal(doc.getElementById("welcome-error").textContent, "");
    assert.match(doc.getElementById("model-note").textContent, /updated to "deepseek\/deepseek-v4-flash-0731"/);
  }

  // 2. No-match shows plain warning
  {
    const { doc, root } = makeWelcomeDom();
    const { fetch } = makeFakeFetch({
      "GET /mission/api/welcome": () => ({ status: 200, body: { name: "Ada", provider: "nous", model: "retired-model-x", base_url: "", api: "", done: true, providers: SAMPLE_PROVIDERS } }),
      "GET /ops/setup/provider": () => ({ status: 200, body: { provider: "nous", key_set: true } }),
      "GET /mission/api/flow": () => ({ status: 200, body: { step: "operate", setup_complete: true } }),
      "GET /mission/api/welcome/models?provider=nous": () => ({
        status: 200,
        body: {
          provider: "nous",
          source: "live",
          fetched_at: "2026-11-28T00:00:00Z",
          message: "",
          models: [{ id: "deepseek/deepseek-v4-flash-0731", label: "DeepSeek V4 Flash" }],
        },
      }),
    });
    const ctrl = mountWelcome(root, { doc, fetch, navigate: () => {} });
    await ctrl.ready;
    await ctrl.modelsReady();
    assert.equal(doc.getElementById("welcome-error").textContent, "The model retired-model-x is not offered by Nous Research any more - pick another");
  }
});

test("R41: Welcome Continue shows loading spinner and progress bar during slow save", async () => {
  const { root, doc } = makeWelcomeDom();
  const continueBtn = doc.getElementById("continue-btn");
  const jsonRes = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body });
  let releaseSave = null;
  const slowFetch = async (url, init = {}) => {
    if (url === "/mission/api/welcome" && (!init.method || init.method === "GET")) {
      return jsonRes(200, { name: "Overlord", provider: "nous", model: "deepseek/deepseek-v4-flash-0731", providers: SAMPLE_PROVIDERS });
    }
    if (url === "/ops/setup/provider" && (!init.method || init.method === "GET")) {
      return jsonRes(200, { key_set: true });
    }
    if (url === "/mission/api/flow") {
      return jsonRes(200, { step: "mission", setup_complete: false });
    }
    if (url.startsWith("/mission/api/welcome/models")) {
      return jsonRes(200, { models: SAMPLE_PROVIDERS[0].models, source: "cache" });
    }
    if (url === "/ops/setup/provider" && init.method === "POST") {
      return new Promise((resolve) => {
        releaseSave = () => resolve(jsonRes(200, { ok: true }));
      });
    }
    if (url === "/mission/api/welcome" && init.method === "PUT") {
      return jsonRes(200, { ok: true });
    }
    return jsonRes(404, {});
  };

  const w = mountWelcome(root, { doc, fetch: slowFetch, navigate: () => {} });
  await w.ready;

  const submitPromise = w.submit();
  await new Promise((r) => setTimeout(r, 0));

  assert.equal(continueBtn.disabled, true);
  assert.equal(continueBtn.classList.contains("is-loading"), true);
  assert.equal(continueBtn.getAttribute("aria-busy"), "true");
  assert.ok(continueBtn.querySelector(".trellis-spinner"));
  assert.equal(doc.body.querySelector(".trellis-progress-bar").hidden, false);

  releaseSave?.();
  const ok = await submitPromise;
  assert.equal(ok, true);
  assert.equal(continueBtn.disabled, false);
  assert.equal(continueBtn.classList.contains("is-loading"), false);
  assert.equal(doc.body.querySelector(".trellis-progress-bar").hidden, true);
});

test("R33 card 5: Welcome shows each isolation state, Off confirms with loss list, save offers Restart Trellis now", async () => {
  for (const [isoState, wantText, wantOnDisabled] of [
    ["on", ISOLATION_COPY.on, false],
    ["off", ISOLATION_COPY.off, false],
    ["unavailable", ISOLATION_COPY.unavailable, true],
  ]) {
    const { doc, root } = makeWelcomeDom();
    const { fetch } = makeFakeFetch({
      "GET /mission/api/welcome": () => ({
        status: 200,
        body: { name: "Ada", provider: "nous", model: "hermes-4-70b", done: true, providers: SAMPLE_PROVIDERS, isolation: { state: isoState, configured: "auto" } },
      }),
      "GET /ops/setup/provider": () => ({ status: 200, body: { key_set: true } }),
      "GET /mission/api/flow": () => ({ status: 200, body: { step: "welcome", setup_complete: false } }),
      "GET /mission/api/welcome/models?provider=nous": () => ({ status: 200, body: { models: SAMPLE_PROVIDERS[1].models, source: "cache" } }),
    });
    const w = mountWelcome(root, { doc, fetch, navigate: () => {} });
    await w.ready;
    assert.equal(root.querySelector("#isolation-status").textContent, wantText);
    assert.equal(root.querySelector("#isolation-on").disabled, wantOnDisabled);
  }

  // Turning Off shows loss list confirm -> Confirm off saves -> offers Restart Trellis now (POST /ops/restart target all)
  const { doc, root } = makeWelcomeDom();
  const { fetch, calls } = makeFakeFetch({
    "GET /mission/api/welcome": () => ({
      status: 200,
      body: { name: "Ada", provider: "nous", model: "hermes-4-70b", done: true, providers: SAMPLE_PROVIDERS, isolation: { state: "on", configured: "on" } },
    }),
    "GET /ops/setup/provider": () => ({ status: 200, body: { key_set: true } }),
    "GET /mission/api/flow": () => ({ status: 200, body: { step: "welcome", setup_complete: true } }),
    "GET /mission/api/welcome/models?provider=nous": () => ({ status: 200, body: { models: SAMPLE_PROVIDERS[1].models, source: "cache" } }),
    "PUT /mission/api/welcome/isolation": (body) => ({
      status: 200,
      body: { state: "on", configured: body.mode, restart_required: true },
    }),
    "POST /ops/restart": () => ({ status: 200, body: { ok: true, target: "all" } }),
    "GET /ops/restart": () => ({ status: 200, body: { ok: true, nodes: [] } }),
  });

  const w = mountWelcome(root, {
    doc,
    fetch,
    navigate: () => {},
    restartWait: { initialDelayMs: 0, intervalMs: 1, timeoutMs: 200 },
  });
  await w.ready;

  assert.equal(root.querySelector("#isolation-confirm").hidden, true);
  root.querySelector("#isolation-off").click();
  assert.equal(root.querySelector("#isolation-confirm").hidden, false);
  const lossTexts = root.querySelector("#isolation-loss-list").children.map((li) => li.textContent);
  assert.deepEqual(lossTexts, ISOLATION_LOSS_LIST);

  await w.saveIsolation("off");
  assert.equal(root.querySelector("#isolation-confirm").hidden, true);
  assert.equal(root.querySelector("#isolation-restart").hidden, false);
  assert.deepEqual(calls.find((c) => c.method === "PUT" && c.url === "/mission/api/welcome/isolation")?.body, { mode: "off" });

  await w.restartTrellis();
  assert.deepEqual(calls.find((c) => c.method === "POST" && c.url === "/ops/restart")?.body, { target: "all" });
});
