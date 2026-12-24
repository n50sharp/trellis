// Unit tests for S1 mission card contract (design sections 2.2, 2.3, 2.4, and 8.6 "Change from 2.3").
import { test } from "node:test";
import assert from "node:assert/strict";
import type { CardReport, MissionCard } from "./types.ts";
import { validateCard } from "./validate.ts";
import { renderCard } from "./render.ts";
import { parseCardReport } from "./report.ts";

const OSIRIS_CTX = {
  apps: [
    {
      app_id: "osiris",
      source: "web" as const,
      origin: "https://osiris.example",
      name: "OSIRIS",
    },
  ],
  cardNo: 1,
};

function workedExampleRaw(): Record<string, unknown> {
  return {
    card_version: 1,
    card_id: "m-EXAMPLE/c1",
    mission_id: "m-EXAMPLE",
    mission_name: "MBS to Sentosa route",
    card_no: 1,
    cards: 1,
    title: "Route Marina Bay Sands to Sentosa in OSIRIS and report time and distance",
    objective:
      "Find the driving route from Marina Bay Sands to Sentosa in OSIRIS and report its travel time and distance.",
    apps: [
      {
        app_id: "osiris",
        source: "web",
        origin: "https://osiris.example",
        name: "OSIRIS",
        where: "attached_tab",
        owner_tab_rules: true,
      },
    ],
    constraints: [
      "Mode: Operator: no question on the happy path; ask before any save, send, delete, buy or upload",
      "Work only in the attached OSIRIS tab; never close it and never leave OSIRIS",
      "Do not reload the page",
      "Time limit 10 minutes",
    ],
    limits: { wall_s: 600, idle_s: 150, soft_requests: 30 },
    information: {
      inputs: {
        start: "Marina Bay Sands",
        destination: "Sentosa",
        travel_mode: "driving",
      },
      from_cards: {},
      skills_hint: ["osiris-directions-route", "osiris-search-place-and-close"],
      learned: [
        "OSIRIS sets a place when you pick it from the suggestion list after typing; Enter alone is not needed (K46/K47)",
      ],
      owner_notes: [],
    },
    gates: [
      {
        id: "G1",
        says: "A route from Marina Bay Sands to Sentosa is shown in OSIRIS",
        check: "page",
        expect: ["Marina Bay Sands", "Sentosa", "min"],
        required: true,
      },
      {
        id: "G2",
        says: "The report gives the travel time in minutes and the distance in km",
        check: "answer",
        fields: { route_minutes: "number", distance_km: "number" },
        required: true,
      },
      {
        id: "G3",
        says: "The reported time and distance are the ones on the page",
        check: "page_matches_answer",
        fields: ["route_minutes", "distance_km"],
        required: false,
      },
    ],
    returns: { route_minutes: "number", distance_km: "number", via: "string?" },
    watch: null,
    mode: "operator",
    plan_approved: true,
  };
}

function assertPlainRefusal(res: { ok: true; card: MissionCard } | { ok: false; error: string }): void {
  assert.equal(res.ok, false);
  if (res.ok) assert.fail("expected validateCard to refuse invalid card");
  assert.equal(typeof res.error, "string");
  const msg = res.error.trim();
  assert.ok(msg.length > 0, "error message must be non-empty");
  assert.match(msg, /[a-zA-Z]{2,}/, "error message must be in plain words");
  assert.doesNotMatch(msg, /^[\[{]/, "error message must not be raw JSON");
}

test("worked example 2.3 validates (with after omitted or []) and round-trips", () => {
  const rawOmitted = workedExampleRaw();
  const res1 = validateCard(rawOmitted, OSIRIS_CTX);
  assert.equal(res1.ok, true, res1.ok ? "" : res1.error);
  if (!res1.ok) return;

  const card: MissionCard = res1.card;
  assert.equal(card.card_id, "m-EXAMPLE/c1");
  assert.equal(card.card_no, 1);
  assert.equal(card.cards, 1);
  assert.equal(card.mode, "operator");
  assert.equal(card.plan_approved, true);
  assert.equal(card.watch, null);
  assert.deepEqual(card.after, []);
  assert.equal(card.gates.length, 3);
  assert.deepEqual(card.returns, {
    route_minutes: "number",
    distance_km: "number",
    via: "string?",
  });

  const roundTripped = validateCard(JSON.parse(JSON.stringify(card)), OSIRIS_CTX);
  assert.equal(roundTripped.ok, true, roundTripped.ok ? "" : roundTripped.error);
  if (!roundTripped.ok) return;
  assert.deepEqual(roundTripped.card, card);

  const rawExplicitAfter = { ...workedExampleRaw(), after: [] };
  const res2 = validateCard(rawExplicitAfter, OSIRIS_CTX);
  assert.equal(res2.ok, true, res2.ok ? "" : res2.error);
  if (!res2.ok) return;
  assert.deepEqual(res2.card, card);
});

test("limits default to { wall_s: 600, idle_s: 150, soft_requests: 30 } when omitted", () => {
  const raw = workedExampleRaw();
  delete raw.limits;
  const res = validateCard(raw, OSIRIS_CTX);
  assert.equal(res.ok, true, res.ok ? "" : res.error);
  if (!res.ok) return;
  assert.deepEqual(res.card.limits, {
    wall_s: 600,
    idle_s: 150,
    soft_requests: 30,
  });
});

test("validateCard refuses 0 gates and >4 gates with plain error", () => {
  const zeroGates = { ...workedExampleRaw(), gates: [] };
  assertPlainRefusal(validateCard(zeroGates, OSIRIS_CTX));

  const fiveGates = {
    ...workedExampleRaw(),
    gates: [
      { id: "G1", says: "Gate 1", check: "page", expect: ["Marina Bay Sands"], required: true },
      { id: "G2", says: "Gate 2", check: "page", expect: ["Sentosa"], required: true },
      { id: "G3", says: "Gate 3", check: "page", expect: ["min"], required: true },
      { id: "G4", says: "Gate 4", check: "answer", fields: { route_minutes: "number" }, required: true },
      { id: "G5", says: "Gate 5", check: "page_matches_answer", fields: ["route_minutes"], required: false },
    ],
  };
  assertPlainRefusal(validateCard(fiveGates, OSIRIS_CTX));
});

test("validateCard refuses duplicate gate ids", () => {
  const raw = {
    ...workedExampleRaw(),
    gates: [
      { id: "G1", says: "First G1", check: "page", expect: ["Marina Bay Sands"], required: true },
      { id: "G1", says: "Second G1", check: "page", expect: ["Sentosa"], required: true },
    ],
  };
  assertPlainRefusal(validateCard(raw, OSIRIS_CTX));
});

test("validateCard refuses a page gate without expect", () => {
  const raw = {
    ...workedExampleRaw(),
    gates: [
      { id: "G1", says: "Route is visible", check: "page", required: true },
    ],
  };
  assertPlainRefusal(validateCard(raw, OSIRIS_CTX));
});

test("validateCard refuses an answer gate whose fields reference a key not in returns", () => {
  const raw = {
    ...workedExampleRaw(),
    gates: [
      {
        id: "G1",
        says: "Report includes missing field",
        check: "answer",
        fields: { route_minutes: "number", toll_sgd: "number" },
        required: true,
      },
    ],
  };
  assertPlainRefusal(validateCard(raw, OSIRIS_CTX));
});

test("validateCard refuses after naming current or later card number", () => {
  const selfDep = { ...workedExampleRaw(), after: [1] };
  assertPlainRefusal(validateCard(selfDep, OSIRIS_CTX));

  const laterDep = {
    ...workedExampleRaw(),
    card_id: "m-EXAMPLE/c2",
    card_no: 2,
    cards: 3,
    after: [3],
  };
  assertPlainRefusal(validateCard(laterDep, { ...OSIRIS_CTX, cardNo: 2 }));
});

test("validateCard refuses an app not in the mission's apps", () => {
  const raw = {
    ...workedExampleRaw(),
    apps: [
      {
        app_id: "flights",
        source: "web",
        origin: "https://flights.example",
        name: "Flights",
        where: "canvas",
        owner_tab_rules: false,
      },
    ],
  };
  assertPlainRefusal(validateCard(raw, OSIRIS_CTX));
});

test("validateCard refuses multi-sentence objective", () => {
  const raw = {
    ...workedExampleRaw(),
    objective: "Open OSIRIS. Find the route.",
  };
  assertPlainRefusal(validateCard(raw, OSIRIS_CTX));
});

test("validateCard refuses {name} placeholder in objective missing from information.inputs", () => {
  const raw = {
    ...workedExampleRaw(),
    objective: "Find the driving route from {start} via {waypoint} to {destination} in OSIRIS.",
  };
  assertPlainRefusal(validateCard(raw, OSIRIS_CTX));
});

test("validateCard refuses non-null watch in v1.3.0", () => {
  const raw = {
    ...workedExampleRaw(),
    watch: { what: "route ETA", every_s: 30, for_min: 5 },
  };
  assertPlainRefusal(validateCard(raw, OSIRIS_CTX));
});

/** The cz0 example card (docs/v1.3.2/cz0-task-level-card.md option B) as cz1's planner path stores it: code-made G1/G2, the owner's own rule
 * only. skills_hint and learned are filled on purpose: a stored card may carry them, the agent must not read them. */
function cz0ExampleRaw(): Record<string, unknown> {
  return {
    ...workedExampleRaw(),
    cards: 2,
    constraints: ["Do not book anything"],
    gates: [
      { id: "G1", says: "The report gives route_minutes, distance_km, via", check: "answer", fields: ["route_minutes", "distance_km", "via"], required: true },
      { id: "G2", says: "The page shows the reported result", check: "page_matches_answer", fields: ["route_minutes", "distance_km", "via"], required: true },
    ],
  };
}

test("renderCard: the cz0 task-level card says the task and the report, no bookkeeping, under 700 chars", () => {
  const res = validateCard(cz0ExampleRaw(), OSIRIS_CTX);
  assert.equal(res.ok, true, res.ok ? "" : res.error);
  if (!res.ok) return;
  const card = res.card;
  const rendered = renderCard(card);
  assert.ok(rendered.length < 700, `expected under 700 chars, got ${rendered.length}:\n${rendered}`);

  // the task: outcome, app and where, inputs, the owner's own rules, what to report
  assert.ok(rendered.includes(`Task: ${card.objective}`), rendered);
  assert.match(rendered, /App: OSIRIS \(https:\/\/osiris\.example\), in the owner's browser tab/);
  assert.ok(rendered.includes("Inputs: start=Marina Bay Sands; destination=Sentosa; travel_mode=driving"), rendered);
  assert.ok(rendered.includes("Do not book anything"));
  assert.ok(rendered.includes("```card-report"), "the report fence is named");
  for (const field of ['"status"', '"summary"', '"result"', '"route_minutes"', '"distance_km"', '"via"', '"evidence"', '"reason"', '"question"']) {
    assert.ok(rendered.includes(field), `report rule missing ${field}`);
  }
  assert.match(rendered, /copied exactly/, "evidence: the lines on the page, copied exactly");

  // the bookkeeping stays in the stored card and in code
  for (const [what, words] of [
    ["mission id", card.mission_id],
    ["card id", card.card_id],
    ["mission name", card.mission_name],
    ["card x of y", "card 1 of 2"],
    ["limits", "Limits"],
    ["wall limit", "600"],
    ["idle limit", "150s"],
    ["mode", "Mode:"],
    ["mode label", "Operator"],
    ["plan approval", "plan_approved"],
    ["skills hint", "osiris-directions-route"],
    ["skills hint heading", "Skills hint"],
    ["learned", card.information.learned[0]!],
    ["learned heading", "Learned"],
    ["gates", "G1"],
    ["gate text", card.gates[1]!.says],
    ["gate heading", "You are done when"],
    ["gates in the report", '"gates"'],
    ["card id in the report", '"card_id"'],
  ] as const) {
    assert.ok(!rendered.toLowerCase().includes(words.toLowerCase()), `the card the agent reads must not carry the ${what} (${words}):\n${rendered}`);
  }
});

test("renderCard: an old stored card (page gate, mode and time rules in constraints) still renders, without gates or limits", () => {
  const res = validateCard(workedExampleRaw(), OSIRIS_CTX);
  assert.equal(res.ok, true, res.ok ? "" : res.error);
  if (!res.ok) return;
  const rendered = renderCard(res.card);
  assert.ok(rendered.includes(res.card.objective));
  for (const c of res.card.constraints) assert.ok(rendered.includes(c), `the planner's rule is still shown: ${c}`);
  assert.doesNotMatch(rendered, /You are done when|expect:|Limits:|Skills hint|Learned/);
  assert.ok(!rendered.includes("A route from Marina Bay Sands to Sentosa is shown in OSIRIS"), "no gate text");
});

test("parseCardReport parses a good done report and downgrades agent gate claims", () => {
  const reply = [
    "I found the route in OSIRIS.",
    "",
    "```card-report",
    JSON.stringify({
      card_id: "m-EXAMPLE/c1",
      status: "done",
      summary: "The drive from Marina Bay Sands to Sentosa takes 18 minutes and is 8.1 km.",
      result: { route_minutes: 18, distance_km: 8.1, via: "Sentosa Gateway" },
      gates: [
        { id: "G1", met: "yes", by: "runner", evidence: "Route shown on OSIRIS directions panel" },
        { id: "G2", met: "yes", by: "runner", evidence: "route_minutes and distance_km included" },
      ],
      used: { skills: ["osiris-directions-route"], apps: ["OSIRIS"] },
      stats: { model_requests: 6, tool_calls: 7, secs: 37 },
    }),
    "```",
  ].join("\n");

  const parsed = parseCardReport(reply);
  assert.equal(parsed.ok, true, parsed.ok ? "" : parsed.error);
  if (!parsed.ok) return;

  const report: CardReport = parsed.report;
  assert.equal(report.card_id, "m-EXAMPLE/c1");
  assert.equal(report.status, "done");
  assert.equal(
    report.summary,
    "The drive from Marina Bay Sands to Sentosa takes 18 minutes and is 8.1 km.",
  );
  assert.deepEqual(report.result, {
    route_minutes: 18,
    distance_km: 8.1,
    via: "Sentosa Gateway",
  });
  assert.equal(report.gates.length, 2);
  assert.equal(report.gates[0]!.id, "G1");
  assert.equal(report.gates[0]!.claimed, "yes");
  assert.equal(report.gates[0]!.met, "unsure");
  assert.equal(report.gates[0]!.by, "agent");
  assert.deepEqual(report.used, { skills: ["osiris-directions-route"], apps: ["OSIRIS"] });
  assert.deepEqual(report.stats, { model_requests: 6, tool_calls: 7, secs: 37 });
});

test("parseCardReport refuses missing card-report block even if a json block exists", () => {
  const reply = [
    "Here is the route data:",
    "```json",
    JSON.stringify({
      card_id: "m-EXAMPLE/c1",
      status: "done",
      summary: "Done",
      result: { route_minutes: 18, distance_km: 8.1 },
      gates: [],
    }),
    "```",
  ].join("\n");

  const parsed = parseCardReport(reply);
  assert.equal(parsed.ok, false);
  if (parsed.ok) assert.fail("expected missing card-report block to fail");
  assert.equal(typeof parsed.error, "string");
  assert.ok(parsed.error.trim().length > 0);
});

test("parseCardReport refuses invalid JSON and unknown status", () => {
  const badJson = "```card-report\n{ not valid json\n```";
  const resBadJson = parseCardReport(badJson);
  assert.equal(resBadJson.ok, false);
  if (resBadJson.ok) assert.fail("expected invalid JSON to fail");
  assert.ok(resBadJson.error.trim().length > 0);

  const badStatus = [
    "```card-report",
    JSON.stringify({
      card_id: "m-EXAMPLE/c1",
      status: "bogus",
      summary: "Something happened",
      result: {},
      gates: [],
    }),
    "```",
  ].join("\n");
  const resBadStatus = parseCardReport(badStatus);
  assert.equal(resBadStatus.ok, false);
  if (resBadStatus.ok) assert.fail("expected unknown status to fail");
  assert.ok(resBadStatus.error.trim().length > 0);
});

test("parseCardReport uses the last card-report block when two blocks appear", () => {
  const reply = [
    "Draft report:",
    "```card-report",
    JSON.stringify({
      card_id: "m-EXAMPLE/c1",
      status: "blocked",
      summary: "First draft",
      result: {},
      gates: [],
      reason: "still loading",
    }),
    "```",
    "Actually it finished:",
    "```card-report",
    JSON.stringify({
      card_id: "m-EXAMPLE/c1",
      status: "done",
      summary: "Final route: 18 min, 8.1 km",
      result: { route_minutes: 18, distance_km: 8.1 },
      gates: [{ id: "G1", met: "yes", by: "agent", evidence: "shown" }],
    }),
    "```",
  ].join("\n");

  const parsed = parseCardReport(reply);
  assert.equal(parsed.ok, true, parsed.ok ? "" : parsed.error);
  if (!parsed.ok) return;
  assert.equal(parsed.report.status, "done");
  assert.equal(parsed.report.summary, "Final route: 18 min, 8.1 km");
  assert.deepEqual(parsed.report.result, { route_minutes: 18, distance_km: 8.1 });
});

test("parseCardReport preserves needs_info and question", () => {
  const reply = [
    "Need clarification from the owner.",
    "```card-report",
    JSON.stringify({
      card_id: "m-EXAMPLE/c1",
      status: "needs_info",
      summary: "OSIRIS lists two Sentosa destinations.",
      result: {},
      gates: [{ id: "G1", met: "no", by: "agent", evidence: "ambiguous destination" }],
      question: {
        ask: "OSIRIS lists 'Sentosa Island' and 'Sentosa Cove'. Which one is the destination?",
        choices: ["Sentosa Island", "Sentosa Cove"],
      },
    }),
    "```",
  ].join("\n");

  const parsed = parseCardReport(reply);
  assert.equal(parsed.ok, true, parsed.ok ? "" : parsed.error);
  if (!parsed.ok) return;
  assert.equal(parsed.report.status, "needs_info");
  assert.deepEqual(parsed.report.question, {
    ask: "OSIRIS lists 'Sentosa Island' and 'Sentosa Cove'. Which one is the destination?",
    choices: ["Sentosa Island", "Sentosa Cove"],
  });
});

test("validateCard fills remaining fields for partial limits and refuses non-positive limits", () => {
  const partial = { ...workedExampleRaw(), limits: { wall_s: 300 } };
  const okRes = validateCard(partial, OSIRIS_CTX);
  assert.equal(okRes.ok, true, okRes.ok ? "" : okRes.error);
  if (okRes.ok) {
    assert.deepEqual(okRes.card.limits, {
      wall_s: 300,
      idle_s: 150,
      soft_requests: 30,
    });
  }

  const badLimits = { ...workedExampleRaw(), limits: { wall_s: 0 } };
  assertPlainRefusal(validateCard(badLimits, OSIRIS_CTX));
});

test("validateCard refuses card_no mismatch with ctx.cardNo", () => {
  const raw = { ...workedExampleRaw(), card_no: 2, cards: 2 };
  assertPlainRefusal(validateCard(raw, { ...OSIRIS_CTX, cardNo: 1 }));
});

test("validateCard refuses page_matches_answer gate referencing a field not in returns", () => {
  const raw = {
    ...workedExampleRaw(),
    gates: [
      {
        id: "G1",
        says: "Arrival time matches page",
        check: "page_matches_answer",
        fields: ["arrival_time"],
        required: true,
      },
    ],
  };
  assertPlainRefusal(validateCard(raw, OSIRIS_CTX));
});

test("validateCard allows abbreviations like e.g. in a single-sentence objective", () => {
  const raw = {
    ...workedExampleRaw(),
    objective: "Find the route from {start} to {destination} (e.g. fastest road) in OSIRIS.",
  };
  const res = validateCard(raw, OSIRIS_CTX);
  assert.equal(res.ok, true, res.ok ? "" : res.error);
});

test("renderCard includes from_cards and owner_notes when present; after stays bookkeeping", () => {
  const raw = {
    ...workedExampleRaw(),
    card_id: "m-EXAMPLE/c2",
    card_no: 2,
    cards: 2,
    after: [1],
    information: {
      ...(workedExampleRaw().information as Record<string, unknown>),
      from_cards: { "c1.callsign": "QFA2" },
      owner_notes: ["Keep Singapore in view"],
    },
  };
  const res = validateCard(raw, { ...OSIRIS_CTX, cardNo: 2 });
  assert.equal(res.ok, true, res.ok ? "" : res.error);
  if (!res.ok) return;

  const rendered = renderCard(res.card);
  assert.ok(rendered.includes("c1.callsign=QFA2"));
  assert.ok(rendered.includes("Keep Singapore in view"));
  assert.doesNotMatch(rendered, /After cards/);
});

test("parseCardReport keeps the evidence lines the agent quoted (cz0 B); a bare line is one line; any other kind is refused", () => {
  const wrap = (o: unknown): string => "Done.\n```card-report\n" + JSON.stringify(o) + "\n```";
  const base = { status: "done", summary: "18 min, 8.1 km", result: { route_minutes: 18, distance_km: 8.1 } };
  const ok = parseCardReport(wrap({ ...base, evidence: ["18 min", " 8.1 km ", "", 7] }));
  assert.equal(ok.ok, true, ok.ok ? "" : ok.error);
  if (ok.ok) assert.deepEqual(ok.report.evidence, ["18 min", "8.1 km"], "trimmed text lines only");
  const one = parseCardReport(wrap({ ...base, evidence: "18 min via Keppel Road" }));
  assert.equal(one.ok, true);
  if (one.ok) assert.deepEqual(one.report.evidence, ["18 min via Keppel Road"]);
  const none = parseCardReport(wrap(base));
  assert.equal(none.ok, true);
  if (none.ok) assert.equal("evidence" in none.report, false, "no evidence field: none kept (an old report reads as before)");
  const bad = parseCardReport(wrap({ ...base, evidence: { line: "18 min" } }));
  assert.equal(bad.ok, false);
  if (!bad.ok) assert.match(bad.error, /evidence must be a list of lines/);
});

test("parseCardReport refuses needs_info missing question or question.ask, and non-object JSON", () => {
  const missingQuestion = [
    "```card-report",
    JSON.stringify({
      card_id: "m-EXAMPLE/c1",
      status: "needs_info",
      summary: "Ambiguous destination",
      result: {},
      gates: [],
    }),
    "```",
  ].join("\n");
  const resMissingQ = parseCardReport(missingQuestion);
  assert.equal(resMissingQ.ok, false);
  if (resMissingQ.ok) assert.fail("expected missing question to fail");
  assert.ok(resMissingQ.error.trim().length > 0);

  const emptyAsk = [
    "```card-report",
    JSON.stringify({
      card_id: "m-EXAMPLE/c1",
      status: "needs_info",
      summary: "Ambiguous destination",
      result: {},
      gates: [],
      question: { ask: "   " },
    }),
    "```",
  ].join("\n");
  const resEmptyAsk = parseCardReport(emptyAsk);
  assert.equal(resEmptyAsk.ok, false);
  if (resEmptyAsk.ok) assert.fail("expected empty question.ask to fail");
  assert.ok(resEmptyAsk.error.trim().length > 0);

  const arrayBody = "```card-report\n[]\n```";
  const resArr = parseCardReport(arrayBody);
  assert.equal(resArr.ok, false);
  if (resArr.ok) assert.fail("expected array JSON to fail");
  assert.ok(resArr.error.trim().length > 0);
});

test("parseCardReport preserves reason on blocked and failed reports", () => {
  const reply = [
    "```card-report",
    JSON.stringify({
      card_id: "m-EXAMPLE/c1",
      status: "failed",
      summary: "No driving route exists between those locations.",
      result: {},
      gates: [{ id: "G1", met: "no", by: "agent", evidence: "OSIRIS showed no route" }],
      reason: "no_route_found",
    }),
    "```",
  ].join("\n");
  const parsed = parseCardReport(reply);
  assert.equal(parsed.ok, true, parsed.ok ? "" : parsed.error);
  if (!parsed.ok) return;
  assert.equal(parsed.report.status, "failed");
  assert.equal(parsed.report.reason, "no_route_found");
  assert.equal(parsed.report.gates[0]!.claimed, "no");
  assert.equal(parsed.report.gates[0]!.met, "unsure");
  assert.equal(parsed.report.gates[0]!.by, "agent");
});
