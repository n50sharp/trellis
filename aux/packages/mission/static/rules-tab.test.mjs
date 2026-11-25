// T184 DOM-free & FakeDocument tests for rules-tab.mjs and rules.css (run through src/rules/rules-tab.static.test.ts).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { FakeDocument } from "../src/kanban/fakedom.ts";
import { registerAuditTab } from "./audit-tab.mjs";
import {
  buildRuleRowFromForm,
  buildRulesModel,
  describeRule,
  registerRulesTab,
  renderRules,
  sortVersionsNewestFirst,
} from "./rules-tab.mjs";
import { registerBuiltinTabs } from "./tabs-builtin.mjs";
import { createTabRegistry } from "./tabs.mjs";

function jsonResponse(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  };
}

function flushMicrotasks() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

test("rules-tab.mjs never uses innerHTML or HTML sinks, and rules.css uses ember tokens without page background", () => {
  const src = readFileSync(new URL("./rules-tab.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(src, /innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
  assert.doesNotMatch(src, /STUB\(T184\)/);
  assert.match(src, /\.textContent\b/);

  const css = readFileSync(new URL("./rules.css", import.meta.url), "utf8");
  assert.match(css, /var\(--/);
  assert.equal(/\b(?:html|body)[^{]*\{[^}]*\bbackground(?:-color|-image)?\s*:/i.test(css), false);
});

test("registerRulesTab registers Rules on page after Audit", () => {
  const r = createTabRegistry();
  registerBuiltinTabs(r.registerTab);
  registerAuditTab(r.registerTab);
  registerRulesTab(r.registerTab);

  const pageTabs = r.tabsFor("page");
  const ids = pageTabs.map((t) => t.id);
  const auIdx = ids.indexOf("audit");
  const ruIdx = ids.indexOf("rules");
  assert.ok(auIdx >= 0, "audit tab present");
  assert.ok(ruIdx > auIdx, "rules tab ordered after audit");
  assert.equal(pageTabs[ruIdx].label, "Rules");
  assert.deepEqual(pageTabs[ruIdx].surfaces, ["page"]);
});

test("buildRulesModel builds plain sentences, tooltips, and behind-machines summary from GET /mission/api/rules", () => {
  const payload = {
    current: {
      version: "3",
      hash: "sha256:v3",
      by: "human:alice",
      at: "2026-11-25T10:00:00Z",
    },
    draft: {
      rows: [
        {
          id: "deny-example-net",
          effect: "forbid",
          who: { any_agent: true },
          kind: "endpoint",
          endpoint: { host: "*.example.test" },
        },
        {
          id: "allow-src-read",
          effect: "permit",
          who: { agent: "coder" },
          kind: "path",
          path: { actions: ["fs.read", "fs.write"], prefix: "/workspace/src" },
        },
      ],
      raw: "",
      updated_by: "human:alice",
      updated_at: "2026-11-25T10:05:00Z",
    },
    versions: [
      { version: "0", hash: "sha256:v0", by: "system", at: "2026-11-25T08:00:00Z" },
      { version: "3", hash: "sha256:v3", by: "human:alice", at: "2026-11-25T10:00:00Z" },
      { version: "2", hash: "sha256:v2", by: "human:bob", at: "2026-11-25T09:00:00Z" },
    ],
    nodes: [
      { node: "overlord-1", version: "3", hash: "sha256:v3", result: "applied", at: "2026-11-25T10:00:01Z", on_latest: true },
      { node: "minion-a", version: "2", hash: "sha256:v2", result: "applied", at: "2026-11-25T09:00:01Z", on_latest: false },
      { node: "minion-b", version: null, hash: null, result: null, at: null, on_latest: false },
    ],
  };

  const model = buildRulesModel(payload);
  assert.equal(model.behindNodes.length, 2);
  assert.deepEqual(model.behindNodes.map((n) => n.node), ["minion-a", "minion-b"]);
  assert.match(model.behindSummary, /2 machines not on the latest rules/);
  assert.match(model.behindSummary, /minion-a/);
  assert.match(model.behindSummary, /minion-b/);

  assert.equal(model.rules.length, 2);
  assert.equal(model.rules[0].id, "deny-example-net");
  assert.equal(model.rules[0].sentence, "No agent may reach *.example.test");
  assert.equal(model.rules[1].sentence, "Agent coder may read or write files under /workspace/src");
  assert.deepEqual(sortVersionsNewestFirst(payload.versions).map((v) => v.version), ["3", "2", "0"]);
});

test("buildRuleRowFromForm produces the right RuleRow for every kind", () => {
  const pathRow = buildRuleRowFromForm({
    id: "r-path",
    effect: "permit",
    whoType: "any_agent",
    kind: "path",
    pathActions: ["fs.read", "fs.write"],
    pathPrefix: "/work",
  });
  assert.deepEqual(pathRow, {
    id: "r-path",
    effect: "permit",
    who: { any_agent: true },
    kind: "path",
    path: { actions: ["fs.read", "fs.write"], prefix: "/work" },
  });

  const binRow = buildRuleRowFromForm({
    id: "r-bin",
    effect: "forbid",
    whoType: "agent",
    whoValue: "builder",
    kind: "binary",
    binaryArgv: "rm -rf /",
  });
  assert.deepEqual(binRow, {
    id: "r-bin",
    effect: "forbid",
    who: { agent: "builder" },
    kind: "binary",
    binary: { argv_prefix: ["rm", "-rf", "/"] },
  });

  const netRow = buildRuleRowFromForm({
    id: "r-net",
    effect: "forbid",
    whoType: "any_agent",
    kind: "endpoint",
    endpointHost: "*.example.test",
    endpointPort: "443",
  });
  assert.deepEqual(netRow, {
    id: "r-net",
    effect: "forbid",
    who: { any_agent: true },
    kind: "endpoint",
    endpoint: { host: "*.example.test", port: 443 },
  });

  const pkgRow = buildRuleRowFromForm({
    id: "r-pkg",
    effect: "permit",
    whoType: "plugin",
    whoValue: "py",
    kind: "package",
    packageManagerVerb: "pip install",
    packageName: "requests",
  });
  assert.deepEqual(pkgRow, {
    id: "r-pkg",
    effect: "permit",
    who: { plugin: "py" },
    kind: "package",
    package: { manager_verb: "pip install", name: "requests" },
  });

  const opRow = buildRuleRowFromForm({
    id: "r-op",
    effect: "permit",
    whoType: "any_agent",
    kind: "operation",
    operationActions: "app.act, fs.read",
    operationClass: "write",
  });
  assert.deepEqual(opRow, {
    id: "r-op",
    effect: "permit",
    who: { any_agent: true },
    kind: "operation",
    operation: { actions: ["app.act", "fs.read"], class: "write" },
  });

  const scopeRow = buildRuleRowFromForm({
    id: "r-scope",
    effect: "permit",
    whoType: "agent",
    whoValue: "runner",
    kind: "scope",
    riskMax: "2",
  });
  assert.deepEqual(scopeRow, {
    id: "r-scope",
    effect: "permit",
    who: { agent: "runner" },
    kind: "scope",
    risk_max: 2,
  });
  assert.equal(describeRule(scopeRow), "Agent runner may act at risk <= 2");
});

test("renderRules: Check renders flipped cases, Publish stays disabled until clean Check and posts compiled bundle", async () => {
  const doc = new FakeDocument();
  const root = doc.createElement("div");
  doc.body.append(root);

  const calls = [];
  let checkPass = false;

  const fakeFetch = async (url, init = {}) => {
    calls.push({ url, method: init.method ?? "GET", body: init.body ? JSON.parse(init.body) : null });
    if (url === "/mission/api/rules" && (!init.method || init.method === "GET")) {
      return jsonResponse(200, {
        current: { version: "1", hash: "sha256:v1", by: "human:alice", at: "2026-11-25T09:00:00Z" },
        draft: {
          rows: [
            {
              id: "r1",
              effect: "forbid",
              who: { any_agent: true },
              kind: "endpoint",
              endpoint: { host: "*.example.test" },
            },
          ],
          raw: "",
          updated_by: "human:alice",
          updated_at: "2026-11-25T09:05:00Z",
        },
        versions: [{ version: "1", hash: "sha256:v1", by: "human:alice", at: "2026-11-25T09:00:00Z" }],
        nodes: [
          { node: "overlord-1", version: "1", hash: "sha256:v1", result: "applied", at: "2026-11-25T09:00:01Z", on_latest: true },
          { node: "minion-1", version: "0", hash: "sha256:v0", result: "applied", at: "2026-11-25T08:00:01Z", on_latest: false },
        ],
      });
    }
    if (url === "/mission/api/rules/draft" && init.method === "PUT") {
      return jsonResponse(200, { ok: true, cedar: '@id("rule-r1")\nforbid (principal is Agent, action == Action::"net.request", resource is Resource);', errors: [] });
    }
    if (url === "/mission/api/rules/check" && init.method === "POST") {
      if (!checkPass) {
        return jsonResponse(200, {
          ok: false,
          errors: [],
          golden: {
            passed: 71,
            total: 72,
            flipped: [{ name: "write-outside-workspace", expected: "forbid", got: "permit" }],
          },
        });
      }
      return jsonResponse(200, {
        ok: true,
        errors: [],
        golden: { passed: 72, total: 72, flipped: [] },
      });
    }
    if (url === "/canvas/policy/publish" && init.method === "POST") {
      return jsonResponse(200, {
        ok: true,
        version: "2",
        hash: "sha256:v2",
        golden: { passed: 72, total: 72, flipped: [] },
        sent_to: ["minion-1"],
      });
    }
    throw new Error(`unexpected fetch: ${init.method ?? "GET"} ${url}`);
  };

  renderRules(root, { fetch: fakeFetch });
  await flushMicrotasks();

  // Rule sentence + tooltip
  const ruleTextEl = root.querySelector(".rules-row-sentence");
  assert.ok(ruleTextEl);
  assert.equal(ruleTextEl.textContent, "No agent may reach *.example.test");
  assert.equal(ruleTextEl.getAttribute("title"), "r1");

  // Machines behind
  const behindEl = root.querySelector(".rules-behind");
  assert.ok(behindEl);
  assert.match(behindEl.textContent, /1 machine not on the latest rules/);
  assert.match(behindEl.textContent, /minion-1/);

  // Publish initially disabled
  const publishBtn = root.querySelector('[data-action="publish"]');
  const checkBtn = root.querySelector('[data-action="check"]');
  assert.ok(publishBtn);
  assert.ok(checkBtn);
  assert.equal(publishBtn.disabled, true);

  // Run failing Check -> flipped case rendered, Publish stays disabled
  checkBtn.click();
  await flushMicrotasks();
  const checkBox = root.querySelector(".rules-check-result");
  assert.ok(checkBox);
  assert.match(checkBox.textContent, /write-outside-workspace/);
  assert.match(checkBox.textContent, /forbid/);
  assert.match(checkBox.textContent, /permit/);
  assert.equal(publishBtn.disabled, true);

  // Run clean Check -> Publish enabled, clicking Publish posts compiled bundle
  checkPass = true;
  checkBtn.click();
  await flushMicrotasks();
  assert.equal(publishBtn.disabled, false);

  publishBtn.click();
  await flushMicrotasks();
  const pubCall = calls.find((c) => c.url === "/canvas/policy/publish");
  assert.ok(pubCall, "POST /canvas/policy/publish called");
  assert.match(pubCall.body.policies, /@id\("rule-r1"\)/);
  assert.equal(root.innerHTMLWrites ?? 0, 0);
});

test("renderRules: Roll back posts version files with rollback_of in one click, and Diff compares two versions", async () => {
  const doc = new FakeDocument();
  const root = doc.createElement("div");
  doc.body.append(root);

  const calls = [];
  const fakeFetch = async (url, init = {}) => {
    calls.push({ url, method: init.method ?? "GET", body: init.body ? JSON.parse(init.body) : null });
    if (url === "/mission/api/rules" && (!init.method || init.method === "GET")) {
      return jsonResponse(200, {
        current: { version: "2", hash: "sha256:v2", by: "human:alice", at: "2026-11-25T10:00:00Z" },
        draft: null,
        versions: [
          { version: "1", hash: "sha256:v1", by: "human:alice", at: "2026-11-25T09:00:00Z" },
          { version: "2", hash: "sha256:v2", by: "human:alice", at: "2026-11-25T10:00:00Z" },
        ],
        nodes: [],
      });
    }
    if (url === "/mission/api/rules/versions/1") {
      return jsonResponse(200, {
        version: "1",
        files: { schema: "schema-v1", policies: "policies-v1", golden: "[]" },
      });
    }
    if (url === "/mission/api/rules/diff?from=1&to=2") {
      return jsonResponse(200, {
        from: "1",
        to: "2",
        lines: [
          { op: "-", text: "forbid-old" },
          { op: "+", text: "permit-new" },
        ],
      });
    }
    if (url === "/canvas/policy/publish" && init.method === "POST") {
      return jsonResponse(200, { ok: true, version: "3", hash: "sha256:v3", golden: { passed: 72, total: 72, flipped: [] }, sent_to: [] });
    }
    throw new Error(`unexpected fetch: ${init.method ?? "GET"} ${url}`);
  };

  renderRules(root, { fetch: fakeFetch });
  await flushMicrotasks();

  const diffBtn = root.querySelector('[data-action="diff"]');
  assert.ok(diffBtn);
  diffBtn.click();
  await flushMicrotasks();
  const diffView = root.querySelector(".rules-diff");
  assert.ok(diffView);
  assert.match(diffView.textContent, /- forbid-old/);
  assert.match(diffView.textContent, /\+ permit-new/);

  const rollbackBtn = root.querySelector('[data-rollback-version="1"]');
  assert.ok(rollbackBtn);
  rollbackBtn.click();
  await flushMicrotasks();

  const pubCall = calls.find((c) => c.url === "/canvas/policy/publish");
  assert.ok(pubCall);
  assert.equal(pubCall.body.rollback_of, "1");
  assert.equal(pubCall.body.policies, "policies-v1");
  assert.equal(pubCall.body.schema, "schema-v1");
});
