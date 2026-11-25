// Rule rows (spec 013 tasks.md 'Rule rows'): the owner's rule list.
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

function describeSubject(who: RuleWho, effect: "permit" | "forbid"): string {
  if ("any_agent" in who && who.any_agent) {
    return effect === "permit" ? "Agents may" : "No agent may";
  }
  if ("agent" in who) {
    return effect === "permit" ? `Agent ${who.agent} may` : `Agent ${who.agent} may not`;
  }
  return effect === "permit" ? `Plugin ${who.plugin} may` : `Plugin ${who.plugin} may not`;
}

function joinWords(items: string[], conj: string): string {
  if (items.length === 0) return "";
  if (items.length === 1) return items[0]!;
  if (items.length === 2) return `${items[0]} ${conj} ${items[1]}`;
  return `${items.slice(0, -1).join(", ")}, ${conj} ${items[items.length - 1]}`;
}

function describePathAction(action: "fs.read" | "fs.write" | "fs.delete"): string {
  if (action === "fs.read") return "read";
  if (action === "fs.write") return "write";
  return "delete";
}

/** One plain sentence for a rule row (spec 013 E10-S02). */
export function describe(row: RuleRow): string {
  const subj = describeSubject(row.who, row.effect);
  const risk = row.risk_max !== undefined ? ` at risk <= ${row.risk_max}` : "";

  switch (row.kind) {
    case "path": {
      const verbs = joinWords((row.path?.actions ?? []).map(describePathAction), "or") || "access";
      const prefix = row.path?.prefix ?? "";
      return `${subj} ${verbs} files under ${prefix}${risk}`;
    }
    case "binary": {
      const cmd = (row.binary?.argv_prefix ?? []).join(" ");
      return `${subj} run ${cmd}${risk}`;
    }
    case "endpoint": {
      const host = row.endpoint?.host ?? "";
      const port = row.endpoint?.port !== undefined ? `:${row.endpoint.port}` : "";
      return `${subj} reach ${host}${port}${risk}`;
    }
    case "package": {
      const name = row.package?.name ?? "";
      const verb = row.package?.manager_verb ?? "";
      return `${subj} install ${name} via ${verb}${risk}`;
    }
    case "operation": {
      const acts = joinWords(row.operation?.actions ?? [], "or") || "operate";
      const cls = row.operation?.class ? ` (class ${row.operation.class})` : "";
      return `${subj} perform ${acts}${cls}${risk}`;
    }
    case "scope": {
      return `${subj} act${risk}`;
    }
  }
}
