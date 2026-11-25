// Change risk ladder classifier (spec 011 design decision 2, PRD E14-S01, architecture 6.4).
export type Tier = "T0" | "T1" | "T2" | "T3";
export type Classification = { tier: Tier | "unclassified"; reason: string };

// Path tables are data. First match wins; tiers rank T0 < T1 < T2 < T3.
const RULES: Array<{ tier: Tier; re: RegExp; what: string }> = [
  { tier: "T3", re: /^(core|policy|schema|packaging)\//, what: "core, policy, schema, installer or trust root" },
  { tier: "T2", re: /^aux\//, what: "aux code" },
  { tier: "T1", re: /^(skills|prompts)\//, what: "skill or prompt" },
  { tier: "T1", re: /^config\/[^/]+\.(json|ya?ml|toml)$/, what: "in-schema config key" },
  { tier: "T0", re: /^memory\//, what: "memory item" },
];
const RANK: Record<Tier, number> = { T0: 0, T1: 1, T2: 2, T3: 3 };

export function classifyChange(input: { paths: string[]; kind?: string }): Classification {
  const paths = input.paths ?? [];
  if (paths.length === 0) return { tier: "unclassified", reason: "empty change" };
  let top: Tier | null = null;
  let reason = "";
  for (const raw of paths) {
    const p = raw.replace(/^\.?\//, "");
    const rule = RULES.find((r) => r.re.test(p));
    if (!rule) return { tier: "unclassified", reason: `${raw}: matches no known path` };
    if (top === null || RANK[rule.tier] > RANK[top]) {
      top = rule.tier;
      reason = `${raw}: ${rule.what}`;
    }
  }
  return { tier: top as Tier, reason };
}
