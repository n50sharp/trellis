// N23 (v1.2.0 thermo-nuclear): the assist and plan JSON readers give the same results before and after they share one
// module (partial_json.ts). The pins go through functions that existed before the move (parseMissionAgentReply,
// readPartialReply, planGaps), so they pass on the old code too; the module itself is loaded by import() in its own tests.
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseMissionAgentReply, readPartialReply } from "./assist.ts";
import { planGaps } from "../plan/turn.ts";

type PartialJson = {
  extractJson(text: string): unknown;
  balancedEnd(s: string, start: number): number;
  readPartialReply(raw: string): { say: string };
};
const mod = (): Promise<PartialJson> => import("./partial_json.ts") as Promise<PartialJson>;

// assist: the FIRST balanced object with a string "say"; only the first ``` fence (or the whole text) is read.
const SAY_CASES: Array<[string, string | null]> = [
  ['{"say":"hi"}', "hi"],
  ['Here it is:\n```json\n{"say":"fenced"}\n```\nthanks', "fenced"],
  ['I think {not json} then {"say":"after a stray brace"}', "after a stray brace"],
  ['{"say":"one"} and then the echo {"say":"two"}', "one"],
  ['{"a":1} {"say":"the one with say"}', "the one with say"],
  ['{"say":"a } b { c"}', "a } b { c"],
  ['{"say":"he said \\"}\\" ok"}', 'he said "}" ok'],
  ['{"say": 5} {"say":"number say skipped"}', "number say skipped"],
  ['{"outer":{"say":"nested"}}', "nested"],
  // truncated: no balanced object at all
  ['{"say":"cut off', null],
  ['{"say":"cut', null],
  // a fence without a say object: the text outside the fence is never read (plan reads it, assist does not)
  ['```json\n{"a":1}\n``` {"say":"outside"}', null],
  ["no json here", null],
];

for (const [input, want] of SAY_CASES) {
  test(`assist reader (old path, parseMissionAgentReply): ${JSON.stringify(input).slice(0, 60)}`, () => {
    const got = parseMissionAgentReply(input);
    // a reply it cannot read comes back as the raw text, trimmed
    assert.equal(got.say, want ?? input.trim());
  });
  test(`partial_json extractJson: ${JSON.stringify(input).slice(0, 60)}`, async () => {
    const { extractJson } = await mod();
    if (want === null) assert.throws(() => extractJson(input), /no JSON object in the answer/);
    else assert.equal((extractJson(input) as { say: string }).say, want);
  });
}

test("assist reader keeps a tell_machine next to the say (old path)", () => {
  assert.deepEqual(parseMissionAgentReply('prose {"say":"ok","tell_machine":{"machine":"ryzen","text":"go"}} tail'), { say: "ok", tell: { machine: "ryzen", text: "go" } });
});

test("partial_json balancedEnd: string and escape aware, -1 when the object never closes", async () => {
  const { balancedEnd } = await mod();
  assert.equal(balancedEnd('{"a":"}"}', 0), 8);
  assert.equal(balancedEnd('x {"a":{"b":1}} y', 2), 14);
  assert.equal(balancedEnd('{"a":"\\"}"}', 0), 10);
  assert.equal(balancedEnd('{"a":1', 0), -1);
  assert.equal(balancedEnd("{", 0), -1);
});

// readPartialReply: the reply while it is still being written
const PARTIAL_CASES: Array<[string, { say: string }]> = [
  ['{"say":"Hel', { say: "Hel" }],
  ['{"say":"Hello"', { say: "Hello" }],
  ['{"say":"Clicking","pane_act":{"node"', { say: "Clicking" }],
  ['{"say":"Handing over","take_work":{', { say: "Handing over" }],
  ['{"say":"a\\', { say: "a" }],
  ['{"say":"x\\u00', { say: "x" }],
  ['{"say":"line\\nnext \\u00e9"', { say: "line\nnext é" }],
  ['{"say":"\\ud83d', { say: "" }],
  ['Sure: {"say":"ok"}', { say: "ok" }],
  ['{"say":"one"}{"say":"two"}', { say: "one" }],
  ['{"patch":{"say":"inner"},"say":"top"}', { say: "top" }],
  ['{"pane_act":"not an object","say":"s"}', { say: "s" }],
  ["", { say: "" }],
];

for (const [input, want] of PARTIAL_CASES) {
  test(`readPartialReply (old path, assist.ts): ${JSON.stringify(input)}`, () => {
    assert.deepEqual(readPartialReply(input), want);
  });
  test(`partial_json readPartialReply: ${JSON.stringify(input)}`, async () => {
    assert.deepEqual((await mod()).readPartialReply(input), want);
  });
}

// plan: every ``` fence first, then the whole text; the first object with "steps" wins, else the first object read.
const GAP_CASES: Array<[string, Array<{ step?: number; need: string }>]> = [
  ['{"gaps":[{"step":1,"need":"a login"}]}', [{ step: 1, need: "a login" }]],
  ['{"gaps":[{"need":"first"}]} {"steps":[],"gaps":[{"need":"has steps"}]}', [{ need: "has steps" }]],
  ['{"gaps":[{"need":"x"}]} {"gaps":[{"need":"y"}]}', [{ need: "x" }]],
  ['```json\n{"gaps":[{"need":"in fence"}]}\n``` {"steps":[1],"gaps":[{"need":"outside"}]}', [{ need: "outside" }]],
  ['```json\n{"gaps":[{"need":"fence one"}]}\n```\n```\n{"steps":[1],"gaps":[{"need":"fence two"}]}\n```', [{ need: "fence two" }]],
  ['```JSON\n{"gaps":[{"need":"upper fence"}]}\n```', [{ need: "upper fence" }]],
  ['use {curly} words {"gaps":[{"need":"z"}]}', [{ need: "z" }]],
  ['{"gaps":[{"need":"a } in a string"}]}', [{ need: "a } in a string" }]],
  ['{"gaps":[{"need":"x"}', []],
  ['{"gaps":[{"need":""},{"need":"kept","step":2.5}]}', [{ need: "kept" }]],
  ["plain words", []],
];

for (const [input, want] of GAP_CASES) {
  test(`plan reader (planGaps): ${JSON.stringify(input).slice(0, 60)}`, () => {
    assert.deepEqual(planGaps(input), want);
  });
}

test("CC7: readPartialReply reads past a say-less pane_act or take_work object to the say that follows", () => {
  assert.deepEqual(readPartialReply('{"pane_act":{"kind":"click"}}{"say":"after"}'), { say: "after" });
  assert.deepEqual(readPartialReply('{"take_work":{"machine":"ryzen"}} {"say":"later'), { say: "later" });
});
