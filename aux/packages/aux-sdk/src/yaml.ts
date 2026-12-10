// Small YAML-subset parser for SKILL.md frontmatter (card T032 item 1; architecture A6, story E02-S02).
// Supported: `key: value` maps, plain / "double" / 'single' quoted scalars, `>` and `|` block scalars with
// `-` / `+` chomping, `- item` block lists (scalars or maps), flow lists `[a, "b"]` and flow maps `{a: b}`,
// `# comments`, true/false/null and plain numbers. Anything else is kept as a plain string, never fatal unless the
// structure itself is broken (then `YamlError`). This is not a general YAML implementation.
// v1.1.0 R1: moved here from skills/src/yaml.ts (which re-exports it) so @trellis/tools can import it by package name.

export type YamlValue = string | number | boolean | null | YamlValue[] | { [k: string]: YamlValue };

export class YamlError extends Error {
  readonly line: number;
  constructor(message: string, line: number) {
    super(`line ${line}: ${message}`);
    this.name = "YamlError";
    this.line = line;
  }
}

interface Line {
  no: number; // 1-based
  indent: number;
  text: string; // without indent, trailing whitespace kept for block scalars via raw
  raw: string;
}

export function parseYaml(src: string): { [k: string]: YamlValue } {
  const lines: Line[] = src.split(/\r?\n/).map((raw, i) => {
    const m = /^( *)(.*)$/.exec(raw)!;
    return { no: i + 1, indent: m[1]!.length, text: m[2]!, raw };
  });
  const p = new Parser(lines);
  p.skipBlank();
  if (p.done()) return {};
  const first = p.peek()!;
  if (first.text.startsWith("- ") || first.text === "-") throw new YamlError("frontmatter must be a map, not a list", first.no);
  const v = p.parseMap(first.indent);
  p.skipBlank();
  if (!p.done()) throw new YamlError(`unexpected indentation`, p.peek()!.no);
  return v;
}

function isBlankOrComment(l: Line): boolean {
  return l.text.trim() === "" || l.text.trimStart().startsWith("#");
}

class Parser {
  private i = 0;
  private readonly lines: Line[];
  constructor(lines: Line[]) {
    this.lines = lines;
  }

  done(): boolean {
    return this.i >= this.lines.length;
  }
  peek(): Line | undefined {
    return this.lines[this.i];
  }
  skipBlank(): void {
    while (!this.done() && isBlankOrComment(this.lines[this.i]!)) this.i++;
  }

  parseMap(indent: number): { [k: string]: YamlValue } {
    const out: { [k: string]: YamlValue } = {};
    for (;;) {
      this.skipBlank();
      const l = this.peek();
      if (!l || l.indent < indent) return out;
      if (l.indent > indent) throw new YamlError("unexpected indentation", l.no);
      if (l.text.startsWith("- ") || l.text === "-") return out; // a list at the same level belongs to the parent
      const kv = splitKey(l.text);
      if (!kv) throw new YamlError(`expected "key: value", got ${JSON.stringify(l.text)}`, l.no);
      this.i++;
      out[kv.key] = this.parseValueAfterKey(kv.rest, indent, l.no);
    }
  }

  /** Value after `key:` on a line at `indent`. */
  private parseValueAfterKey(rest: string, indent: number, no: number): YamlValue {
    const r = stripComment(rest).trim();
    if (r === "") {
      // nested block (map or list) or null
      this.skipBlank();
      const n = this.peek();
      if (!n) return null;
      if ((n.text.startsWith("- ") || n.text === "-") && n.indent >= indent) {
        if (n.indent === indent || n.indent > indent) return this.parseList(n.indent);
      }
      if (n.indent > indent) return this.parseMap(n.indent);
      return null;
    }
    if (/^[|>][-+]?[0-9]?$/.test(r) || /^[|>][0-9]?[-+]?$/.test(r)) return this.parseBlockScalar(r, indent);
    return parseInline(rest.trim(), no);
  }

  parseList(indent: number): YamlValue[] {
    const out: YamlValue[] = [];
    for (;;) {
      this.skipBlank();
      const l = this.peek();
      if (!l || l.indent < indent) return out;
      if (l.indent > indent) throw new YamlError("unexpected indentation in list", l.no);
      if (!(l.text.startsWith("- ") || l.text === "-")) return out;
      const item = l.text === "-" ? "" : l.text.slice(2);
      const itemIndent = indent + 2 + (item.length - item.trimStart().length);
      const body = item.trimStart();
      this.i++;
      if (body === "") {
        this.skipBlank();
        const n = this.peek();
        if (n && n.indent > indent) out.push(n.text.startsWith("- ") ? this.parseList(n.indent) : this.parseMap(n.indent));
        else out.push(null);
        continue;
      }
      const kv = body.startsWith('"') || body.startsWith("'") || body.startsWith("[") || body.startsWith("{") ? null : splitKey(body);
      if (kv) {
        // `- key: value` starts a map whose keys sit at itemIndent
        const m: { [k: string]: YamlValue } = {};
        m[kv.key] = this.parseValueAfterKey(kv.rest, itemIndent, l.no);
        const more = this.parseMap(itemIndent);
        Object.assign(m, more);
        out.push(m);
      } else {
        out.push(parseInline(body, l.no));
      }
    }
  }

  private parseBlockScalar(header: string, parentIndent: number): string {
    const folded = header[0] === ">";
    const chomp = header.includes("-") ? "strip" : header.includes("+") ? "keep" : "clip";
    const explicit = /[0-9]/.exec(header)?.[0];
    const collected: string[] = [];
    let blockIndent = explicit ? parentIndent + Number(explicit) : -1;
    while (!this.done()) {
      const l = this.lines[this.i]!;
      if (l.raw.trim() === "") {
        collected.push("");
        this.i++;
        continue;
      }
      if (blockIndent < 0) {
        if (l.indent <= parentIndent) break;
        blockIndent = l.indent;
      }
      if (l.indent < blockIndent) break;
      collected.push(l.raw.slice(blockIndent));
      this.i++;
    }
    // trailing blank lines belong to chomping
    let trailing = 0;
    while (collected.length > 0 && collected[collected.length - 1] === "") {
      collected.pop();
      trailing++;
    }
    let text: string;
    if (folded) {
      text = "";
      for (let k = 0; k < collected.length; k++) {
        const cur = collected[k]!;
        if (k === 0) {
          text = cur;
          continue;
        }
        const prev = collected[k - 1]!;
        const moreIndented = cur.startsWith(" ") || prev.startsWith(" ");
        if (cur === "") text += "\n";
        else if (prev === "" || moreIndented) text += (prev === "" ? "" : "\n") + cur;
        else text += " " + cur;
      }
    } else {
      text = collected.join("\n");
    }
    if (collected.length === 0) return chomp === "keep" ? "\n".repeat(trailing) : "";
    if (chomp === "strip") return text;
    if (chomp === "keep") return text + "\n" + "\n".repeat(trailing);
    return text + "\n";
  }
}

/** `key: rest` (key plain or quoted). Returns null when the line is not a mapping entry. */
function splitKey(text: string): { key: string; rest: string } | null {
  let key: string;
  let after: string;
  if (text.startsWith('"') || text.startsWith("'")) {
    const q = readQuoted(text, 0);
    if (!q) return null;
    key = q.value;
    after = text.slice(q.end);
    const m = /^\s*:(\s|$)/.exec(after);
    if (!m) return null;
    return { key, rest: after.slice(m[0].length) };
  }
  const m = /^([^#\s:][^:]*?|[^#\s:]):(?:\s+(.*)|)$/.exec(text);
  if (!m) return null;
  key = m[1]!.trimEnd();
  return { key, rest: m[2] ?? "" };
}

function stripComment(s: string): string {
  // a # preceded by whitespace (or at start) outside quotes starts a comment
  let inS = false;
  let inD = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === "'" && !inD) inS = !inS;
    else if (c === '"' && !inS && s[i - 1] !== "\\") inD = !inD;
    else if (c === "#" && !inS && !inD && (i === 0 || /\s/.test(s[i - 1]!))) return s.slice(0, i);
  }
  return s;
}

function readQuoted(s: string, at: number): { value: string; end: number } | null {
  const q = s[at];
  if (q === "'") {
    let out = "";
    for (let i = at + 1; i < s.length; i++) {
      if (s[i] === "'") {
        if (s[i + 1] === "'") {
          out += "'";
          i++;
          continue;
        }
        return { value: out, end: i + 1 };
      }
      out += s[i];
    }
    return null;
  }
  if (q === '"') {
    let out = "";
    for (let i = at + 1; i < s.length; i++) {
      const c = s[i]!;
      if (c === "\\") {
        const n = s[i + 1];
        i++;
        switch (n) {
          case "n": out += "\n"; break;
          case "t": out += "\t"; break;
          case "r": out += "\r"; break;
          case "0": out += "\0"; break;
          case '"': out += '"'; break;
          case "\\": out += "\\"; break;
          case "/": out += "/"; break;
          case "u": {
            const hex = s.slice(i + 1, i + 5);
            if (!/^[0-9a-fA-F]{4}$/.test(hex)) return null;
            out += String.fromCharCode(parseInt(hex, 16));
            i += 4;
            break;
          }
          default: out += "\\" + (n ?? ""); break;
        }
        continue;
      }
      if (c === '"') return { value: out, end: i + 1 };
      out += c;
    }
    return null;
  }
  return null;
}

function scalar(s: string): YamlValue {
  const t = s.trim();
  if (t === "" || t === "~" || t === "null" || t === "Null" || t === "NULL") return null;
  if (t === "true" || t === "True" || t === "TRUE") return true;
  if (t === "false" || t === "False" || t === "FALSE") return false;
  if (/^[-+]?(0|[1-9][0-9]*)$/.test(t)) return Number(t);
  if (/^[-+]?(0|[1-9][0-9]*)\.[0-9]+$/.test(t)) return Number(t);
  return t;
}

/** An inline value: quoted scalar, flow list, flow map or plain scalar (comment stripped). */
function parseInline(s: string, no: number): YamlValue {
  const t = s.trim();
  if (t.startsWith('"') || t.startsWith("'")) {
    const q = readQuoted(t, 0);
    if (!q) throw new YamlError("unterminated quoted string", no);
    const tail = stripComment(t.slice(q.end)).trim();
    if (tail !== "") throw new YamlError(`unexpected text after quoted string: ${JSON.stringify(tail)}`, no);
    return q.value;
  }
  if (t.startsWith("[") || t.startsWith("{")) {
    const f = new Flow(t, no);
    const v = f.value();
    const tail = stripComment(t.slice(f.pos)).trim();
    if (tail !== "") throw new YamlError(`unexpected text after flow value: ${JSON.stringify(tail)}`, no);
    return v;
  }
  return scalar(stripComment(t));
}

class Flow {
  pos = 0;
  private readonly s: string;
  private readonly no: number;
  constructor(s: string, no: number) {
    this.s = s;
    this.no = no;
  }
  private ws(): void {
    while (this.pos < this.s.length && /\s/.test(this.s[this.pos]!)) this.pos++;
  }
  value(): YamlValue {
    this.ws();
    const c = this.s[this.pos];
    if (c === "[") return this.list();
    if (c === "{") return this.map();
    if (c === '"' || c === "'") {
      const q = readQuoted(this.s, this.pos);
      if (!q) throw new YamlError("unterminated quoted string", this.no);
      this.pos = q.end;
      return q.value;
    }
    const start = this.pos;
    while (this.pos < this.s.length && !",]}".includes(this.s[this.pos]!)) this.pos++;
    return scalar(this.s.slice(start, this.pos));
  }
  private list(): YamlValue[] {
    this.pos++; // [
    const out: YamlValue[] = [];
    this.ws();
    if (this.s[this.pos] === "]") {
      this.pos++;
      return out;
    }
    for (;;) {
      out.push(this.value());
      this.ws();
      const c = this.s[this.pos];
      if (c === ",") {
        this.pos++;
        this.ws();
        if (this.s[this.pos] === "]") {
          this.pos++;
          return out;
        }
        continue;
      }
      if (c === "]") {
        this.pos++;
        return out;
      }
      throw new YamlError("unterminated flow list", this.no);
    }
  }
  private map(): { [k: string]: YamlValue } {
    this.pos++; // {
    const out: { [k: string]: YamlValue } = {};
    this.ws();
    if (this.s[this.pos] === "}") {
      this.pos++;
      return out;
    }
    for (;;) {
      this.ws();
      let key: string;
      const c = this.s[this.pos];
      if (c === '"' || c === "'") {
        const q = readQuoted(this.s, this.pos);
        if (!q) throw new YamlError("unterminated quoted key", this.no);
        key = q.value;
        this.pos = q.end;
      } else {
        const start = this.pos;
        while (this.pos < this.s.length && !":,}".includes(this.s[this.pos]!)) this.pos++;
        key = this.s.slice(start, this.pos).trim();
      }
      this.ws();
      if (this.s[this.pos] === ":") {
        this.pos++;
        out[key] = this.value();
      } else {
        out[key] = null;
      }
      this.ws();
      const d = this.s[this.pos];
      if (d === ",") {
        this.pos++;
        continue;
      }
      if (d === "}") {
        this.pos++;
        return out;
      }
      throw new YamlError("unterminated flow map", this.no);
    }
  }
}

/** The parts of a SKILL.md file. `raw` + `body` reproduce the file byte for byte. */
export interface SplitFile {
  /** Everything up to and including the closing `---` line and its newline. Empty when there is no frontmatter. */
  head: string;
  /** The YAML between the fences. */
  yaml: string;
  body: string;
}

/** Splits `---\n<yaml>\n---\n<body>`. Returns null when the file has no frontmatter. A leading BOM is allowed. */
export function splitFrontmatter(text: string): SplitFile | null {
  const m = /^(﻿?---[ \t]*\r?\n)/.exec(text);
  if (!m) return null;
  const startYaml = m[1]!.length;
  const re = /^(---|\.\.\.)[ \t]*(\r?\n|$)/gm;
  re.lastIndex = startYaml;
  let close: RegExpExecArray | null;
  while ((close = re.exec(text))) {
    if (close.index >= startYaml && (close.index === startYaml || text[close.index - 1] === "\n")) break;
  }
  if (!close) return null;
  const end = close.index + close[0].length;
  return { head: text.slice(0, end), yaml: text.slice(startYaml, close.index), body: text.slice(end) };
}
