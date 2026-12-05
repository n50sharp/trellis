#!/usr/bin/env node
// D108b (Kheira v1.0.7): node score.mjs <skills.json> [--key answer-key.json] [--json out.json] [--app "God's Eye View"] [--strict-app]
// Prints one line "covers X of 44, Y working, Z duplicates, W misfiled", then the same result as JSON.
// <skills.json> is an array of saved skills, or { skills: [...] } (what Kheira lists). A skill has name, app { name }, steps and
// optionally test { status: "working" | "not_working" | "untested" } and the goal it was saved for.
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { scoreSkills } from "./score-lib.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const flag = (n) => {
  const i = argv.indexOf(n);
  return i >= 0 ? argv[i + 1] : undefined;
};
const file = argv.find((a, i) => !a.startsWith("--") && !["--key", "--json", "--app"].includes(argv[i - 1] ?? ""));
if (!file) {
  console.error("usage: node score.mjs <skills.json> [--key answer-key.json] [--json out.json] [--app NAME] [--strict-app]");
  process.exit(2);
}
const key = JSON.parse(readFileSync(flag("--key") ?? join(here, "answer-key.json"), "utf8"));
const raw = JSON.parse(readFileSync(file, "utf8"));
const skills = Array.isArray(raw) ? raw : Array.isArray(raw.skills) ? raw.skills : [];
const result = scoreSkills(skills, key, { ...(flag("--app") ? { appName: flag("--app") } : {}), strictApp: argv.includes("--strict-app") });
console.log(result.line);
console.log(JSON.stringify(result, null, 1));
if (flag("--json")) writeFileSync(flag("--json"), `${JSON.stringify(result, null, 1)}\n`);
