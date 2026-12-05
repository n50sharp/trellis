// D108d: dropIdleOpeners drops a skill's leading idle opener(s); no idleOpener mark is ever saved.
import assert from "node:assert/strict";
import { test } from "node:test";
import { dropIdleOpeners } from "./idle_opener.ts";
import type { LearnStep } from "./types.ts";

const tg = (name: string, idleOpener?: boolean) => ({ role: "button", name, point: { x: 1, y: 1 }, vw: 100, vh: 100, ...(idleOpener === undefined ? {} : { idleOpener }) });
const click = (name: string, idleOpener?: boolean): LearnStep => ({ kind: "click", target: tg(name, idleOpener) });
const names = (s: LearnStep[]): string[] => s.flatMap((x) => (x.kind === "click" || x.kind === "select" ? [x.target.name] : [x.kind]));

test("leading marked steps are dropped and the lead is counted", () => {
  const r = dropIdleOpeners([click("Menu", true), click("Help", true), click("Weather"), click("Save")]);
  assert.deepEqual(names(r.steps), ["Weather", "Save"]);
  assert.equal(r.lead, 2);
});

test("the mark is stripped from the kept steps", () => {
  const r = dropIdleOpeners([click("Menu", true), click("Weather", true), click("Save")]);
  assert.equal(r.lead, 2);
  for (const s of r.steps) assert.ok(!("idleOpener" in (s as { target: object }).target), JSON.stringify(s));
  const r2 = dropIdleOpeners([click("A", false), click("B")]);
  assert.equal(r2.lead, 0);
  assert.ok(!("idleOpener" in (r2.steps[0] as { target: object }).target));
});

test("never drops down to nothing", () => {
  const r = dropIdleOpeners([click("Menu", true)]);
  assert.equal(r.steps.length, 1);
  assert.equal(r.lead, 0);
  assert.ok(!("idleOpener" in (r.steps[0] as { target: object }).target));
  const r2 = dropIdleOpeners([click("A", true), click("B", true)]);
  assert.deepEqual(names(r2.steps), ["B"]);
  assert.equal(r2.lead, 1);
});

test("a marked step in the middle is kept, unmarked", () => {
  const r = dropIdleOpeners([click("Layers"), click("Menu", true), click("Weather")]);
  assert.deepEqual(names(r.steps), ["Layers", "Menu", "Weather"]);
  assert.equal(r.lead, 0);
  assert.ok(!("idleOpener" in (r.steps[1] as { target: object }).target));
});

test("a non-click first step stops the dropping; the empty list is fine", () => {
  const r = dropIdleOpeners([{ kind: "navigate", url: "http://x.test/" }, click("Menu", true), click("W")]);
  assert.equal(r.lead, 0);
  assert.deepEqual(dropIdleOpeners([]), { steps: [], lead: 0 });
});
