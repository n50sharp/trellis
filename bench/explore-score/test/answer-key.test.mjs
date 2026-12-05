import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const key = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../answer-key.json"), "utf8"));

test("44 abilities C1..C44 in order, unique", () => {
  assert.equal(key.abilities.length, 44);
  key.abilities.forEach((a, i) => assert.equal(a.id, `C${i + 1}`));
  assert.equal(new Set(key.abilities.map((a) => a.id)).size, 44);
});

test("each ability is well formed", () => {
  for (const a of key.abilities) {
    assert.ok(typeof a.name === "string" && a.name.trim() !== "", `${a.id} name`);
    assert.ok(Array.isArray(a.words) && a.words.length > 0, `${a.id} words`);
    for (const w of a.words) {
      assert.equal(typeof w, "string", `${a.id} word type`);
      assert.notEqual(w.trim(), "", `${a.id} empty word`);
      assert.equal(w, w.toLowerCase(), `${a.id} word ${w} not lower case`);
    }
    assert.ok(Array.isArray(a.done) && a.done.length > 0, `${a.id} done`);
  }
});
