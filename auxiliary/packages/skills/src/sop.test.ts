import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseSopSkill, sopMatch, type SopAct } from "./sop.ts";
import { loadSkillDir, parseSkillText, type Skill } from "./loader.ts";
import { scanText } from "./scan.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function makeSkill(yamlText: string): Skill {
  const parsed = parseSkillText(yamlText);
  const v = parsed.frontmatter["version"];
  return {
    name: parsed.name,
    description: parsed.description,
    version: typeof v === "string" ? v : typeof v === "number" ? String(v) : null,
    pinned: parsed.frontmatter["pinned"] === true,
    path: "/dummy/sop",
    files: ["SKILL.md"],
    frontmatter: parsed.frontmatter,
  };
}

test("parseSopSkill: all fields, missing optional fields, plain skill is null", () => {
  const full = makeSkill(`---
name: sop-full
description: Full SOP skill
version: 1.0.0
sop_allow:
  - app_origins:
      - https://console.example.test
    kinds: [click, type]
    labels: ["Refresh", "Acknowledge*"]
    irreversible: [send]
  - kinds: [navigate]
---
Body
`);
  const parsed = parseSopSkill(full);
  assert.ok(parsed);
  assert.equal(parsed.name, "sop-full");
  assert.equal(parsed.description, "Full SOP skill");
  assert.equal(parsed.version, "1.0.0");
  assert.deepEqual(parsed.allow, [
    {
      app_origins: ["https://console.example.test"],
      kinds: ["click", "type"],
      labels: ["Refresh", "Acknowledge*"],
      irreversible: ["send"],
    },
    {
      kinds: ["navigate"],
    },
  ]);

  const plain = makeSkill(`---
name: plain-skill
description: Not an SOP
version: 0.1.0
---
Body
`);
  assert.equal(parseSopSkill(plain), null);
});

test("parseSopSkill: malformed entries are refused with a reason", () => {
  const missingKinds = makeSkill(`---
name: bad-sop-1
description: Missing kinds
sop_allow:
  - app_origins: ["https://console.example.test"]
    labels: ["Refresh"]
---
Body
`);
  assert.throws(() => parseSopSkill(missingKinds), /kinds/);

  const unknownKey = makeSkill(`---
name: bad-sop-2
description: Typo in key
sop_allow:
  - kinds: [click]
    label: ["Refresh"]
---
Body
`);
  assert.throws(() => parseSopSkill(unknownKey), /unknown key/);

  const nonList = makeSkill(`---
name: bad-sop-3
description: Not a list
sop_allow: click
---
Body
`);
  assert.throws(() => parseSopSkill(nonList), /list/);

  const emptyLabels = makeSkill(`---
name: bad-sop-4
description: Empty labels
sop_allow:
  - kinds: [click]
    labels: []
---
Body
`);
  assert.throws(() => parseSopSkill(emptyLabels), /labels/);
});

test("sopMatch: exact and wildcard origin, label glob, kind not listed, irreversible class", () => {
  const sops = [
    {
      name: "sop-routine",
      allow: [
        {
          app_origins: ["https://console.example.test", "*.ops.example.test"],
          kinds: ["click", "type"],
          labels: ["Refresh", "Acknowledge*"],
        },
        {
          app_origins: ["https://console.example.test"],
          kinds: ["click"],
          labels: ["Send Report"],
          irreversible: ["send"],
        },
        {
          kinds: ["select"],
        },
      ],
    },
  ];

  const actBase: SopAct = {
    kind: "click",
    label: "Refresh",
    origin: "https://console.example.test",
    irreversible: false,
    irreversible_class: "none",
  };

  // Exact origin + label
  const m1 = sopMatch(sops, actBase);
  assert.equal(m1.hit, true);
  if (m1.hit) assert.equal(m1.sop, "sop-routine");

  // Wildcard origin + case-insensitive label glob
  const m2 = sopMatch(sops, {
    ...actBase,
    origin: "https://eu.ops.example.test",
    label: "acknowledge alert #42",
  });
  assert.equal(m2.hit, true);

  // Absent app_origins & labels matches any origin and label for listed kind
  const m3 = sopMatch(sops, {
    kind: "select",
    origin: "https://other.example.test",
    irreversible: false,
    irreversible_class: "none",
  });
  assert.equal(m3.hit, true);

  // Kind not listed
  const m4 = sopMatch(sops, { ...actBase, kind: "navigate" });
  assert.equal(m4.hit, false);

  // Origin not matched
  const m5 = sopMatch(sops, { ...actBase, origin: "https://evil.example.net" });
  assert.equal(m5.hit, false);

  // Label not matched
  const m6 = sopMatch(sops, { ...actBase, label: "Delete Account" });
  assert.equal(m6.hit, false);

  // Irreversible class listed -> hit
  const m7 = sopMatch(sops, {
    kind: "click",
    label: "Send Report",
    origin: "https://console.example.test",
    irreversible: true,
    irreversible_class: "send",
  });
  assert.equal(m7.hit, true);

  // Irreversible class NOT listed -> miss
  const m8 = sopMatch(sops, {
    kind: "click",
    label: "Send Report",
    origin: "https://console.example.test",
    irreversible: true,
    irreversible_class: "delete",
  });
  assert.equal(m8.hit, false);
});

test("testdata sop-example loads with loadSkillDir, passes scanText, and matches", async () => {
  const exampleDir = path.resolve(__dirname, "../testdata/sop-example");
  const skillMdPath = path.join(exampleDir, "SKILL.md");
  const raw = fs.readFileSync(skillMdPath, "utf8");
  const scan = scanText(raw);
  assert.equal(scan.ok, true, `scanText failed: ${JSON.stringify(scan)}`);

  const skill = await loadSkillDir(exampleDir);
  const sop = parseSopSkill(skill);
  assert.ok(sop);
  assert.equal(sop.name, "sop-console-routine-check");

  const hit = sopMatch([sop], {
    kind: "click",
    label: "Filter by severity",
    origin: "https://console.example.test",
    irreversible: false,
    irreversible_class: "none",
  });
  assert.equal(hit.hit, true);
});

test("no hard-coded origin or label in sop.ts (grep test for http)", () => {
  const sopPath = path.resolve(__dirname, "sop.ts");
  const source = fs.readFileSync(sopPath, "utf8");
  assert.equal(/http/i.test(source), false, "sop.ts must not contain 'http'");
});
