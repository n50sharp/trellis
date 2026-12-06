// R134 SRC-1: Generic plain-code extractors E1-E7 (no model, no spawn, no app names).
// Design: docs/design/2026-12-06-r134-use-source-code.md (section 3.3, card 5 of section 7).
import {
  redactSourceText,
  type AddressKeyFact,
  type DocFact,
  type FetchFact,
  type IntakeResult,
  type LiveToolCheck,
  type RouteFact,
  type SourceFacts,
  type ToolFact,
  type UiActionFact,
} from "./facts.ts";
import { scanForThreats } from "./threats.ts";

export interface ExtractOptions {
  liveTools?: string[];
}

/** Finds the matching closing delimiter for `openChar` starting at `openIndex`, skipping strings and comments. */
function extractBalanced(
  src: string,
  openIndex: number,
  openChar: string,
  closeChar: string,
): { content: string; endIndex: number } | null {
  if (src[openIndex] !== openChar) return null;
  let depth = 0;
  let i = openIndex;
  const len = src.length;

  while (i < len) {
    const ch = src[i]!;
    if (ch === "'" || ch === '"' || ch === "`") {
      i = skipString(src, i, ch);
      continue;
    }
    if (ch === "/" && src[i + 1] === "/") {
      const nl = src.indexOf("\n", i + 2);
      i = nl === -1 ? len : nl + 1;
      continue;
    }
    if (ch === "/" && src[i + 1] === "*") {
      const end = src.indexOf("*/", i + 2);
      i = end === -1 ? len : end + 2;
      continue;
    }
    if (ch === openChar) depth++;
    else if (ch === closeChar) {
      depth--;
      if (depth === 0) {
        return { content: src.slice(openIndex, i + 1), endIndex: i };
      }
    }
    i++;
  }
  return null;
}

function skipString(src: string, start: number, quote: string): number {
  let i = start + 1;
  while (i < src.length) {
    const ch = src[i]!;
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === quote) return i + 1;
    i++;
  }
  return src.length;
}

/** Extracts a string literal or concatenated string literals (`'a' + 'b'`) starting at `idx`. */
function readStringExpr(src: string, idx: number): { value: string; nextIndex: number } | null {
  let i = idx;
  const parts: string[] = [];
  const skipWs = () => {
    while (i < src.length && /\s/.test(src[i]!)) i++;
  };

  skipWs();
  while (i < src.length) {
    const q = src[i];
    if (q !== "'" && q !== '"' && q !== "`") break;
    const end = skipString(src, i, q);
    parts.push(src.slice(i + 1, end - 1));
    i = end;
    skipWs();
    if (src[i] === "+") {
      i++;
      skipWs();
      continue;
    }
    break;
  }

  if (parts.length === 0) return null;
  return { value: redactSourceText(parts.join("")), nextIndex: i };
}

/** Finds a top-level property value slice inside an object literal `{ ... }`. */
function findPropValueStart(objSrc: string, propName: string): number {
  let i = 1; // skip '{'
  let depth = 1;
  const len = objSrc.length;

  while (i < len && depth > 0) {
    const ch = objSrc[i]!;
    if (ch === "'" || ch === '"' || ch === "`") {
      i = skipString(objSrc, i, ch);
      continue;
    }
    if (ch === "/" && objSrc[i + 1] === "/") {
      const nl = objSrc.indexOf("\n", i + 2);
      i = nl === -1 ? len : nl + 1;
      continue;
    }
    if (ch === "/" && objSrc[i + 1] === "*") {
      const end = objSrc.indexOf("*/", i + 2);
      i = end === -1 ? len : end + 2;
      continue;
    }
    if (ch === "{" || ch === "[" || ch === "(") {
      depth++;
      i++;
      continue;
    }
    if (ch === "}" || ch === "]" || ch === ")") {
      depth--;
      i++;
      continue;
    }

    if (depth === 1 && /[A-Za-z_$]/.test(ch)) {
      const prev = objSrc[i - 1] ?? "";
      if (!/[A-Za-z0-9_$]/.test(prev)) {
        const m = /^([A-Za-z_$][A-Za-z0-9_$]*)\s*:/.exec(objSrc.slice(i));
        if (m) {
          if (m[1] === propName) {
            return i + m[0].length;
          }
          i += m[0].length;
          continue;
        }
      }
    }
    i++;
  }
  return -1;
}

function readPropString(objSrc: string, propName: string): string | undefined {
  const start = findPropValueStart(objSrc, propName);
  if (start === -1) return undefined;
  return readStringExpr(objSrc, start)?.value;
}

function readPropBoolean(objSrc: string, propName: string): boolean | undefined {
  const start = findPropValueStart(objSrc, propName);
  if (start === -1) return undefined;
  const rest = objSrc.slice(start).trimStart();
  if (rest.startsWith("true")) return true;
  if (rest.startsWith("false")) return false;
  return undefined;
}

function readPropStringArray(objSrc: string, propName: string): string[] | undefined {
  const start = findPropValueStart(objSrc, propName);
  if (start === -1) return undefined;
  let i = start;
  while (i < objSrc.length && /\s/.test(objSrc[i]!)) i++;
  if (objSrc[i] !== "[") return undefined;
  const arr = extractBalanced(objSrc, i, "[", "]");
  if (!arr) return undefined;
  const items: string[] = [];
  const re = /(['"`])((?:\\.|(?!\1).)*)\1/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(arr.content)) !== null) {
    if (m[2]) items.push(redactSourceText(m[2]));
  }
  return items;
}

/** Best-effort safe JS object literal parser for inputSchema (no eval). */
function parseObjectLiteral(src: string): Record<string, unknown> | undefined {
  let i = 0;
  const skipWsAndComments = () => {
    while (i < src.length) {
      if (/\s/.test(src[i]!)) {
        i++;
      } else if (src[i] === "/" && src[i + 1] === "/") {
        const nl = src.indexOf("\n", i + 2);
        i = nl === -1 ? src.length : nl + 1;
      } else if (src[i] === "/" && src[i + 1] === "*") {
        const end = src.indexOf("*/", i + 2);
        i = end === -1 ? src.length : end + 2;
      } else {
        break;
      }
    }
  };

  const parseValue = (): unknown => {
    skipWsAndComments();
    if (i >= src.length) return undefined;
    const ch = src[i]!;
    if (ch === "{") return parseObj();
    if (ch === "[") return parseArr();
    if (ch === "'" || ch === '"' || ch === "`") {
      const end = skipString(src, i, ch);
      const val = src.slice(i + 1, end - 1);
      i = end;
      return redactSourceText(val);
    }
    const numMatch = /^-?\d+(?:\.\d+)?/.exec(src.slice(i));
    if (numMatch) {
      i += numMatch[0].length;
      return Number(numMatch[0]);
    }
    const idMatch = /^[A-Za-z_$][A-Za-z0-9_$.]*/.exec(src.slice(i));
    if (idMatch) {
      i += idMatch[0].length;
      if (idMatch[0] === "true") return true;
      if (idMatch[0] === "false") return false;
      if (idMatch[0] === "null") return null;
      return { $ref: idMatch[0] };
    }
    return undefined;
  };

  const parseArr = (): unknown[] => {
    i++; // '['
    const arr: unknown[] = [];
    while (i < src.length) {
      skipWsAndComments();
      if (src[i] === "]") {
        i++;
        return arr;
      }
      const val = parseValue();
      if (val !== undefined) arr.push(val);
      skipWsAndComments();
      if (src[i] === ",") i++;
      else if (src[i] !== "]") break;
    }
    return arr;
  };

  const parseObj = (): Record<string, unknown> => {
    i++; // '{'
    const obj: Record<string, unknown> = {};
    while (i < src.length) {
      skipWsAndComments();
      if (src[i] === "}") {
        i++;
        return obj;
      }
      let key: string | undefined;
      const ch = src[i]!;
      if (ch === "'" || ch === '"') {
        const end = skipString(src, i, ch);
        key = src.slice(i + 1, end - 1);
        i = end;
      } else {
        const km = /^[A-Za-z_$][A-Za-z0-9_$]*/.exec(src.slice(i));
        if (km) {
          key = km[0];
          i += km[0].length;
        }
      }
      if (!key) break;
      skipWsAndComments();
      if (src[i] !== ":") break;
      i++;
      const val = parseValue();
      if (val !== undefined) obj[key] = val;
      skipWsAndComments();
      if (src[i] === ",") i++;
      else if (src[i] !== "}") break;
    }
    return obj;
  };

  skipWsAndComments();
  if (src[i] !== "{") return undefined;
  return parseObj();
}

function readPropObject(objSrc: string, propName: string): Record<string, unknown> | undefined {
  const start = findPropValueStart(objSrc, propName);
  if (start === -1) return undefined;
  let i = start;
  while (i < objSrc.length && /\s/.test(objSrc[i]!)) i++;
  if (objSrc[i] !== "{") return undefined;
  const bal = extractBalanced(objSrc, i, "{", "}");
  if (!bal) return undefined;
  return parseObjectLiteral(bal.content);
}

function parseToolObject(objSrc: string, sourceFile: string): ToolFact | null {
  const name = readPropString(objSrc, "name");
  if (!name) return null;
  const title = readPropString(objSrc, "title");
  const description = readPropString(objSrc, "description");
  const rawKind = readPropString(objSrc, "kind");
  const readOnlyHint = readPropBoolean(objSrc, "readOnlyHint");
  const requires = readPropStringArray(objSrc, "requires");
  const inputSchema = readPropObject(objSrc, "inputSchema");

  const declaredRead = readOnlyHint !== false && (readOnlyHint === true || rawKind === "query");
  let kind: "read" | "change" = "read";
  if (readOnlyHint === false || (rawKind !== undefined && rawKind !== "query")) {
    kind = "change";
  }

  return {
    name,
    ...(title ? { title } : {}),
    ...(description ? { description } : {}),
    kind,
    ...(declaredRead ? { declaredRead } : {}),
    ...(inputSchema ? { inputSchema } : {}),
    ...(requires && requires.length > 0 ? { requires } : {}),
    sourceFile,
  };
}

function extractToolsE1(content: string, sourceFile: string, out: Map<string, ToolFact>): void {
  const addTool = (t: ToolFact | null) => {
    if (!t) return;
    const prev = out.get(t.name);
    if (!prev) {
      out.set(t.name, t);
      return;
    }
    // Merge richer details if seen again
    out.set(t.name, {
      ...prev,
      ...t,
      requires: t.requires ?? prev.requires,
      inputSchema: t.inputSchema ?? prev.inputSchema,
      description: t.description ?? prev.description,
      title: t.title ?? prev.title,
    });
  };

  // 1. defineTool({ ... }) and registerTool({ ... })
  const callRe = /\b(?:defineTool|registerTool)\s*\(\s*\{/g;
  let m: RegExpExecArray | null;
  while ((m = callRe.exec(content)) !== null) {
    const braceIdx = content.indexOf("{", m.index);
    const bal = extractBalanced(content, braceIdx, "{", "}");
    if (bal) addTool(parseToolObject(bal.content, sourceFile));
  }

  // 2. server.tool("name", ...)
  const serverToolRe = /\bserver\.tool\s*\(/g;
  while ((m = serverToolRe.exec(content)) !== null) {
    const parenIdx = content.indexOf("(", m.index);
    const bal = extractBalanced(content, parenIdx, "(", ")");
    if (!bal) continue;
    const inner = bal.content.slice(1, -1);
    const first = readStringExpr(inner, 0);
    if (!first) continue;
    let restIdx = first.nextIndex;
    while (restIdx < inner.length && (/\s/.test(inner[restIdx]!) || inner[restIdx] === ",")) {
      restIdx++;
    }
    const second = readStringExpr(inner, restIdx);
    addTool({
      name: first.value,
      ...(second ? { description: second.value } : {}),
      kind: "read",
      sourceFile,
    });
  }

  // 3. tools: [ { name, inputSchema, ... }, ... ]
  const toolsArrRe = /\btools\s*:\s*\[/g;
  while ((m = toolsArrRe.exec(content)) !== null) {
    const bracketIdx = content.indexOf("[", m.index);
    const bal = extractBalanced(content, bracketIdx, "[", "]");
    if (!bal) continue;
    const arrSrc = bal.content;
    let i = 1;
    while (i < arrSrc.length - 1) {
      if (arrSrc[i] === "{") {
        const objBal = extractBalanced(arrSrc, i, "{", "}");
        if (objBal) {
          addTool(parseToolObject(objBal.content, sourceFile));
          i = objBal.endIndex + 1;
          continue;
        }
      }
      i++;
    }
  }
}

function buildLiveCheckE2(tools: ToolFact[], liveTools: string[]): LiveToolCheck {
  const liveSet = new Set(liveTools);
  const byName = new Map(tools.map((t) => [t.name, t]));
  const matched: string[] = [];
  const sourceOnly: string[] = [];
  const unavailableReasons: Record<string, string[]> = {};

  for (const t of tools) {
    if (liveSet.has(t.name)) {
      matched.push(t.name);
    } else {
      sourceOnly.push(t.name);
      if (t.requires && t.requires.length > 0) {
        unavailableReasons[t.name] = [...t.requires];
      }
    }
  }

  const liveOnly = liveTools.filter((name) => !byName.has(name));
  return {
    liveTools: [...liveTools],
    matched,
    sourceOnly,
    liveOnly,
    unavailableReasons,
  };
}

function extractAddressKeysE3(content: string, sourceFile: string, out: AddressKeyFact[]): void {
  const seen = new Set<string>();
  const pushKey = (item: AddressKeyFact) => {
    const sig = `${item.source}:${item.key}:${item.sourceFile}`;
    if (seen.has(sig)) return;
    seen.add(sig);
    out.push(item);
  };

  if (/\blocation\.hash\b/.test(content)) {
    pushKey({ key: "hash", source: "hash", sourceFile });
  }

  // params.get('x') or searchParams.get("x") with optional ?? 'default'
  const getRe = /\b\w*params\w*\.get\(\s*(['"])([A-Za-z0-9_.-]+)\1\s*\)(?:\s*(?:\?\?|\|\|)\s*(['"])([^'"]*)\3)?/gi;
  let m: RegExpExecArray | null;
  while ((m = getRe.exec(content)) !== null) {
    pushKey({
      key: m[2]!,
      source: "search",
      ...(m[4] !== undefined ? { defaultValue: redactSourceText(m[4]) } : {}),
      sourceFile,
    });
  }

  // Enum maps like const URL_TO_STYLE = { dark: "...", light: "..." }
  const enumMapRe = /\bconst\s+([A-Z0-9_]*(?:URL|HASH|STYLE|MODE|PARAM|ROUTE)[A-Z0-9_]*)\s*=\s*\{/g;
  while ((m = enumMapRe.exec(content)) !== null) {
    const braceIdx = content.indexOf("{", m.index);
    const bal = extractBalanced(content, braceIdx, "{", "}");
    if (!bal) continue;
    const parsed = parseObjectLiteral(bal.content);
    if (!parsed) continue;
    const keys = Object.keys(parsed);
    if (keys.length > 0) {
      pushKey({
        key: m[1]!,
        source: "hash",
        enumValues: keys,
        sourceFile,
      });
    }
  }
}

function extractRoutesE4(content: string, sourceFile: string, out: RouteFact[]): void {
  const seen = new Set<string>();
  const add = (path: string) => {
    const key = `${sourceFile}:${path}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ method: "GET", path, sourceFile });
  };

  // app.get('/api/...', ...), router.get(...), fastify.get(...)
  const frameworkRe = /\b(?:app|router|fastify|server)\.get\(\s*(['"`])(\/[^'"`\s]+)\1/g;
  let m: RegExpExecArray | null;
  while ((m = frameworkRe.exec(content)) !== null) {
    add(m[2]!);
  }

  // if (path === '/api/...' && method === 'GET')
  const condRe = /if\s*\([^)]*?(?:path|pathname|url)\s*===\s*(['"`])(\/[^'"`\s]+)\1[^)]*?method\s*===\s*(['"])GET\3/g;
  while ((m = condRe.exec(content)) !== null) {
    add(m[2]!);
  }

  // if (method === 'GET' && path === '/api/...')
  const condRevRe = /if\s*\([^)]*?method\s*===\s*(['"])GET\1[^)]*?(?:path|pathname|url)\s*===\s*(['"`])(\/[^'"`\s]+)\2/g;
  while ((m = condRevRe.exec(content)) !== null) {
    add(m[3]!);
  }
}

function extractFetchesE5(content: string, sourceFile: string, out: FetchFact[]): void {
  const seen = new Set<string>();
  const fetchRe = /\bfetch\(\s*(['"`])(\/api\/[^'"`\s]*)\1/g;
  let m: RegExpExecArray | null;
  while ((m = fetchRe.exec(content)) !== null) {
    const path = m[2]!;
    const afterStart = m.index + m[0].length;
    const rest = content.slice(afterStart, afterStart + 200);
    const commaMatch = /^\s*,\s*\{/.exec(rest);
    if (commaMatch) {
      const braceIdx = afterStart + rest.indexOf("{");
      const bal = extractBalanced(content, braceIdx, "{", "}");
      if (bal) {
        const method = readPropString(bal.content, "method");
        if (method && method.toUpperCase() !== "GET") continue;
      }
    }
    const key = `${sourceFile}:${path}`;
    if (!seen.has(key)) {
      seen.add(key);
      out.push({ method: "GET", path, sourceFile });
    }
  }
}

function extractUiActionsE6(content: string, sourceFile: string, out: UiActionFact[]): void {
  const seen = new Set<string>();
  const add = (name: string, description?: string) => {
    const key = `${sourceFile}:${name}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ name, ...(description ? { description } : {}), sourceFile });
  };

  // registerAction({ name, description })
  const regRe = /\bregisterAction\s*\(\s*\{/g;
  let m: RegExpExecArray | null;
  while ((m = regRe.exec(content)) !== null) {
    const braceIdx = content.indexOf("{", m.index);
    const bal = extractBalanced(content, braceIdx, "{", "}");
    if (!bal) continue;
    const name = readPropString(bal.content, "name") ?? readPropString(bal.content, "id");
    const description = readPropString(bal.content, "description") ?? readPropString(bal.content, "title");
    if (name) add(name, description);
  }

  // actions = [ { name, description }, ... ]
  const arrRe = /\b(?:actions|voiceActions|commands)\s*(?:[:=])\s*\[/g;
  while ((m = arrRe.exec(content)) !== null) {
    const bracketIdx = content.indexOf("[", m.index);
    const bal = extractBalanced(content, bracketIdx, "[", "]");
    if (!bal) continue;
    const arrSrc = bal.content;
    let i = 1;
    while (i < arrSrc.length - 1) {
      if (arrSrc[i] === "{") {
        const objBal = extractBalanced(arrSrc, i, "{", "}");
        if (objBal) {
          const name = readPropString(objBal.content, "name") ?? readPropString(objBal.content, "id");
          const description =
            readPropString(objBal.content, "description") ?? readPropString(objBal.content, "title");
          if (name) add(name, description);
          i = objBal.endIndex + 1;
          continue;
        }
      }
      i++;
    }
  }
}

function extractDocsE7(content: string, sourceFile: string, out: DocFact[]): void {
  let currentHeading = "";
  let currentItems: string[] = [];

  const flush = () => {
    if (currentHeading && currentItems.length > 0) {
      out.push({
        heading: currentHeading,
        items: currentItems,
        sourceFile,
      });
    }
  };

  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    const hMatch = /^#{1,4}\s+(.+)$/.exec(line);
    if (hMatch && hMatch[1]) {
      flush();
      currentHeading = redactSourceText(hMatch[1].trim());
      currentItems = [];
      continue;
    }
    const liMatch = /^[-*]\s+(.+)$/.exec(line);
    if (liMatch && liMatch[1] && currentHeading) {
      currentItems.push(redactSourceText(liMatch[1].trim()));
    }
  }
  flush();
}

const safe = (text: string): boolean => scanForThreats(text).length === 0;

/**
 * Runs plain-code extractors E1-E7 over an IntakeResult, producing compact facts
 * without any model call or child process.
 */
export function extractFacts(intake: IntakeResult, opts: ExtractOptions = {}): SourceFacts {
  const toolMap = new Map<string, ToolFact>();
  const addressKeys: AddressKeyFact[] = [];
  const routes: RouteFact[] = [];
  const fetches: FetchFact[] = [];
  const uiActions: UiActionFact[] = [];
  const docs: DocFact[] = [];

  for (const file of intake.files) {
    if (file.kind === "doc") {
      extractDocsE7(file.content, file.relPath, docs);
      continue;
    }
    if (file.kind === "code") {
      extractToolsE1(file.content, file.relPath, toolMap);
      extractAddressKeysE3(file.content, file.relPath, addressKeys);
      extractRoutesE4(file.content, file.relPath, routes);
      extractFetchesE5(file.content, file.relPath, fetches);
      extractUiActionsE6(file.content, file.relPath, uiActions);
    }
  }

  // R135: repo text that reads like an instruction to an agent is not kept (the command itself stays; only its words go)
  const tools = [...toolMap.values()].map((t) => {
    const { title, description, ...rest } = t;
    return { ...rest, ...(title && safe(title) ? { title } : {}), ...(description && safe(description) ? { description } : {}) };
  });
  const safeDocs = docs.filter((d) => safe(d.heading)).map((d) => ({ ...d, items: d.items.filter(safe) }));
  const safeActions = uiActions.map((a) => {
    const { description, ...rest } = a;
    return { ...rest, ...(description && safe(description) ? { description } : {}) };
  });
  const liveCheck = opts.liveTools ? buildLiveCheckE2(tools, opts.liveTools) : undefined;

  return {
    root: intake.root,
    envKeys: [...intake.envKeys],
    tools,
    ...(liveCheck ? { liveCheck } : {}),
    addressKeys,
    routes,
    fetches,
    uiActions: safeActions,
    docs: safeDocs,
    stats: { ...intake.stats },
  };
}
