import { test } from "node:test";
import assert from "node:assert/strict";
import { parseYaml, splitFrontmatter, YamlError } from "./yaml.ts";

test("scalars: plain, quoted, booleans, numbers, null, comments", () => {
  const v = parseYaml(
    [
      "name: worktree-audit",
      'description: "Use when: worktrees pile up. \\"Quoted\\"."',
      "single: 'it''s fine'",
      "pinned: true",
      "count: 3",
      "ratio: 0.5",
      "version: 0.1.0",
      "empty:",
      "tilde: ~",
      "url: https://github.com/x/y # trailing comment",
      "hash: a#b",
    ].join("\n"),
  );
  assert.deepEqual(v, {
    name: "worktree-audit",
    description: 'Use when: worktrees pile up. "Quoted".',
    single: "it's fine",
    pinned: true,
    count: 3,
    ratio: 0.5,
    version: "0.1.0",
    empty: null,
    tilde: null,
    url: "https://github.com/x/y",
    hash: "a#b",
  });
});

test("nested maps, flow lists with colons, block lists and list of maps", () => {
  const v = parseYaml(
    [
      "metadata:",
      "  hermes:",
      "    tags: [git, worktree, \"a, b\"]",
      "    related_skills: [superpowers:using-git-worktrees, local-service-management]",
      "    flow: {a: 1, b: x}",
      "platforms:",
      "  - linux",
      "  - windows",
      "same_indent:",
      "- one",
      "- two",
      "items:",
      "  - name: a",
      "    size: 1",
      "  - name: b",
    ].join("\n"),
  );
  assert.deepEqual(v, {
    metadata: { hermes: { tags: ["git", "worktree", "a, b"], related_skills: ["superpowers:using-git-worktrees", "local-service-management"], flow: { a: 1, b: "x" } } },
    platforms: ["linux", "windows"],
    same_indent: ["one", "two"],
    items: [{ name: "a", size: 1 }, { name: "b" }],
  });
});

test("folded and literal block scalars with chomping", () => {
  const v = parseYaml(["folded: >", "  one", "  two", "", "  three", "literal: |", "  line 1", "    indented", "  line 3", "strip: |-", "  x", "", "keep: >+", "  y", "", "last: z"].join("\n"));
  assert.equal(v["folded"], "one two\nthree\n");
  assert.equal(v["literal"], "line 1\n  indented\nline 3\n");
  assert.equal(v["strip"], "x");
  assert.equal(v["keep"], "y\n\n");
  assert.equal(v["last"], "z");
});

test("broken structure is a YamlError with a line number", () => {
  assert.throws(() => parseYaml("name: 'unterminated"), YamlError);
  assert.throws(() => parseYaml("- a\n- b"), /must be a map/);
  assert.throws(() => parseYaml("a: 1\n   b: 2"), /line 2/);
});

test("CRLF input parses the same", () => {
  assert.deepEqual(parseYaml("name: x\r\ndescription: >\r\n  a\r\n  b\r\n"), { name: "x", description: "a b\n" });
});

test("splitFrontmatter keeps every byte", () => {
  for (const text of ["---\nname: a\n---\nbody\n", "---\r\nname: a\r\n---\r\n\r\nbody", "﻿---\nname: a\n---\n", "---\na: 1\n---"]) {
    const s = splitFrontmatter(text)!;
    assert.ok(s, text);
    assert.equal(s.head + s.body, text);
  }
  assert.equal(splitFrontmatter("no frontmatter\n---\n"), null);
  assert.equal(splitFrontmatter("---\nname: a\nno close\n"), null);
  assert.equal(splitFrontmatter("---\nname: a\n---\nbody\n")!.yaml, "name: a\n");
});
