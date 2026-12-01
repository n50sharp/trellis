// Card t_72e96490 (R76): the check plan of a watch job: strict parsing, the field path, the rule in code, the reduced reading.
import assert from "node:assert/strict";
import { test } from "node:test";
import { applyThreshold, extractValue, parsePlan, planPrompt, reduceReading, thresholdStatus, type CheckPlan } from "./checkplan.ts";

const good = {
  read: { app: "https://vaos.example.test", op: "machine_load", args: { host: "box" } },
  extract: "load.one",
  rule: { kind: "threshold", field: "load.one", cmp: ">", value: 8, for_checks: 3 },
};

test("a well formed threshold plan parses, with the rule's own numbers", () => {
  const p = parsePlan(JSON.stringify(good));
  assert.ok(p);
  assert.equal(p!.read.op, "machine_load");
  assert.equal(p!.extract, "load.one");
  assert.deepEqual(p!.rule, { kind: "threshold", field: "load.one", cmp: ">", value: 8, for_checks: 3 });
});

test("the plan may sit inside the agent's words, for_checks defaults to 1, and a jev rule keeps only its question", () => {
  const raw = `Here you go: ${JSON.stringify({ ...good, rule: { kind: "jev", question: "Is the load too high for a quiet machine?", extra: 1 } })} thanks`;
  const p = parsePlan(raw)!;
  assert.deepEqual(p.rule, { kind: "jev", question: "Is the load too high for a quiet machine?" });
  const t = parsePlan(JSON.stringify({ ...good, rule: { kind: "threshold", field: "load.one", cmp: "<=", value: 2 } }))!;
  assert.equal((t.rule as { for_checks: number }).for_checks, 1);
});

test("none, junk and every strict-check failure give no plan", () => {
  assert.equal(parsePlan("none"), null);
  assert.equal(parsePlan('"none"'), null);
  assert.equal(parsePlan("I could not find one"), null);
  assert.equal(parsePlan("{not json}"), null);
  const bad = (over: object) => parsePlan(JSON.stringify({ ...good, ...over }));
  assert.equal(bad({ read: { app: "", op: "x" } }), null); // no app
  assert.equal(bad({ read: { app: "https://a.test", op: "has space" } }), null); // an op name is one word
  assert.equal(bad({ read: { app: "https://a.test", op: "x", args: { a: { deep: 1 } } } }), null); // args are plain values
  assert.equal(bad({ extract: "load..one" }), null);
  assert.equal(bad({ extract: "__proto__.x", rule: { ...good.rule, field: "__proto__.x" } }), null);
  assert.equal(bad({ rule: { ...good.rule, field: "other.field" } }), null); // the rule reads the field that is extracted
  assert.equal(bad({ rule: { ...good.rule, cmp: "~" } }), null);
  assert.equal(bad({ rule: { ...good.rule, value: "high" } }), null); // > needs a number
  assert.equal(bad({ rule: { ...good.rule, value: Number.NaN } }), null);
  assert.equal(bad({ rule: { ...good.rule, for_checks: 0 } }), null);
  assert.equal(bad({ rule: { ...good.rule, for_checks: 1.5 } }), null);
  assert.equal(bad({ rule: { kind: "click", target: "x" } }), null); // only a threshold or a jev rule
  assert.equal(bad({ rule: { kind: "jev", question: "" } }), null);
  assert.equal(bad({ rule: { kind: "jev", question: "x".repeat(400) } }), null);
});

test("a word can be compared for equal and not equal", () => {
  const p = parsePlan(JSON.stringify({ ...good, extract: "state", rule: { kind: "threshold", field: "state", cmp: "==", value: "down" } }))!;
  assert.equal(applyThreshold(p.rule as never, "down"), true);
  assert.equal(applyThreshold(p.rule as never, "up"), false);
});

test("extractValue follows dots and list positions and returns undefined for anything missing", () => {
  const data = { load: { one: 9.4, list: [{ n: 3 }, { n: "up" }] }, ok: true };
  assert.equal(extractValue(data, "load.one"), 9.4);
  assert.equal(extractValue(data, "load.list[1].n"), "up");
  assert.equal(extractValue(data, "ok"), true);
  assert.equal(extractValue(data, "load.two"), undefined);
  assert.equal(extractValue(data, "load.list[7].n"), undefined);
  assert.equal(extractValue(data, "load"), undefined); // an object is not a reading
  assert.equal(extractValue(null, "load"), undefined);
  assert.equal(extractValue({ a: "9.5" }, "a"), "9.5");
});

test("applyThreshold compares numbers (a numeric word counts) and never says yes to a missing number", () => {
  const r = (cmp: string, value: number) => ({ kind: "threshold", field: "f", cmp, value, for_checks: 1 }) as never;
  assert.equal(applyThreshold(r(">", 8), 9.4), true);
  assert.equal(applyThreshold(r(">", 8), 8), false);
  assert.equal(applyThreshold(r(">=", 8), 8), true);
  assert.equal(applyThreshold(r("<", 8), "7.5"), true);
  assert.equal(applyThreshold(r("<=", 8), 8.1), false);
  assert.equal(applyThreshold(r("==", 8), 8), true);
  assert.equal(applyThreshold(r("!=", 8), 8), false);
  assert.equal(applyThreshold(r(">", 8), "high"), null); // not a number: the rule cannot decide
  assert.equal(applyThreshold(r(">", 8), true), null);
});

test("reduceReading keeps numbers and short status words only", () => {
  assert.equal(reduceReading(9.4), 9.4);
  assert.equal(reduceReading("degraded"), "degraded");
  assert.equal(reduceReading("disk almost full"), "disk almost full");
  assert.equal(reduceReading(true), true);
  assert.equal(reduceReading("a".repeat(40)), null); // too long to be a status word
  assert.equal(reduceReading("user@example.com"), null);
  assert.equal(reduceReading("line one\nline two"), null);
  assert.equal(reduceReading(Number.POSITIVE_INFINITY), null);
});

test("thresholdStatus is a plain line with the number the owner cares about", () => {
  const p = parsePlan(JSON.stringify(good))! as CheckPlan;
  assert.equal(thresholdStatus(p.rule as never, p.extract, 9.4, 3), "load one is 9.4, above 8 for 3 checks in a row");
  const q = parsePlan(JSON.stringify({ ...good, rule: { ...good.rule, cmp: "<", for_checks: 1 } }))!;
  assert.equal(thresholdStatus(q.rule as never, q.extract, 1.2, 1), "load one is 1.2, below 8");
});

test("the plan prompt asks for JSON or none and names the job", () => {
  const t = planPrompt({ instruction: "watch the load", report_when: "the load stays above 8" });
  assert.match(t, /watch the load/);
  assert.match(t, /none/);
  assert.match(t, /app_op/);
  assert.match(t, /"threshold"/);
});
