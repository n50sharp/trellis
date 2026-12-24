// Change risk ladder classifier (spec 011 design decision 2, PRD E14-S01, architecture 6.4).
export type Tier = "T0" | "T1" | "T2" | "T3";
export type Classification = { tier: Tier | "unclassified"; reason: string };

// Path tables are data. First match wins; tiers rank T0 < T1 < T2 < T3. The source folder is auxiliary/ since v1.5.0; a machine
// on an older version still proposes a change under its old name aux/, so both are T2.
const RULES: Array<{ tier: Tier; re: RegExp; what: string }> = [
  { tier: "T3", re: /^(core|policy|schema|packaging)\//, what: "core, policy, schema, installer or trust root" },
  { tier: "T2", re: /^(auxiliary|aux)\//, what: "aux code" },
  { tier: "T1", re: /^(skills|prompts)\//, what: "skill or prompt" },
  { tier: "T1", re: /^config\/[^/]+\.(json|ya?ml|toml)$/, what: "in-schema config key" },
  { tier: "T0", re: /^memory\//, what: "memory item" },
];
const RANK: Record<Tier, number> = { T0: 0, T1: 1, T2: 2, T3: 3 };

// A skill candidate may name its files relative to the skill folder (what the Learn API's saved app-driver version sends):
// SKILL.md and the learned ops/<op>.json are skill files, T1 like skills/<name>/...; anything else relative stays unclassified.
const SKILL_RELATIVE = /^(SKILL\.md|ops\/[A-Za-z0-9][A-Za-z0-9._-]*\.json)$/;

export function classifyChange(input: { paths: string[]; kind?: string }): Classification {
  const paths = input.paths ?? [];
  if (paths.length === 0) return { tier: "unclassified", reason: "empty change" };
  let top: Tier | null = null;
  let reason = "";
  for (const raw of paths) {
    const p = raw.replace(/^\.?\//, "");
    const rule = input.kind === "skill" && SKILL_RELATIVE.test(p) ? { tier: "T1" as Tier, what: "skill file" } : RULES.find((r) => r.re.test(p));
    if (!rule) return { tier: "unclassified", reason: `${raw}: matches no known path` };
    if (top === null || RANK[rule.tier] > RANK[top]) {
      top = rule.tier;
      reason = `${raw}: ${rule.what}`;
    }
  }
  return { tier: top as Tier, reason };
}
