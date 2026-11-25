// T172: tests for line diff between rule bundle versions.
import assert from "node:assert/strict";
import { test } from "node:test";
import { diffFiles, diffLines } from "./diff.ts";

test("diffLines: identical, empty, insert, delete, replace", () => {
  assert.deepEqual(diffLines("", ""), []);
  assert.deepEqual(diffLines("a\nb\n", "a\nb\n"), [
    { op: " ", text: "a" },
    { op: " ", text: "b" },
  ]);
  assert.deepEqual(diffLines("", "x\ny"), [
    { op: "+", text: "x" },
    { op: "+", text: "y" },
  ]);
  assert.deepEqual(diffLines("x\ny", ""), [
    { op: "-", text: "x" },
    { op: "-", text: "y" },
  ]);
  assert.deepEqual(diffLines("a\nb\nc", "a\nx\nc\nd"), [
    { op: " ", text: "a" },
    { op: "-", text: "b" },
    { op: "+", text: "x" },
    { op: " ", text: "c" },
    { op: "+", text: "d" },
  ]);
});

test("diffFiles: compares schema, policies, golden in fixed order", () => {
  const fromFiles = {
    golden: [{ name: "g1", allow: true }],
    policies: "permit(principal, action, resource);\n",
    schema: "entity Agent;\n",
  };
  const toFiles = {
    policies: "forbid(principal, action, resource);\n",
    schema: "entity Agent;\n",
    golden: [{ name: "g1", allow: true }],
  };
  const lines = diffFiles(fromFiles, toFiles);
  const headers = lines.filter((l) => l.op === " " && l.text.startsWith("=== "));
  assert.deepEqual(
    headers.map((h) => h.text),
    ["=== schema ===", "=== policies ===", "=== golden ==="],
  );
  assert.ok(lines.some((l) => l.op === "-" && l.text === "permit(principal, action, resource);"));
  assert.ok(lines.some((l) => l.op === "+" && l.text === "forbid(principal, action, resource);"));
});
