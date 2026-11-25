// Rows to Cedar and back (spec 013 design decision 2, tasks.md 'Rule rows').
import type { RuleRow, RuleWho } from "./model.ts";

export interface CompileError {
  file: string;
  line?: number;
  msg: string;
}

export interface CompileResult {
  cedar: string;
  errors: CompileError[];
}

const VALID_FS_ACTIONS = new Set(["fs.read", "fs.write", "fs.delete"]);

function escapeCedar(s: string): string {
  return s.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

function unescapeCedar(s: string): string {
  return s.replace(/\\"/g, '"').replace(/\\\\/g, "\\");
}

function normalizePrefix(prefix: string): string {
  const lc = prefix.toLowerCase();
  if (lc.length > 1 && lc.endsWith("/")) return lc.slice(0, -1);
  return lc;
}

function compilePrincipal(who: RuleWho): string | null {
  if ("any_agent" in who && who.any_agent) return "principal is Agent";
  if ("agent" in who && who.agent) return `principal == Agent::"${escapeCedar(who.agent)}"`;
  if ("plugin" in who && who.plugin) return `principal == Plugin::"${escapeCedar(who.plugin)}"`;
  return null;
}

function compileActions(actions: string[]): string {
  if (actions.length === 1) return `action == Action::"${escapeCedar(actions[0]!)}"`;
  return `action in [${actions.map((a) => `Action::"${escapeCedar(a)}"`).join(", ")}]`;
}

function validateRow(row: RuleRow, idx: number, seenIds: Set<string>): CompileError[] {
  const errs: CompileError[] = [];
  const push = (msg: string) => errs.push({ file: "policies.cedar", line: idx + 1, msg });

  if (!row.id || !row.id.trim()) {
    push("rule id is required");
  } else if (seenIds.has(row.id)) {
    push(`duplicate rule id "${row.id}"`);
  } else {
    seenIds.add(row.id);
  }

  if (row.effect !== "permit" && row.effect !== "forbid") {
    push(`invalid effect "${String(row.effect)}"`);
  }

  if (!compilePrincipal(row.who)) {
    push("invalid who principal");
  }

  if (row.risk_max !== undefined && (!Number.isInteger(row.risk_max) || row.risk_max < 1 || row.risk_max > 5)) {
    push(`risk_max must be an integer between 1 and 5`);
  }

  switch (row.kind) {
    case "path":
      if (!row.path || row.path.actions.length === 0 || !row.path.prefix) {
        push("path rule requires actions and prefix");
      } else if (row.path.actions.some((a) => !VALID_FS_ACTIONS.has(a))) {
        push("path rule actions must be fs.read, fs.write, or fs.delete");
      }
      break;
    case "binary":
      if (!row.binary || row.binary.argv_prefix.length === 0 || row.binary.argv_prefix.some((s) => !s)) {
        push("binary rule requires non-empty argv_prefix");
      }
      break;
    case "endpoint":
      if (!row.endpoint || !row.endpoint.host) {
        push("endpoint rule requires host");
      }
      if (row.endpoint?.port !== undefined && (!Number.isInteger(row.endpoint.port) || row.endpoint.port < 1 || row.endpoint.port > 65535)) {
        push("endpoint port must be 1..65535");
      }
      break;
    case "package":
      if (!row.package || !row.package.manager_verb.trim() || !row.package.name.trim()) {
        push("package rule requires manager_verb and name");
      }
      break;
    case "operation":
      if (!row.operation || row.operation.actions.length === 0 || row.operation.actions.some((a) => !a)) {
        push("operation rule requires at least one action");
      }
      break;
    case "scope":
      break;
    default:
      push(`unknown rule kind "${String(row.kind)}"`);
  }

  return errs;
}

function compileRow(row: RuleRow): string {
  const comments: string[] = [];
  if (row.note) {
    comments.push(`// note: ${row.note.replace(/\r?\n/g, " ")}`);
  }
  if (row.kind === "endpoint" && row.endpoint?.port !== undefined) {
    comments.push(`// port: ${row.endpoint.port}`);
  }

  const principal = compilePrincipal(row.who)!;
  let actionExpr = "action";
  const conditions: string[] = [];

  switch (row.kind) {
    case "path": {
      const { actions, prefix } = row.path!;
      actionExpr = compileActions(actions);
      const p = escapeCedar(normalizePrefix(prefix));
      if (p === "/") {
        conditions.push(`(resource.path_lc == "/" || resource.path_lc like "/*")`);
      } else {
        conditions.push(`(resource.path_lc == "${p}" || resource.path_lc like "${p}/*")`);
      }
      break;
    }
    case "binary": {
      actionExpr = compileActions(["exec.run"]);
      const cmd = escapeCedar(row.binary!.argv_prefix.join(" "));
      conditions.push(`resource has argv && (resource.argv == "${cmd}" || resource.argv like "${cmd} *")`);
      break;
    }
    case "endpoint": {
      actionExpr = compileActions(["net.request"]);
      const host = escapeCedar(row.endpoint!.host);
      if (host.startsWith("*.")) {
        conditions.push(`resource.host like "${host}"`);
      } else {
        conditions.push(`resource.host == "${host}"`);
      }
      break;
    }
    case "package": {
      actionExpr = compileActions(["exec.run"]);
      const mv = escapeCedar(row.package!.manager_verb.trim());
      const pkg = escapeCedar(row.package!.name.trim());
      conditions.push(
        `resource has argv && (resource.argv == "${mv} ${pkg}" || resource.argv like "${mv} ${pkg} *" || resource.argv like "${mv} * ${pkg}" || resource.argv like "${mv} * ${pkg} *")`
      );
      break;
    }
    case "operation": {
      actionExpr = compileActions(row.operation!.actions);
      if (row.operation!.class) {
        conditions.push(`resource has class && resource.class == "${escapeCedar(row.operation!.class)}"`);
      }
      break;
    }
    case "scope": {
      actionExpr = "action";
      break;
    }
  }

  if (row.risk_max !== undefined) {
    conditions.push(`context.risk <= ${row.risk_max}`);
  }

  const header = `${comments.length ? comments.join("\n") + "\n" : ""}@id("rule-${escapeCedar(row.id)}")`;
  const body = `${row.effect} (\n\t${principal},\n\t${actionExpr},\n\tresource is Resource\n)`;
  if (conditions.length === 0) {
    return `${header}\n${body};`;
  }
  return `${header}\n${body}\nwhen {\n\t${conditions.join(" &&\n\t")}\n};`;
}

/** Compile structured rule rows and raw Cedar text into a Cedar bundle. */
export function compile(input: { rows: RuleRow[]; raw: string }): CompileResult {
  const errors: CompileError[] = [];
  const seenIds = new Set<string>();
  const statements: string[] = [];

  for (let i = 0; i < input.rows.length; i++) {
    const row = input.rows[i]!;
    const rowErrs = validateRow(row, i, seenIds);
    if (rowErrs.length > 0) {
      errors.push(...rowErrs);
    } else {
      statements.push(compileRow(row));
    }
  }

  let cedar: string;
  if (statements.length === 0) {
    cedar = input.raw;
  } else if (input.raw) {
    cedar = `${statements.join("\n\n")}\n\n${input.raw}`;
  } else {
    cedar = `${statements.join("\n\n")}\n`;
  }

  return { cedar, errors };
}

function parsePrincipal(line: string): RuleWho | null {
  if (line === "principal is Agent") return { any_agent: true };
  const agentM = /^principal == Agent::"((?:[^"\\]|\\.)*)"$/.exec(line);
  if (agentM) return { agent: unescapeCedar(agentM[1]!) };
  const pluginM = /^principal == Plugin::"((?:[^"\\]|\\.)*)"$/.exec(line);
  if (pluginM) return { plugin: unescapeCedar(pluginM[1]!) };
  return null;
}

function parseActions(line: string): string[] | "ANY" | null {
  if (line === "action") return "ANY";
  const single = /^action == Action::"((?:[^"\\]|\\.)*)"$/.exec(line);
  if (single) return [unescapeCedar(single[1]!)];
  const multi = /^action in \[(.*)\]$/.exec(line);
  if (multi) {
    const items: string[] = [];
    const re = /Action::"((?:[^"\\]|\\.)*)"/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(multi[1]!)) !== null) {
      items.push(unescapeCedar(m[1]!));
    }
    return items.length > 0 ? items : null;
  }
  return null;
}

function parseStatement(
  id: string,
  effect: "permit" | "forbid",
  principalLine: string,
  actionLine: string,
  whenText: string | undefined,
  meta: { note?: string; port?: number }
): RuleRow | null {
  const who = parsePrincipal(principalLine);
  const actions = parseActions(actionLine);
  if (!who || !actions) return null;

  let cond = (whenText ?? "").trim();
  let riskMax: number | undefined;
  const riskRe = /(?:^|\s*&&\s*)context\.risk <= (\d+)$/;
  const riskM = riskRe.exec(cond);
  if (riskM) {
    riskMax = Number(riskM[1]);
    cond = cond.slice(0, riskM.index).trim();
  }

  const base: Partial<RuleRow> = { id, effect, who };
  if (riskMax !== undefined) base.risk_max = riskMax;
  if (meta.note !== undefined) base.note = meta.note;

  if (actions === "ANY" && cond === "") {
    return { ...(base as RuleRow), kind: "scope" };
  }

  if (actions === "ANY") return null;

  const pathM = /^\(resource\.path_lc == "((?:[^"\\]|\\.)*)" \|\| resource\.path_lc like "((?:[^"\\]|\\.)*)"\)$/.exec(cond);
  if (pathM && actions.every((a) => VALID_FS_ACTIONS.has(a))) {
    return {
      ...(base as RuleRow),
      kind: "path",
      path: {
        actions: actions as ("fs.read" | "fs.write" | "fs.delete")[],
        prefix: unescapeCedar(pathM[1]!),
      },
    };
  }

  if (actions.length === 1 && actions[0] === "exec.run") {
    const pkgM =
      /^resource has argv && \(resource\.argv == "((?:[^"\\]|\\.)*)" \|\| resource\.argv like "(?:[^"\\]|\\.)*" \|\| resource\.argv like "((?:[^"\\]|\\.)*) \* ((?:[^"\\]|\\.)*)" \|\| resource\.argv like "(?:[^"\\]|\\.)*"\)$/.exec(
        cond
      );
    if (pkgM) {
      return {
        ...(base as RuleRow),
        kind: "package",
        package: {
          manager_verb: unescapeCedar(pkgM[2]!),
          name: unescapeCedar(pkgM[3]!),
        },
      };
    }

    const binM =
      /^resource has argv && \(resource\.argv == "((?:[^"\\]|\\.)*)" \|\| resource\.argv like "((?:[^"\\]|\\.)*) \*"\)$/.exec(
        cond
      );
    if (binM) {
      return {
        ...(base as RuleRow),
        kind: "binary",
        binary: {
          argv_prefix: unescapeCedar(binM[1]!).split(" "),
        },
      };
    }
  }

  if (actions.length === 1 && actions[0] === "net.request") {
    const hostExact = /^resource\.host == "((?:[^"\\]|\\.)*)"$/.exec(cond);
    const hostLike = /^resource\.host like "((?:[^"\\]|\\.)*)"$/.exec(cond);
    if (hostExact || hostLike) {
      const host = unescapeCedar((hostExact ?? hostLike)![1]!);
      return {
        ...(base as RuleRow),
        kind: "endpoint",
        endpoint: meta.port !== undefined ? { host, port: meta.port } : { host },
      };
    }
  }

  if (cond === "") {
    return {
      ...(base as RuleRow),
      kind: "operation",
      operation: { actions },
    };
  }

  const clsM = /^resource has class && resource\.class == "((?:[^"\\]|\\.)*)"$/.exec(cond);
  if (clsM) {
    return {
      ...(base as RuleRow),
      kind: "operation",
      operation: { actions, class: unescapeCedar(clsM[1]!) },
    };
  }

  return null;
}

const RULE_BLOCK_RE =
  /(?:\/\/ (?:note|port): [^\n]*\n)*@id\("rule-((?:[^"\\]|\\.)*)"\)\n(permit|forbid) \(\n\t([^\n]+),\n\t([^\n]+),\n\tresource is Resource\n\)(?:\nwhen \{\n([\s\S]*?)\n\})?;/g;

/** Parse compiled @id("rule-<id>") statements back into RuleRows and trailing raw Cedar. */
export function parse(cedar: string): { rows: RuleRow[]; raw: string } {
  const rows: RuleRow[] = [];
  const kept: string[] = [];
  let lastIndex = 0;
  let m: RegExpExecArray | null;
  RULE_BLOCK_RE.lastIndex = 0;

  while ((m = RULE_BLOCK_RE.exec(cedar)) !== null) {
    const full = m[0];
    const id = unescapeCedar(m[1]!);
    const effect = m[2] as "permit" | "forbid";
    const principalLine = m[3]!;
    const actionLine = m[4]!;
    const whenText = m[5];

    const meta: { note?: string; port?: number } = {};
    for (const line of full.split("\n")) {
      if (line.startsWith("@id(")) break;
      if (line.startsWith("// note: ")) meta.note = line.slice("// note: ".length);
      if (line.startsWith("// port: ")) {
        const n = Number(line.slice("// port: ".length));
        if (Number.isInteger(n)) meta.port = n;
      }
    }

    const row = parseStatement(id, effect, principalLine, actionLine, whenText, meta);
    if (row) {
      const before = cedar.slice(lastIndex, m.index);
      if (before.trim()) kept.push(before.trim());
      rows.push(row);
      lastIndex = m.index + full.length;
    }
  }

  const tail = cedar.slice(lastIndex);
  let raw = "";
  if (kept.length > 0) {
    raw = kept.join("\n\n") + (tail.trim() ? "\n\n" + tail.replace(/^\n+/, "") : "");
  } else if (rows.length > 0) {
    raw = tail.replace(/^\n+/, "");
  } else {
    raw = tail;
  }

  return { rows, raw };
}
