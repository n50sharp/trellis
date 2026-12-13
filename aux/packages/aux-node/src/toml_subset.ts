// Small TOML-subset parser (strings, numbers, bools, string arrays, and [table] headers).
// Specification references:
// - docs/spec/05-design.md section 8 (Config files: aux.toml, models.toml, agents/<agent>.toml)

type TomlValue = string | number | boolean | string[];

export function stripInlineComment(raw: string): string {
  let inBasic = false;
  let inLiteral = false;
  let escaped = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (inBasic) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inBasic = false;
      }
      continue;
    }
    if (inLiteral) {
      if (ch === "'") {
        inLiteral = false;
      }
      continue;
    }
    if (ch === '"') {
      inBasic = true;
    } else if (ch === "'") {
      inLiteral = true;
    } else if (ch === "#") {
      return raw.slice(0, i);
    }
  }
  return raw;
}

function unescapeBasicString(body: string): string {
  let out = "";
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (ch !== "\\") {
      out += ch;
      continue;
    }
    i++;
    if (i >= body.length) {
      throw new Error("unterminated escape sequence in TOML string");
    }
    const esc = body[i];
    switch (esc) {
      case '"':
        out += '"';
        break;
      case "\\":
        out += "\\";
        break;
      case "n":
        out += "\n";
        break;
      case "r":
        out += "\r";
        break;
      case "t":
        out += "\t";
        break;
      case "b":
        out += "\b";
        break;
      case "f":
        out += "\f";
        break;
      case "u": {
        const hex = body.slice(i + 1, i + 5);
        if (!/^[0-9a-fA-F]{4}$/.test(hex)) {
          throw new Error(`invalid \\u escape: ${hex}`);
        }
        out += String.fromCharCode(parseInt(hex, 16));
        i += 4;
        break;
      }
      case "U": {
        const hex = body.slice(i + 1, i + 9);
        if (!/^[0-9a-fA-F]{8}$/.test(hex)) {
          throw new Error(`invalid \\U escape: ${hex}`);
        }
        out += String.fromCodePoint(parseInt(hex, 16));
        i += 8;
        break;
      }
      case "\n":
      case "\r":
        while (i + 1 < body.length && (body[i + 1] === " " || body[i + 1] === "\t" || body[i + 1] === "\r" || body[i + 1] === "\n")) {
          i++;
        }
        break;
      default:
        throw new Error(`unsupported TOML escape \\${esc}`);
    }
  }
  return out;
}

function parseTableHeaderPath(headerBody: string): string[] {
  const parts: string[] = [];
  let i = 0;
  const s = headerBody.trim();
  if (!s) {
    throw new Error("empty TOML table header");
  }
  while (i < s.length) {
    while (i < s.length && (s[i] === " " || s[i] === "\t")) i++;
    if (i >= s.length) break;

    const ch = s[i];
    if (ch === '"') {
      let end = i + 1;
      let esc = false;
      while (end < s.length) {
        if (esc) esc = false;
        else if (s[end] === "\\") esc = true;
        else if (s[end] === '"') break;
        end++;
      }
      if (end >= s.length) throw new Error("unterminated quoted table key");
      parts.push(unescapeBasicString(s.slice(i + 1, end)));
      i = end + 1;
    } else if (ch === "'") {
      const end = s.indexOf("'", i + 1);
      if (end === -1) throw new Error("unterminated literal table key");
      parts.push(s.slice(i + 1, end));
      i = end + 1;
    } else {
      let end = i;
      while (end < s.length && /[A-Za-z0-9_-]/.test(s[end])) end++;
      if (end === i) throw new Error(`unexpected character in TOML table header: ${s[i]}`);
      parts.push(s.slice(i, end));
      i = end;
    }

    while (i < s.length && (s[i] === " " || s[i] === "\t")) i++;
    if (i < s.length) {
      if (s[i] !== ".") {
        throw new Error(`expected '.' in TOML table header near ${s.slice(i)}`);
      }
      i++;
      if (i >= s.length) {
        throw new Error("trailing '.' in TOML table header");
      }
    }
  }
  return parts;
}

function findAssignmentEquals(line: string): number {
  const ch = line[0];
  if (ch === '"' || ch === "'") {
    let i = 1;
    let esc = false;
    while (i < line.length) {
      if (ch === '"' && esc) esc = false;
      else if (ch === '"' && line[i] === "\\") esc = true;
      else if (line[i] === ch) {
        const rest = line.slice(i + 1).trimStart();
        if (!rest.startsWith("=")) return -1;
        return line.indexOf("=", i + 1);
      }
      i++;
    }
    return -1;
  }
  return line.indexOf("=");
}

function parseKeyToken(rawKey: string): string {
  const k = rawKey.trim();
  if (k.startsWith('"') && k.endsWith('"') && k.length >= 2) {
    return unescapeBasicString(k.slice(1, -1));
  }
  if (k.startsWith("'") && k.endsWith("'") && k.length >= 2) {
    return k.slice(1, -1);
  }
  if (!/^[A-Za-z0-9_-]+$/.test(k)) {
    throw new Error(`invalid TOML key: ${rawKey}`);
  }
  return k;
}

function parseStringArray(raw: string): string[] {
  const items: string[] = [];
  let i = 1; // after '['
  while (i < raw.length) {
    while (i < raw.length && (raw[i] === " " || raw[i] === "\t" || raw[i] === "\r" || raw[i] === "\n")) {
      i++;
    }
    if (i < raw.length && raw[i] === "#") {
      const nl = raw.indexOf("\n", i);
      if (nl === -1) break;
      i = nl + 1;
      continue;
    }
    if (i >= raw.length) throw new Error("unterminated TOML array");
    if (raw[i] === "]") {
      const trailing = stripInlineComment(raw.slice(i + 1)).trim();
      if (trailing.length > 0) {
        throw new Error(`unexpected trailing tokens after array: ${trailing}`);
      }
      return items;
    }

    const q = raw[i];
    if (q !== '"' && q !== "'") {
      throw new Error(`expected string element in TOML array near ${raw.slice(i, i + 16)}`);
    }

    let val: string;
    if (q === '"') {
      let end = i + 1;
      let esc = false;
      while (end < raw.length) {
        if (esc) esc = false;
        else if (raw[end] === "\\") esc = true;
        else if (raw[end] === '"') break;
        end++;
      }
      if (end >= raw.length) throw new Error("unterminated string in TOML array");
      val = unescapeBasicString(raw.slice(i + 1, end));
      i = end + 1;
    } else {
      const end = raw.indexOf("'", i + 1);
      if (end === -1) throw new Error("unterminated literal string in TOML array");
      val = raw.slice(i + 1, end);
      i = end + 1;
    }
    items.push(val);

    while (i < raw.length && (raw[i] === " " || raw[i] === "\t" || raw[i] === "\r" || raw[i] === "\n")) {
      i++;
    }
    if (i < raw.length && raw[i] === "#") {
      const nl = raw.indexOf("\n", i);
      if (nl === -1) throw new Error("unterminated TOML array");
      i = nl + 1;
      while (i < raw.length && (raw[i] === " " || raw[i] === "\t" || raw[i] === "\r" || raw[i] === "\n")) {
        i++;
      }
    }
    if (i < raw.length && raw[i] === ",") {
      i++;
      continue;
    }
    if (i < raw.length && raw[i] === "]") {
      continue;
    }
    throw new Error(`expected ',' or ']' in TOML array near ${raw.slice(i, i + 16)}`);
  }
  throw new Error("unterminated TOML array");
}

function parseScalarValue(raw: string): TomlValue {
  const v = raw.trim();
  if (v === "true") return true;
  if (v === "false") return false;

  if (v.startsWith('"')) {
    let end = 1;
    let esc = false;
    while (end < v.length) {
      if (esc) esc = false;
      else if (v[end] === "\\") esc = true;
      else if (v[end] === '"') break;
      end++;
    }
    if (end >= v.length) throw new Error("unterminated basic string");
    if (v.slice(end + 1).trim().length > 0) {
      throw new Error(`unexpected trailing content after string: ${v.slice(end + 1)}`);
    }
    return unescapeBasicString(v.slice(1, end));
  }

  if (v.startsWith("'")) {
    const end = v.indexOf("'", 1);
    if (end === -1) throw new Error("unterminated literal string");
    if (v.slice(end + 1).trim().length > 0) {
      throw new Error(`unexpected trailing content after literal string: ${v.slice(end + 1)}`);
    }
    return v.slice(1, end);
  }

  if (v.startsWith("[")) {
    return parseStringArray(v);
  }

  const numClean = v.replace(/_/g, "");
  if (/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(numClean)) {
    const num = Number(numClean);
    if (!Number.isFinite(num)) {
      throw new Error(`non-finite number: ${v}`);
    }
    return num;
  }

  throw new Error(`unsupported TOML value: ${v}`);
}

function isArrayBalanced(text: string): boolean {
  let depth = 0;
  let inBasic = false;
  let inLiteral = false;
  let esc = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inBasic) {
      if (esc) esc = false;
      else if (ch === "\\") esc = true;
      else if (ch === '"') inBasic = false;
      continue;
    }
    if (inLiteral) {
      if (ch === "'") inLiteral = false;
      continue;
    }
    if (ch === '"') inBasic = true;
    else if (ch === "'") inLiteral = true;
    else if (ch === "#") {
      const nl = text.indexOf("\n", i);
      if (nl === -1) break;
      i = nl;
    } else if (ch === "[") depth++;
    else if (ch === "]") {
      depth--;
      if (depth === 0) return true;
    }
  }
  return false;
}

/**
 * Parses a small TOML subset (strings, numbers, bools, string arrays, and [table] headers).
 */
export function parseTomlSubset(input: string): Record<string, unknown> {
  const root: Record<string, unknown> = {};
  let currentTable: Record<string, unknown> = root;
  const lines = input.split(/\r?\n/);

  for (let idx = 0; idx < lines.length; idx++) {
    const rawLine = lines[idx];
    const noComment = stripInlineComment(rawLine).trim();
    if (!noComment) {
      continue;
    }

    if (noComment.startsWith("[")) {
      if (!noComment.endsWith("]")) {
        throw new Error(`line ${idx + 1}: unterminated table header`);
      }
      const pathParts = parseTableHeaderPath(noComment.slice(1, -1));
      let target: Record<string, unknown> = root;
      for (const part of pathParts) {
        const existing = target[part];
        if (existing === undefined) {
          const child: Record<string, unknown> = {};
          target[part] = child;
          target = child;
        } else if (existing !== null && typeof existing === "object" && !Array.isArray(existing)) {
          target = existing as Record<string, unknown>;
        } else {
          throw new Error(`line ${idx + 1}: key ${part} is not a table`);
        }
      }
      currentTable = target;
      continue;
    }

    const eqIdx = findAssignmentEquals(noComment);
    if (eqIdx === -1) {
      throw new Error(`line ${idx + 1}: expected key = value`);
    }

    const key = parseKeyToken(noComment.slice(0, eqIdx));
    let valPart = rawLine.slice(rawLine.indexOf("=") + 1);
    const trimmedVal = valPart.trimStart();

    let value: TomlValue;
    if (trimmedVal.startsWith('"""') || trimmedVal.startsWith("'''")) {
      const delim = trimmedVal.slice(0, 3);
      let acc = trimmedVal.slice(3);
      // Per TOML spec, a newline immediately following the opening delimiter is trimmed.
      if (acc.startsWith("\r\n")) acc = acc.slice(2);
      else if (acc.startsWith("\n")) acc = acc.slice(1);

      let closeIdx = acc.indexOf(delim);
      while (closeIdx === -1) {
        idx++;
        if (idx >= lines.length) {
          throw new Error(`unterminated multiline string for key ${key}`);
        }
        acc += (acc.length > 0 ? "\n" : "") + lines[idx];
        closeIdx = acc.indexOf(delim);
      }
      const body = acc.slice(0, closeIdx);
      const after = stripInlineComment(acc.slice(closeIdx + 3)).trim();
      if (after.length > 0) {
        throw new Error(`line ${idx + 1}: unexpected trailing content after multiline string`);
      }
      value = delim === '"""' ? unescapeBasicString(body) : body;
    } else if (trimmedVal.startsWith("[")) {
      let acc = trimmedVal;
      while (!isArrayBalanced(acc)) {
        idx++;
        if (idx >= lines.length) {
          throw new Error(`unterminated array for key ${key}`);
        }
        acc += "\n" + lines[idx];
      }
      value = parseStringArray(acc);
    } else {
      value = parseScalarValue(stripInlineComment(valPart));
    }

    currentTable[key] = value;
  }

  return root;
}
