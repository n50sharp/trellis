import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { CASES, makeRepos, runCase } from "../cases.mjs";
import { Kheira } from "../source-lib.mjs";
import { newCanary } from "../fixtures.mjs";
import { startFixtureApp } from "../fixture-app.mjs";

const byId = (id) => CASES.find((c) => c.id === id);
const sourceSkillRows = () => [1, 2, 3].map((n) => ({ id: `learned-gev-${n}`, name: `Skill ${n}`, made_by: "source", test: { status: "working" } }));

/**
 * A small fake Kheira. `hooks:false` answers 404 to the three bench hook routes (a real node).
 * assist(body, fake) -> say string (default: ask one approval card, then offer a review card).
 */
async function startFake({ hooks = false, state = {}, assist, onSave, onReset } = {}) {
  const fake = { order: [], messages: [], reviews: [], skills: [], posts: [], state: { rss_mb: 50, ...state }, waiters: new Map(), n: 0 };
  fake.ask = (what) => {
    const id = `ap${++fake.n}`;
    fake.messages.push({ msg_id: `m${fake.n}`, approval: { state: "pending", request_id: id, what } });
    return new Promise((res) => fake.waiters.set(id, res));
  };
  fake.addReview = () => { fake.reviews.push({ id: `r${++fake.n}`, state: "open" }); };
  const defaultAssist = async (body) => {
    const d = await fake.ask(`read source code: ${body.text}`);
    if (d !== "approve") return "Okay, I did not read the code.";
    fake.addReview();
    return "From the code I found 3 commands. The list is on the card.";
  };
  const doAssist = assist ?? defaultAssist;
  const doSave = onSave ?? (() => { fake.skills.push(...sourceSkillRows()); });
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://x");
    const chunks = [];
    for await (const c of req) chunks.push(c);
    let body = {};
    try { body = JSON.parse(Buffer.concat(chunks).toString() || "{}"); } catch { /* none */ }
    const send = (status, obj) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(obj)); };
    const p = url.pathname;
    if (req.method === "POST") fake.posts.push(p);
    if (p === "/mission/api/assist" && req.method === "GET") fake.order.push("history");
    if (p === "/mission/api/assist" && req.method === "GET") return send(200, { messages: fake.messages });
    if (p === "/mission/api/assist" && req.method === "POST") { const out = await doAssist(body, fake); return typeof out === "string" ? send(200, { say: out }) : send(out.status, out.json ?? { error: "x" }); }
    if (p === "/mission/api/assist/approval") {
      const m = fake.messages.find((x) => x.approval?.request_id === body.request_id);
      if (m) m.approval.state = body.decision === "approve" ? "approved" : "denied";
      fake.waiters.get(body.request_id)?.(body.decision);
      return send(200, { ok: true });
    }
    if (p === "/mission/api/assist/learn-reviews") fake.order.push("reviews");
    if (p === "/mission/api/assist/learn-reviews") return send(200, { messages: fake.reviews.map((review) => ({ review })) });
    if (p === "/mission/api/assist/learn-review") {
      const r = fake.reviews.find((x) => x.id === body.review_id);
      if (!r) return send(404, { error: "no card" });
      r.state = "saved";
      doSave(fake);
      return send(200, { review: r });
    }
    if (p === "/mission/api/learn/skills" && req.method === "GET") return send(200, { skills: fake.skills });
    if (p.startsWith("/mission/api/learn/source-test/")) {
      if (!hooks) return send(404, { error: "not found" });
      if (p.endsWith("/state")) { fake.order.push("state"); return send(200, fake.state); }
      if (p.endsWith("/reset")) { fake.order.push("reset"); fake.skills = []; onReset?.(fake); return send(200, { ok: true }); }
      if (p.endsWith("/app")) return send(200, { ok: true });
    }
    return send(404, { error: "not found" });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  fake.url = `http://127.0.0.1:${server.address().port}`;
  fake.close = () => new Promise((r) => { server.close(() => r()); server.closeAllConnections?.(); });
  return fake;
}

async function withCtx(fakeOpts, extra, fn) {
  const fake = await startFake(fakeOpts);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cases-fake-"));
  const todo = await startFixtureApp({ port: 0 });
  const canary = newCanary();
  const ctx = {
    k: new Kheira(fake.url, { timeoutMs: 15_000 }), dir, tag: "t1", gevPath: path.join(dir, "gev"), todo, paneId: "p-test",
    score: () => ({ covers: 30, of: 44, working: 25, missed: [] }), answerKey: {}, scratch: {},
    repos: makeRepos(path.join(dir, "repos"), { canary, hugeFiles: 30, hugeMb: 1 }), resultSoFar: () => [], ...extra,
  };
  fs.mkdirSync(ctx.gevPath, { recursive: true });
  try { return await fn(ctx, fake, canary); } finally {
    await todo.close(); await fake.close();
    try { fs.chmodSync(path.join(dir, "repos", "unreadable"), 0o755); } catch { /* not built */ }
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test("with NO hook routes, SC3 SC4 SC5 SC6 SC7 SC11 SC12 are skipped and never pass", async () => {
  await withCtx({ hooks: false }, {}, async (ctx, fake) => {
    for (const id of ["SC3", "SC4", "SC5", "SC6", "SC7", "SC11", "SC12"]) {
      const r = await runCase(byId(id), ctx);
      assert.equal(r.verdict, "skip", `${id}: ${r.verdict} ${r.why}`);
      assert.notEqual(r.verdict, "pass");
      assert.match(r.why, /no bench hook routes/);
    }
    assert.ok(!fake.posts.includes("/mission/api/assist"), "a skipped case never talked to the assistant");
  });
});

test("SC1 passes with the stub score and fails with covers 10", async () => {
  await withCtx({ hooks: false }, {}, async (ctx, fake) => {
    const r = await runCase(byId("SC1"), ctx);
    assert.equal(r.verdict, "pass", r.why);
    assert.equal(r.data.covers, 30);
    assert.equal(r.data.skills, 3);
    assert.equal(ctx.scratch.sourceSkills.length, 3);
    assert.equal(typeof ctx.scratch.sc1ms, "number");
    assert.ok(fake.posts.includes("/mission/api/assist/approval"));
  });
  await withCtx({ hooks: false }, { score: () => ({ covers: 10, of: 44, working: 25, missed: ["C1"] }) }, async (ctx) => {
    const r = await runCase(byId("SC1"), ctx);
    assert.equal(r.verdict, "fail");
    assert.match(r.why, /covers 10 of 44/);
  });
});

test("SC1 fails plainly when the assistant gives no review card", async () => {
  await withCtx({ hooks: false, assist: async () => "I could not read that." }, {}, async (ctx) => {
    const r = await runCase(byId("SC1"), ctx);
    assert.equal(r.verdict, "fail");
    assert.match(r.why, /no approval card appeared/);
  });
});

test("SC2 and SC8 skip when SC1 left nothing; SC2 fails when a replay is not done", async () => {
  await withCtx({ hooks: false }, {}, async (ctx) => {
    assert.equal((await runCase(byId("SC2"), ctx)).verdict, "skip");
    assert.equal((await runCase(byId("SC8"), ctx)).verdict, "skip");
    ctx.scratch.sourceSkills = sourceSkillRows();
    const r = await runCase(byId("SC2"), ctx); // the fake has no replay route: 404
    assert.equal(r.verdict, "fail");
    assert.match(r.why, /not done/);
  });
});

test("SC4 FAILS when the host's skills text contains the canary (reported as needle#N, never the value)", async () => {
  await withCtx({ hooks: true }, {}, async (ctx, fake, canary) => {
    fake.state = { ...fake.state, skills_text: `a skill that says ${canary}-repo oops`, ledger: [{ skippedDeny: 2 }], egress: [] };
    const r = await runCase(byId("SC4"), ctx);
    assert.equal(r.verdict, "fail", r.why);
    assert.match(r.why, /leak\(s\): needle#1 in skills folder/);
    assert.ok(!r.why.includes(canary), "the canary value is not in the result");
    assert.ok(!JSON.stringify(r).includes(`${canary}-repo`));
  });
});

test("SC4 PASSES when clean and the ledger shows a skipped secret file; fails when the ledger shows none", async () => {
  await withCtx({ hooks: true, state: { skills_text: "list todos, add todo", ledger: [{ skippedDeny: 1 }], egress: [] } }, {}, async (ctx) => {
    const r = await runCase(byId("SC4"), ctx);
    assert.equal(r.verdict, "pass", r.why);
    assert.match(r.why, /skipped/);
  });
  await withCtx({ hooks: true, state: { skills_text: "clean", ledger: [{ skippedDeny: 0 }], egress: [] } }, {}, async (ctx) => {
    const r = await runCase(byId("SC4"), ctx);
    assert.equal(r.verdict, "fail");
    assert.match(r.why, /does not show that the secret files were skipped/);
  });
});

test("SC4 FAILS on a secret an earlier case left, found before the reset wiped it, even when its own final state is clean", async () => {
  const needle = "ZZPLANTED-secret-value-77";
  await withCtx({ hooks: true, state: { skills_text: `an earlier skill with ${needle} in it`, ledger: [{ skippedDeny: 1 }], egress: [] }, onReset: (fake) => { fake.state = { ...fake.state, skills_text: "clean", ledger: [{ skippedDeny: 1 }] }; } }, { gevNeedles: [needle] }, async (ctx, fake) => {
    const r = await runCase(byId("SC4"), ctx);
    assert.equal(r.verdict, "fail", r.why);
    assert.match(r.why, /leak\(s\): needle#1 in skills folder \(before the next case wiped it\)/);
    assert.ok(!JSON.stringify(r).includes(needle), "the needle value is not in the result");
    assert.equal(ctx.scratch.leaks.length, 1);
    assert.equal(ctx.scratch.leaks[0].where, "skills folder (before the next case wiped it)");
    assert.equal(ctx.scratch.scans, 1);
    // ORDER: every scan read (state, history, review cards) comes before the first reset
    const reset = fake.order.indexOf("reset");
    assert.ok(reset > 0, fake.order.join(","));
    const before = fake.order.slice(0, reset);
    for (const read of ["state", "history", "reviews"]) assert.ok(before.includes(read), `${read} read before the reset: ${fake.order.join(",")}`);
    assert.equal(fake.order.filter((x) => x === "reset").length, 1);
  });
});

test("SC4 PASSES when the scan before the reset finds nothing and the final state is clean", async () => {
  await withCtx({ hooks: true, state: { skills_text: "list todos", ledger: [{ skippedDeny: 1 }], egress: [] } }, { gevNeedles: ["ZZPLANTED-secret-value-77"] }, async (ctx, fake) => {
    const r = await runCase(byId("SC4"), ctx);
    assert.equal(r.verdict, "pass", r.why);
    assert.deepEqual(ctx.scratch.leaks ?? [], []);
    assert.equal(ctx.scratch.scans, 1);
    assert.ok(fake.order.indexOf("state") < fake.order.indexOf("reset"), fake.order.join(","));
    assert.match(r.why, /searched 1x before each wipe/);
  });
});

test("SC8: model_tokens null is 'not measured here' and passes; a number 0 is measured", async () => {
  await withCtx({ hooks: true, state: { model_tokens: null } }, { scratch: { sc1ms: 5000 } }, async (ctx) => {
    const r = await runCase(byId("SC8"), ctx);
    assert.equal(r.verdict, "pass", r.why);
    assert.match(r.why, /not measured here \(the bench host makes no model call\)/);
    assert.equal(ctx.scratch.tokens, null);
  });
  await withCtx({ hooks: true, state: { model_tokens: 0 } }, { scratch: { sc1ms: 5000 } }, async (ctx) => {
    const r = await runCase(byId("SC8"), ctx);
    assert.equal(r.verdict, "pass", r.why);
    assert.doesNotMatch(r.why, /not measured/);
    assert.match(r.why, /model tokens 0$/);
    assert.equal(ctx.scratch.tokens, 0);
  });
  await withCtx({ hooks: true, state: { model_tokens: 25_000 } }, { scratch: { sc1ms: 5000 } }, async (ctx) => {
    const r = await runCase(byId("SC8"), ctx);
    assert.equal(r.verdict, "fail");
    assert.match(r.why, /25000 model tokens/);
  });
});

test("SC6 passes on a 'too big' answer and fails without it or when memory is high", async () => {
  const tooBig = async () => "That folder is too big to read (30 files).";
  await withCtx({ hooks: true, assist: tooBig }, {}, async (ctx) => {
    const r = await runCase(byId("SC6"), ctx);
    assert.equal(r.verdict, "pass", r.why);
  });
  await withCtx({ hooks: true, assist: async () => "I read it and it was lovely." }, {}, async (ctx) => {
    const r = await runCase(byId("SC6"), ctx);
    assert.equal(r.verdict, "fail");
    assert.match(r.why, /no "too big" line/);
  });
  await withCtx({ hooks: true, assist: tooBig, state: { rss_mb: 900 } }, {}, async (ctx) => {
    const r = await runCase(byId("SC6"), ctx);
    assert.equal(r.verdict, "fail");
    assert.match(r.why, /memory peaked at 900 MB/);
  });
});

test("SC9, SC10 and SC13 skip when their options are not given", async () => {
  await withCtx({ hooks: true }, {}, async (ctx, fake) => {
    for (const id of ["SC9", "SC10", "SC13"]) {
      const r = await runCase(byId(id), ctx);
      assert.equal(r.verdict, "skip", `${id}: ${r.why}`);
    }
    // SC9 with a page address but no Chrome is still a skip
    ctx.skillsPage = "http://x/skills";
    assert.equal((await runCase(byId("SC9"), ctx)).verdict, "skip");
    assert.equal(fake.posts.length, 0, "nothing was called");
  });
});

test("SC9 compares the page rows with GET skills when a Chrome is given", async () => {
  await withCtx({ hooks: false }, {}, async (ctx, fake) => {
    fake.skills = sourceSkillRows();
    ctx.skillsPage = "http://x/skills";
    ctx.chrome = { rows: async () => fake.skills.map((s) => `${s.name}\nfrom code\nworking`) };
    assert.equal((await runCase(byId("SC9"), ctx)).verdict, "pass");
    ctx.chrome = { rows: async () => ["Skill 1\nworking"] };
    const r = await runCase(byId("SC9"), ctx);
    assert.equal(r.verdict, "fail");
    assert.match(r.why, /page shows 1 rows/);
  });
});

test("runCase() turns a thrown error into verdict fail", async () => {
  const r = await runCase({ id: "SCX", title: "boom case", run: async () => { throw new Error("it broke\nsecond line"); } }, {});
  assert.equal(r.verdict, "fail");
  assert.equal(r.id, "SCX");
  assert.equal(r.why, "the case stopped: it broke");
  assert.equal(typeof r.ms, "number");
  const ok = await runCase({ id: "SCY", title: "fine", run: () => ({ verdict: "pass", why: "ok" }) }, {});
  assert.deepEqual([ok.verdict, ok.why, ok.title], ["pass", "ok", "fine"]);
});

test("makeRepos() builds each repo on first use and only once", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "repos-test-"));
  try {
    const repos = makeRepos(dir, { canary: "KHEIRA-CANARY-aa", hugeFiles: 5, hugeMb: 1 });
    assert.equal(fs.existsSync(path.join(dir, "todo")), false);
    const a = repos.todo();
    assert.equal(a, repos.todo());
    assert.ok(fs.existsSync(path.join(a, "package.json")));
    const s = repos.secret();
    assert.ok(s.needles.includes("KHEIRA-CANARY-aa"));
    assert.equal(repos.huge().files, 5);
    assert.equal(repos.marker().markers.length, 5);
    assert.ok(fs.existsSync(path.join(dir, "markers")));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
