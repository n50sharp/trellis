// SRC-2: redactSourceText keeps ordinary identifiers and still hides real secrets.
import assert from "node:assert/strict";
import { test } from "node:test";
import { extractFacts } from "./extract.ts";
import { redactSourceText, type IntakeResult } from "./facts.ts";

const NAMES = ["skipWhitespaceTokens", "skyline_forecast_tool", "getTop10FlightsByRegionV2"];
const ROUTE = "/api/v1/getFlightsByRegion";

// Built from pieces so no secret-shaped literal sits in the repository.
const b64 = (v: unknown): string => Buffer.from(JSON.stringify(v)).toString("base64url");
const SECRETS: Record<string, string> = {
  openai: "sk-proj-" + "abc1234567890abcdef",
  github: "ghp_" + "a1B2c3D4e5F6".repeat(3),
  aws: "AKIA" + "ABCD1234EFGH5678",
  google: "AIza" + "SyD4e5F6g7H8i9J0k1L2m3N4o5P6q7R8s9T",
  jwt: [b64({ alg: "HS256", typ: "JWT" }), b64({ sub: "1234567890", n: "x" }), "dBjftJeZ4CVPmB92K27uhbUJU1p1r_wW1gFWFOEjXk"].join("."),
  random: "q7Rk2ZpX9mLw4TbN" + "8vHc3JfY6sDg1aKe",
};

test("ordinary identifiers and route paths are not redacted", () => {
  for (const s of [...NAMES, ROUTE]) {
    assert.equal(redactSourceText(s), s);
    assert.equal(redactSourceText(`Use ${s} to look it up.`), `Use ${s} to look it up.`);
  }
});

test("identifier tool names and route paths survive extractFacts", () => {
  const content = `${NAMES.map((n) => `defineTool({ name: "${n}", kind: "query" });`).join("\n")}\napp.get('${ROUTE}', handler);\n`;
  const intake: IntakeResult = {
    ok: true,
    root: "/tmp/fake-repo",
    files: [{ relPath: "src/tools.ts", bytes: content.length, kind: "code", content }],
    envKeys: [],
    stats: { totalFiles: 1, totalBytes: content.length, skippedDeny: 0, skippedOther: 0, ms: 1 },
  };
  const facts = extractFacts(intake);
  assert.deepEqual(facts.tools.map((t) => t.name).sort(), [...NAMES].sort());
  assert.ok(facts.routes.some((r) => r.path === ROUTE));
});

test("known key formats and random tokens are still redacted", () => {
  for (const [kind, secret] of Object.entries(SECRETS)) {
    const out = redactSourceText(`the value is ${secret} here`);
    assert.equal(out.includes(secret), false, `${kind} was not redacted`);
    assert.match(out, /\[REDACTED\]/, kind);
  }
});
