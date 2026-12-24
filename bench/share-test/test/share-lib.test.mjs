import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { findSkill, Machine, MUST_PASS, pollUntil, releaseCheck, ROUTES, runTag, sameMachine, shape, SHARE_MAX_BYTES, statusOf, summaryLine } from "../share-lib.mjs";

const here = dirname(fileURLToPath(import.meta.url));

test("the size cap is the product's cap (read from the source text, not imported)", () => {
  const src = readFileSync(join(here, "../../../auxiliary/packages/mission/src/learn/share_pack.ts"), "utf8");
  assert.match(src, /SHARE_MAX_BYTES = 256 \* 1024/);
  assert.equal(SHARE_MAX_BYTES, 256 * 1024);
});

test("shape turns ids and scopes into placeholders", () => {
  assert.equal(shape(...ROUTES.remove("learned-x-y", "all")), "DELETE /mission/api/learn/skills/<id>?scope=<scope>");
  assert.equal(shape(...ROUTES.replay("a")), "POST /mission/api/learn/skills/<id>/replay");
  assert.equal(shape(...ROUTES.skills()), "GET /mission/api/learn/skills");
});

test("pollUntil returns at once, after a few asks, and null when the time is up", async () => {
  let t = 0; const wait = async (ms) => { t += ms; };
  assert.deepEqual(await pollUntil(async () => "x", { timeoutMs: 1000, now: () => t, wait }), { value: "x", waitedMs: 0 });
  let n = 0;
  const r = await pollUntil(async () => (++n === 3 ? "ok" : null), { timeoutMs: 60_000, everyMs: 5000, now: () => t, wait });
  assert.equal(r.value, "ok"); assert.equal(r.waitedMs, 10_000);
  t = 0;
  assert.equal(await pollUntil(async () => null, { timeoutMs: 20_000, everyMs: 5000, now: () => t, wait }), null);
  assert.ok(t <= 20_000, "never waits past the limit");
});

test("findSkill matches by uid first, then by name or the title's spoken part", () => {
  const rows = [{ id: "a", uid: "u1", name: "One", title: "App: One" }, { id: "b", uid: "u2", name: "Two", title: "App: Two" }];
  assert.equal(findSkill(rows, { uid: "u2" }).id, "b");
  assert.equal(findSkill(rows, { name: "One" }).id, "a");
  assert.equal(findSkill(rows, { name: "Three" }), null);
  assert.equal(statusOf({}), "untested");
  assert.equal(statusOf({ test: { status: "working" } }), "working");
});

test("sameMachine accepts the names the realm prints", () => {
  assert.ok(sameMachine("effibit01", "effibit01") && sameMachine("RYZEN-PC", "ryzen") && sameMachine("trellis-overlord-ryzen", "ryzen"));
  assert.ok(!sameMachine(undefined, "ryzen") && !sameMachine("effibit01", "ryzen"));
});

test("the last line and the release rule", () => {
  const r = (id, verdict) => ({ id, verdict });
  assert.equal(summaryLine([r("SH1", "pass"), r("SH2", "skip"), r("SH3", "fail")]), "SHARE_TEST pass=1/3");
  assert.equal(summaryLine([r("SH1", "plan")], { dry: true }), "SHARE_TEST pass=0/1 (dry run: nothing was called)");
  const all = MUST_PASS.map((id) => r(id, "pass"));
  assert.deepEqual(releaseCheck(all), { ok: true, missing: [] });
  assert.deepEqual(releaseCheck(all.filter((x) => x.id !== "SH9")).missing, ["SH9"]);
  assert.deepEqual(releaseCheck([...all.filter((x) => x.id !== "SH7"), r("SH7", "skip")]).missing, ["SH7"]);
  assert.match(runTag(() => 0.5), /^[0-9a-z]{5}$/);
});

test("the product has no bench-only route: ROUTES names none, and Machine.panes reads the open tabs", async () => {
  assert.ok(Object.keys(ROUTES).every((k) => !/^hook/.test(k)));
  assert.ok(Object.values(ROUTES).every((r) => !/share-test/.test(r("x", "all")[1])));
  const m = new Machine("ryzen", "http://x", { fetch: async () => new Response('{"panes":[{"pane_id":"p1","title":"Example Domain"}]}', { status: 200 }) });
  assert.deepEqual(await m.panes(), [{ pane_id: "p1", title: "Example Domain" }]);
  assert.deepEqual(await new Machine("e", "http://y", { fetch: async () => { throw new Error("down"); } }).panes(), []);
});

test("Machine.call sends the owner header, never throws, and logs the call", async () => {
  const seen = [];
  const m = new Machine("ryzen", "http://x/", { fetch: async (u, i) => { seen.push([u, i]); return new Response('{"a":1}', { status: 200 }); } });
  const r = await m.call(["POST", "/p"], { b: 2 });
  assert.equal(r.status, 200); assert.deepEqual(r.json, { a: 1 });
  assert.equal(seen[0][0], "http://x/p"); assert.equal(seen[0][1].headers["trellis-login"], "1"); assert.equal(seen[0][1].body, '{"b":2}');
  const bad = await new Machine("e", "http://y", { fetch: async () => { throw new Error("down"); } }).call(["GET", "/"]);
  assert.equal(bad.status, 0); assert.match(bad.text, /down/);
  assert.deepEqual(m.log, [{ machine: "ryzen", method: "POST", path: "/p" }]);
});
