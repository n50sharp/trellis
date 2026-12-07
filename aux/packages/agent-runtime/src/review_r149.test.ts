// Review repro (card t_5778eaf0): R149 stripAgentName over-strip probes, kept as regressions. Each RV- test asserts the behaviour a reader expects.
import assert from "node:assert/strict";
import test from "node:test";
import { applyNamePrefix } from "./default_rules.ts";

test("RV-149a: agent 'Bok', reply starting 'Book:' keeps the word Book", () => {
  assert.equal(applyNamePrefix("Book: The Hobbit", "Bok"), "Bok: Book: The Hobbit");
});

test("RV-149b: agent 'Al', reply starting 'All:' keeps the word All", () => {
  assert.equal(applyNamePrefix("All: 3 tests passed", "Al"), "Al: All: 3 tests passed");
});

test("RV-149c: agent 'Bob', reply starting 'Boob:'/'Bobb:' (not the name) keeps it", () => {
  assert.equal(applyNamePrefix("Bobb: x", "Bob"), "Bob: Bobb: x");
});

test("RV-149d (should pass): Ryzen and multi-word names unchanged", () => {
  assert.equal(applyNamePrefix("overlord: OK", "Ooverlord"), "Ooverlord: OK");
  assert.equal(applyNamePrefix("Note: OK", "overlord"), "overlord: Note: OK");
  assert.equal(applyNamePrefix("mission agent: hi", "Mission agent"), "Mission agent: hi");
  assert.equal(applyNamePrefix("Mission: hi", "Mission agent"), "Mission agent: Mission: hi");
  assert.equal(applyNamePrefix("effibit01: ok", "effibit01"), "effibit01: ok");
  assert.equal(applyNamePrefix("Kheira: done", "Kheira"), "Kheira: done");
});
