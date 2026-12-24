// T166 DOM-free & FakeDocument tests for audit-tab.mjs and audit.css (run by the static glob in package.json).
import assert from "node:assert/strict";
import { test } from "node:test";
import { FakeDocument, fakeLocation } from "../src/kanban/fakedom.ts";
import { AUDIT_CATEGORIES, buildAuditExportLinks, buildAuditQuery, buildAuditTableModel, formatVerifiedLine, goalRowWords, registerAuditTab, renderAudit, shortHash } from "./audit-tab.mjs";
import { registerBuiltinTabs } from "./tabs-builtin.mjs";
import { createTabRegistry } from "./tabs.mjs";
import http from "node:http";
import { handleAudit } from "../src/trust/audit.ts";
import { jsonResponse, tick as flushMicrotasks } from "./test-kit.mjs";

test("registerAuditTab registers Audit on page after Findings", () => {
  const r = createTabRegistry();
  registerBuiltinTabs(r.registerTab);
  registerAuditTab(r.registerTab);

  const pageTabs = r.tabsFor("page");
  const ids = pageTabs.map((t) => t.id);
  const apIdx = ids.indexOf("findings");
  const auIdx = ids.indexOf("audit");
  assert.ok(apIdx >= 0, "findings tab present");
  assert.ok(auIdx > apIdx, "audit tab ordered after findings");
  assert.equal(pageTabs[auIdx].label, "Audit");
  assert.deepEqual(pageTabs[auIdx].surfaces, ["page"]);
});

test("buildAuditTableModel builds newest-first rows, short hash (12 hex), node, actor, mode and rule", () => {
  const fakeAnswer = {
    mission_id: "m-1",
    verified: { ok: true, head_seq: 42, checked_at: "2026-11-25T08:00:05.000Z" },
    has_more: false,
    rows: [
      {
        category: "observations",
        ts: "2026-11-25T08:00:01.000Z",
        seq: 10,
        node_id: "ryzen",
        imported: true,
        actor: "agent:ryzen",
        kind: "pane_observed",
        summary: "pane observed: pane_id p1",
        hash: "abcdef0123456789abcdef0123456789",
      },
      {
        category: "executions",
        ts: "2026-11-25T08:00:04.000Z",
        seq: 12,
        node_id: "",
        imported: false,
        actor: "human:ngom",
        kind: "pane_action",
        summary: "pane action: click Submit",
        mode: "supervisor",
        mode_rule: "sop:routine-check",
        hash: "11223344556677889900aabbccddeeff",
      },
    ],
  };

  const model = buildAuditTableModel(fakeAnswer, { categories: AUDIT_CATEGORIES });
  assert.equal(model.verified.ok, true);
  assert.match(model.verified.text, /^Ledger chain verified at .* \(head 42\)$/);
  assert.equal(model.rows.length, 2);

  // Newest first
  assert.equal(model.rows[0].seq, 12);
  assert.equal(model.rows[0].node, "overlord");
  assert.equal(model.rows[0].actor, "human:ngom");
  assert.equal(model.rows[0].mode, "supervisor");
  assert.equal(model.rows[0].modeRule, "sop:routine-check");
  assert.equal(model.rows[0].shortHash, "112233445566");
  assert.equal(model.rows[0].fullHash, "11223344556677889900aabbccddeeff");

  assert.equal(model.rows[1].seq, 10);
  assert.equal(model.rows[1].node, "ryzen");
  assert.equal(model.rows[1].shortHash, "abcdef012345");
  assert.deepEqual(shortHash("0123456789abcdef"), { short: "0123456789ab", full: "0123456789abcdef" });

  // Category filter removes non-matching rows
  const onlyOrders = buildAuditTableModel(fakeAnswer, { categories: ["executions"] });
  assert.equal(onlyOrders.rows.length, 1);
  assert.equal(onlyOrders.rows[0].category, "executions");
});

test("formatVerifiedLine handles ok and failed states", () => {
  const ok = formatVerifiedLine({ ok: true, head_seq: 99, checked_at: "2026-11-25T08:00:05.000Z" });
  assert.equal(ok.ok, true);
  assert.match(ok.text, /^Ledger chain verified at .* \(head 99\)$/);

  const fail = formatVerifiedLine({ ok: false, head_seq: 99, checked_at: "2026-11-25T08:00:05.000Z" });
  assert.equal(fail.ok, false);
  assert.match(fail.text, /failed.*head 99/i);
});

test("buildAuditQuery and buildAuditExportLinks carry category and time range filters", () => {
  const nowMs = Date.parse("2026-11-25T10:30:00.000Z");

  // All categories + mission range -> no category or since params
  const allUrl = buildAuditQuery("m-1", { categories: AUDIT_CATEGORIES, range: "mission" }, { nowMs });
  assert.equal(allUrl, "/mission/api/m-1/audit");

  // Single category + last hour
  const oneUrl = buildAuditQuery("m-1", { categories: ["overrides"], range: "hour" }, { nowMs });
  const parsed = new URL(oneUrl, "http://x");
  assert.equal(parsed.pathname, "/mission/api/m-1/audit");
  assert.equal(parsed.searchParams.get("category"), "overrides");
  assert.equal(parsed.searchParams.get("since"), "2026-11-25T09:30:00.000Z");

  // Export links carry filters + format=csv / format=json
  const links = buildAuditExportLinks("m-1", { categories: ["executions"], range: "today" }, { nowMs });
  const csvUrl = new URL(links.csv, "http://x");
  const jsonUrl = new URL(links.json, "http://x");
  assert.equal(csvUrl.searchParams.get("format"), "csv");
  assert.equal(csvUrl.searchParams.get("category"), "executions");
  assert.ok(csvUrl.searchParams.get("since"));
  assert.equal(jsonUrl.searchParams.get("format"), "json");
  assert.equal(jsonUrl.searchParams.get("category"), "executions");
  assert.ok(jsonUrl.searchParams.get("since"));

  // Zero categories -> empty export links (never an unfiltered server link)
  assert.deepEqual(buildAuditExportLinks("m-1", { categories: [], range: "mission" }, { nowMs }), {
    csv: "",
    json: "",
  });

  // 2-3 categories without payload -> empty (never silently drops category filter)
  assert.deepEqual(buildAuditExportLinks("m-1", { categories: ["observations", "orders"], range: "mission" }, { nowMs }), {
    csv: "",
    json: "",
  });

  // 2-3 categories with payload -> filtered data: URLs matching the on-screen table
  const multiPayload = {
    mission_id: "m-1",
    verified: { ok: true, head_seq: 3, checked_at: "2026-11-25T10:00:00.000Z" },
    has_more: false,
    rows: [
      { category: "observations", ts: "2026-11-25T10:00:01.000Z", seq: 1, node_id: "ryzen", imported: true, actor: "agent:ryzen", kind: "pane_observed", summary: "obs", hash: "aaa" },
      { category: "orders", ts: "2026-11-25T10:00:02.000Z", seq: 2, node_id: "overlord", imported: false, actor: "human:ngom", kind: "mission_msg", summary: "ord", hash: "bbb" },
      { category: "executions", ts: "2026-11-25T10:00:03.000Z", seq: 3, node_id: "ryzen", imported: true, actor: "agent:ryzen", kind: "pane_action", summary: "exe", hash: "ccc" },
    ],
  };
  const multiLinks = buildAuditExportLinks(
    "m-1",
    { categories: ["observations", "orders"], range: "mission" },
    { nowMs, payload: multiPayload },
  );
  assert.ok(multiLinks.csv.startsWith("data:text/csv;charset=utf-8,"));
  assert.ok(multiLinks.json.startsWith("data:application/json;charset=utf-8,"));
  const decodedCsv = decodeURIComponent(multiLinks.csv.split(",", 2)[1]);
  assert.match(decodedCsv, /orders,.*ord/);
  assert.match(decodedCsv, /observations,.*obs/);
  assert.doesNotMatch(decodedCsv, /executions/);
  const decodedJson = JSON.parse(decodeURIComponent(multiLinks.json.split(",", 2)[1]));
  assert.deepEqual(
    decodedJson.rows.map((r) => r.category),
    ["orders", "observations"],
  );
});

test("renderAudit mounts tab UI, toggles filter chips, updates export links, and shows verified failure in red accent", async () => {
  const requests = [];
  const doc = new FakeDocument();
  const host = doc.createElement("div");

  const fakeFetch = async (url) => {
    requests.push(url);
    return jsonResponse(200, {
      mission_id: "m-1",
      verified: { ok: false, head_seq: 7, checked_at: "2026-11-25T08:00:05.000Z" },
      has_more: false,
      rows: [
        {
          category: "observations",
          ts: "2026-11-25T08:00:01.000Z",
          seq: 5,
          node_id: "ryzen",
          imported: true,
          actor: "agent:ryzen",
          kind: "pane_observed",
          summary: "pane observed: p1",
          hash: "aaaaaaaaaaaaaaaa1111111111111111",
        },
        {
          category: "orders",
          ts: "2026-11-25T08:00:02.000Z",
          seq: 6,
          node_id: "overlord",
          imported: false,
          actor: "human:ngom",
          kind: "mission_msg",
          summary: "mission msg: go",
          mode: "operator",
          hash: "bbbbbbbbbbbbbbbb2222222222222222",
        },
      ],
    });
  };

  const r = createTabRegistry();
  registerBuiltinTabs(r.registerTab);
  registerAuditTab(r.registerTab);
  r.mountTabs(
    host,
    "page",
    { missionId: "m-1", fetch: fakeFetch, EventSource: null },
    { location: fakeLocation("#tab=audit") },
  );

  await flushMicrotasks();

  const panel = host.querySelector("#tab-audit");
  assert.ok(panel.querySelector(".audit-root"));
  const verifiedEl = panel.querySelector(".audit-verified");
  assert.ok(verifiedEl.classList.contains("is-fail"));
  assert.match(verifiedEl.textContent, /head 7/);

  const rows = panel.querySelector("tbody").querySelectorAll("tr");
  assert.equal(rows.length, 2);
  const hashCell = panel.querySelector(".audit-hash");
  assert.equal(hashCell.textContent, "bbbbbbbbbbbb");
  assert.equal(hashCell.getAttribute("title"), "bbbbbbbbbbbbbbbb2222222222222222");

  // Toggle off Observations, Orders -> 2 categories remain -> export links carry only Overrides + Executions (data: URL)
  panel.querySelector('[data-category="observations"]').click();
  panel.querySelector('[data-category="orders"]').click();
  await flushMicrotasks();

  const csvLink = panel.querySelector('[data-export="csv"]');
  const jsonLink = panel.querySelector('[data-export="json"]');
  assert.ok(csvLink.href.startsWith("data:text/csv;charset=utf-8,"));
  assert.ok(jsonLink.href.startsWith("data:application/json;charset=utf-8,"));
  const twoCatJson = JSON.parse(decodeURIComponent(jsonLink.href.split(",", 2)[1]));
  assert.equal(twoCatJson.rows.length, 0);

  // Toggle off Executions -> only Overrides remains -> query carries ?category=overrides
  panel.querySelector('[data-category="executions"]').click();
  await flushMicrotasks();

  assert.match(requests.at(-1), /\/mission\/api\/m-1\/audit\?category=overrides$/);
  assert.match(csvLink.href, /category=overrides/);
  assert.match(csvLink.href, /format=csv/);
  assert.match(jsonLink.href, /category=overrides/);
  assert.match(jsonLink.href, /format=json/);

  // Toggle off Overrides too -> 0 categories -> export links disabled, not unfiltered server URLs
  panel.querySelector('[data-category="overrides"]').click();
  await flushMicrotasks();
  assert.equal(csvLink.href, "#");
  assert.equal(jsonLink.href, "#");
  assert.equal(csvLink.getAttribute("aria-disabled"), "true");
  assert.equal(jsonLink.getAttribute("aria-disabled"), "true");
  assert.ok(csvLink.classList.contains("is-disabled"));
});

test("terminal row renders as one line and filters by kind terminal", async () => {
  const host = new FakeDocument().createElement("div");
  const doc = host.ownerDocument;
  const payload = {
    mission_id: "m-1", verified: { ok: true, head_seq: 3 }, has_more: false,
    rows: [
      { category: "executions", ts: "2026-11-25T10:00:03.000Z", seq: 3, node_id: "box.example.test", kind: "terminal", machine: "box.example.test",
        command: "ls -l", state: "done", decision: "approve", exit_code: 0, bytes: 5, hash: "h3" },
      { category: "orders", ts: "2026-11-25T10:00:01.000Z", seq: 1, node_id: "", kind: "mission_created", summary: "mission created", hash: "h1" },
    ],
  };
  const m = buildAuditTableModel(payload, { categories: AUDIT_CATEGORIES });
  assert.equal(m.rows[0].terminal.line, "box.example.test `ls -l` done exit 0");
  renderAudit(host, { missionId: "m-1", EventSource: null, fetch: async () => jsonResponse(200, payload) });
  await flushMicrotasks();
  assert.equal(host.querySelector("tbody").querySelectorAll("tr").length, 2);
  host.querySelector('[data-kind="terminal"]').click();
  assert.equal(host.querySelector("tbody").querySelectorAll("tr").length, 1);
  assert.match(host.querySelector(".audit-col-what").textContent, /`ls -l` done exit 0/);
  void doc;
});

test("goal check rows read in plain words (D45/D48): owner confirmed, finished by itself, no goals", () => {
  const raw = (kind, actor, summary = "mission goal confirmed: mission_id m1") => ({ category: "orders", ts: "2026-11-30T10:00:00Z", seq: 1, kind, actor, summary, hash: "h" });
  assert.equal(goalRowWords(raw("mission_goal_confirmed", "human:cheng")), "Owner confirmed the goals");
  assert.equal(goalRowWords(raw("mission_goal_confirmed", "overlord")), "Goals met - finished by itself");
  assert.equal(goalRowWords(raw("mission_goal_confirmed", "overlord", "No goals set - finished by itself")), "No goals set - finished by itself");
  assert.equal(goalRowWords(raw("mission_goal_overridden", "human:cheng")), "Owner changed the goal result");
  const model = buildAuditTableModel({
    mission_id: "m1",
    verified: { ok: true, head_seq: 1 },
    rows: [raw("mission_goal_confirmed", "overlord"), { ...raw("pane_action", "agent:x", "pane action"), category: "executions", seq: 2 }],
  });
  assert.deepEqual(model.rows.map((r) => r.what).sort(), ["Goals met - finished by itself", "pane action"]);
  assert.equal(model.rows.find((r) => r.kind === "mission_goal_confirmed").actor, "overlord");
});

// ===== merged from src/trust/audit_v0111.test.ts (v0.11.1 D45/D48) =====
{
// v0.11.1 D45/D48: the goal judgement, the owner's confirm and the owner's override show in the audit (plain words).
// the core stamps principal "aux" on every event the mission service appends over the aux socket; who acted is payload.by
const ev = (seq, kind, payload, principal = kind.startsWith("mission_goal_") ? "aux" : "overlord") =>
  ({ seq, node_id: "n1", ts: new Date(1e12 + seq * 1000).toISOString(), kind, principal, hash: `h${seq}`, imported: 0, payload });

async function audit(events, query = "") {
  const deps = {
    query: async (p) => {
      const kinds = p.types;
      return { events: events.filter((e) => kinds.includes(e.kind)), has_more: false };
    },
    verify: async () => ({ ok: true }),
    head: async () => ({ seq: 9 }),
  };
  const srv = http.createServer((req, res) => void handleAudit(deps, req, res));
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const port = srv.address().port;
  const r = await fetch(`http://127.0.0.1:${port}/mission/api/m1/audit${query}`);
  const body = await r.json();
  srv.close();
  return body;
}

const rows = [{ criterion: 1, text: "report the landing", verdict: "unmet" }];

const evs = [
  ev(1, "mission_goal_judgement", { mission_id: "m1", judgement_id: "j1", criteria: rows, by: "overlord" }),
  ev(2, "mission_goal_overridden", { mission_id: "m1", judgement_id: "j1", criterion: 1, verdict: "met", by: "human:cheng" }),
  ev(3, "mission_goal_confirmed", { mission_id: "m1", judgement_id: "j1", outcome: "done", by: "human:cheng" }),
  ev(4, "mission_goal_confirmed", { mission_id: "m1", judgement_id: "j2", outcome: "done", by: "overlord", note: "all goals met" }),
  ev(5, "mission_goal_confirmed", { mission_id: "m1", judgement_id: "j3", outcome: "done", by: "overlord", note: "no success goals" }),
  ev(6, "mission_goal_confirmed", { mission_id: "m2", judgement_id: "jx", outcome: "done", by: "overlord", note: "all goals met" }),
];

test("goal kinds: judgement and confirm under orders, override under overrides, other missions dropped", async () => {
  const orders = await audit(evs, "?category=orders");
  assert.deepEqual(orders.rows.map((r) => [r.seq, r.kind]).sort(), [[1, "mission_goal_judgement"], [3, "mission_goal_confirmed"], [4, "mission_goal_confirmed"], [5, "mission_goal_confirmed"]]);
  const overrides = await audit(evs, "?category=overrides");
  assert.deepEqual(overrides.rows.map((r) => [r.seq, r.kind, r.category]), [[2, "mission_goal_overridden", "overrides"]]);
  const all = await audit(evs);
  assert.equal(all.rows.length, 5);
});

test("plain words: owner confirmed / goals met finished by itself / no goals; who and when are on the row", async () => {
  const all = await audit(evs);
  const by = (seq) => all.rows.find((r) => r.seq === seq);
  assert.equal(by(3).summary, "Owner confirmed the goals");
  assert.equal(by(3).actor, "human:cheng");
  assert.equal(by(4).summary, "Goals met - finished by itself");
  assert.equal(by(4).actor, "overlord");
  assert.equal(by(5).summary, "No goals set - finished by itself");
  assert.match(by(2).summary, /^Owner changed the goal result/);
  assert.match(by(1).summary, /goals/i);
  assert.doesNotMatch(JSON.stringify(all.rows.map((r) => r.summary)), /mission_goal|_/);
  // the table model keeps those words and the actor and time columns
  const model = buildAuditTableModel({ mission_id: "m1", verified: { ok: true, head_seq: 9 }, rows: all.rows.map((r) => ({ ...r, ts: new Date(1e12 + r.seq * 1000).toISOString() })) });
  const row3 = model.rows.find((r) => r.seq === 3);
  assert.deepEqual([row3.what, row3.actor], ["Owner confirmed the goals", "human:cheng"]);
  assert.ok(row3.time);
});

test("a confirm that ended the mission failed says so", async () => {
  const out = await audit([ev(1, "mission_goal_confirmed", { mission_id: "m1", judgement_id: "j", outcome: "failed", by: "human:cheng" })]);
  assert.equal(out.rows[0].summary, "Owner confirmed the goals (not all met, mission failed)");
});
}

// ===== cu11: desktop rows in Audit table =====
test("cu11: desktop rows list alongside pane_action rows, expose row.desktop (null for non-desktop), render audit fields with short hashes and titles, and never leak raw text", async () => {
  const targetHash = "1".repeat(64);
  const beforeHash = "2".repeat(64);
  const afterHash = "3".repeat(64);
  const payload = {
    mission_id: "m-1",
    verified: { ok: true, head_seq: 12 },
    has_more: false,
    rows: [
      {
        category: "executions",
        ts: "2026-12-20T10:00:01.000Z",
        seq: 10,
        node_id: "ryzen",
        imported: true,
        actor: "agent:a1",
        kind: "pane_action",
        summary: "pane action: click Next",
        hash: "aaaa000011112222",
      },
      {
        category: "executions",
        ts: "2026-12-20T10:00:02.000Z",
        seq: 11,
        node_id: "ryzen",
        imported: true,
        actor: "agent:a1",
        kind: "op_called",
        tier: "UIA",
        app_id: "aumid:microsoft.windowscalculator_8wekyb3d8bbwe!app",
        verb: "click",
        route: "window_message",
        level: 3,
        point: { x: 420, y: 320 },
        target_type: "Button",
        target_name_sha256: targetHash,
        sensitive_class: "none",
        approval_ticket_id: "tkt-42",
        before_shot_sha256: beforeHash,
        after_shot_sha256: afterHash,
        summary: "UIA click",
        hash: "bbbb000011112222",
      },
      {
        category: "executions",
        ts: "2026-12-20T10:00:03.000Z",
        seq: 12,
        node_id: "ryzen",
        imported: true,
        actor: "agent:a1",
        kind: "op_called",
        tier: "UIA",
        app_id: "exe:c:\\windows\\notepad.exe",
        verb: "type",
        route: "uia_pattern",
        level: 4,
        ref: "e3",
        target_type: "Document",
        target_name_sha256: targetHash,
        sensitive_class: "delete",
        approval_ticket_id: "tkt-del-1",
        chars: 14,
        text: "secret-raw-input",
        summary: "UIA type",
        hash: "cccc000011112222",
      },
    ],
  };

  const model = buildAuditTableModel(payload, { categories: AUDIT_CATEGORIES });
  assert.equal(model.rows.length, 3);
  const webRow = model.rows.find((r) => r.seq === 10);
  const pointRow = model.rows.find((r) => r.seq === 11);
  const refRow = model.rows.find((r) => r.seq === 12);
  assert.equal(webRow.desktop, null);
  assert.ok(pointRow.desktop, "point desktop row must expose row.desktop");
  assert.ok(refRow.desktop, "ref desktop row must expose row.desktop");

  const host = new FakeDocument().createElement("div");
  renderAudit(host, { missionId: "m-1", EventSource: null, fetch: async () => jsonResponse(200, payload) });
  await flushMicrotasks();

  const trs = host.querySelector("tbody").querySelectorAll("tr");
  assert.equal(trs.length, 3);
  const text = host.textContent;
  assert.equal(text.includes("secret-raw-input"), false, "rendered DOM must never leak raw typed text");

  for (const expected of [
    "aumid:microsoft.windowscalculator_8wekyb3d8bbwe!app",
    "click",
    "window_message",
    "420",
    "320",
    "Button",
    "tkt-42",
    "exe:c:\\windows\\notepad.exe",
    "type",
    "uia_pattern",
    "e3",
    "Document",
    "delete",
    "tkt-del-1",
    "14",
    targetHash.slice(0, 12),
    beforeHash.slice(0, 12),
    afterHash.slice(0, 12),
  ]) {
    assert.ok(text.includes(expected), `expected rendered Audit DOM to include ${expected}`);
  }

  const withTitle = (full) =>
    host.querySelectorAll(`[title="${full}"]`).length > 0;
  assert.ok(withTitle(targetHash), "expected element with full target_name_sha256 in title");
  assert.ok(withTitle(beforeHash), "expected element with full before_shot_sha256 in title");
  assert.ok(withTitle(afterHash), "expected element with full after_shot_sha256 in title");
});
