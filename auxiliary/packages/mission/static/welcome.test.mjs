// T202 welcome page tests (DOM-free, run by the static glob in package.json).
import assert from "node:assert/strict";
import fs, { readFileSync } from "node:fs";
import { test } from "node:test";
import { FakeDocument } from "../src/kanban/fakedom.ts";
import * as welcomeMod from "./welcome.mjs";
import { ISOLATION_COPY, ISOLATION_LOSS_LIST, OTHER_MODEL_VALUE, STORED_KEY_HINT, mountWelcome } from "./welcome.mjs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createMinionUi } from "../src/minionui/ui.ts";
import { makeFakeFetch, makeFakeTimers, makeFakeWindow } from "./test-kit.mjs";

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

function makeModelDom() {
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

// ===== merged from static/welcome_nous.test.mjs =====
{
// v1.1.0 N1c: Welcome page Nous subscription sign-in tests (DOM-free, run by the static glob in package.json).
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
  const { doc, root } = makeModelDom();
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
    const { doc, root } = makeModelDom();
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
  const { doc, root } = makeModelDom();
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
  const { doc, root } = makeModelDom();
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
    const { doc, root } = makeModelDom();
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
  const { doc, root } = makeModelDom();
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
  const { doc, root } = makeModelDom();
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
  const { doc, root } = makeModelDom();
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
  const { doc, root } = makeModelDom();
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
  const { doc, root } = makeModelDom();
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
  const { doc, root } = makeModelDom();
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
}

// ===== merged from static/welcome_r191.test.mjs =====
{
// v1.1.0 R191: Welcome page minion Nous status tests (DOM-free, run by the static glob in package.json).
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
    const { doc, root } = makeModelDom();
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
  const { doc, root } = makeModelDom();
  const { fetch } = makeFakeFetch(baseRoutes("overlord", { state: "signed_out" }));
  const ctrl = mountWelcome(root, { doc, fetch, nousPollMs: 0 });
  await ctrl.ready;
  await ctrl.nousReady();

  const btn = doc.getElementById("nous-signin-btn");
  assert.equal(btn.hidden, false);
  assert.equal(btn.disabled, false);
});
}

test("K54 c4: claude preset hides key field, shows subscription cost notice and CLI status, and submits without a key (overlord + minion)", async (t) => {
  const CLAUDE_PRESET = {
    id: "claude",
    label: "Claude Code (subscription)",
    base_url: "https://api.anthropic.com",
    api: "anthropic-messages",
    key_header: "",
    key_scheme: "",
    models: [],
  };
  const LIVE = [{ id: "claude-sonnet-5-5", label: "Sonnet (claude-sonnet-5-5)", reasoning: true }, { id: "claude-haiku-5-5", label: "Haiku (claude-haiku-5-5)", reasoning: true }];
  const providers = [...SAMPLE_PROVIDERS, CLAUDE_PRESET];

  for (const statusCase of [
    { state: "not_installed", installed: false, signed_in: false, version: "", plan: "", line: "Claude Code is not installed on this machine.", hint: "Install it with: npm install -g @anthropic-ai/claude-code, then run: claude auth login" },
    { state: "not_signed_in", installed: true, signed_in: false, version: "2.1.346", plan: "", line: "Claude Code 2.1.346 is installed, but not signed in.", hint: "Run claude auth login on this machine, then refresh this check." },
    { state: "ready", installed: true, signed_in: true, version: "2.1.346", plan: "Claude Max", line: "Ready (Claude Max, Claude Code 2.1.346)", hint: "Uses this machine's Claude Code login. Kheira stores no key or token." },
  ]) {
    const { doc, root } = makeModelDom();
    const { fetch, calls } = makeFakeFetch({
      "GET /mission/api/welcome": () => ({
        status: 200,
        body: { name: "Ada", provider: "nous", model: "deepseek/deepseek-v4-flash-0731", done: false, providers },
      }),
      "GET /ops/setup/provider": () => ({ status: 200, body: { provider: "nous", key_set: false } }),
      "GET /mission/api/flow": () => ({ status: 200, body: { step: "welcome", setup_complete: false } }),
      "GET /mission/api/welcome/models?provider=nous": () => ({
        status: 200,
        body: { provider: "nous", source: "builtin", models: SAMPLE_PROVIDERS[1].models },
      }),
      "GET /mission/api/welcome/models?provider=claude": () => ({
        status: 200,
        body: { provider: "claude", source: "live", fetched_at: "2026-12-21T00:00:00Z", message: "", models: LIVE },
      }),
      "GET /mission/api/welcome/claude/status": () => ({ status: 200, body: statusCase }),
      "POST /ops/setup/provider": (body) => {
        assert.equal("key" in body, false, "must submit without a key");
        return { status: 200, body: { ok: true, key_set: false } };
      },
      "PUT /mission/api/welcome": (body) => ({
        status: 200,
        body: { name: body.name, provider: body.provider, model: body.model, done: true, providers },
      }),
    });

    const ctrl = mountWelcome(root, { doc, fetch, navigate: () => {}, nousPollMs: 0 });
    await ctrl.ready;
    await ctrl.modelsReady();

    doc.getElementById("provider").value = "claude";
    doc.getElementById("provider").dispatch("change");
    await ctrl.modelsReady();
    await ctrl.claudeReady();

    assert.equal(doc.getElementById("key-field").hidden, true, "key field hidden for claude");
    assert.equal(doc.getElementById("ai-key").hidden, true, "key input hidden for claude");
    const claudeSection = doc.getElementById("claude-auth-section");
    assert.ok(claudeSection && !claudeSection.hidden, "claude auth section must be visible");
    assert.match(claudeSection.textContent, /Claude subscription \(no cost tracking\)/);
    if (statusCase.state === "not_signed_in") {
      // cs1b: the Overlord page says whose sign-in counts and drops the "run claude auth login here" hint
      assert.equal(doc.getElementById("claude-status").textContent, CS1B_NOT_SIGNED);
      assert.equal(doc.getElementById("claude-hint").hidden, true);
    } else {
      assert.equal(doc.getElementById("claude-status").textContent, statusCase.line);
      assert.equal(doc.getElementById("claude-hint").textContent, statusCase.hint);
    }

    // Submit with an old value left in key input -> still ignored and never sent
    doc.getElementById("ai-key").value = "should-never-be-sent";
    const ok = await ctrl.submit();
    assert.equal(ok, true);
    const post = calls.find((c) => c.method === "POST" && c.url === "/ops/setup/provider");
    assert.ok(post);
    assert.equal(post.body.provider, "claude");
    assert.equal("key" in post.body, false);
    const put = calls.find((c) => c.method === "PUT" && c.url === "/mission/api/welcome");
    assert.equal(put.body.provider, "claude");
    assert.equal(put.body.model, "claude-sonnet-5-5");

    // Switching back to anthropic restores key field and hides claude section
    ctrl.onProviderChange("anthropic");
    assert.equal(doc.getElementById("key-field").hidden, false);
    assert.equal(claudeSection.hidden, true);
  }

  // Minion UI serves GET /mission/api/welcome/claude/status directly
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "k54-minion-claude-"));
  t.after(() => fs.rmSync(stateDir, { recursive: true, force: true }));
  const ui = createMinionUi({
    stateDir,
    join: async () => ({ state: "joined", overlord: "ov-1" }),
    claudeStatus: async () => ({
      state: "ready",
      installed: true,
      signed_in: true,
      version: "2.1.346",
      plan: "Claude Pro",
      line: "Ready (Claude Pro, Claude Code 2.1.346)",
      hint: "Uses this machine's Claude Code login. Kheira stores no key or token.",
    }),
  });
  const srv = http.createServer(async (req, res) => {
    if (!(await ui.handle(req, res))) {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  t.after(() => srv.close());
  const port = srv.address().port;
  const r = await fetch(`http://127.0.0.1:${port}/mission/api/welcome/claude/status`);
  assert.equal(r.status, 200);
  const body = await r.json();
  assert.equal(body.state, "ready");
  assert.equal(body.plan, "Claude Pro");
});

// V13J: reasoning effort field, shown only for models that can reason.
const V13J_PROVIDERS = [{
  id: "openai",
  label: "OpenAI",
  base_url: "https://api.openai.com/v1",
  api: "openai-completions",
  key_header: "Authorization",
  key_scheme: "Bearer",
  default: true,
  models: [{ id: "gpt-5", label: "GPT-5" }, { id: "gpt-4.1", label: "GPT-4.1" }, { id: "o-think", label: "O Think" }],
}];
const V13J_EFFORTS = { "gpt-5": "high", "o-think": "", "my/thinker": "low" };

async function v13jMount(model = "gpt-5") {
  const { doc, root } = makeModelDom();
  const field = doc.createElement("div");
  field.id = "effort-field";
  field.hidden = true;
  const select = doc.createElement("select");
  select.id = "reasoning-effort";
  select.value = "";
  for (const v of ["", "low", "medium", "high"]) {
    const opt = doc.createElement("option");
    opt.value = v;
    select.append(opt);
  }
  field.append(select);
  doc.getElementById("welcome-form").append(field);
  const puts = [];
  const { fetch } = makeFakeFetch({
    "GET /mission/api/welcome": () => ({
      status: 200,
      body: { name: "Ada", provider: "openai", model, done: true, providers: V13J_PROVIDERS, reasoning_efforts: V13J_EFFORTS },
    }),
    "GET /ops/setup/provider": () => ({ status: 200, body: { key_set: true } }),
    "GET /mission/api/flow": () => ({ status: 200, body: { step: "welcome" } }),
    "POST /ops/setup/provider": () => ({ status: 200, body: { ok: true } }),
    "PUT /mission/api/welcome": (body) => {
      puts.push(body);
      return { status: 200, body: { ...body, done: true, providers: V13J_PROVIDERS, reasoning_efforts: V13J_EFFORTS } };
    },
  });
  const ctrl = mountWelcome(root, { doc, fetch, navigate: () => {} });
  await ctrl.ready;
  const pick = (id) => {
    const el = doc.getElementById("model");
    el.value = id;
    el.dispatch("change");
  };
  const other = (id) => {
    const el = doc.getElementById("model-other");
    el.value = id;
    el.dispatch("input");
    el.dispatch("change");
  };
  return { doc, ctrl, field, select, puts, pick, other };
}

test("V13J welcome.html has the hidden Reasoning effort field with Default, Low, Medium, High", () => {
  const html = readFileSync(new URL("./welcome.html", import.meta.url), "utf8");
  const tag = html.match(/<div\b[^>]*\bid="effort-field"[^>]*>/)?.[0];
  assert.ok(tag, "#effort-field div exists");
  assert.match(tag, /\bclass="field"/);
  assert.match(tag, /\bhidden\b/);
  assert.match(html, /<label\s+for="reasoning-effort">Reasoning effort<\/label>/);
  const sel = html.match(/<select\b[^>]*\bid="reasoning-effort"[^>]*>([\s\S]*?)<\/select>/)?.[1];
  assert.ok(sel, "#reasoning-effort select exists");
  const opts = [...sel.matchAll(/<option\b[^>]*\bvalue="([^"]*)"[^>]*>([^<]*)<\/option>/g)].map((m) => [m[1], m[2].trim()]);
  assert.deepEqual(opts, [["", "Default"], ["low", "Low"], ["medium", "Medium"], ["high", "High"]]);
});

test("V13J the effort field shows the saved value and follows the chosen model", async () => {
  const p = await v13jMount();
  assert.equal(p.field.hidden, false);
  assert.equal(p.select.value, "high");
  p.pick("gpt-4.1");
  assert.equal(p.field.hidden, true);
  p.pick("o-think");
  assert.equal(p.field.hidden, false);
  assert.equal(p.select.value, "");
  p.pick(OTHER_MODEL_VALUE);
  assert.equal(p.field.hidden, true);
  p.other("my/thinker");
  assert.equal(p.field.hidden, false);
  assert.equal(p.select.value, "low");
  p.other("my/unknown");
  assert.equal(p.field.hidden, true);
});

test("V13J a saved non-preset reasoning model shows the field on load", async () => {
  const p = await v13jMount("my/thinker");
  assert.equal(p.field.hidden, false);
  assert.equal(p.select.value, "low");
});

test("V13J the owner's effort pick is remembered per model id while on the page", async () => {
  const p = await v13jMount();
  p.select.value = "medium";
  p.select.dispatch("change");
  p.pick("o-think");
  assert.equal(p.select.value, "");
  p.select.value = "low";
  p.select.dispatch("change");
  p.pick("gpt-5");
  assert.equal(p.select.value, "medium");
  p.pick("o-think");
  assert.equal(p.select.value, "low");
});

test("V13J submit sends reasoning_effort when the field is visible, Default included", async () => {
  const p = await v13jMount();
  p.select.value = "low";
  p.select.dispatch("change");
  assert.equal(await p.ctrl.submit(), true);
  assert.deepEqual(p.puts, [{ name: "Ada", provider: "openai", model: "gpt-5", reasoning_effort: "low" }]);
  const d = await v13jMount("o-think");
  assert.equal(await d.ctrl.submit(), true);
  assert.deepEqual(d.puts, [{ name: "Ada", provider: "openai", model: "o-think", reasoning_effort: "" }]);
});

test("V13J submit sends no reasoning_effort key when the field is hidden", async () => {
  const p = await v13jMount();
  p.pick("gpt-4.1");
  assert.equal(p.field.hidden, true);
  assert.equal(await p.ctrl.submit(), true);
  assert.deepEqual(p.puts, [{ name: "Ada", provider: "openai", model: "gpt-4.1" }]);
});

// V131: effort choice for a current model that is not in the catalogue.
const V131_UNK = "deepseek/deepseek-v4.1-flash-1017:tee";
const V131_NOTE = "Sent only if the model supports it.";

async function v131Mount({ model = V131_UNK, unknown = V131_UNK, flow = { step: "welcome" }, putBody = {} } = {}) {
  const { doc, root } = makeModelDom();
  const field = doc.createElement("div");
  field.id = "effort-field";
  field.hidden = true;
  const select = doc.createElement("select");
  select.id = "reasoning-effort";
  select.value = "";
  for (const v of ["", "low", "medium", "high"]) {
    const opt = doc.createElement("option");
    opt.value = v;
    select.append(opt);
  }
  const note = doc.createElement("p");
  note.id = "effort-unknown-note";
  note.className = "field-hint";
  note.hidden = true;
  note.textContent = V131_NOTE;
  field.append(select, note);
  doc.getElementById("welcome-form").append(field);
  const efforts = { ...V13J_EFFORTS, ...(unknown ? { [unknown]: "" } : {}) };
  const puts = [];
  const { fetch } = makeFakeFetch({
    "GET /mission/api/welcome": () => ({
      status: 200,
      body: { name: "Ada", provider: "openai", model, done: true, providers: V13J_PROVIDERS, reasoning_efforts: efforts, reasoning_unknown: unknown },
    }),
    "GET /ops/setup/provider": () => ({ status: 200, body: { key_set: true } }),
    "GET /mission/api/flow": () => ({ status: 200, body: flow }),
    "POST /ops/setup/provider": () => ({ status: 200, body: { ok: true } }),
    "PUT /mission/api/welcome": (body) => {
      puts.push(body);
      return { status: 200, body: { ...body, done: true, providers: V13J_PROVIDERS, reasoning_efforts: efforts, reasoning_unknown: unknown, ...putBody } };
    },
  });
  const ctrl = mountWelcome(root, { doc, fetch, navigate: () => {} });
  await ctrl.ready;
  const pick = (id) => {
    const el = doc.getElementById("model");
    el.value = id;
    el.dispatch("change");
  };
  const other = (id) => {
    pick(OTHER_MODEL_VALUE);
    const el = doc.getElementById("model-other");
    el.value = id;
    el.dispatch("input");
    el.dispatch("change");
  };
  return { doc, ctrl, field, select, note, puts, pick, other };
}

test("V131 an unknown current model shows the effort field and the note", async () => {
  const p = await v131Mount();
  assert.equal(p.field.hidden, false);
  assert.equal(p.note.hidden, false);
  assert.equal(p.note.textContent, V131_NOTE);
});

test("V131 a catalogue reasoning model shows the field with the note hidden, also after switching from the unknown model", async () => {
  const k = await v131Mount({ model: "gpt-5", unknown: "" });
  assert.equal(k.field.hidden, false);
  assert.equal(k.note.hidden, true);
  const p = await v131Mount();
  assert.equal(p.note.hidden, false);
  p.pick("gpt-5");
  assert.equal(p.field.hidden, false);
  assert.equal(p.note.hidden, true);
  p.other(V131_UNK);
  assert.equal(p.note.hidden, false);
});

test("V131 a catalogue non-reasoning model hides the effort field", async () => {
  const p = await v131Mount({ model: "gpt-4.1", unknown: "" });
  assert.equal(p.field.hidden, true);
});

test("V131 a set-up overlord renders the field and note for the unknown model, with Save", async () => {
  const p = await v131Mount({ flow: { setup_complete: true, role: "overlord" } });
  assert.equal(p.doc.getElementById("continue-btn").textContent, "Save");
  assert.equal(p.field.hidden, false);
  assert.equal(p.note.hidden, false);
});

test("V131 an unknown model's effort pick stays on the page and is not sent", async () => {
  const p = await v131Mount({ flow: { setup_complete: true, role: "overlord" } });
  assert.equal(p.field.hidden, false);
  p.select.value = "high";
  p.select.dispatch("change");
  assert.equal(await p.ctrl.submit(), true);
  assert.deepEqual(p.puts, [{ name: "Ada", provider: "openai", model: V131_UNK }]);
  assert.equal(p.select.value, "high");
  p.pick("o-think");
  assert.equal(p.select.value, "");
  p.other(V131_UNK);
  assert.equal(p.select.value, "high");
});

test("V131 a known model still sends its effort while reasoning_unknown names another id", async () => {
  const p = await v131Mount({ model: "gpt-5", flow: { setup_complete: true, role: "overlord" } });
  p.select.value = "low";
  p.select.dispatch("change");
  assert.equal(await p.ctrl.submit(), true);
  assert.deepEqual(p.puts, [{ name: "Ada", provider: "openai", model: "gpt-5", reasoning_effort: "low" }]);
});

test("V131 the PUT response's reasoning_unknown shows the field and note for a newly saved model", async () => {
  const id = "my/brand-new";
  const p = await v131Mount({
    model: "gpt-5",
    unknown: "",
    flow: { setup_complete: true, role: "overlord" },
    putBody: { reasoning_unknown: id, reasoning_efforts: { ...V13J_EFFORTS, [id]: "" } },
  });
  p.other(id);
  assert.equal(p.field.hidden, true);
  assert.equal(await p.ctrl.submit(), true);
  assert.equal(p.field.hidden, false);
  assert.equal(p.note.hidden, false);
});

test("V131 on a minion an unknown model stays hidden", async () => {
  const p = await v131Mount({ flow: { step: "welcome", role: "minion" } });
  assert.equal(p.field.hidden, true);
});

test("V131 welcome.html has the hidden unknown-model note inside the effort field", () => {
  const html = readFileSync(new URL("./welcome.html", import.meta.url), "utf8");
  const field = html.match(/<div\b[^>]*\bid="effort-field"[^>]*>([\s\S]*?)<\/div>/)?.[1];
  assert.ok(field, "#effort-field div exists");
  const note = field.match(/(<p\b[^>]*\bid="effort-unknown-note"[^>]*>)([^<]*)<\/p>/);
  assert.ok(note, "#effort-unknown-note p inside #effort-field");
  assert.match(note[1], /\bclass="field-hint"/);
  assert.match(note[1], /\bhidden\b/);
  assert.equal(note[2], V131_NOTE);
});

// cs1b: Welcome "Sign in to Claude" over cs1a's aux routes (link, paste the code). The page stores nothing.
const CS1B_NOT_SIGNED = "Claude is not signed in for Kheira yet. Kheira runs as its own Windows account, so your own Claude sign-in on this PC does not count.";
const CS1B_STEP1 = "1. Open this link and sign in with your Claude account: ";
const CS1B_STEP2 = "2. Claude shows a code. Copy it and paste it here.";
const CS1B_BAD_CODE = "That code did not work. Codes work once and only for a few minutes. Start again.";
const CS1B_TIMED_OUT = "The sign-in timed out. Start again.";
const CS1B_URL = "https://claude.ai/oauth/authorize?code=true&client_id=abc";
const CS1B_DONE = (plan) => `Signed in to Claude (${plan}). Chat, missions and the planner use this sign-in. Kheira does not keep your password or token; Claude Code keeps the sign-in on this PC.`;
const CS1B_PRESET = {
  id: "claude",
  label: "Claude Code (subscription)",
  base_url: "https://api.anthropic.com",
  api: "anthropic-messages",
  key_header: "",
  key_scheme: "",
  models: [],
};
const CS1B_NOT_SIGNED_STATUS = {
  state: "not_signed_in", installed: true, signed_in: false, version: "2.1.346", plan: "",
  line: "Claude Code 2.1.346 is installed, but not signed in.",
  hint: "Run claude auth login on this machine, then refresh this check.",
};

async function cs1bMount({ role = "overlord", routes = {}, timers = makeFakeTimers(), win = makeFakeWindow() } = {}) {
  const providers = [...SAMPLE_PROVIDERS, CS1B_PRESET];
  const { doc, root } = makeModelDom();
  const { fetch, calls } = makeFakeFetch({
    "GET /mission/api/welcome": () => ({ status: 200, body: { name: "Ada", provider: "nous", model: "deepseek/deepseek-v4-flash-0731", done: false, providers } }),
    "GET /ops/setup/provider": () => ({ status: 200, body: { provider: "nous", key_set: false } }),
    "GET /mission/api/flow": () => ({ status: 200, body: { step: "welcome", setup_complete: false, role } }),
    "GET /mission/api/welcome/models?provider=nous": () => ({ status: 200, body: { provider: "nous", source: "builtin", models: SAMPLE_PROVIDERS[1].models } }),
    "GET /mission/api/welcome/models?provider=claude": () => ({ status: 200, body: { provider: "claude", source: "live", fetched_at: "2026-12-21T00:00:00Z", message: "", models: [{ id: "claude-sonnet-5-5", label: "Sonnet (claude-sonnet-5-5)", reasoning: true }] } }),
    "GET /mission/api/welcome/claude/status": () => ({ status: 200, body: CS1B_NOT_SIGNED_STATUS }),
    "DELETE /mission/api/welcome/claude/login": () => ({ status: 200, body: { state: "cancelled" } }),
    ...routes,
  });
  const ctrl = mountWelcome(root, { doc, fetch, navigate: () => {}, nousPollMs: 0, timers, win });
  await ctrl.ready;
  await ctrl.modelsReady();
  doc.getElementById("provider").value = "claude";
  doc.getElementById("provider").dispatch("change");
  await ctrl.modelsReady();
  await ctrl.claudeReady();
  const el = (id) => doc.getElementById(id);
  return { doc, ctrl, calls, timers, win, el };
}
const cs1bCalls = (calls, method, url) => calls.filter((c) => c.method === method && c.url === url);
const CS1B_LOGIN = "/mission/api/welcome/claude/login";
const CS1B_CODE = "/mission/api/welcome/claude/login/code";

async function cs1bStarted(extra = {}) {
  const m = await cs1bMount({
    ...extra,
    routes: { [`POST ${CS1B_LOGIN}`]: () => ({ status: 200, body: { state: "waiting_code", url: CS1B_URL } }), ...(extra.routes ?? {}) },
  });
  m.el("claude-signin-btn").click();
  await m.ctrl.claudeReady();
  return m;
}

test("cs1b: not signed in shows the plain Kheira-account line and a 'Sign in to Claude' button", async () => {
  const { el } = await cs1bMount();
  assert.equal(el("claude-status").textContent, CS1B_NOT_SIGNED);
  const btn = el("claude-signin-btn");
  assert.ok(btn, "sign-in button exists");
  assert.equal(btn.textContent, "Sign in to Claude");
  assert.equal(btn.hidden, false);
  assert.equal(el("claude-login-steps").hidden, true, "the link and code box wait for the button");
  assert.equal(el("claude-hint").hidden, true, "the old 'run claude auth login on this machine' hint is wrong for Kheira's account");
});

test("cs1b: the button posts start and shows the link (new tab) with the paste box", async () => {
  const { el, calls } = await cs1bStarted();
  assert.equal(cs1bCalls(calls, "POST", CS1B_LOGIN).length, 1);
  assert.equal(el("claude-login-steps").hidden, false);
  assert.equal(el("claude-signin-btn").hidden, true);
  assert.equal(el("claude-step1").textContent, CS1B_STEP1 + CS1B_URL);
  const link = el("claude-login-link");
  assert.equal(link.href, CS1B_URL);
  assert.equal(link.target, "_blank");
  assert.match(link.rel, /noopener/);
  assert.equal(el("claude-step2").textContent, CS1B_STEP2);
  assert.equal(el("claude-code").placeholder, "Paste the code");
  assert.equal(el("claude-finish-btn").textContent, "Finish sign-in");
});

test("cs1b: start that fails (409 already running) shows the server's words and keeps the button", async () => {
  const { el } = await cs1bMount({
    routes: { [`POST ${CS1B_LOGIN}`]: () => ({ status: 409, body: { error: { code: "E_CONFLICT", message: "A Claude sign-in is already running. Finish it or cancel it first." } } }) },
  });
  el("claude-signin-btn").click();
  await new Promise((r) => setImmediate(r));
  assert.equal(el("claude-status").textContent, "A Claude sign-in is already running. Finish it or cancel it first.");
  assert.equal(el("claude-login-steps").hidden, true);
  assert.equal(el("claude-signin-btn").hidden, false);
});

test("cs1b: 'Finish sign-in' posts the pasted code once, shows the signed-in line, and keeps no copy of the code", async () => {
  let inputWhileInFlight = null;
  let release;
  const gate = new Promise((r) => { release = r; });
  const m = await cs1bStarted({
    routes: {
      [`POST ${CS1B_CODE}`]: async (body) => {
        inputWhileInFlight = m.el("claude-code").value;
        await gate;
        return { status: 200, body: { state: "signed_in", line: "Ready (Claude Max, Claude Code 2.1.346)", status: { state: "ready", plan: "Claude Max" } } };
      },
    },
  });
  const { el, calls, ctrl } = m;
  el("claude-code").value = "  SECRET-CODE#abc123  ";
  el("claude-finish-btn").click();
  el("claude-finish-btn").click(); // a second press while the first runs must not post again
  assert.equal(el("claude-code").value, "", "the box is emptied before the request leaves");
  release();
  await ctrl.claudeReady();
  await new Promise((r) => setImmediate(r));

  const posts = cs1bCalls(calls, "POST", CS1B_CODE);
  assert.equal(posts.length, 1, "the code is posted once");
  assert.deepEqual(posts[0].body, { code: "SECRET-CODE#abc123" });
  assert.equal(inputWhileInFlight, "", "no copy left in the box while the request runs");
  assert.equal(el("claude-status").textContent, CS1B_DONE("Claude Max"));
  assert.equal(el("claude-login-steps").hidden, true);
  assert.equal(el("claude-signin-btn").hidden, true);
  assert.equal(el("claude-code").value, "");
  assert.doesNotMatch(JSON.stringify(ctrl.state()), /SECRET-CODE/, "the code is not in page state");
});

test("cs1b: an empty code box posts nothing", async () => {
  const { el, calls } = await cs1bStarted();
  el("claude-code").value = "   ";
  el("claude-finish-btn").click();
  await new Promise((r) => setImmediate(r));
  assert.equal(cs1bCalls(calls, "POST", CS1B_CODE).length, 0);
  assert.equal(el("claude-login-steps").hidden, false, "the box stays so the owner can paste");
});

test("cs1b: a wrong or old code shows the 'did not work' line and offers to start again", async () => {
  const { el, ctrl } = await cs1bStarted({
    routes: { [`POST ${CS1B_CODE}`]: () => ({ status: 200, body: { state: "failed", line: CS1B_BAD_CODE, status: { state: "not_signed_in" } } }) },
  });
  el("claude-code").value = "nope";
  el("claude-finish-btn").click();
  await ctrl.claudeReady();
  assert.equal(el("claude-status").textContent, CS1B_BAD_CODE);
  assert.equal(el("claude-login-steps").hidden, true);
  assert.equal(el("claude-signin-btn").hidden, false);
  assert.equal(el("claude-code").value, "");
});

test("cs1b: a timeout answered by the server (409) shows the timed-out line", async () => {
  const { el, ctrl } = await cs1bStarted({
    routes: { [`POST ${CS1B_CODE}`]: () => ({ status: 409, body: { error: { code: "E_CONFLICT", message: CS1B_TIMED_OUT } } }) },
  });
  el("claude-code").value = "late";
  el("claude-finish-btn").click();
  await ctrl.claudeReady();
  assert.equal(el("claude-status").textContent, CS1B_TIMED_OUT);
  assert.equal(el("claude-signin-btn").hidden, false);
});

test("cs1b: 10 minutes with no code shows the timed-out line and cancels the waiting sign-in", async () => {
  const { el, calls, timers } = await cs1bStarted();
  await timers.advanceBy(9 * 60 * 1000);
  assert.equal(el("claude-login-steps").hidden, false, "still waiting at 9 minutes");
  await timers.advanceBy(60 * 1000 + 1);
  assert.equal(el("claude-status").textContent, CS1B_TIMED_OUT);
  assert.equal(el("claude-login-steps").hidden, true);
  assert.equal(el("claude-signin-btn").hidden, false);
  assert.equal(cs1bCalls(calls, "DELETE", CS1B_LOGIN).length, 1);
});

test("cs1b: Cancel sends DELETE and brings the button back", async () => {
  const { el, calls, ctrl } = await cs1bStarted();
  el("claude-cancel-btn").click();
  await ctrl.claudeReady();
  assert.equal(cs1bCalls(calls, "DELETE", CS1B_LOGIN).length, 1);
  assert.equal(el("claude-login-steps").hidden, true);
  assert.equal(el("claude-signin-btn").hidden, false);
  assert.equal(el("claude-code").value, "");
});

test("cs1b: leaving the page or the Claude choice while a sign-in waits sends DELETE; with none waiting it sends nothing", async () => {
  const idle = await cs1bMount();
  idle.win.dispatchEvent({ type: "pagehide" });
  idle.ctrl.onProviderChange("nous");
  await idle.ctrl.claudeReady();
  assert.equal(cs1bCalls(idle.calls, "DELETE", CS1B_LOGIN).length, 0, "nothing waits, nothing to cancel");

  const left = await cs1bStarted();
  left.win.dispatchEvent({ type: "pagehide" });
  await left.ctrl.claudeReady();
  assert.equal(cs1bCalls(left.calls, "DELETE", CS1B_LOGIN).length, 1, "pagehide cancels");

  const switched = await cs1bStarted();
  switched.ctrl.onProviderChange("nous");
  await switched.ctrl.claudeReady();
  assert.equal(cs1bCalls(switched.calls, "DELETE", CS1B_LOGIN).length, 1, "choosing another provider cancels");
});

test("cs1b: a signed-in machine shows no sign-in button; a minion page has none either (Overlord only)", async () => {
  const ready = await cs1bMount({
    routes: { "GET /mission/api/welcome/claude/status": () => ({ status: 200, body: { state: "ready", installed: true, signed_in: true, version: "2.1.346", plan: "Claude Max", line: "Ready (Claude Max, Claude Code 2.1.346)", hint: "Uses this machine's Claude Code login. Kheira stores no key or token." } }) },
  });
  assert.equal(ready.el("claude-status").textContent, "Ready (Claude Max, Claude Code 2.1.346)");
  assert.equal(ready.el("claude-signin-btn").hidden, true);

  const minion = await cs1bMount({ role: "minion" });
  assert.equal(minion.el("claude-signin-btn")?.hidden ?? true, true);
  assert.notEqual(minion.el("claude-status").textContent, CS1B_NOT_SIGNED);
});

// cu5/cu16: the computer-use hint is gone. No model, computer-use, image or plain, gets hint text on Welcome.
const noHint = (cuNote, doc, msg) => {
  assert.equal(cuNote.hidden, true, msg);
  assert.equal(cuNote.textContent, "", msg);
  assert.equal(String(doc.getElementById("welcome-form").textContent ?? "").includes("not trained for computer use"), false, msg);
};

async function cu5Mount({
  model = "deepseek/deepseek-v4-flash-0731",
  computerUseModels = [],
  liveModels = undefined,
} = {}) {
  const { doc, root } = makeModelDom();
  const cuNote = doc.createElement("p");
  cuNote.id = "model-computer-use-note";
  cuNote.className = "field-hint";
  cuNote.hidden = true;
  doc.getElementById("welcome-form").append(cuNote);
  const { fetch } = makeFakeFetch({
    "GET /mission/api/welcome": () => ({
      status: 200,
      body: {
        name: "Ada",
        provider: "nous",
        model,
        done: true,
        providers: SAMPLE_PROVIDERS,
        computer_use_models: computerUseModels,
      },
    }),
    "GET /ops/setup/provider": () => ({ status: 200, body: { key_set: true } }),
    "GET /mission/api/flow": () => ({ status: 200, body: { step: "welcome", setup_complete: false } }),
    "GET /mission/api/welcome/models?provider=nous": () => ({
      status: 200,
      body: {
        provider: "nous",
        source: liveModels ? "live" : "builtin",
        models: liveModels ?? SAMPLE_PROVIDERS[1].models,
      },
    }),
  });
  const ctrl = mountWelcome(root, { doc, fetch, navigate: () => {}, nousPollMs: 0 });
  await ctrl.ready;
  await ctrl.modelsReady();
  const pick = (id) => {
    const el = doc.getElementById("model");
    el.value = id;
    el.dispatch("change");
  };
  const other = (id) => {
    pick(OTHER_MODEL_VALUE);
    const el = doc.getElementById("model-other");
    el.value = id;
    el.dispatch("input");
    el.dispatch("change");
  };
  return { doc, ctrl, cuNote, pick, other };
}

test("cu16: a plain model (not computer use, no image) shows no computer-use hint and is not switched", async () => {
  const { doc, cuNote } = await cu5Mount({ model: "deepseek/deepseek-v4-flash-0731" });
  assert.equal(doc.getElementById("model").value, "deepseek/deepseek-v4-flash-0731");
  noHint(cuNote, doc, "plain model");
});

test("cu16: picking any model (1214, plain, via #model-other too) never renders the hint", async () => {
  const { doc, cuNote, pick, other } = await cu5Mount({
    model: "deepseek/deepseek-v4-flash-0731",
    liveModels: [
      { id: "deepseek/deepseek-v4-flash-0731", label: "DeepSeek V4 Flash" },
      { id: "deepseek/deepseek-v4.1-flash-1214", label: "DeepSeek V4.1 Flash 1214" },
    ],
  });
  noHint(cuNote, doc, "initial plain");
  pick("deepseek/deepseek-v4.1-flash-1214");
  noHint(cuNote, doc, "1214");
  pick("deepseek/deepseek-v4-flash-0731");
  noHint(cuNote, doc, "back to plain");
  other("deepseek/deepseek-v4.1-flash-1214");
  noHint(cuNote, doc, "other 1214");
  other("deepseek/deepseek-v4-flash-0731");
  noHint(cuNote, doc, "other plain");
});

test("cu16: a model listed in computer_use_models shows no hint", async () => {
  const { doc, cuNote } = await cu5Mount({
    model: "custom/listed-cu",
    computerUseModels: ["custom/listed-cu"],
  });
  noHint(cuNote, doc, "computer-use model");
});

test("cu16: a live model entry with image input shows no hint, and neither does a plain one next to it", async () => {
  const { doc, cuNote, pick } = await cu5Mount({
    model: "custom/vision-input",
    liveModels: [
      { id: "custom/vision-input", label: "Vision Input", input: ["text", "image"] },
      { id: "custom/vision-modalities", label: "Vision Modalities", input_modalities: ["text", "image"] },
      { id: "deepseek/deepseek-v4-flash-0731", label: "DeepSeek V4 Flash" },
    ],
  });
  noHint(cuNote, doc, "image input");
  pick("custom/vision-modalities");
  noHint(cuNote, doc, "image modalities");
  pick("deepseek/deepseek-v4-flash-0731");
  noHint(cuNote, doc, "plain");
});

test("cu5 (Cheng Q7): SAMPLE_WELCOME.providers has no deepseek provider", () => {
  assert.equal(welcomeMod.SAMPLE_WELCOME.providers.some((p) => p.id === "deepseek"), false);
});

// ---- v1.4.0 cu8e (design 6.2; 11b Q4, Q8): "Apps Kheira may use on this machine", each with Ask again ----

const APPS_TITLE = "Apps Kheira may use on this machine";
const APPS_EMPTY = "No app is always allowed. Kheira asks in the mission chat the first time it uses an app.";
const APPS_NOTE = "Ask again means Kheira asks you in the chat next time. Using the real mouse and keyboard is asked once per mission and is not listed here.";
const NOTEPAD_ROW = { app_id: "aumid:microsoft.windowsnotepad_8wekyb3d8bbwe!app", name: "Notepad", kind: "aumid", since: "2026-12-20T12:00:00.000Z" };
const PAINT_ROW = { app_id: "exe:c:\\tools\\paint.exe", name: "Paint", kind: "exe", since: "2026-12-21T12:00:00.000Z" };

function makeAppsDom() {
  const { doc, root } = makeWelcomeDom();
  const form = doc.getElementById("welcome-form");
  const make = (tag, id, cls = "") => {
    const el = doc.createElement(tag);
    el.id = id;
    if (cls) el.className = cls;
    return el;
  };
  const section = make("div", "desktop-apps-section", "field desktop-apps-box");
  section.hidden = true; // like welcome.html: hidden until the page knows
  const title = make("label", "desktop-apps-title");
  const list = make("ul", "desktop-apps-list", "desktop-apps-list");
  const empty = make("p", "desktop-apps-empty", "field-hint");
  const note = make("p", "desktop-apps-note", "field-hint");
  section.append(title, list, empty, note);
  form.append(section);
  return { doc, root };
}

const SETTINGS_FLOW = () => ({ "GET /mission/api/flow": () => ({ status: 200, body: { step: "operate", setup_complete: true, welcome_done: true } }) });
const rowsOf = (doc) => doc.getElementById("desktop-apps-list").children;
const askAgainOf = (row) => row.children.find((c) => c.textContent === "Ask again");

test("cu8e: welcome.html carries the Apps section, hidden at first, with the plain words and no add control", () => {
  const html = readFileSync(new URL("./welcome.html", import.meta.url), "utf8");
  assert.match(html, /id="desktop-apps-section"[^>]*\bhidden\b/);
  assert.ok(html.includes(APPS_TITLE));
  assert.ok(html.includes(APPS_NOTE), "the line under the list");
  assert.ok(html.indexOf("isolation-section") < html.indexOf("desktop-apps-section"), "under the isolation box");
  assert.ok(html.indexOf("desktop-apps-section") < html.indexOf('id="continue-btn"'));
  assert.doesNotMatch(html.slice(html.indexOf("desktop-apps-section"), html.indexOf('<div class="save-row">')), /<button|<input|<select/i, "no control in the markup: an app is only ever allowed in the mission chat; the buttons are Ask again, made per row");
  const css = readFileSync(new URL("./welcome.css", import.meta.url), "utf8");
  assert.match(css, /\.desktop-apps-list/);
});

test("cu8e: in settings mode every Always app is shown with its name, its date and an Ask again button; the title and the note are plain words", async () => {
  const { doc, root } = makeAppsDom();
  const { fetch, calls } = makeFakeFetch({ ...BASE_ROUTES(), ...SETTINGS_FLOW(), "GET /mission/api/desktop/apps": () => ({ status: 200, body: { apps: [NOTEPAD_ROW, PAINT_ROW] } }) });
  const ctrl = mountWelcome(root, { doc, fetch, navigate: () => {} });
  await ctrl.ready;
  assert.equal(doc.getElementById("desktop-apps-section").hidden, false);
  assert.equal(doc.getElementById("desktop-apps-title").textContent, APPS_TITLE);
  assert.equal(doc.getElementById("desktop-apps-note").textContent, APPS_NOTE);
  assert.equal(doc.getElementById("desktop-apps-empty").hidden, true);
  const rows = rowsOf(doc);
  assert.equal(rows.length, 2);
  assert.match(rows[0].textContent, /^Notepad \(always allowed since 20 Dec\)Ask again$/);
  assert.match(rows[1].textContent, /^Paint \(always allowed since 21 Dec\)Ask again$/);
  assert.ok(askAgainOf(rows[0]) && askAgainOf(rows[1]));
  assert.equal(calls.filter((c) => c.url === "/mission/api/desktop/apps").length, 1);
  assert.deepEqual(calls.filter((c) => c.method !== "GET"), [], "reading the list changes nothing");
});

test("cu8e: Ask again POSTs forget for that app only, then redraws from the answer (one press, no confirm step)", async () => {
  const { doc, root } = makeAppsDom();
  const { fetch, calls } = makeFakeFetch({
    ...BASE_ROUTES(),
    ...SETTINGS_FLOW(),
    "GET /mission/api/desktop/apps": () => ({ status: 200, body: { apps: [NOTEPAD_ROW, PAINT_ROW] } }),
    "POST /mission/api/desktop/apps/forget": () => ({ status: 200, body: { apps: [PAINT_ROW] } }),
  });
  const ctrl = mountWelcome(root, { doc, fetch, navigate: () => {} });
  await ctrl.ready;
  askAgainOf(rowsOf(doc)[0]).dispatch("click");
  await ctrl.desktopAppsReady();
  const posts = calls.filter((c) => c.method === "POST" && c.url.startsWith("/mission/api/desktop/"));
  assert.deepEqual(posts, [{ method: "POST", url: "/mission/api/desktop/apps/forget", body: { app_id: NOTEPAD_ROW.app_id } }]);
  const rows = rowsOf(doc);
  assert.equal(rows.length, 1);
  assert.match(rows[0].textContent, /^Paint /);
});

test("cu8e: Ask again of the last app leaves the empty words", async () => {
  const { doc, root } = makeAppsDom();
  const { fetch } = makeFakeFetch({
    ...BASE_ROUTES(),
    ...SETTINGS_FLOW(),
    "GET /mission/api/desktop/apps": () => ({ status: 200, body: { apps: [NOTEPAD_ROW] } }),
    "POST /mission/api/desktop/apps/forget": () => ({ status: 200, body: { apps: [] } }),
  });
  const ctrl = mountWelcome(root, { doc, fetch, navigate: () => {} });
  await ctrl.ready;
  askAgainOf(rowsOf(doc)[0]).dispatch("click");
  await ctrl.desktopAppsReady();
  assert.equal(rowsOf(doc).length, 0);
  assert.equal(doc.getElementById("desktop-apps-empty").hidden, false);
  assert.equal(doc.getElementById("desktop-apps-empty").textContent, APPS_EMPTY);
  assert.equal(doc.getElementById("desktop-apps-section").hidden, false);
});

test("cu8e: an empty list shows the words, not a blank box", async () => {
  const { doc, root } = makeAppsDom();
  const { fetch } = makeFakeFetch({ ...BASE_ROUTES(), ...SETTINGS_FLOW(), "GET /mission/api/desktop/apps": () => ({ status: 200, body: { apps: [] } }) });
  const ctrl = mountWelcome(root, { doc, fetch, navigate: () => {} });
  await ctrl.ready;
  assert.equal(doc.getElementById("desktop-apps-section").hidden, false);
  assert.equal(doc.getElementById("desktop-apps-empty").hidden, false);
  assert.equal(doc.getElementById("desktop-apps-empty").textContent, APPS_EMPTY);
  assert.equal(rowsOf(doc).length, 0);
});

test("cu8e: a 404 (this machine has no desktop) hides the section", async () => {
  const { doc, root } = makeAppsDom();
  const { fetch } = makeFakeFetch({ ...BASE_ROUTES(), ...SETTINGS_FLOW() }); // the fake answers 404 for the unknown GET
  const ctrl = mountWelcome(root, { doc, fetch, navigate: () => {} });
  await ctrl.ready;
  assert.equal(doc.getElementById("desktop-apps-section").hidden, true);
  assert.equal(rowsOf(doc).length, 0);
});

test("cu8e: during first setup the section stays hidden and the list is not even asked for", async () => {
  const { doc, root } = makeAppsDom();
  const { fetch, calls } = makeFakeFetch({ ...BASE_ROUTES(), "GET /mission/api/desktop/apps": () => ({ status: 200, body: { apps: [NOTEPAD_ROW] } }) });
  const ctrl = mountWelcome(root, { doc, fetch, navigate: () => {} });
  await ctrl.ready;
  assert.equal(doc.getElementById("desktop-apps-section").hidden, true);
  assert.equal(calls.some((c) => c.url.startsWith("/mission/api/desktop/")), false);
});

test("cu8e: if Ask again fails the row stays, the owner is told in plain words, and the list is read again", async () => {
  const { doc, root } = makeAppsDom();
  let gets = 0;
  const { fetch } = makeFakeFetch({
    ...BASE_ROUTES(),
    ...SETTINGS_FLOW(),
    "GET /mission/api/desktop/apps": () => (gets++, { status: 200, body: { apps: [NOTEPAD_ROW] } }),
    "POST /mission/api/desktop/apps/forget": () => ({ status: 500, body: { error: { code: "E_INTERNAL", message: "disk is full" } } }),
  });
  const ctrl = mountWelcome(root, { doc, fetch, navigate: () => {} });
  await ctrl.ready;
  askAgainOf(rowsOf(doc)[0]).dispatch("click");
  await ctrl.desktopAppsReady();
  assert.equal(rowsOf(doc).length, 1);
  assert.match(doc.getElementById("welcome-error").textContent, /Kheira could not do that|disk is full/);
  assert.equal(gets, 2);
});

test("cu8e: names from the machine are shown as text only (no markup is built from them)", async () => {
  const { doc, root } = makeAppsDom();
  const evil = { ...NOTEPAD_ROW, name: "<img src=x onerror=alert(1)>" };
  const { fetch } = makeFakeFetch({ ...BASE_ROUTES(), ...SETTINGS_FLOW(), "GET /mission/api/desktop/apps": () => ({ status: 200, body: { apps: [evil] } }) });
  const ctrl = mountWelcome(root, { doc, fetch, navigate: () => {} });
  await ctrl.ready;
  assert.ok(rowsOf(doc)[0].textContent.startsWith("<img src=x onerror=alert(1)> (always allowed since"));
});

// ---- v1.4.0 cu17b (Cheng 21 Dec): the Claude list is what Claude Code answers; no name is written in this page ----

const CU17B_PROVIDER = { id: "claude", label: "Claude Code (subscription)", base_url: "https://api.anthropic.com", api: "anthropic-messages", key_header: "", key_scheme: "", models: [] };
const CU17B_LIVE = [
  { id: "claude-opus-5-5", label: "Opus (claude-opus-5-5)", reasoning: true },
  { id: "claude-haiku-4-5-20251001", label: "Haiku 4.5 (claude-haiku-4-5-20251001)", reasoning: true },
];
const CU17B_NO_LIST = "Claude Code did not answer with its model list, so no list is shown.";
const cu17bLive = () => ({ status: 200, body: { provider: "claude", source: "live", fetched_at: "2026-12-21T00:00:00Z", message: "", models: CU17B_LIVE } });

async function cu17bMount({ model = "claude-opus-5-5", models = cu17bLive } = {}) {
  const { doc, root } = makeModelDom();
  const { fetch, calls } = makeFakeFetch({
    ...BASE_ROUTES(),
    ...SETTINGS_FLOW(),
    "GET /mission/api/welcome": () => ({ status: 200, body: { name: "Ada", provider: "claude", model, done: true, providers: [...SAMPLE_PROVIDERS, CU17B_PROVIDER], reasoning_efforts: {}, reasoning_unknown: "" } }),
    "GET /mission/api/welcome/models?provider=claude": (...a) => models(...a),
    "GET /mission/api/welcome/claude/status": () => ({ status: 200, body: { state: "ready", line: "Ready", hint: "" } }),
    "POST /ops/setup/provider": () => ({ status: 200, body: { ok: true } }),
    "PUT /mission/api/welcome": (body) => ({ status: 200, body: { name: "Ada", provider: "claude", model: body.model } }),
  });
  const ctrl = mountWelcome(root, { doc, fetch, navigate: () => {}, nousPollMs: 0, timers: makeFakeTimers(), win: makeFakeWindow() });
  await ctrl.ready;
  await ctrl.modelsReady();
  const el = (id) => doc.getElementById(id);
  const provider = async (id) => {
    el("provider").value = id;
    el("provider").dispatch("change");
    await ctrl.modelsReady();
  };
  return { ctrl, calls, el, provider, options: () => el("model").children.map((o) => o.value) };
}

test("Welcome claude provider models come from the live list", async () => {
  const { el, options } = await cu17bMount();
  assert.deepEqual(options(), ["claude-opus-5-5", "claude-haiku-4-5-20251001", OTHER_MODEL_VALUE]);
  assert.equal(el("model").children[0].textContent, "Opus (claude-opus-5-5)");
  assert.equal(el("model").value, "claude-opus-5-5");
  assert.match(el("model-note").textContent, /^2 models from Claude Code/);
});

test("cu17b: a model the live list says can reason gets the effort choice, and the pick is sent", async () => {
  const { ctrl, calls } = await cu17bMount();
  assert.deepEqual(ctrl.state().efforts, { "claude-opus-5-5": "", "claude-haiku-4-5-20251001": "" });
  await ctrl.submit();
  const put = calls.find((c) => c.method === "PUT");
  assert.deepEqual([put.body.model, put.body.reasoning_effort], ["claude-opus-5-5", ""]);
});

test("no Claude name is hand-written in welcome.mjs", () => {
  const src = readFileSync(new URL("./welcome.mjs", import.meta.url), "utf8");
  assert.deepEqual(src.match(/claude-(?:opus|sonnet|haiku|fable|mythos)[\w.[\]-]*|Claude (?:Opus|Sonnet|Haiku|Fable|Mythos)[ \d.]*/gi) ?? [], []);
  assert.deepEqual(welcomeMod.SAMPLE_WELCOME.providers.flatMap((p) => p.models).filter((m) => /claude/i.test(m.id)), []);
});

test("list-unavailable shows no list and no pinned names", async () => {
  const said = "Claude Code did not answer with its model list (it is not installed on this machine), so no list is shown.";
  const failures = [
    ["the node says why", () => ({ status: 200, body: { provider: "claude", source: "none", fetched_at: null, message: said, models: [] } }), said],
    ["an error answer", () => ({ status: 500, body: { error: { message: "boom" } } }), CU17B_NO_LIST],
    ["no answer at all", () => { throw new Error("offline"); }, CU17B_NO_LIST],
  ];
  for (const [name, models, note] of failures) {
    const { el, options } = await cu17bMount({ models });
    assert.deepEqual(options(), [OTHER_MODEL_VALUE], name);
    assert.equal(el("model-note").textContent, note, name);
    assert.deepEqual([el("model").value, el("model-other").value], [OTHER_MODEL_VALUE, "claude-opus-5-5"], `${name}: the saved model stays`);
  }
  // a list that worked before is taken away when Claude Code stops answering
  let up = true;
  const page = await cu17bMount({ models: () => (up ? cu17bLive() : { status: 500, body: {} }) });
  assert.equal(page.options().length, 3);
  up = false;
  await page.provider("nous");
  await page.provider("claude");
  assert.deepEqual(page.options(), [OTHER_MODEL_VALUE]);
  assert.equal(page.el("model-note").textContent, CU17B_NO_LIST);
});

test("saved model missing from the list is kept", async () => {
  // matchStaleModel would turn the first one into the listed claude-haiku-4-5-20251001
  for (const model of ["claude-haiku-4-5", "claude-opus-5-5[1m]", "claude-opus-5.5"]) {
    const { ctrl, calls, el } = await cu17bMount({ model });
    const line = `${model} is no longer in Claude's list; choose again`;
    const shown = () => [el("model").value, el("model-other").value, el("model-other").hidden, el("model-note").textContent.startsWith(line)];
    assert.deepEqual(shown(), [OTHER_MODEL_VALUE, model, false, true], `${model}: note is "${el("model-note").textContent}"`);
    assert.equal(await ctrl.submit(), true);
    assert.equal(calls.find((c) => c.method === "POST" && c.url === "/ops/setup/provider").body.model, model);
    assert.equal(calls.find((c) => c.method === "PUT").body.model, model, "Save sends the kept model");
    assert.deepEqual(shown(), [OTHER_MODEL_VALUE, model, false, true], "the line stays after a save");
    // the line is about the saved model only: it goes when the owner chooses a listed one
    el("model").value = "claude-opus-5-5";
    el("model").dispatch("change");
    assert.doesNotMatch(el("model-note").textContent, /no longer/);
  }
});
