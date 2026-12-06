import test from "node:test";
import assert from "node:assert/strict";
import { main, makeCtx, parseArgs, planLines } from "../run.mjs";
import { CASES, resolveCalls, runCase } from "../cases.mjs";
import { shape } from "../share-lib.mjs";
import { createFakeRealm, fakeClock, fakeFolder, fakeSkill } from "./fake-realm.mjs";

const URLS = ["--ryzen", "http://fake-ryzen", "--effibit01", "http://fake-effibit01"];

async function live(realmOpts, argv = [], prep = () => {}) {
  const realm = createFakeRealm(realmOpts);
  prep(realm);
  const lines = [];
  const clk = fakeClock();
  const code = await main([...URLS, ...argv], { out: (s) => lines.push(s), fetchImpl: realm.fetchImpl, driver: realm.driver, wait: clk.wait, now: clk.now });
  return { realm, lines, code };
}
const verdict = (lines, id) => lines.find((l) => l.startsWith(`${id} `));

test("all eleven cases pass against a realm that follows the design, with no hook route anywhere", async () => {
  const { lines, code, realm } = await live({});
  const verdicts = lines.filter((l) => /^SH\d+ (PASS|FAIL|SKIP)/.test(l));
  assert.equal(verdicts.length, 11, lines.join("\n"));
  assert.deepEqual(verdicts.filter((l) => !/ PASS /.test(l)), [], lines.join("\n"));
  assert.equal(lines.at(-1), "SHARE_TEST pass=11/11");
  assert.equal(code, 0);
  // the bench copies are all gone again, on every machine (one more look lets the fake realm finish its removals)
  for (const n of Object.keys(realm.M)) await realm.fetchImpl(`http://fake-${n}/mission/api/learn/skills`);
  for (const m of Object.values(realm.M)) assert.deepEqual([...m.folders.keys()].filter((f) => /^learned-sh-/.test(f)), [], `${m.name} still has bench copies`);
  assert.ok(Object.values(realm.M).every((m) => m.up), "both nodes are started again");
});

test("a realm with no learned skill on a machine: one short explore is started and what it saves is used", async () => {
  const realm = createFakeRealm({ empty: true });
  const origin = "http://127.0.0.1:8082";
  const folder = "learned-gev-explored";
  realm.M.effibit01.exploreWill.push({ folder, files: fakeFolder(folder, fakeSkill({ app: "God's Eye View", origin, name: "Explored thing", test: { status: "working" } })) });
  const clk = fakeClock(); const lines = [];
  await main([...URLS, "--only", "SH1"], { out: (s) => lines.push(s), fetchImpl: realm.fetchImpl, driver: realm.driver, wait: clk.wait, now: clk.now });
  assert.match(verdict(lines, "SH1"), /^SH1 PASS/, lines.join("\n"));
});

test("no learned skill and nothing saved by the explore: the case is skipped with the reason, never passed", async () => {
  const { lines, code } = await live({ empty: true }, ["--explore-min", "0.1"]);
  const skips = lines.filter((l) => /^SH\d+ SKIP/.test(l));
  assert.equal(skips.length, 11, lines.join("\n"));
  assert.match(skips[0], /has no learned skill/);
  assert.equal(lines.at(-1), "SHARE_TEST pass=0/11");
  assert.equal(code, 1);
});

test("a realm that passes a bad folder on fails SH9 and the release rule", async () => {
  const { lines, code } = await live({ refuseBad: false }, ["--only", "SH9"]);
  assert.match(verdict(lines, "SH9"), /^SH9 FAIL.*written on/);
  assert.equal(lines.at(-1), "SHARE_TEST pass=0/1");
  assert.equal(code, 1);
});

test("SH9 names what cannot be tried: the two path cases, and the symlink when ssh may not make links", async () => {
  const ok = await live({}, ["--only", "SH9"]);
  assert.match(verdict(ok.lines, "SH9"), /^SH9 PASS.*9 of 11 bad copies.*traversal.*absolute/);
  const noLinks = await live({ noLinks: true }, ["--only", "SH9"]);
  assert.match(verdict(noLinks.lines, "SH9"), /^SH9 PASS.*8 of 11 bad copies.*symlink on/);
});

test("a skill that never reaches the other machine fails SH1 with the minutes it waited", async () => {
  const { lines } = await live({ deaf: ["ryzen"] }, ["--only", "SH1"]);
  assert.match(verdict(lines, "SH1"), /^SH1 FAIL.*did not reach ryzen within 3 min/, lines.join("\n"));
});

test("an unreachable page ends the run with a plain line and exit 2", async () => {
  const lines = [];
  const code = await main(["--ryzen", "http://nowhere.invalid"], { out: (s) => lines.push(s), fetchImpl: async () => { throw new Error("getaddrinfo ENOTFOUND"); } });
  assert.equal(code, 2);
  assert.match(lines.at(-1), /^SHARE_TEST pass=0\/11 failed: .* not reachable$/);
});

test("a skills folder that ssh cannot reach ends the run with a plain line and exit 2", async () => {
  const realm = createFakeRealm({});
  const lines = [];
  const driver = { ...realm.driver, listFolders: async (c) => { throw new Error(`the skills folder ${c.skills} is not on ${c.name}`); } };
  const code = await main(URLS, { out: (s) => lines.push(s), fetchImpl: realm.fetchImpl, driver });
  assert.equal(code, 2);
  assert.match(lines.at(-1), /^SHARE_TEST pass=0\/11 failed: .* skills folder not reachable over ssh$/);
});

test("SH7 and SH8 always start the node again, even when the case fails half way", async () => {
  const realm = createFakeRealm({});
  const clk = fakeClock(); const out = [];
  const driver = { ...realm.driver, writeFolder: async () => { throw new Error("ssh broke"); } };
  await main([...URLS, "--only", "SH8"], { out: (s) => out.push(s), fetchImpl: realm.fetchImpl, driver, wait: clk.wait, now: clk.now });
  assert.match(verdict(out, "SH8"), /^SH8 FAIL.*ssh broke/);
  assert.ok(realm.M.ryzen.up && realm.M.effibit01.up, "the overlord's node is running again");
});

test("every route and ssh step a case really calls is on its --dry-run list", async () => {
  for (const c of CASES) {
    const realm = createFakeRealm({});
    const clk = fakeClock();
    const o = parseArgs(URLS);
    const ctx = makeCtx(o, { fetchImpl: realm.fetchImpl, driver: realm.driver, wait: clk.wait, now: clk.now });
    const r = await runCase(c, ctx);
    assert.equal(r.verdict, "pass", `${c.id}: ${r.why}`);
    const planned = new Set(resolveCalls(c, ctx).map(([m, route]) => `${m} ${shape(route[0], route[1])}`));
    const used = new Set(ctx.log.map((x) => `${x.machine} ${shape(x.method, x.path)}`));
    // the removal of the case's own copies is the runner's job, not the case's
    const missing = [...used].filter((x) => !planned.has(x) && !/DELETE \/mission|SSH remove-folder/.test(x));
    assert.deepEqual(missing, [], `${c.id} calls routes its plan does not list`);
  }
});

test("--dry-run never calls the network or ssh", async () => {
  let called = 0;
  const lines = [];
  const code = await main(["--dry-run"], { out: (s) => lines.push(s), fetchImpl: async () => { called++; throw new Error("no"); }, driver: new Proxy({}, { get: () => () => { called++; throw new Error("no"); } }) });
  assert.equal(called, 0);
  assert.equal(code, 0);
  const text = planLines(makeCtx(parseArgs([]))).join("\n");
  for (let i = 1; i <= 11; i++) assert.match(text, new RegExp(`^SH${i}  `, "m"));
});
