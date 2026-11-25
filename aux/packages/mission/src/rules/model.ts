// Rule rows (spec 013 tasks.md 'Rule rows'): the owner's rule list. Filled by T171.
export type RuleWho = { any_agent: true } | { agent: string } | { plugin: string };
export type RuleKind = "path" | "binary" | "endpoint" | "package" | "operation" | "scope";

export interface RuleRow {
  id: string;
  effect: "permit" | "forbid";
  who: RuleWho;
  kind: RuleKind;
  path?: { actions: ("fs.read" | "fs.write" | "fs.delete")[]; prefix: string };
  binary?: { argv_prefix: string[] };
  endpoint?: { host: string; port?: number };
  package?: { manager_verb: string; name: string };
  operation?: { actions: string[]; class?: string };
  risk_max?: number;
  note?: string;
}

export interface Draft {
  rows: RuleRow[];
  raw: string;
  note?: string;
  updated_by: string;
  updated_at: string;
}

function unavailable(what: string, card: string): never {
  throw Object.assign(new Error(`E_UNAVAILABLE: ${what} (${card})`), { code: "E_UNAVAILABLE" });
}

/** One plain sentence for a row. STUB(T171) */
export function describe(_row: RuleRow): string {
  return unavailable("describe", "T171");
}
