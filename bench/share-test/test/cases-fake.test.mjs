import test from "node:test";
import assert from "node:assert/strict";
import { main, makeCtx, parseArgs, planLines } from "../run.mjs";
import { CASES, resolveCalls } from "../cases.mjs";
import { shape } from "../share-lib.mjs";
import { createFakeRealm, fakeClock } from "./fake-realm.mjs";

async function live(realmOpts, argv = []) {
  const realm = createFakeRealm(realmOpts);
  const lines = [];
  const clk = fakeClock();
  const urls = ["--ryzen", "http://fake-ryzen", "--effibit01", "http://fake-effibit01"];
  const code = await main([...urls, ...argv], { out: (s) => lines.push(s), fetchImpl: realm.fetchImpl, wait: clk.wait, now: clk.now });
  return { realm, lines, code };
}

test("all eleven cases pass against a realm that follows the design", async () => {
  const { lines, code } = await live({});
  const verdicts = lines.filter((l) => /^SH\d+ (PASS|FAIL|SKIP)/.test(l));
  assert.equal(verdicts.length, 11, lines.join("\n"));
  assert.deepEqual(verdicts.filter((l) => !/ PASS /.test(l)), [], lines.join("\n"));
  assert.equal(lines.at(-1), "SHARE_TEST pass=11/11");
  assert.equal(code, 0);
});

test("a realm without the test hook routes skips the cases that need one and passes none of them", async () => {
  const { lines, code } = await live({ hooks: false });
  const skips = lines.filter((l) => /^SH\d+ SKIP/.test(l));
  assert.equal(skips.length, 11, lines.join("\n"));
  assert.match(skips[0], /no test hook route/);
  assert.equal(lines.at(-1), "SHARE_TEST pass=0/11");
  assert.equal(code, 1);
});

test("a realm that accepts a bad package fails SH9 and the release rule", async () => {
  const { lines, code } = await live({ refuseBad: false }, ["--only", "SH9"]);
  assert.match(lines.find((l) => l.startsWith("SH9")), /^SH9 FAIL.*accepted by the (overlord|target)/);
  assert.equal(lines.at(-1), "SHARE_TEST pass=0/1");
  assert.equal(code, 1);
});

test("a skill that never reaches the other machine fails SH1 with the minutes it waited", async () => {
  const realm = createFakeRealm({});
  realm.M.ryzen.paused = true; // ryzen takes nothing in
  const clk = fakeClock(); const lines = [];
  await main(["--ryzen", "http://fake-ryzen", "--effibit01", "http://fake-effibit01", "--only", "SH1"], { out: (s) => lines.push(s), fetchImpl: realm.fetchImpl, wait: clk.wait, now: clk.now });
  assert.match(lines.find((l) => l.startsWith("SH1")), /^SH1 FAIL.*did not reach ryzen within 3\.5 min/);
});

test("an unreachable page ends the run with a plain line and exit 2", async () => {
  const lines = [];
  const code = await main(["--ryzen", "http://nowhere.invalid"], { out: (s) => lines.push(s), fetchImpl: async () => { throw new Error("getaddrinfo ENOTFOUND"); } });
  assert.equal(code, 2);
  assert.match(lines.at(-1), /^SHARE_TEST pass=0\/11 failed: .* not reachable$/);
});

test("every route a case really calls is on its --dry-run list", async () => {
  const realm = createFakeRealm({});
  const clk = fakeClock();
  const o = parseArgs(["--ryzen", "http://fake-ryzen", "--effibit01", "http://fake-effibit01"]);
  for (const c of CASES) {
    const ctx = makeCtx(o, { fetchImpl: realm.fetchImpl, wait: clk.wait, now: clk.now });
    const { runCase } = await import("../cases.mjs");
    const r = await runCase(c, ctx);
    assert.equal(r.verdict, "pass", `${c.id}: ${r.why}`);
    const planned = new Set(resolveCalls(c, ctx).map(([m, route]) => `${m} ${shape(route[0], route[1])}`));
    const used = new Set(ctx.log.map((x) => `${x.machine} ${shape(x.method, x.path)}`));
    const missing = [...used].filter((x) => !planned.has(x));
    assert.deepEqual(missing, [], `${c.id} calls routes its plan does not list`);
  }
});

test("--dry-run never calls the network", async () => {
  let called = 0;
  const lines = [];
  const code = await main(["--dry-run"], { out: (s) => lines.push(s), fetchImpl: async () => { called++; throw new Error("no"); } });
  assert.equal(called, 0);
  assert.equal(code, 0);
  const text = planLines(makeCtx(parseArgs([]))).join("\n");
  for (let i = 1; i <= 11; i++) assert.match(text, new RegExp(`^SH${i}  `, "m"));
});
