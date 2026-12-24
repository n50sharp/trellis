// Card t_f786764d: the context meter line.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { formatTokens, meterText, meterTitle, missionFromSearch, mountContextMeter } from "./context-meter.mjs";

const el = () => ({ textContent: "", title: "", hidden: true, dataset: {} });
const ok = (body) => async () => ({ ok: true, status: 200, json: async () => body });

test("formatTokens and meterText: used / window with a percent, nothing guessed", () => {
  assert.equal(formatTokens(1_000_000), "1M");
  assert.equal(formatTokens(200_000), "200k");
  assert.equal(formatTokens(42_300), "42.3k");
  assert.equal(formatTokens(512), "512");
  assert.equal(formatTokens(undefined), "?");
  assert.equal(meterText({ used: 42_000, budget: 700_000, window: 1_000_000, model: "m" }), "Context used 42k of 700k (window 1M)");
  assert.equal(meterText({ used: 1, window: 0 }), "");
  assert.equal(meterText(null), "");
  assert.match(meterTitle({ budget: 700_000, model: "deepseek" }), /Compacts at 700k .* deepseek/);
  assert.equal(missionFromSearch("?mission=m_1&x=2"), "m_1");
});

test("mount: asks the route for this mission, shows the line, hides it when the route is unavailable", async () => {
  const urls = [];
  const e = el();
  const body = { used: 150_000, budget: 700_000, window: 1_000_000, model: "m" };
  const m = mountContextMeter(e, { mission: "m_1", intervalMs: 0, fetch: async (u, i) => { urls.push(u); return ok(body)(u, i); } });
  await m.refresh();
  assert.equal(urls[0], "/mission/api/context?mission=m_1");
  assert.equal(e.hidden, false);
  assert.equal(e.textContent, "Context used 150k of 700k (window 1M)");
  const down = mountContextMeter(e, { mission: "m_1", intervalMs: 0, fetch: async () => ({ ok: false, status: 503, json: async () => ({}) }) });
  await down.refresh();
  assert.equal(e.hidden, true);
  // D5: no mission in view (the minion page): the node's meter answers
  const urls2 = [];
  const none = mountContextMeter(e, { mission: "", intervalMs: 0, fetch: async (u, i) => { urls2.push(u); return ok(body)(u, i); } });
  assert.deepEqual(await none.refresh(), body);
  assert.equal(urls2[0], "/mission/api/context");
  assert.equal(e.hidden, false);
});

test("mount polls on an interval and stop() clears it", async () => {
  let cleared = null;
  const e = el();
  const m = mountContextMeter(e, { mission: "m_1", intervalMs: 1234, fetch: ok({ used: 1, window: 10, budget: 7 }), setInterval: () => 42, clearInterval: (t) => { cleared = t; } });
  m.stop();
  assert.equal(cleared, 42);
});

test("operate.html carries #context-meter inside Agent Chat and loads context-meter.mjs; the module uses textContent only", () => {
  const html = readFileSync(new URL("./operate.html", import.meta.url), "utf8");
  assert.match(html, /id="context-meter"/);
  assert.match(html, /<script type="module" src="\.\/context-meter\.mjs">/);
  assert.ok(html.indexOf('id="context-meter"') > html.indexOf('aria-label="Agent Chat"'));
  assert.doesNotMatch(readFileSync(new URL("./context-meter.mjs", import.meta.url), "utf8"), /innerHTML/);
});

test("D5: minion-operate.html carries #context-meter after Agent Chat and loads context-meter.mjs", () => {
  const html = readFileSync(new URL("./minion-operate.html", import.meta.url), "utf8");
  assert.match(html, /id="context-meter"/);
  assert.match(html, /<script type="module" src="\.\/context-meter\.mjs">/);
  assert.ok(html.indexOf('id="context-meter"') > html.indexOf('aria-label="Agent Chat"'));
});
