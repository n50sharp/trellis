// R84 (v0.11.2): one 'Watch/Learn' button in the browser extension side panel.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  formatWatchLearnTimer,
  isLearnCapReached,
  startWatchLearn,
  stopWatchLearn,
  type ExtLearnStatus,
} from "../src/sidepanel_api.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const sidepanelHtmlPath = path.resolve(__dirname, "../static/sidepanel.html");
const sidepanelTsPath = path.resolve(__dirname, "../src/sidepanel.ts");

test("R84: sidepanel.html has one Watch/Learn button, one skill-name input, one timer, and no Watch me / Learn API buttons", () => {
  const html = fs.readFileSync(sidepanelHtmlPath, "utf8");
  assert.match(html, /id="learn-section"/);
  assert.match(html, /id="rec-name-input"/);
  assert.match(html, /id="watch-learn-btn"[^>]*>Watch\/Learn<\/button>/);
  assert.match(html, /id="learn-timer"/);
  assert.match(html, /id="learn-cap"[^>]*>10 min cap</);
  assert.match(html, /id="learn-approvals"/);

  assert.doesNotMatch(html, /id="rec-btn"/);
  assert.doesNotMatch(html, /id="api-btn"/);
  assert.doesNotMatch(html, /id="rec-timer"/);
  assert.doesNotMatch(html, /id="api-timer"/);
  assert.doesNotMatch(html, /Watch me/);
  assert.doesNotMatch(html, /Learn API/);
  assert.doesNotMatch(html, /Capture data calls \(JSON\)/);
});

test("R84: clicking Watch/Learn starts both rec and api captures for the attached tab", async () => {
  const seen: Array<{ url: string; body: Record<string, unknown> }> = [];
  const fakeFetch = async (url: string | URL | Request, init?: RequestInit) => {
    seen.push({ url: String(url), body: JSON.parse(String(init?.body ?? "{}")) });
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };

  const res = await startWatchLearn(
    { nodeOrigin: "http://127.0.0.1:4480", sessionToken: "tok", tabId: 11, name: "Check inbox" },
    fakeFetch as typeof fetch,
  );

  assert.equal(res.recOk, true);
  assert.equal(res.apiOk, true);
  assert.equal(res.error, "");
  assert.match(res.message, /Watch/i);
  assert.equal(seen.length, 2);
  assert.equal(seen[0]!.url, "http://127.0.0.1:4480/mission/api/browser/learn/rec/start");
  assert.deepEqual(seen[0]!.body, { tab_id: 11, name: "Check inbox" });
  assert.equal(seen[1]!.url, "http://127.0.0.1:4480/mission/api/browser/learn/api/start");
  assert.deepEqual(seen[1]!.body, { tab_id: 11 });
});

test("R84: if one of the two cannot start, Watch/Learn keeps the other and says so", async () => {
  const fakeFetchApiFails = async (url: string | URL | Request) => {
    if (String(url).endsWith("/learn/api/start")) {
      return new Response(JSON.stringify({ error: { code: "E_CONFLICT", message: "API capture busy" } }), {
        status: 409,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } });
  };

  const res1 = await startWatchLearn(
    { nodeOrigin: "http://127.0.0.1:4480", sessionToken: "tok", tabId: 11, name: "Check inbox" },
    fakeFetchApiFails as typeof fetch,
  );
  assert.equal(res1.recOk, true);
  assert.equal(res1.apiOk, false);
  assert.match(res1.message, /Watching this tab/);
  assert.match(res1.error, /API capture busy/);

  const fakeFetchRecFails = async (url: string | URL | Request) => {
    if (String(url).endsWith("/learn/rec/start")) {
      return new Response(JSON.stringify({ error: { code: "E_FORBIDDEN", message: "Apprentice only" } }), {
        status: 403,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } });
  };

  const res2 = await startWatchLearn(
    { nodeOrigin: "http://127.0.0.1:4480", sessionToken: "tok", tabId: 11, name: "Check inbox" },
    fakeFetchRecFails as typeof fetch,
  );
  assert.equal(res2.recOk, false);
  assert.equal(res2.apiOk, true);
  assert.match(res2.message, /Capturing/);
  assert.match(res2.error, /Apprentice only/);
});

test("R84: Stop stops both captures and combines the single timer", async () => {
  const seen: string[] = [];
  const fakeFetch = async (url: string | URL | Request) => {
    seen.push(String(url));
    if (String(url).endsWith("/learn/rec/stop")) {
      return new Response(JSON.stringify({ skill: { title: "Check inbox" } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response(JSON.stringify({ ok: true, message: "Saved 3 calls." }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };

  const res = await stopWatchLearn(
    { nodeOrigin: "http://127.0.0.1:4480", sessionToken: "tok", tabId: 11, recOn: true, apiOn: true },
    fakeFetch as typeof fetch,
  );
  assert.equal(res.recStopped, true);
  assert.equal(res.apiStopped, true);
  assert.equal(res.error, "");
  assert.match(res.message, /Check inbox/);
  assert.deepEqual(seen, [
    "http://127.0.0.1:4480/mission/api/browser/learn/rec/stop",
    "http://127.0.0.1:4480/mission/api/browser/learn/api/stop",
  ]);

  const status: ExtLearnStatus = {
    attached: true,
    mode: "apprentice",
    cap_ms: 600_000,
    rec: {
      recording: true,
      session: { id: "r1", name: "Check inbox", started_at: "2026-11-30T10:00:00.000Z", steps: 3, secrets: 0 },
      ends_at: "2026-11-30T10:10:00.000Z",
    },
    api: {
      learning: true,
      session: { id: "a1", started_at: "2026-11-30T10:00:00.000Z", ends_at: "2026-11-30T10:10:00.000Z", calls: 2, seen: 5 },
    },
    approvals: [],
  };
  const timer = formatWatchLearnTimer(status, Date.parse("2026-11-30T10:01:23.000Z"));
  assert.equal(timer, "01:23 / 10:00 · 3 steps · 2 calls");
});

test("R84: 10-min cap timer detects expiry and sidepanel.ts wires cap stop for both captures", () => {
  const status: ExtLearnStatus = {
    attached: true,
    mode: "apprentice",
    cap_ms: 600_000,
    rec: {
      recording: true,
      session: { id: "r1", name: "Check inbox", started_at: "2026-11-30T10:00:00.000Z", steps: 1, secrets: 0 },
      ends_at: "2026-11-30T10:10:00.000Z",
    },
    api: {
      learning: true,
      session: { id: "a1", started_at: "2026-11-30T10:00:00.000Z", ends_at: "2026-11-30T10:10:00.000Z", calls: 1, seen: 1 },
    },
    approvals: [],
  };

  assert.equal(isLearnCapReached(status, Date.parse("2026-11-30T10:09:59.000Z")), false);
  assert.equal(isLearnCapReached(status, Date.parse("2026-11-30T10:10:00.000Z")), true);

  const src = fs.readFileSync(sidepanelTsPath, "utf8");
  assert.match(src, /startWatchLearn/);
  assert.match(src, /stopWatchLearn/);
  assert.match(src, /isLearnCapReached/);
  assert.match(src, /formatWatchLearnTimer/);
});
