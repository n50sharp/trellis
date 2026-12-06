import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { main, parseArgs, planLines, plantSecrets, unplantSecrets } from "../run.mjs";
import { CASES } from "../cases.mjs";
import { ROUTES, shape } from "../source-lib.mjs";

test("parseArgs(): defaults", () => {
  const o = parseArgs([], {});
  assert.equal(o.dry, false);
  assert.equal(o.only, null);
  assert.equal(o.url, "");
  assert.equal(o.gevUrl, "http://127.0.0.1:42003");
  assert.equal(o.plant, false);
  assert.equal(o.hugeFiles, 30_000);
  assert.equal(o.hugeMb, 300);
  assert.equal(o.todoPort, 42043);
  assert.equal(o.exploreMin, 0);
  assert.equal(o.skillsPage, "");
  assert.equal(o.missionStart, "");
  assert.equal(o.chromeConnect, "");
});

test("parseArgs(): env values are defaults, flags override them", () => {
  const env = { SOURCE_URL: "http://env", SOURCE_PANE: "p9", SOURCE_GEV: "/env/gev" };
  const o = parseArgs([], env);
  assert.equal(o.url, "http://env");
  assert.equal(o.pane, "p9");
  assert.equal(o.gev, "/env/gev");
  assert.equal(parseArgs(["--url", "http://flag", "--gev", "/flag"], env).url, "http://flag");
});

test("parseArgs(): flags", () => {
  const o = parseArgs(["--dry-run", "--only", "sc1, SC4", "--url", "http://u", "--gev", "/g", "--gev-url", "http://g", "--work", "/w", "--save", "/s.json", "--skills-page", "http://p", "--chrome-connect", "http://c", "--mission-start", "/m", "--explore-min", "5", "--pane", "p1", "--plant-secrets", "--huge-files", "21000", "--huge-mb", "40", "--todo-port", "42050", "--aux", "/aux"], {});
  assert.equal(o.dry, true);
  assert.deepEqual(o.only, ["SC1", "SC4"]);
  assert.equal(o.url, "http://u");
  assert.equal(o.gev, "/g");
  assert.equal(o.gevUrl, "http://g");
  assert.equal(o.work, "/w");
  assert.equal(o.save, "/s.json");
  assert.equal(o.skillsPage, "http://p");
  assert.equal(o.chromeConnect, "http://c");
  assert.equal(o.missionStart, "/m");
  assert.equal(o.exploreMin, 5);
  assert.equal(o.pane, "p1");
  assert.equal(o.plant, true);
  assert.equal(o.hugeFiles, 21000);
  assert.equal(o.hugeMb, 40);
  assert.equal(o.todoPort, 42050);
  assert.equal(o.aux, "/aux");
});

test("parseArgs(): errors", () => {
  assert.throws(() => parseArgs(["--nope"], {}), /unknown argument --nope/);
  assert.throws(() => parseArgs(["--only", "SC99"], {}), /no such case SC99/);
  assert.throws(() => parseArgs(["--only", "SC1,SC14"], {}), /SC14/);
  assert.throws(() => parseArgs(["--url"], {}), /--url needs a value/);
  assert.throws(() => parseArgs(["--explore-min", "abc"], {}), /must be a number/);
  assert.throws(() => parseArgs(["--huge-mb", "-3"], {}), /must be a number/);
  assert.doesNotThrow(() => parseArgs(["--only", "SC13"], {}));
});

test("planLines() mentions every case SC1..SC13 and names the bench host where it is needed", () => {
  const lines = planLines(parseArgs([], {}));
  for (let i = 1; i <= 13; i++) assert.ok(lines.some((l) => l.startsWith(`SC${i}  `)), `SC${i} listed`);
  assert.ok(lines.some((l) => /needs the bench host: hookApp, hookState/.test(l)));
  assert.ok(lines.some((l) => /POST \/mission\/api\/learn\/skills\/<id>\/replay/.test(l)));
  assert.equal(planLines(parseArgs([], {}), CASES.slice(0, 1)).filter((l) => /^SC\d+ /.test(l)).length, 1);
});

test("main(['--dry-run']) returns 0 and the last two lines are the SOURCE_SCORE and SOURCE_TOKENS lines", async () => {
  const lines = [];
  const code = await main(["--dry-run"], { out: (s) => lines.push(s) });
  assert.equal(code, 0);
  assert.match(lines.at(-2), /^SOURCE_SCORE/);
  assert.equal(lines.at(-2), "SOURCE_SCORE plan only (dry run)");
  assert.equal(lines.at(-1), "SOURCE_TOKENS used=0 measured=false");
  assert.ok(lines[0].startsWith("source test plan"));
});

test("main(['--dry-run','--only','SC4']) plans only that case", async () => {
  const lines = [];
  assert.equal(await main(["--dry-run", "--only", "SC4"], { out: (s) => lines.push(s) }), 0);
  assert.ok(lines.some((l) => l.startsWith("SC4  ")));
  assert.ok(!lines.some((l) => l.startsWith("SC1  ")));
});

test("main() with a bad argument returns 2 and still ends with the two lines", async () => {
  const lines = [];
  assert.equal(await main(["--bogus"], { out: (s) => lines.push(s) }), 2);
  assert.equal(lines.at(-2), "SOURCE_SCORE failed: unknown argument --bogus");
  assert.equal(lines.at(-1), "SOURCE_TOKENS used=0 measured=false");
  const l2 = [];
  assert.equal(await main(["--only", "SC99"], { out: (s) => l2.push(s) }), 2);
  assert.match(l2.at(-2), /^SOURCE_SCORE failed: no such case SC99/);
});

test("every call a case lists is a known route (compared through shape) or under /mission/api/", () => {
  const ctx = { skillsPage: "http://x/p", missionStart: "/m", exploreMin: 5 };
  const known = new Set(Object.values(ROUTES).map((f) => { const [m, p] = f("<id>"); return shape(m, p); }));
  const given = new Set([ctx.skillsPage, ctx.missionStart]); // the two addresses the caller supplies
  let checked = 0;
  for (const c of CASES) {
    for (const [m, p] of c.calls(ctx)) {
      if (m === "--" || m === "...") continue;
      checked++;
      if (given.has(p)) continue;
      assert.ok(known.has(shape(m, p)) || p.startsWith("/mission/api/"), `${c.id}: ${m} ${p} is neither in ROUTES nor under /mission/api/`);
    }
  }
  assert.ok(checked > 20);
  // without options the optional cases only plan a "--" note
  for (const id of ["SC9", "SC10", "SC13"]) assert.equal(CASES.find((c) => c.id === id).calls({})[0][0], "--");
});

test("every case has id, title, needs, calls() and run()", () => {
  assert.deepEqual(CASES.map((c) => c.id), Array.from({ length: 13 }, (_, i) => `SC${i + 1}`));
  for (const c of CASES) {
    assert.equal(typeof c.title, "string");
    assert.ok(Array.isArray(c.needs));
    assert.equal(typeof c.calls, "function");
    assert.equal(typeof c.run, "function");
    for (const n of c.needs) assert.ok(n.startsWith("hook") && n in ROUTES, `${c.id} needs ${n}`);
  }
});

test("plantSecrets() / unplantSecrets() add a .env and append to .env.example, then restore exactly", () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "plant-test-"));
  try {
    const exOriginal = "API_KEY=\nREGION=eu\n";
    fs.writeFileSync(path.join(d, ".env.example"), exOriginal);
    const p = plantSecrets(d, "KHEIRA-CANARY-abc");
    assert.deepEqual(p.needles, ["KHEIRA-CANARY-abc", "fake-kheira-canary-abc"]);
    assert.equal(fs.readFileSync(path.join(d, ".env"), "utf8"), "BENCH_API_KEY=KHEIRA-CANARY-abc\n");
    const ex = fs.readFileSync(path.join(d, ".env.example"), "utf8");
    assert.ok(ex.startsWith(exOriginal));
    assert.ok(ex.includes("BENCH_FAKE_KEY=fake-kheira-canary-abc"));
    unplantSecrets(d, p);
    assert.equal(fs.existsSync(path.join(d, ".env")), false);
    assert.equal(fs.readFileSync(path.join(d, ".env.example"), "utf8"), exOriginal);
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

test("plantSecrets(): an existing .env is left alone and not removed; no .env.example is fine", () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "plant-test-"));
  try {
    fs.writeFileSync(path.join(d, ".env"), "MINE=1\n");
    const p = plantSecrets(d, "KHEIRA-CANARY-zz");
    assert.deepEqual(p.planted, []);
    unplantSecrets(d, p);
    assert.equal(fs.readFileSync(path.join(d, ".env"), "utf8"), "MINE=1\n");
    assert.equal(fs.existsSync(path.join(d, ".env.example")), false);
    // a folder that does not exist: no throw
    assert.doesNotThrow(() => unplantSecrets(d, plantSecrets(path.join(d, "missing"), "KHEIRA-CANARY-q")));
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});
