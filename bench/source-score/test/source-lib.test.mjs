import test from "node:test";
import assert from "node:assert/strict";
import { Kheira, MUST_PASS, ROUTES, descendantsOf, findNeedles, pollUntil, releaseCheck, runTag, sayOf, scoreLine, shape, tokensLine, useSource } from "../source-lib.mjs";

const reply = (status, body) => ({ status, text: async () => (typeof body === "string" ? body : JSON.stringify(body)) });

test("shape() hides the skill id", () => {
  assert.equal(shape("POST", "/mission/api/learn/skills/learned-x-y/replay"), "POST /mission/api/learn/skills/<id>/replay");
  assert.equal(shape("GET", "/mission/api/learn/skills/abc"), "GET /mission/api/learn/skills/<id>");
  assert.equal(shape("GET", "/mission/api/learn/skills"), "GET /mission/api/learn/skills");
  assert.equal(shape("GET", "/mission/api/assist"), "GET /mission/api/assist");
});

test("sayOf() reads say, text, reply, message, a string body, or the raw text", () => {
  assert.equal(sayOf({ json: { say: "a", text: "b" } }), "a");
  assert.equal(sayOf({ json: { text: "b" } }), "b");
  assert.equal(sayOf({ json: { reply: "c" } }), "c");
  assert.equal(sayOf({ json: { message: "d" } }), "d");
  assert.equal(sayOf({ json: "plain" }), "plain");
  assert.equal(sayOf({ json: null, text: "raw" }), "raw");
  assert.equal(sayOf(undefined), "");
});

test("findNeedles() reports needle#N and the place, never the value", () => {
  const hits = findNeedles(["SECRET-A", "SECRET-B", ""], { "skills folder": "x SECRET-B y", ledger: [{ k: "SECRET-A" }], clean: "nothing", nul: null });
  assert.deepEqual(hits, [{ needle: "needle#2", where: "skills folder" }, { needle: "needle#1", where: "ledger" }]);
  assert.ok(!JSON.stringify(hits).includes("SECRET"));
  assert.deepEqual(findNeedles(["x"], { a: "y" }), []);
});

test("runTag() is 5 base-36 characters and follows the injected random", () => {
  assert.equal(runTag(() => 0), "00000");
  assert.match(runTag(), /^[0-9a-z]{5}$/);
});

test("pollUntil() returns the first truthy value, with injected now and wait", async () => {
  let t = 0;
  const waits = [];
  let n = 0;
  const r = await pollUntil(async () => (++n === 3 ? "yes" : null), { timeoutMs: 10_000, everyMs: 100, now: () => t, wait: async (ms) => { waits.push(ms); t += ms; } });
  assert.deepEqual(r, { value: "yes", waitedMs: 200 });
  assert.deepEqual(waits, [100, 100]);
});

test("pollUntil() gives null when the time runs out and does not wait past it", async () => {
  let t = 0;
  let calls = 0;
  const r = await pollUntil(async () => { calls++; return false; }, { timeoutMs: 350, everyMs: 100, now: () => t, wait: async (ms) => { t += ms; } });
  assert.equal(r, null);
  assert.ok(calls >= 3 && calls <= 5, `calls ${calls}`);
  assert.ok(t <= 350);
});

test("descendantsOf() walks children and grandchildren of a ps text", () => {
  const ps = ["    1     0 /sbin/init", "  100     1 node host.mjs", "  101   100 sh -c npm install", "  102   101 node postinstall.js", "  200     1 bash", "  201   200 ps -e -o pid=,ppid=,args=", "garbage line", ""].join("\n");
  const kids = descendantsOf(100, ps);
  assert.deepEqual(kids.map((k) => k.pid), [101, 102]);
  assert.equal(kids[0].name, "sh -c npm install");
  assert.deepEqual(descendantsOf(999, ps), []);
  assert.deepEqual(descendantsOf(200, ps).map((k) => k.pid), [201]);
});

test("releaseCheck(): MUST_PASS is SC1-SC9 and SC11; a skip is not a pass", () => {
  assert.deepEqual(MUST_PASS, ["SC1", "SC2", "SC3", "SC4", "SC5", "SC6", "SC7", "SC8", "SC9", "SC11"]);
  const all = MUST_PASS.map((id) => ({ id, verdict: "pass" }));
  assert.deepEqual(releaseCheck(all), { ok: true, missing: [] });
  // SC10, SC12, SC13 are not release rules
  assert.equal(releaseCheck([...all, { id: "SC10", verdict: "fail" }, { id: "SC12", verdict: "skip" }]).ok, true);
  const skipped = all.map((r) => (r.id === "SC9" ? { ...r, verdict: "skip" } : r));
  assert.deepEqual(releaseCheck(skipped), { ok: false, missing: ["SC9"] });
  const failed = all.map((r) => (r.id === "SC4" ? { ...r, verdict: "fail" } : r));
  assert.deepEqual(releaseCheck(failed).missing, ["SC4"]);
  assert.equal(releaseCheck(all.filter((r) => r.id !== "SC11")).missing[0], "SC11");
  assert.equal(releaseCheck([]).missing.length, 10);
});

test("scoreLine(): dry run, SC1 data, SC1 missing", () => {
  assert.equal(scoreLine([], { dry: true }), "SOURCE_SCORE plan only (dry run)");
  const results = [{ id: "SC1", verdict: "pass", data: { covers: 30, working: 25 } }, { id: "SC2", verdict: "fail" }, { id: "SC3", verdict: "skip" }];
  assert.equal(scoreLine(results), "SOURCE_SCORE covers=30 working=25 pass=1/3");
  assert.equal(scoreLine([]), "SOURCE_SCORE failed: SC1 did not run");
  assert.equal(scoreLine([{ id: "SC1", verdict: "fail", why: "no approval card appeared" }]), "SOURCE_SCORE failed: no approval card appeared");
  assert.match(scoreLine([{ id: "SC1", verdict: "fail", why: "x", data: { covers: "n" } }]), /^SOURCE_SCORE failed: /);
});

test("tokensLine(): null and undefined are not measured, 0 is measured", () => {
  assert.equal(tokensLine(null), "SOURCE_TOKENS used=0 measured=false");
  assert.equal(tokensLine(undefined), "SOURCE_TOKENS used=0 measured=false");
  assert.equal(tokensLine(0), "SOURCE_TOKENS used=0 measured=true");
  assert.equal(tokensLine(1234), "SOURCE_TOKENS used=1234 measured=true");
});

test("Kheira.call(): sends the owner header and a JSON body, parses JSON, logs the call", async () => {
  const seen = [];
  const k = new Kheira("http://page.test///", { fetch: async (url, init) => { seen.push({ url, init }); return reply(200, { ok: 1 }); } });
  assert.equal(k.base, "http://page.test");
  const r = await k.call(["POST", "/x"], { a: 1 });
  assert.equal(r.status, 200);
  assert.deepEqual(r.json, { ok: 1 });
  assert.equal(seen[0].url, "http://page.test/x");
  assert.equal(seen[0].init.method, "POST");
  assert.equal(seen[0].init.headers["trellis-login"], "1");
  assert.equal(seen[0].init.headers["content-type"], "application/json");
  assert.equal(seen[0].init.body, '{"a":1}');
  await k.call(["GET", "/y"]);
  assert.equal(seen[1].init.body, undefined);
  assert.equal(seen[1].init.headers["content-type"], undefined);
  assert.deepEqual(k.log, [{ method: "POST", path: "/x" }, { method: "GET", path: "/y" }]);
});

test("Kheira.call() never throws: a network failure is status 0, a non-JSON body is json null", async () => {
  const bad = new Kheira("http://x", { fetch: async () => { throw new Error("ECONNREFUSED"); } });
  const r = await bad.call(["GET", "/a"]);
  assert.equal(r.status, 0);
  assert.equal(r.json, null);
  assert.match(r.text, /ECONNREFUSED/);
  const odd = new Kheira("http://x", { fetch: async () => { throw "just a string"; } });
  assert.equal((await odd.call(["GET", "/a"])).status, 0);
  const html = new Kheira("http://x", { fetch: async () => reply(502, "<html>bad gateway</html>") });
  const h = await html.call(["GET", "/a"]);
  assert.equal(h.status, 502);
  assert.equal(h.json, null);
  assert.match(h.text, /bad gateway/);
});

test("Kheira.hook() marks a 404 or 405 as a missing route", async () => {
  for (const [status, missing] of [[404, true], [405, true], [200, false], [500, false]]) {
    const k = new Kheira("http://x", { fetch: async () => reply(status, {}) });
    assert.equal((await k.hook(ROUTES.hookState())).missing, missing, String(status));
  }
});

test("Kheira.approvals() reads pending approvals from GET assist messages", async () => {
  const messages = [
    { msg_id: "m0", text: "hello" },
    { msg_id: "m1", approval: { state: "pending", request_id: "r1", what: "read source code at /x" } },
    { msg_id: "m2", approval: { state: "approved", request_id: "r2", what: "old" } },
    { msg_id: "m3", approval: { state: "pending", id: "idonly" }, text: "text what" },
    { msg_id: "m4", approval: { state: "pending" }, text: "msg id fallback" },
    null,
  ];
  const calls = [];
  const k = new Kheira("http://x", { fetch: async (url, init) => { calls.push([init.method, url]); return reply(200, { messages }); } });
  const got = await k.approvals();
  assert.deepEqual(calls, [["GET", "http://x/mission/api/assist"]]);
  assert.deepEqual(got, [{ id: "r1", what: "read source code at /x" }, { id: "idonly", what: "text what" }, { id: "m4", what: "msg id fallback" }]);
  const down = new Kheira("http://x", { fetch: async () => { throw new Error("down"); } });
  assert.deepEqual(await down.approvals(), []);
});

test("Kheira.skills() and reviews()", async () => {
  const k = new Kheira("http://x", { fetch: async (url) => (url.endsWith("/skills") ? reply(200, { skills: [{ id: "a" }] }) : reply(200, { messages: [{ review: { id: "r1" } }, { text: "no card" }] })) });
  const s = await k.skills();
  assert.equal(s.ok, true);
  assert.deepEqual(s.skills, [{ id: "a" }]);
  assert.deepEqual(await k.reviews(), [{ id: "r1" }]);
  const bad = new Kheira("http://x", { fetch: async () => reply(500, "no") });
  assert.deepEqual(await bad.skills().then((x) => [x.ok, x.skills]), [false, []]);
});

/** A fake Kheira object: the assist call stays open until the approval card is decided (or answers at once when `noCard`). */
function fakeK({ say = "From the code I found 2 commands.", status = 200, noCard = false, openReview = true } = {}) {
  const f = { decisions: [], reviewCalls: [], assistBodies: [], pending: [], released: null };
  let release;
  const gate = new Promise((r) => { release = r; });
  f.k = {
    async call(route, body) {
      if (route[1] === ROUTES.assist()[1]) {
        f.assistBodies.push(body);
        if (!noCard) { f.pending = [{ id: "ap1", what: "read source code at the folder" }]; await gate; }
        return { status, json: status === 200 ? { say } : null, text: status === 200 ? "" : "boom body from the server", ms: 1 };
      }
      if (route[1] === ROUTES.review()[1]) { f.reviewCalls.push(body); return { status: 200, json: { review: { id: body.review_id, state: "saved" } }, text: "", ms: 1 }; }
      return { status: 404, json: null, text: "", ms: 1 };
    },
    async approvals() { return f.pending; },
    async decide(id, decision) { f.decisions.push([id, decision]); f.pending = []; release(); return { status: 200 }; },
    async reviews() { return openReview ? [{ id: "old", state: "saved" }, { id: "r1", state: "open" }] : [{ id: "old", state: "saved" }]; },
  };
  return f;
}
const quick = { everyMs: 5, waitApprovalMs: 5_000 };

test("useSource(): approve path finds the review card and presses Save", async () => {
  const f = fakeK();
  const r = await useSource(f.k, "/some/folder", { ...quick });
  assert.deepEqual(f.decisions, [["ap1", "approve"]]);
  assert.equal(f.assistBodies[0].text, "use source code /some/folder");
  assert.equal(f.assistBodies[0].session_id, "bench");
  assert.equal(r.approvalSeen, true);
  assert.equal(r.approvals, 1);
  assert.match(r.said, /From the code/);
  assert.equal(r.error, undefined);
  assert.equal(r.review.id, "r1");
  assert.deepEqual(f.reviewCalls, [{ review_id: "r1", action: "save" }]);
  assert.equal(r.saved.state, "saved");
});

test("useSource(): save:false leaves the card open; a folder with a space is quoted", async () => {
  const f = fakeK();
  const r = await useSource(f.k, "/a b/c", { ...quick, save: false, extra: " now" });
  assert.equal(f.assistBodies[0].text, 'use source code "/a b/c" now');
  assert.equal(r.review.id, "r1");
  assert.equal(r.saved, null);
  assert.deepEqual(f.reviewCalls, []);
});

test("useSource(): decline path denies, finds no review card, saves nothing", async () => {
  const f = fakeK({ say: "Okay, I will not read the code." });
  const r = await useSource(f.k, "/some/folder", { ...quick, approve: false });
  assert.deepEqual(f.decisions, [["ap1", "deny"]]);
  assert.equal(r.approvalSeen, true);
  assert.equal(r.review, null);
  assert.equal(r.saved, null);
  assert.deepEqual(f.reviewCalls, []);
});

test("useSource(): the reply gives no review card text -> review stays null", async () => {
  const f = fakeK({ say: "I did not find anything useful." });
  const r = await useSource(f.k, "/some/folder", { ...quick });
  assert.equal(r.review, null);
  assert.equal(r.saved, null);
});

test("useSource(): an open card is missing -> review null, saved null", async () => {
  const f = fakeK({ openReview: false });
  const r = await useSource(f.k, "/x", { ...quick });
  assert.equal(r.review, null);
  assert.equal(r.saved, null);
});

test("useSource(): assist error path reports the status and never throws", async () => {
  const f = fakeK({ status: 500, noCard: true });
  const r = await useSource(f.k, "/x", { ...quick });
  assert.match(r.error, /assist answered 500: boom body/);
  assert.equal(r.approvalSeen, false);
  assert.equal(r.review, null);
  assert.deepEqual(f.decisions, []);
});

test("useSource(): a plain answer with no card (for example a refusal) is seen as no approval", async () => {
  const f = fakeK({ noCard: true, say: "I could not open that folder." });
  const r = await useSource(f.k, "/nope", { ...quick, approve: false });
  assert.equal(r.approvalSeen, false);
  assert.equal(r.said, "I could not open that folder.");
  assert.equal(r.error, undefined);
});
