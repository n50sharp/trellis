// R75-4 (v0.11.0): rung 0, a learned op called straight from the agent (docs/research/api-anything-proposal.md 3.5).
// A fixture op returns its extract in ONE call with no clicks; no cookie value is ever seen by aux or the ledger.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { describe, test } from "node:test";
import vm from "node:vm";

import {
  buildOpRequest,
  callOp,
  classifyOpFailure,
  looksLikeChallenge,
  MemoryOpStaleStore,
  extractPath,
  inPageFetchExpression,
  OpPacer,
  OpRunner,
  type OpFetch,
  type OpLike,
  type OpSend,
  type OpStep,
} from "./op_call.ts";

const COOKIE = "SESSION=s3cr3t-cookie-value-9f8e7d";

const searchOp: OpLike = {
  kind: "http",
  name: "search_items",
  description: "Search the item list by words",
  auth: "pane-profile",
  params: { q: { type: "string", required: true }, limit: { type: "integer", default: 20 } },
  request: { method: "GET", url: "/api/items", query: { q: "{{q}}", limit: "{{limit}}" }, headers: { accept: "application/json" } },
  response: { extract: "$.items[*].title", format: "json" },
  checks: [{ status: 200 }, { path: "$.items", exists: true }],
  readOnly: true,
  untrusted: true,
};
const publicOp: OpLike = {
  kind: "http",
  name: "list_layers",
  description: "List cloud layers",
  auth: "none",
  params: {},
  request: { method: "GET", url: "https://pub.example.test/v1/layers" },
  response: { extract: { names: "$.layers[*].name", count: "$.total" } },
  checks: [],
  readOnly: true,
  untrusted: true,
};

/** A page whose fetch only answers when the page's own cookie rides along; the cookie value lives ONLY in here. */
function fixturePage(opts: { status?: number; body?: unknown; text?: string; type?: string; headers?: Record<string, string>; redirected?: boolean } = {}) {
  const calls: string[] = [];
  const state = { evals: 0, clicks: 0, fetches: [] as Array<{ url: string; init: Record<string, unknown> }> };
  const send: OpSend = async (method, params = {}) => {
    calls.push(method);
    if (method !== "Runtime.evaluate") throw new Error(`unexpected CDP ${method}`);
    state.evals++;
    const sandbox = {
      location: { href: "https://app.example.test/home", origin: "https://app.example.test" },
      AbortSignal,
      fetch: async (url: string, init: Record<string, unknown>) => {
        state.fetches.push({ url, init });
        // the browser adds the cookie itself when credentials are included; nothing here can read it back
        const cookieOk = init.credentials === "include";
        const status = opts.status ?? (cookieOk ? 200 : 401);
        const text = opts.text ?? JSON.stringify(opts.body ?? { items: [{ title: "Green tea" }, { title: "Black tea" }], secret_cookie_used: COOKIE.length });
        return {
          status,
          url,
          redirected: opts.redirected ?? false,
          headers: { get: (n: string) => (n.toLowerCase() === "content-type" ? (opts.type ?? "application/json") : (opts.headers?.[n.toLowerCase()] ?? null)) },
          text: async () => text,
        };
      },
    };
    const value = await vm.runInNewContext(String(params.expression), sandbox);
    return { result: { type: "object", value } };
  };
  return { send, calls, state, opts };
}

describe("buildOpRequest", () => {
  test("fills slots, percent-encodes, applies defaults, resolves a path against the pane origin", () => {
    const r = buildOpRequest(searchOp, { q: "green tea & more/../x" }, "https://app.example.test");
    assert.equal(r.method, "GET");
    assert.equal(r.url, "https://app.example.test/api/items?q=green+tea+%26+more%2F..%2Fx&limit=20");
    assert.equal(r.headers.accept, "application/json");
  });
  test("a slot value can never start a new host", () => {
    const op: OpLike = { ...searchOp, request: { method: "GET", url: "/items/{{q}}" } };
    const r = buildOpRequest(op, { q: "//evil.example.test/x" }, "https://app.example.test");
    assert.equal(new URL(r.url).host, "app.example.test");
    assert.ok(!r.url.includes("//evil"));
  });
  test("missing required, wrong type, bad enum and unknown args are refused with op_bad_args", () => {
    assert.throws(() => buildOpRequest(searchOp, {}, "https://app.example.test"), { code: "op_bad_args" });
    assert.throws(() => buildOpRequest(searchOp, { q: "x", limit: "many" }, "https://app.example.test"), { code: "op_bad_args" });
    assert.throws(() => buildOpRequest(searchOp, { q: "x", nope: 1 }, "https://app.example.test"), { code: "op_bad_args" });
    const en: OpLike = { ...searchOp, params: { q: { type: "string", enum: ["a", "b"] } } };
    assert.throws(() => buildOpRequest(en, { q: "c" }, "https://app.example.test"), { code: "op_bad_args" });
  });
  test("a string number is coerced for an integer slot; a GraphQL-read body gets typed values", () => {
    const op: OpLike = {
      ...searchOp,
      params: { n: { type: "integer" }, term: { type: "string" } },
      request: { method: "POST", url: "/graphql", body: { query: "query($n:Int){items(n:$n){id}}", variables: { n: "{{n}}", term: "x {{term}}" } } },
    };
    const r = buildOpRequest(op, { n: "5", term: "y" }, "https://app.example.test");
    assert.deepEqual(JSON.parse(r.body!), { query: "query($n:Int){items(n:$n){id}}", variables: { n: 5, term: "x y" } });
    assert.equal(r.headers["content-type"], "application/json");
  });
  test("a Cookie or Authorization header in the op is never sent", () => {
    const op: OpLike = { ...searchOp, request: { method: "GET", url: "/a", headers: { Cookie: "a=b", authorization: "Bearer x", "X-CSRF-Token": "t", accept: "text/html" } } };
    const r = buildOpRequest(op, { q: "x" }, "https://app.example.test");
    assert.deepEqual(Object.keys(r.headers), ["accept"]);
  });
});

describe("extractPath", () => {
  const doc = { items: [{ title: "a", tags: ["x", "y"] }, { title: "b", tags: [] }], total: 2, "odd key": { v: 1 } };
  test("dots, indexes, wildcards, bracket keys", () => {
    assert.deepEqual(extractPath(doc, "$.items[*].title"), { found: true, value: ["a", "b"] });
    assert.deepEqual(extractPath(doc, "$.items[0].tags[1]"), { found: true, value: "y" });
    assert.deepEqual(extractPath(doc, "$.total"), { found: true, value: 2 });
    assert.deepEqual(extractPath(doc, "$['odd key'].v"), { found: true, value: 1 });
    assert.deepEqual(extractPath(doc, "$.items[*].tags[*]"), { found: true, value: ["x", "y"] });
  });
  test("a missing path is not found, never undefined data", () => {
    assert.deepEqual(extractPath(doc, "$.nope.deeper"), { found: false });
    assert.deepEqual(extractPath(doc, "$.items[9]"), { found: false });
  });
});

describe("OpPacer", () => {
  test("about 1 s +/-30% between calls to one host, none across hosts", async () => {
    let now = 10_000;
    const waits: number[] = [];
    const pacer = new OpPacer({ now: () => now, sleep: async (ms) => (waits.push(ms), (now += ms)), random: () => 1 });
    await pacer.wait("a.test");
    assert.deepEqual(waits, []);
    now += 100;
    await pacer.wait("a.test"); // 1300 ms gap wanted (random 1 = +30%), 100 already passed
    assert.deepEqual(waits, [1200]);
    await pacer.wait("b.test");
    assert.equal(waits.length, 1);
    const lo = new OpPacer({ now: () => now, sleep: async (ms) => (waits.push(ms), (now += ms)), random: () => 0 });
    await lo.wait("c.test");
    await lo.wait("c.test");
    assert.equal(waits.at(-1), 700);
  });
});

describe("callOp (in-pane)", () => {
  test("one Runtime.evaluate, no clicks; the extract comes back; the page's own credentials are used", async () => {
    const page = fixturePage();
    const r = await callOp({ send: page.send, paneUrl: "https://app.example.test/home", pacer: new OpPacer({ sleep: async () => {} }) }, searchOp, { q: "tea" });
    assert.equal(r.ok, true);
    assert.deepEqual(r.ok && r.data, ["Green tea", "Black tea"]);
    assert.equal(r.ok && r.via, "pane");
    assert.equal(r.ok && r.tier, "API");
    assert.deepEqual(page.calls, ["Runtime.evaluate"]);
    assert.equal(page.state.fetches.length, 1);
    assert.equal(page.state.fetches[0]!.init.credentials, "include");
    assert.equal(page.state.fetches[0]!.url, "https://app.example.test/api/items?q=tea&limit=20");
    assert.ok(!page.calls.some((c) => c.startsWith("Input.")));
  });
  test("no cookie value in the expression, the result or anything returned", async () => {
    const page = fixturePage();
    const seen: string[] = [];
    const send: OpSend = async (m, p) => (seen.push(JSON.stringify(p)), page.send(m, p));
    const r = await callOp({ send, paneUrl: "https://app.example.test/home", pacer: new OpPacer({ sleep: async () => {} }) }, searchOp, { q: "tea" });
    assert.ok(!JSON.stringify(r).includes("s3cr3t"));
    assert.ok(!seen.join("").includes("s3cr3t"));
    assert.ok(!seen.join("").toLowerCase().includes("cookie"));
  });
  test("401 is login_expired; 429 is rate_limited; a failed check is op_check_failed; a missing extract is op_extract_missing", async () => {
    const mk = (p: ReturnType<typeof fixturePage>) => ({ send: p.send, paneUrl: "https://app.example.test/home", pacer: new OpPacer({ sleep: async () => {} }) });
    const a = await callOp(mk(fixturePage({ status: 401, text: "{}" })), searchOp, { q: "x" });
    assert.deepEqual(a.ok === false && a.code, "login_expired");
    const b = await callOp(mk(fixturePage({ status: 429, text: "{}" })), searchOp, { q: "x" });
    assert.deepEqual(b.ok === false && b.code, "rate_limited");
    const c = await callOp(mk(fixturePage({ body: { other: 1 } })), searchOp, { q: "x" });
    assert.deepEqual(c.ok === false && c.code, "op_check_failed");
    const d = await callOp(mk(fixturePage({ body: { items: [] } })), { ...searchOp, checks: [], response: { extract: "$.items[0].title" } }, { q: "x" });
    assert.deepEqual(d.ok === false && d.code, "op_extract_missing");
  });
  test("a pane on another site is refused before any CDP call", async () => {
    const page = fixturePage();
    const abs: OpLike = { ...searchOp, request: { method: "GET", url: "https://app.example.test/api/items" } };
    const r = await callOp({ send: page.send, paneUrl: "https://other.example.test/", pacer: new OpPacer({ sleep: async () => {} }) }, abs, { q: "x" });
    assert.equal(r.ok === false && r.code, "op_wrong_page");
    assert.deepEqual(page.calls, []);
  });
  test("the expression runs in a sandbox page and cannot read document.cookie", () => {
    const e = inPageFetchExpression({ method: "GET", url: "https://app.example.test/x", headers: {} });
    assert.ok(!/document\.cookie/.test(e));
    assert.ok(/credentials:\s*"include"/.test(e));
  });
});

describe("callOp (auth none: core egress)", () => {
  test("one net request through the egress fetch; no pane needed; no credentials sent", async () => {
    const got: Array<{ url: string; init: { method: string; headers?: Record<string, string> } }> = [];
    const egressFetch: OpFetch = async (url, init) => {
      got.push({ url, init });
      return { status: 200, headers: { get: () => "application/json" }, text: async () => JSON.stringify({ layers: [{ name: "cumulus" }, { name: "stratus" }], total: 2 }) };
    };
    const r = await callOp({ egressFetch, pacer: new OpPacer({ sleep: async () => {} }) }, publicOp, {});
    assert.equal(r.ok, true);
    assert.deepEqual(r.ok && r.data, { names: ["cumulus", "stratus"], count: 2 });
    assert.equal(r.ok && r.via, "egress");
    assert.equal(got.length, 1);
    assert.equal(got[0]!.url, "https://pub.example.test/v1/layers");
    assert.ok(!Object.keys(got[0]!.init.headers ?? {}).some((h) => /cookie|authorization/i.test(h)));
  });
  test("without an egress fetch it says so", async () => {
    const r = await callOp({ pacer: new OpPacer({ sleep: async () => {} }) }, publicOp, {});
    assert.equal(r.ok === false && r.code, "op_no_egress");
  });
});

describe("OpRunner", () => {
  function runner(over: Partial<ConstructorParameters<typeof OpRunner>[0]> = {}) {
    const page = fixturePage();
    const steps: OpStep[] = [];
    const r = new OpRunner({
      ops: (app) => (app === "shop" ? [searchOp, publicOp] : []),
      pane: (app, _agent, paneId) => (app === "shop" ? { paneId: paneId ?? "p1", url: "https://app.example.test/home", send: page.send } : undefined),
      record: (s) => void steps.push(s),
      pacer: new OpPacer({ sleep: async () => {} }),
      ...over,
    });
    return { r, page, steps };
  }
  test("call: result is tagged untrusted, one timeline step tier API, no clicks", async () => {
    const { r, page, steps } = runner();
    const out = await r.call({ agentId: "a", app: "shop", op: "search_items", args: { q: "tea" } });
    assert.equal(out.ok, true);
    assert.deepEqual(out.ok && out.tagged, { trust: "untrusted", source: "app-op", op: "search_items", kind: "http", data: ["Green tea", "Black tea"] });
    assert.deepEqual(page.calls, ["Runtime.evaluate"]);
    assert.equal(steps.length, 1);
    assert.equal(steps[0]!.tier, "API");
    assert.equal(steps[0]!.kind, "op");
    assert.equal(steps[0]!.result, "ok");
    assert.equal(steps[0]!.via, "pane");
  });
  test("the recorded step has hashes and counts, no body, no cookie, no arg values", async () => {
    const { r, steps } = runner();
    await r.call({ agentId: "a", app: "shop", op: "search_items", args: { q: "private-search-words" } });
    const j = JSON.stringify(steps);
    assert.ok(!j.includes("Green tea"));
    assert.ok(!j.includes("private-search-words"));
    assert.ok(!j.includes("s3cr3t"));
    assert.match(steps[0]!.result_sha256 ?? "", /^[0-9a-f]{64}$/);
    assert.equal(steps[0]!.args_sha256, createHash("sha256").update(JSON.stringify({ q: "private-search-words" })).digest("hex"));
  });
  test("unknown op lists the ones that exist; unknown app says no ops", async () => {
    const { r } = runner();
    const a = await r.call({ agentId: "a", app: "shop", op: "nope", args: {} });
    assert.equal(a.ok === false && a.code, "op_not_found");
    assert.match(a.ok === false ? a.message : "", /search_items/);
    const b = await r.call({ agentId: "a", app: "ghost", op: "x", args: {} });
    assert.equal(b.ok === false && b.code, "op_not_found");
  });
  test("pane-profile op with no open pane: op_no_pane, nothing sent", async () => {
    const { r, steps } = runner({ pane: () => undefined });
    const out = await r.call({ agentId: "a", app: "shop", op: "search_items", args: { q: "x" } });
    assert.equal(out.ok === false && out.code, "op_no_pane");
    assert.equal(steps.at(-1)?.result, "failed");
  });
  test("auth none op goes through egress even with no pane", async () => {
    const egressFetch: OpFetch = async () => ({ status: 200, headers: { get: () => "application/json" }, text: async () => JSON.stringify({ layers: [{ name: "a" }], total: 1 }) });
    const { r, steps } = runner({ pane: () => undefined, egressFetch });
    const out = await r.call({ agentId: "a", app: "shop", op: "list_layers", args: {} });
    assert.equal(out.ok, true);
    assert.equal(steps[0]!.via, "egress");
  });
  test("a per-call fetch from the tool beats the node's own", async () => {
    let used = "";
    const { r } = runner({ pane: () => undefined });
    const out = await r.call({ agentId: "a", app: "shop", op: "list_layers", args: {}, fetch: async () => ((used = "call"), { status: 200, headers: { get: () => "application/json" }, text: async () => '{"layers":[],"total":0}' }) });
    assert.equal(out.ok, true);
    assert.equal(used, "call");
  });
  describe("trust modes", () => {
    test("allow runs; draft is not run; confirm asks the owner and runs only on approve", async () => {
      const asked: unknown[] = [];
      const mode = { v: "allow" as "allow" | "confirm" | "draft" };
      const { r, page } = runner({
        gate: () => ({ decision: mode.v, rule: "t", mode: "x" }),
        approve: async (q) => (asked.push(q), { approved: false, message: "no thanks" }),
      });
      assert.equal((await r.call({ agentId: "a", app: "shop", op: "search_items", args: { q: "x" } })).ok, true);
      mode.v = "draft";
      const d = await r.call({ agentId: "a", app: "shop", op: "search_items", args: { q: "x" } });
      assert.equal(d.ok === false && d.code, "mode_drafted");
      mode.v = "confirm";
      const c = await r.call({ agentId: "a", app: "shop", op: "search_items", args: { q: "x" } });
      assert.equal(c.ok === false && c.code, "approval_denied");
      assert.equal(asked.length, 1);
      assert.equal(page.state.evals, 1, "only the allowed call reached the page");
    });
    test("the gate sees a read: page_tool, not state changing, the app's origin", async () => {
      const seen: unknown[] = [];
      const { r } = runner({ gate: (i) => (seen.push(i), { decision: "allow", rule: "t" }) });
      await r.call({ agentId: "a", app: "shop", op: "search_items", args: { q: "x" } });
      const i = seen[0] as Record<string, unknown>;
      assert.equal(i.kind, "page_tool");
      assert.equal(i.state_changing, false);
      assert.equal(i.origin, "https://app.example.test");
      assert.equal(i.label, "op:search_items");
    });
    test("approved confirm runs, and the approval card carries op, app and host but not the arg values", async () => {
      const asked: Array<Record<string, unknown>> = [];
      const { r } = runner({ gate: () => ({ decision: "confirm", rule: "apprentice" }), approve: async (q) => (asked.push(q as never), { approved: true }) });
      const out = await r.call({ agentId: "a", app: "shop", op: "search_items", args: { q: "tea" } });
      assert.equal(out.ok, true);
      assert.equal(asked[0]!.op, "search_items");
      assert.equal(asked[0]!.host, "app.example.test");
      assert.match(String(asked[0]!.summary), /search_items/);
    });
  });
  test("list shows each op with its params and auth, no request templates", () => {
    const { r } = runner();
    const l = r.list("shop");
    assert.deepEqual(l.map((o) => o.name), ["search_items", "list_layers"]);
    assert.equal(l[0]!.auth, "pane-profile");
    assert.ok(!JSON.stringify(l).includes("/api/items"));
  });
  test("match picks the op whose name and words fit a read", () => {
    const { r } = runner();
    assert.equal(r.match("shop", "search the item list for tea")?.name, "search_items");
    assert.equal(r.match("shop", "what cloud layers are there")?.name, "list_layers");
    assert.equal(r.match("shop", "click the blue button"), undefined);
  });
});

// ------------------------------------------------------------------------------------------------ R75-5: drift and fallback

const CHALLENGE_HTML = '<!doctype html><html><head><title>Just a moment...</title></head><body><div id="cf-chl-widget">Checking your browser before accessing the site.</div></body></html>';

describe("R75-5 classifyOpFailure (API-Anything: only drift says something about the op)", () => {
  test("drift marks the op stale; login, throttle, challenge, server and refusal do not", () => {
    const stale = (c: Parameters<typeof classifyOpFailure>[0], status?: number) => classifyOpFailure(c, status).stale;
    assert.equal(stale("op_check_failed", 200), true);
    assert.equal(stale("op_extract_missing", 200), true);
    assert.equal(stale("op_not_json", 200), true);
    assert.equal(stale("op_http_error", 404), true);
    assert.equal(stale("op_http_error", 410), true);
    assert.equal(stale("op_http_error", 400), true);
    assert.equal(stale("op_http_error", 500), false);
    assert.equal(stale("op_http_error", 503), false);
    assert.equal(stale("op_http_error", 403), false, "a 403 may be this network being refused: nothing learned about the op");
    assert.equal(stale("op_http_error", 408), false);
    assert.equal(stale("login_expired", 401), false);
    assert.equal(stale("rate_limited", 429), false);
    assert.equal(stale("op_challenged", 403), false);
    assert.equal(stale("op_fetch_failed"), false);
    assert.equal(stale("op_too_large", 200), false);
    assert.equal(stale("op_bad_args"), false);
  });
  test("every failure of the call itself drops to the page; a bad argument or an unknown op does not", () => {
    for (const c of ["login_expired", "rate_limited", "op_challenged", "op_check_failed", "op_extract_missing", "op_http_error", "op_not_json", "op_fetch_failed", "op_too_large", "op_stale"] as const) assert.equal(classifyOpFailure(c).fallback, true, c);
    for (const c of ["op_bad_args", "op_not_found", "mode_drafted", "approval_denied", "aborted"] as const) assert.equal(classifyOpFailure(c).fallback, false, c);
  });
});

describe("R75-5 looksLikeChallenge", () => {
  test("a bot-check page is a challenge; a normal error or JSON is not", () => {
    assert.equal(looksLikeChallenge(403, "text/html", CHALLENGE_HTML, ""), true);
    assert.equal(looksLikeChallenge(503, "text/html", "<html>Attention Required! | Cloudflare</html>", ""), true);
    assert.equal(looksLikeChallenge(200, "text/html", CHALLENGE_HTML, ""), true);
    assert.equal(looksLikeChallenge(403, "application/json", "{}", "challenge"), true, "cf-mitigated: challenge");
    assert.equal(looksLikeChallenge(403, "text/html", "<html>Forbidden</html>", ""), false);
    assert.equal(looksLikeChallenge(404, "text/html", "<html>not found</html>", ""), false);
    assert.equal(looksLikeChallenge(200, "application/json", '{"captcha":"solved"}', ""), false);
    assert.equal(looksLikeChallenge(200, "text/html", "<html><article>" + "an essay about the captcha ".repeat(4000) + "</article></html>", ""), false);
  });
});

describe("R75-5 callOp drift", () => {
  const deps = (p: ReturnType<typeof fixturePage>, pacer = new OpPacer({ sleep: async () => {} })) => ({ send: p.send, paneUrl: "https://app.example.test/home", pacer });
  test("a changed shape is op_check_failed, flagged stale and as a fall back to the page", async () => {
    const r = await callOp(deps(fixturePage({ body: { results: [] } })), searchOp, { q: "x" });
    assert.equal(r.ok === false && r.code, "op_check_failed");
    assert.equal(r.ok === false && r.stale, true);
    assert.equal(r.ok === false && r.fallback, true);
  });
  test("a 404 is stale, a 500 and a 403 are not, a 401 is a login that ended", async () => {
    const f = async (status: number, text = "{}") => callOp(deps(fixturePage({ status, text })), searchOp, { q: "x" });
    const staleOf = async (status: number) => {
      const r = await f(status);
      return r.ok === false ? r.stale : "ok";
    };
    assert.equal(await staleOf(404), true);
    assert.equal(await staleOf(500), undefined);
    assert.equal(await staleOf(403), undefined);
    const e = await f(401);
    assert.equal(e.ok === false && e.code, "login_expired");
    assert.equal(e.ok === false && e.stale, undefined);
    assert.equal(e.ok === false && e.fallback, true);
  });
  test("HTML where JSON was learned is stale; the same HTML after a redirect is a login that ended", async () => {
    const a = await callOp(deps(fixturePage({ type: "text/html", text: "<html>new site</html>" })), searchOp, { q: "x" });
    assert.equal(a.ok === false && a.code, "op_not_json");
    assert.equal(a.ok === false && a.stale, true);
    const b = await callOp(deps(fixturePage({ type: "text/html", text: "<html>sign in</html>", redirected: true })), searchOp, { q: "x" });
    assert.equal(b.ok === false && b.code, "login_expired");
    assert.equal(b.ok === false && b.stale, undefined);
  });
});

describe("R75-5 callOp challenge and cool-down", () => {
  function clock() {
    const c = { t: 1_000_000 };
    return { c, pacer: new OpPacer({ now: () => c.t, sleep: async (ms) => void (c.t += ms), random: () => 0.5 }) };
  }
  const mk = (p: ReturnType<typeof fixturePage>, pacer: OpPacer) => ({ send: p.send, paneUrl: "https://app.example.test/home", pacer });

  test("a challenge page is op_challenged, never stale, never retried: the host cools down and nothing more is sent", async () => {
    const { c, pacer } = clock();
    const page = fixturePage({ status: 403, type: "text/html", text: CHALLENGE_HTML });
    const a = await callOp(mk(page, pacer), searchOp, { q: "x" });
    assert.equal(a.ok === false && a.code, "op_challenged");
    assert.equal(a.ok === false && a.stale, undefined);
    assert.match(a.ok === false ? a.message : "", /never solves|not solve|does not try/i);
    assert.equal(page.state.evals, 1);
    const b = await callOp(mk(page, pacer), searchOp, { q: "y" });
    assert.equal(b.ok === false && b.code, "op_challenged");
    assert.equal(page.state.evals, 1, "cooling down: no second request");
    assert.match(b.ok === false ? b.message : "", /no request sent/);
    c.t += 6 * 60_000;
    page.opts.status = 200;
    page.opts.type = "application/json";
    page.opts.text = JSON.stringify({ items: [{ title: "Green tea" }] });
    const d = await callOp(mk(page, pacer), searchOp, { q: "z" });
    assert.equal(d.ok, true, "after the cool-down the op works again");
  });

  test("429 cools the host down for Retry-After; the next call sends nothing; other hosts are not held", async () => {
    const { c, pacer } = clock();
    const page = fixturePage({ status: 429, text: "{}", headers: { "retry-after": "30" } });
    const a = await callOp(mk(page, pacer), searchOp, { q: "x" });
    assert.equal(a.ok === false && a.code, "rate_limited");
    assert.equal(a.ok === false && a.stale, undefined);
    assert.equal(page.state.evals, 1);
    c.t += 10_000;
    const b = await callOp(mk(page, pacer), searchOp, { q: "x" });
    assert.equal(b.ok === false && b.code, "rate_limited");
    assert.match(b.ok === false ? b.message : "", /no request sent/);
    assert.match(b.ok === false ? b.message : "", /2\d s/, "about 20 s left");
    assert.equal(page.state.evals, 1);
    const other = await callOp({ egressFetch: async () => ({ status: 200, headers: { get: () => "application/json" }, text: async () => '{"layers":[],"total":0}' }), pacer }, publicOp, {});
    assert.equal(other.ok, true, "another host is not cooling");
    c.t += 25_000;
    page.opts.status = 200;
    page.opts.text = JSON.stringify({ items: [{ title: "a" }] });
    assert.equal((await callOp(mk(page, pacer), searchOp, { q: "x" })).ok, true);
  });

  test("429 without Retry-After cools down for a default minute, and an absurd Retry-After is capped", async () => {
    const { c, pacer } = clock();
    const page = fixturePage({ status: 429, text: "{}" });
    await callOp(mk(page, pacer), searchOp, { q: "x" });
    c.t += 50_000;
    assert.equal((await callOp(mk(page, pacer), searchOp, { q: "x" })).ok === false && page.state.evals, 1);
    c.t += 20_000;
    page.opts.headers = { "retry-after": "999999" };
    await callOp(mk(page, pacer), searchOp, { q: "x" });
    assert.equal(page.state.evals, 2);
    c.t += 11 * 60_000;
    await callOp(mk(page, pacer), searchOp, { q: "x" });
    assert.equal(page.state.evals, 3, "capped at ten minutes");
  });
});

describe("R75-5 OpRunner: stale, fall back, re-learn", () => {
  function runner(over: Partial<ConstructorParameters<typeof OpRunner>[0]> = {}, pageOpts: Parameters<typeof fixturePage>[0] = {}) {
    const page = fixturePage(pageOpts);
    const steps: OpStep[] = [];
    const stale = new MemoryOpStaleStore();
    const ops: { v: OpLike[] } = { v: [searchOp, publicOp] };
    const r = new OpRunner({
      ops: (app) => (app === "shop" ? ops.v : []),
      pane: (app, _agent, paneId) => (app === "shop" ? { paneId: paneId ?? "p1", url: "https://app.example.test/home", send: page.send } : undefined),
      record: (s) => void steps.push(s),
      pacer: new OpPacer({ sleep: async () => {} }),
      stale,
      ...over,
    });
    return { r, page, steps, stale, ops };
  }
  const call = (r: OpRunner, op = "search_items") => r.call({ agentId: "a", app: "shop", op, args: { q: "tea" } });

  test("fixture changes shape: the op is marked stale, the answer says to use the page, the step reads 'API (failed) -> page'", async () => {
    const { r, page, steps, stale } = runner({}, { body: { results: [{ name: "Green tea" }] } });
    const out = await call(r);
    assert.equal(out.ok === false && out.code, "op_check_failed");
    assert.equal(out.ok === false && out.stale, true);
    assert.equal(out.ok === false && out.fallback, "page");
    assert.match(out.ok === false ? out.message : "", /stale/);
    assert.match(out.ok === false ? out.message : "", /re-learn/i);
    assert.match(out.ok === false ? out.message : "", /Apprentice/);
    assert.equal(steps.length, 1);
    assert.equal(steps[0]!.result, "failed");
    assert.equal(steps[0]!.tier, "API");
    assert.equal(steps[0]!.stale, true);
    assert.equal(steps[0]!.fallback, "page");
    assert.equal(steps[0]!.summary, "API search_items (failed) -> page");
    assert.equal(stale.get("shop", "search_items")?.code, "op_check_failed");
    assert.equal(page.state.evals, 1);
  });

  test("a stale op is not called again: no request, no approval card, no pacing; the page is the way, until it is re-learned", async () => {
    const asked: unknown[] = [];
    const { r, page, steps, ops } = runner({ gate: () => ({ decision: "confirm", rule: "apprentice" }), approve: async (q) => (asked.push(q), { approved: true }) }, { body: { results: [] } });
    await call(r);
    assert.equal(asked.length, 1);
    const again = await call(r);
    assert.equal(again.ok === false && again.code, "op_stale");
    assert.equal(again.ok === false && again.fallback, "page");
    assert.equal(asked.length, 1, "no second card for a call that cannot run");
    assert.equal(page.state.evals, 1, "no second request");
    assert.equal(steps.at(-1)!.summary, "API search_items (failed) -> page");
    // re-learned: a new version of the op (its request changed) is a fresh op
    ops.v = [{ ...searchOp, request: { ...searchOp.request!, url: "/api/v2/items" } }, publicOp];
    page.opts.body = { items: [{ title: "Green tea" }] };
    const fixed = await call(r);
    assert.equal(fixed.ok, true);
    assert.equal(asked.length, 2);
  });

  test("list marks a stale op so the agent skips it", async () => {
    const { r } = runner({}, { body: {} });
    await call(r);
    const l = r.list("shop");
    assert.match(l.find((o) => o.name === "search_items")!.description, /\[stale/);
    assert.doesNotMatch(l.find((o) => o.name === "list_layers")!.description, /stale/);
    assert.equal(r.match("shop", "search the item list for tea"), undefined, "a stale op is not picked for a plain-words read");
  });

  test("login expired: falls back to the page, is NOT stale, and the same op works again once the login is back", async () => {
    const { r, page, steps, stale } = runner({}, { status: 401, text: "{}" });
    const a = await call(r);
    assert.equal(a.ok === false && a.code, "login_expired");
    assert.equal(a.ok === false && a.stale, undefined);
    assert.equal(a.ok === false && a.fallback, "page");
    assert.equal(stale.get("shop", "search_items"), undefined);
    assert.equal(steps[0]!.summary, "API search_items (failed) -> page");
    assert.equal(steps[0]!.stale, undefined);
    // the vault login refreshed the pane: the same fetch now answers
    page.opts.status = 200;
    page.opts.text = JSON.stringify({ items: [{ title: "Green tea" }] });
    const b = await call(r);
    assert.equal(b.ok, true);
    assert.deepEqual(b.ok && b.tagged.data, ["Green tea"]);
  });

  test("a challenge or a rate limit falls back but never marks the op stale", async () => {
    const { r, stale } = runner({}, { status: 403, type: "text/html", text: CHALLENGE_HTML });
    const a = await call(r);
    assert.equal(a.ok === false && a.code, "op_challenged");
    assert.equal(a.ok === false && a.fallback, "page");
    assert.equal(stale.get("shop", "search_items"), undefined);
    assert.doesNotMatch(a.ok === false ? a.message : "", /re-learn/i, "a challenge says wait and use the page, not re-learn");
  });

  test("a failure that says nothing about the op (bad args, unknown op, denied approval) is not a fall back", async () => {
    const { r, steps } = runner({ gate: () => ({ decision: "confirm", rule: "t" }), approve: async () => ({ approved: false }) });
    const a = await r.call({ agentId: "a", app: "shop", op: "search_items", args: {} });
    assert.equal(a.ok === false && a.code, "approval_denied");
    assert.equal(a.ok === false && a.fallback, undefined);
    assert.equal(steps[0]!.fallback, undefined);
    assert.notEqual(steps[0]!.summary, "API search_items (failed) -> page");
  });

  test("the stale mark and the step carry no body, no argument value and no login value", async () => {
    const { r, steps, stale } = runner({}, { body: { results: [{ secret: COOKIE }] } });
    await r.call({ agentId: "a", app: "shop", op: "search_items", args: { q: "private-words" } });
    const j = JSON.stringify([steps, stale.get("shop", "search_items")]);
    assert.ok(!j.includes("private-words"));
    assert.ok(!j.includes("s3cr3t"));
  });
});
