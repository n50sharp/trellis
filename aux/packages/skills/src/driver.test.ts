import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  parseDriverSkill,
  driversForApp,
  driverPromptBlock,
  proposeDriverChange,
  type DriverSkill,
} from "./driver.ts";
import { loadSkillDir, SKILL_FILE, type Skill } from "./loader.ts";
import { scanText } from "./scan.ts";
import { rmrf, tempHome } from "./testutil.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

test("frontmatter parse (origins, kind, read_ops kept)", () => {
  const yamlText = `---
name: app-driver-custom-app
description: Driver for custom application
version: 1.2.3
app_origins:
  - https://console.example.test
  - *.example.test
app_kind: web
read_ops:
  - op_id: list_items
    method: GET
    path: /api/items
---

# Steps
1. Navigate to console
`;

  const driver = parseDriverSkill(yamlText);
  assert.equal(driver.name, "app-driver-custom-app");
  assert.equal(driver.description, "Driver for custom application");
  assert.equal(driver.version, "1.2.3");
  assert.deepEqual(driver.app_origins, [
    "https://console.example.test",
    "*.example.test",
  ]);
  assert.equal(driver.app_kind, "web");
  assert.deepEqual(driver.read_ops, [
    { op_id: "list_items", method: "GET", path: "/api/items" },
  ]);

  // Also parse from an existing Skill object
  const skillObj: Skill = {
    name: "app-driver-desktop",
    description: "Desktop app driver",
    version: "0.5.0",
    pinned: false,
    path: "/dummy/path",
    files: ["SKILL.md"],
    frontmatter: {
      name: "app-driver-desktop",
      description: "Desktop app driver",
      app_origins: ["desktop://local-app"],
      app_kind: "desktop",
      read_ops: [{ slot: "stub" }],
    },
  };

  const parsedFromSkill = parseDriverSkill(skillObj);
  assert.equal(parsedFromSkill.name, "app-driver-desktop");
  assert.deepEqual(parsedFromSkill.app_origins, ["desktop://local-app"]);
  assert.equal(parsedFromSkill.app_kind, "desktop");
  assert.deepEqual(parsedFromSkill.read_ops, [{ slot: "stub" }]);
});

test("matching exact, wildcard host, no match, two drivers ordered", () => {
  const driverExact: DriverSkill = {
    name: "app-driver-exact",
    description: "Exact match driver",
    version: "1.0.0",
    pinned: false,
    path: "",
    files: [SKILL_FILE],
    frontmatter: {},
    app_origins: ["https://app.example.test"],
    app_kind: "web",
    read_ops: [],
  };

  const driverWildcardV1: DriverSkill = {
    name: "app-driver-wildcard-v1",
    description: "Wildcard driver version 1",
    version: "1.0.0",
    pinned: false,
    path: "",
    files: [SKILL_FILE],
    frontmatter: {},
    app_origins: ["*.example.test"],
    app_kind: "web",
    read_ops: [],
  };

  const driverWildcardV2: DriverSkill = {
    name: "app-driver-wildcard-v2",
    description: "Wildcard driver version 2",
    version: "2.1.0",
    pinned: false,
    path: "",
    files: [SKILL_FILE],
    frontmatter: {},
    app_origins: ["*.example.test"],
    app_kind: "web",
    read_ops: [],
  };

  const allSkills = [driverWildcardV1, driverExact, driverWildcardV2];

  // 1. Exact match
  const exactMatches = driversForApp([driverExact], "https://app.example.test");
  assert.equal(exactMatches.length, 1);
  assert.equal(exactMatches[0]!.name, "app-driver-exact");

  // 2. Wildcard host matching a subdomain
  const wildcardMatches = driversForApp([driverWildcardV1], "https://sub.example.test");
  assert.equal(wildcardMatches.length, 1);
  assert.equal(wildcardMatches[0]!.name, "app-driver-wildcard-v1");

  // 3. No match
  const noMatches = driversForApp(allSkills, "https://different.domain.test");
  assert.equal(noMatches.length, 0);

  // 4. Two drivers matching the same origin, ordered by version descending (v2.1.0 before v1.0.0)
  const orderedWildcard = driversForApp(
    [driverWildcardV1, driverWildcardV2],
    "https://service.example.test"
  );
  assert.equal(orderedWildcard.length, 2);
  assert.equal(orderedWildcard[0]!.name, "app-driver-wildcard-v2");
  assert.equal(orderedWildcard[0]!.version, "2.1.0");
  assert.equal(orderedWildcard[1]!.name, "app-driver-wildcard-v1");
  assert.equal(orderedWildcard[1]!.version, "1.0.0");

  // Also test matching with AppRecord object format
  const appRecordMatches = driversForApp(allSkills, {
    app_id: "app1",
    source: "web",
    origin: "https://sub.example.test",
  });
  assert.equal(appRecordMatches.length, 2);
  assert.equal(appRecordMatches[0]!.name, "app-driver-wildcard-v2");

  // Prompt block generation
  const promptText = driverPromptBlock(allSkills, "https://service.example.test");
  assert.ok(promptText.includes("- app-driver-wildcard-v2: Wildcard driver version 2"));
  assert.ok(promptText.includes("- app-driver-wildcard-v1: Wildcard driver version 1"));

  // Empty prompt block when no driver matches
  assert.equal(driverPromptBlock(allSkills, "https://unmatched.test"), "");
});

test("the built SKILL.md loads with loadSkillDir and passes scanText", async () => {
  const proposal = await proposeDriverChange({
    app_origin: "https://app.example.test",
    steps: [
      "Open the application login screen",
      "Fill credentials from vault",
      "Click Dashboard tab",
    ],
    read_ops: [{ op_id: "fetch_overview", path: "/api/overview" }],
  });

  assert.equal(proposal.kind, "skill");
  assert.equal(proposal.name, "app-driver-app-example-test");
  assert.equal(proposal.files.length, 1);
  assert.equal(proposal.files[0]!.path, SKILL_FILE);

  const skillContent = proposal.files[0]!.content;

  // Verify scanText passes
  const scanResult = scanText(skillContent);
  assert.equal(scanResult.ok, true, `scanText failed: ${(scanResult as any).reason}`);

  // Verify loading with loadSkillDir in a temporary directory
  const home = tempHome();
  try {
    const skillDir = path.join(home, proposal.name);
    await fsp.mkdir(skillDir, { recursive: true });
    await fsp.writeFile(path.join(skillDir, SKILL_FILE), skillContent, "utf8");

    const loaded = await loadSkillDir(skillDir);
    assert.equal(loaded.name, "app-driver-app-example-test");
    assert.equal(loaded.version, "0.1.0");

    const parsedDriver = parseDriverSkill(loaded);
    assert.deepEqual(parsedDriver.app_origins, ["https://app.example.test"]);
    assert.equal(parsedDriver.app_kind, "web");
    assert.deepEqual(parsedDriver.read_ops, [
      { op_id: "fetch_overview", path: "/api/overview" },
    ]);
  } finally {
    rmrf(home);
  }
});

test("testdata driver example loads and matches", async () => {
  const exampleDir = path.resolve(__dirname, "../testdata/driver-example");
  assert.ok(fs.existsSync(exampleDir), "testdata/driver-example directory must exist");

  const skill = await loadSkillDir(exampleDir);
  assert.equal(skill.name, "app-driver-driver-example");

  const driver = parseDriverSkill(skill);
  assert.deepEqual(driver.app_origins, [
    "https://app.example.test",
    "*.example.test",
  ]);
  assert.equal(driver.app_kind, "web");
  assert.equal(driver.read_ops.length, 1);

  // Matches exact origin
  const matchExact = driversForApp([driver], "https://app.example.test");
  assert.equal(matchExact.length, 1);

  // Matches wildcard
  const matchWildcard = driversForApp([driver], "https://portal.example.test");
  assert.equal(matchWildcard.length, 1);

  // Fails non-matching
  const matchOther = driversForApp([driver], "https://other.com");
  assert.equal(matchOther.length, 0);
});

test("no hard-coded origin (grep test on driver.ts for http)", () => {
  const driverFilePath = path.resolve(__dirname, "driver.ts");
  const source = fs.readFileSync(driverFilePath, "utf8");

  // Strict check: the literal substring "http" must not appear in driver.ts
  const found = /http/i.test(source);
  assert.equal(
    found,
    false,
    "driver.ts must not contain the substring 'http' (matching is data-driven, no hardcoded origins)"
  );
});
