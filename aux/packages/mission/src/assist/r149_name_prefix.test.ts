// R149 (Ryzen v1.0.12, 7 Dec): every Agent Chat reply started "Ooverlord: overlord: OK". The Welcome name saved on Ryzen is "Ooverlord"
// (GET /mission/api/welcome) while the model writes "overlord:"; applyNamePrefix only dropped an EXACT copy of the name, so both stayed.
// A reply carries the agent's name once, as the name is saved, never spliced into the text.
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { applyNamePrefix } from "../../../agent-runtime/src/default_rules.ts";
import { createAssist } from "./assist.ts";

const MISSION = "m-r149";

test("R149: a plain reply gets the name once, exactly as before v1.0.12 (OK -> \"overlord: OK\")", () => {
  assert.equal(applyNamePrefix("OK", "overlord"), "overlord: OK");
  assert.equal(applyNamePrefix("overlord: OK", "overlord"), "overlord: OK");
  assert.equal(applyNamePrefix("Overlord: OK", "overlord"), "overlord: OK");
});

test("R149: a reply that already starts with the name (any case, one letter doubled either way) is not prefixed twice", () => {
  assert.equal(applyNamePrefix("overlord: OK", "Ooverlord"), "Ooverlord: OK");
  assert.equal(applyNamePrefix("Ooverlord: OK", "Ooverlord"), "Ooverlord: OK");
  // one direction only (review F1): the reverse (name "overlord", reply "Ooverlord:") is not the name
  assert.equal(applyNamePrefix("Ooverlord: OK", "overlord"), "overlord: Ooverlord: OK");
  assert.equal(applyNamePrefix("overlord: Ooverlord: OK", "Ooverlord"), "Ooverlord: OK");
  assert.equal(applyNamePrefix("Kheira: done", "Kheira"), "Kheira: done");
});

test("R149: the first character of the name or of the text is never split or doubled", () => {
  for (const [text, name] of [["OK", "overlord"], ["OK", "Ooverlord"], ["Reading the code...", "Ooverlord"], ["overlord: OK", "Ooverlord"]] as const) {
    const out = applyNamePrefix(text, name);
    assert.ok(out.startsWith(`${name}: `), `${text} / ${name} -> ${out}`);
    const rest = out.slice(name.length + 2);
    assert.equal(rest.includes(":") && /^(?:o+verlord|overlord):/i.test(rest), false, `a second name in: ${out}`);
  }
  assert.equal(applyNamePrefix("OK", "Ooverlord"), "Ooverlord: OK");
});

test("R149: text that only looks like a name stays (a different word before the colon is not the agent)", () => {
  assert.equal(applyNamePrefix("Note: OK", "overlord"), "overlord: Note: OK");
  assert.equal(applyNamePrefix("Overlords: OK", "overlord"), "overlord: Overlords: OK");
  assert.equal(applyNamePrefix("Mission agent: hi", "Mission agent"), "Mission agent: hi");
});

function build(name: string, helper: string, explored?: string) {
  return createAssist({
    stateDir: mkdtempSync(join(tmpdir(), "r149-")),
    agentName: () => name,
    runTurn: async () => JSON.stringify({ say: helper }),
    machines: () => [{ node: "n-local", name: "main machine", online: true }],
    mainNode: () => "n-local",
    machineTurn: async () => "machine agent answer",
    ...(explored === undefined ? {} : { exploreChat: async () => explored }),
  });
}

test("R149: chat helper (no to) says the name once when the saved name is \"Ooverlord\" and the model wrote \"overlord:\"", async () => {
  const r = await build("Ooverlord", "overlord: OK").ask({ screen: "operate", text: "Reply with just the word OK." });
  assert.equal(r.say, "Ooverlord: OK");
  assert.equal((await build("overlord", "OK").ask({ screen: "operate", text: "Reply with just the word OK." })).say, "overlord: OK");
});

test("R149: Mission agent says the name once", async () => {
  const r = await build("Ooverlord", "overlord: OK").ask({ screen: "operate", text: "Reply with just the word OK.", mission_id: MISSION, to: "mission" });
  assert.equal(r.say, "Ooverlord: OK");
});

test("R149: the main machine's own in-code route (n-local explore) says the name once", async () => {
  const r = await build("Ooverlord", "x", "overlord: Reading the code...\nFound 48 app commands.").ask({ screen: "operate", text: "explore God eye view app", mission_id: MISSION, canvas: [{ node: "n-local", pane_id: "p-1" }] });
  assert.equal(r.say, "Ooverlord: Reading the code...\nFound 48 app commands.");
});
