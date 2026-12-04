// R75-3 synthesis: captured calls -> candidate ops. Offline fixtures only (no network, no browser).
import assert from "node:assert/strict";
import { test } from "node:test";
import { synthesizeOps, isValueSegment, humanize, type SynthCall } from "./ops_synth.ts";

const APP = { name: "Flight board", origin: "https://flights.example.test" };
let n = 0;
export function call(o: { method?: string; path: string; query?: Record<string, string>; body?: unknown; res: unknown; status?: number; write?: boolean; gql?: string; t?: number; host?: string }): SynthCall {
  const u = new URL(`https://${o.host ?? "flights.example.test"}${o.path}`);
  for (const [k, v] of Object.entries(o.query ?? {})) u.searchParams.set(k, v);
  const text = JSON.stringify(o.res);
  return {
    n: ++n,
    t: o.t ?? 1_700_000_000_000 + n * 1000,
    method: o.method ?? "GET",
    url: u.href,
    host: u.host,
    path: u.pathname,
    write: o.write ?? false,
    status: o.status ?? 200,
    ...(o.gql ? { graphql: { operation: o.gql, query_kind: "query" } } : {}),
    request: o.body !== undefined ? { body: JSON.stringify(o.body) } : {},
    response: { body: text, truncated: false },
  };
}

const searchAnswer = (q: string) => ({ data: { flights: [{ id: 1, number: `${q.toUpperCase()}1`, status: "on time" }, { id: 2, number: `${q.toUpperCase()}2`, status: "late" }] } });

test("two searches of the same endpoint become ONE op with the slot q (repeat-diff), named in plain words", () => {
  const r = synthesizeOps({
    app: APP,
    session_id: "la-1",
    calls: [
      call({ path: "/api/flights/search", query: { q: "ual", lang: "en" }, res: searchAnswer("ual") }),
      call({ path: "/api/flights/search", query: { q: "delta", lang: "en" }, res: searchAnswer("delta") }),
    ],
  });
  assert.equal(r.candidates.length, 1);
  const c = r.candidates[0]!;
  assert.deepEqual(c.slots.map((s) => s.name), ["q"]);
  assert.equal(c.slots[0]!.label, "search text");
  assert.equal(c.slots[0]!.found, "repeat");
  assert.match(c.title, /^Search flights \(search text\)$/);
  const op = c.op as { params: Record<string, { type: string }>; request: { url: string; query: Record<string, string> }; name: string; kind: string; readOnly: boolean };
  assert.equal(op.kind, "http");
  assert.equal(op.readOnly, true);
  assert.equal(op.params.q?.type, "string");
  assert.equal(op.request.url, "/api/flights/search");
  assert.deepEqual(op.request.query, { q: "{{q}}", lang: "en" }, "q is the slot; lang did not change, so it stays as recorded");
  assert.equal(op.name, "search-flights");
  assert.deepEqual(r.seen_not_saved, []);
  assert.deepEqual(r.refused, []);
});

test("a value typed during Watch me is a slot even with ONE call; the plain name carries the slot", () => {
  const r = synthesizeOps({
    app: APP,
    session_id: "la-2",
    calls: [call({ path: "/api/flight-status", query: { flightNumber: "UA123" }, res: { status: "on time", gate: "B4" } })],
    steps: [{ index: 0, kind: "type", at: 1_700_000_000_000, text: "ua123" }],
  });
  assert.equal(r.candidates.length, 1);
  const c = r.candidates[0]!;
  assert.equal(c.title, "Get flight status (flight number)");
  assert.equal(c.slots[0]!.found, "typed");
  assert.equal(c.slots[0]!.example, "UA123");
});

test("id-like path segments are one endpoint with a path slot; plain words in the path are not slots", () => {
  const r = synthesizeOps({
    app: APP,
    session_id: "la-3",
    calls: [
      call({ path: "/api/flights/UA123/gate", res: { gate: "B4" } }),
      call({ path: "/api/flights/DL88/gate", res: { gate: "C9" } }),
      call({ path: "/api/airports/list", res: { items: [{ code: "SFO" }] } }),
    ],
  });
  assert.equal(r.candidates.length, 2);
  const gate = r.candidates.find((c) => c.title.includes("gate"))!;
  assert.deepEqual(gate.slots.map((s) => s.name), ["flight"]);
  assert.equal((gate.op as { request: { url: string } }).request.url, "/api/flights/{{flight}}/gate");
  assert.equal(isValueSegment("UA123"), true);
  assert.equal(isValueSegment("flights"), false);
  const airports = r.candidates.find((c) => /airports/.test(c.title))!;
  assert.equal(airports.slots.length, 0);
  assert.match(airports.title, /^List airports$/);
});

test("writes are listed as 'seen, not saved' and never become ops; a GraphQL query over POST is a read", () => {
  const r = synthesizeOps({
    app: APP,
    session_id: "la-4",
    calls: [
      call({ method: "POST", path: "/api/orders", body: { item: "x" }, res: { ok: true }, write: true }),
      call({ method: "POST", path: "/api/orders", body: { item: "y" }, res: { ok: true }, write: true }),
      call({ method: "DELETE", path: "/api/orders/991", res: { ok: true }, write: true }),
      call({ method: "POST", path: "/graphql", gql: "FlightStatusQuery", body: { operationName: "FlightStatusQuery", query: "query FlightStatusQuery($n: String!) { flight(number: $n) { status } }", variables: { n: "UA1" } }, res: { data: { flight: { status: "ok" } } } }),
      call({ method: "POST", path: "/graphql", gql: "FlightStatusQuery", body: { operationName: "FlightStatusQuery", query: "query FlightStatusQuery($n: String!) { flight(number: $n) { status } }", variables: { n: "DL2" } }, res: { data: { flight: { status: "late" } } } }),
    ],
  });
  assert.deepEqual(r.seen_not_saved.map((w) => [w.label, w.count]), [["POST /api/orders", 2], ["DELETE /api/orders/{id}", 1]]);
  assert.equal(r.candidates.length, 1);
  const c = r.candidates[0]!;
  assert.equal(c.title, "Get flight status (n)".replace("(n)", "(" + c.slots[0]!.label + ")"));
  const op = c.op as { request: { method: string; body: { variables: { n: string }; query: string } } };
  assert.equal(op.request.method, "POST");
  assert.equal(op.request.body.variables.n, "{{n}}");
  assert.match(op.request.body.query, /^query FlightStatusQuery/);
});

test("cache busters and clocks are dropped, not made into slots", () => {
  const t = 1_700_000_000_000;
  const r = synthesizeOps({
    app: APP,
    session_id: "la-5",
    calls: [
      call({ path: "/api/board", query: { _: String(t), ts: "1", page: "1" }, res: { rows: [{ a: 1 }] }, t }),
      call({ path: "/api/board", query: { _: String(t + 5000), ts: "2", page: "2" }, res: { rows: [{ a: 2 }] }, t: t + 5000 }),
    ],
  });
  const c = r.candidates[0]!;
  assert.deepEqual(c.slots.map((s) => s.name), ["page"]);
  assert.equal(c.slots[0]!.example === 2, true);
  assert.deepEqual((c.op as { request: { query: Record<string, string> } }).request.query, { page: "{{page}}" });
  assert.equal((c.op as { params: { page: { type: string } } }).params.page.type, "integer");
});

test("a candidate that would be refused on save is not offered: other host, and a live key in the data", () => {
  const key = "sk-" + "a".repeat(24);
  const r = synthesizeOps({
    app: APP,
    session_id: "la-6",
    calls: [
      call({ path: "/api/me", res: { name: "A" }, host: "api.other.test" }),
      call({ path: "/api/leaky", query: { mode: "x" }, res: { rows: [{ note: key }] } }),
    ],
  });
  // the leaky answer only trips the secret scan through its sample: the op is kept without the sample
  const leaky = r.candidates.find((c) => /leaky/.test(c.title));
  assert.ok(leaky);
  assert.equal(JSON.stringify(leaky!.op).includes(key), false, "no key in the op");
  assert.equal((leaky!.op as { example?: unknown }).example, undefined);
  assert.equal(r.refused.length, 1);
  assert.match(r.refused[0]!.reason, /another address/);
  assert.equal(/E_OP|sk-/.test(JSON.stringify(r.refused)), false, "a plain reason: no code, no secret");
});

test("failed calls and an empty capture give nothing; humanize reads names", () => {
  assert.deepEqual(synthesizeOps({ app: APP, session_id: "x", calls: [] }), { candidates: [], seen_not_saved: [], refused: [] });
  const r = synthesizeOps({ app: APP, session_id: "x", calls: [call({ path: "/api/a", res: {}, status: 500 })] });
  assert.equal(r.candidates.length, 0);
  assert.equal(humanize("flightNumber"), "flight number");
  assert.equal(humanize("flight_number"), "flight number");
});

test("an app on a port (http://host:8080): the capture's host has no port, the op is still a path on the app's own address", () => {
  const app = { name: "Map", origin: "http://maps.test:8080" };
  const mk = (q: string): SynthCall => ({ n: ++n, t: 1, method: "GET", url: `http://maps.test:8080/api/places?q=${q}`, host: "maps.test", path: "/api/places", write: false, status: 200, request: {}, response: { body: JSON.stringify({ places: [{ name: q }] }) } });
  const r = synthesizeOps({ app, session_id: "s", calls: [mk("a"), mk("b")] });
  assert.deepEqual(r.refused, []);
  assert.equal((r.candidates[0]!.op as { request: { url: string } }).request.url, "/api/places");
});

test("approvedOrigins allows an outside public GET op with auth: 'none' and records control in provenance", () => {
  const c: SynthCall = {
    ...call({ path: "/v1/positions.json", host: "feed.public.test", res: { aircraft: [{ hex: "a1", callsign: "UAL1" }] } }),
    step: { index: 0, kind: "click", at: 1_700_000_000_000 },
  };
  const r = synthesizeOps({
    app: APP,
    session_id: "la-outside",
    approvedOrigins: ["https://feed.public.test"],
    steps: [{ index: 0, kind: "click", at: 1_700_000_000_000, words: 'Click switch "Flights layer"' }],
    calls: [c],
  });
  assert.deepEqual(r.refused, []);
  assert.equal(r.candidates.length, 1);
  const cand = r.candidates[0]!;
  assert.equal(cand.control, "Flights layer");
  assert.equal(cand.step, 0);
  const op = cand.op as { auth: string; learnedLoggedIn: boolean; request: { url: string }; provenance: { control?: string } };
  assert.equal(op.auth, "none");
  assert.equal(op.learnedLoggedIn, false);
  assert.equal(op.request.url, "https://feed.public.test/v1/positions.json");
  assert.equal(op.provenance.control, "Flights layer");
});
