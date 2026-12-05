import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_TOKEN_CAP, readKeyFile, resolveAgentKey, scrub, agentNeedsKeyMessage, TokenMeter, pickModel } from "../agent-lib.mjs";
import { parseArgs } from "../explore-lib.mjs";

const tmp = () => mkdtempSync(join(tmpdir(), "agentlib-"));
const base = ["--url", "http://127.0.0.1:1/", "--out", "/tmp/x"];

test("DEFAULT_TOKEN_CAP", () => assert.equal(DEFAULT_TOKEN_CAP, 400000));

test("readKeyFile handles missing, empty, prefixes and quotes", () => {
  const d = tmp();
  try {
    assert.equal(readKeyFile(join(d, "nope")), "");
    const f = (n, c) => { const p = join(d, n); writeFileSync(p, c); return p; };
    assert.equal(readKeyFile(f("e", "")), "");
    assert.equal(readKeyFile(f("a", "\n\n  abc123  \nsecond\n")), "abc123");
    assert.equal(readKeyFile(f("b", "NOUS_API_KEY=k-1\n")), "k-1");
    assert.equal(readKeyFile(f("c", 'EXPLORE_AGENT_KEY="k-2"\n')), "k-2");
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test("resolveAgentKey order and blanks", () => {
  const d = tmp();
  try {
    const kf = join(d, "kf"); writeFileSync(kf, "fromfile\n");
    const home = join(d, "home");
    const all = { EXPLORE_AGENT_KEY: "e1", NOUS_API_KEY: "n1" };
    assert.deepEqual(resolveAgentKey({ env: all, keyFile: kf, home }), { key: "e1", source: "EXPLORE_AGENT_KEY" });
    assert.deepEqual(resolveAgentKey({ env: { NOUS_API_KEY: "n1" }, keyFile: kf, home }), { key: "fromfile", source: "--agent-key-file" });
    assert.deepEqual(resolveAgentKey({ env: { NOUS_API_KEY: "n1" }, keyFile: join(d, "missing"), home }), { key: "n1", source: "NOUS_API_KEY" });
    assert.deepEqual(resolveAgentKey({ env: { EXPLORE_AGENT_KEY: "  ", NOUS_API_KEY: "" }, home }), { key: "", source: "" });
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test("resolveAgentKey falls back to nous.key under home", async () => {
  const { mkdirSync } = await import("node:fs");
  const d = tmp();
  try {
    mkdirSync(join(d, "trellis-demo", "secrets"), { recursive: true });
    writeFileSync(join(d, "trellis-demo", "secrets", "nous.key"), "NOUS_API_KEY=homekey\n");
    assert.deepEqual(resolveAgentKey({ env: {}, home: d }), { key: "homekey", source: "nous.key" });
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test("scrub", () => {
  assert.equal(scrub("a SECRET b SECRET", "SECRET"), "a [key hidden] b [key hidden]");
  assert.equal(scrub("abc", ""), "abc");
  assert.equal(scrub(42, "k"), 42);
  assert.equal(scrub(undefined, "k"), undefined);
});

test("agentNeedsKeyMessage", () => {
  const m = agentNeedsKeyMessage();
  assert.equal(typeof m, "string");
  assert.match(m, /model key/);
});

test("TokenMeter", () => {
  const m = new TokenMeter(100);
  assert.equal(m.cap, 100);
  m.add({ input: 10, output: 5, cacheRead: 3, cacheWrite: 2 });
  assert.equal(m.total, 20);
  assert.equal(m.exceeded, false);
  m.add({ input: 1, totalTokens: 80 });
  assert.equal(m.total, 100);
  assert.equal(m.exceeded, true);
  m.add({ totalTokens: 0, input: 4 });
  assert.equal(m.total, 104);
  const s = m.summary();
  assert.equal(s.input, 15); assert.equal(s.output, 5); assert.equal(s.cacheRead, 3); assert.equal(s.cacheWrite, 2);
  assert.equal(s.total, 104); assert.equal(s.cap, 100); assert.equal(s.capHit, true);
  assert.equal(new TokenMeter(5).summary().capHit, false);
});

const presets = [
  { id: "a", label: "A", base_url: "https://a/v1", api: "openai", key_header: "authorization", key_scheme: "bearer", models: [{ id: "a1", label: "A1", context_window: 1000, max_output: 100, cost: { input: 1 } }] },
  { id: "b", label: "B", base_url: "https://b/v1", api: "openai", key_header: "x-key", key_scheme: "raw", default: true, models: [{ id: "b1", label: "B1", context_window: 2000, max_output: 200 }, { id: "b2", label: "B2", context_window: 3000, max_output: 300 }] },
];

test("pickModel defaults and overrides", () => {
  const d = pickModel(presets);
  assert.equal(d.provider, "b"); assert.equal(d.model, "b1"); assert.equal(d.base_url, "https://b/v1");
  assert.equal(d.key_header, "x-key"); assert.equal(d.key_scheme, "raw");
  assert.equal(d.context_window, 2000); assert.equal(d.max_output, 200);
  assert.equal(pickModel(presets, { provider: "a" }).model, "a1");
  assert.equal(pickModel(presets, { model: "b2" }).context_window, 3000);
  const u = pickModel(presets, { provider: "a", model: "mystery" });
  assert.equal(u.model, "mystery"); assert.equal(u.context_window, 131072); assert.equal(u.max_output, 8192);
  assert.equal(pickModel([{ ...presets[0] }]).provider, "a");
});

test("pickModel unknown provider throws naming it", () => {
  assert.throws(() => pickModel(presets, { provider: "zzz" }), /zzz/);
});

test("parseArgs agent options", () => {
  const o = parseArgs(base);
  assert.equal(o.agent, false); assert.equal(o.tokenCap, 400000);
  const p = parseArgs([...base, "--agent", "--token-cap", "5000", "--agent-model", "m", "--agent-provider", "p", "--agent-key-file", "/k"]);
  assert.equal(p.agent, true); assert.equal(p.tokenCap, 5000);
  assert.equal(p.agentModel, "m"); assert.equal(p.agentProvider, "p"); assert.equal(p.agentKeyFile, "/k");
  for (const bad of ["999", "5000001", "abc", "1.5"]) assert.throws(() => parseArgs([...base, "--token-cap", bad]), /--token-cap/);
});

test("parseArgs accepts only a local --agent-base-url", () => {
  const o = parseArgs([...base, "--agent-base-url", "http://127.0.0.1:9/v1"]);
  assert.equal(o.agentBaseUrl, "http://127.0.0.1:9/v1");
  for (const bad of ["https://example.com/v1", "http://127.0.0.1.evil.com:80/v1"]) {
    assert.throws(() => parseArgs([...base, "--agent-base-url", bad]), /--agent-base-url/);
  }
});
