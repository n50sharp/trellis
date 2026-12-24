// Text helpers shared by projection, recall and providers (docs/spec/05-design.md 3.4, 6.1).

/** The one token estimate used everywhere in this package: about 4 characters per token. */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

/** Normalised text for duplicate detection across providers: lower case, punctuation and runs of space folded. */
export function normaliseText(text: string): string {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/** Strip the "agent:" principal prefix so agent ids compare equal however they were written. */
export function normAgent(id: string | null | undefined): string | null {
  if (id === null || id === undefined || id === "") return null;
  return id.startsWith("agent:") ? id.slice("agent:".length) : id;
}

export const CHUNK_CHARS = 2000;

/** Split text into parts of at most CHUNK_CHARS, preferring a line or space boundary. */
export function splitChunks(text: string, max = CHUNK_CHARS): string[] {
  const t = text.trim();
  if (t.length === 0) return [];
  if (t.length <= max) return [t];
  const out: string[] = [];
  let rest = t;
  while (rest.length > max) {
    let cut = rest.lastIndexOf("\n", max);
    if (cut < max / 2) cut = rest.lastIndexOf(" ", max);
    if (cut < max / 2) cut = max;
    out.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest.length > 0) out.push(rest);
  return out.filter((p) => p.length > 0);
}

/** Text of Pi content blocks (or a plain string): text and thinking blocks, tool call names and arguments. */
export function contentText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const block of content) {
    if (typeof block === "string") {
      parts.push(block);
      continue;
    }
    if (block === null || typeof block !== "object") continue;
    const b = block as Record<string, unknown>;
    if (typeof b.text === "string") parts.push(b.text);
    else if (b.type === "toolCall" && typeof b.name === "string") {
      parts.push(`${b.name} ${b.arguments === undefined ? "" : JSON.stringify(b.arguments)}`.trim());
    }
  }
  return parts.join("\n");
}

/** Flatten capsule fields ({summary, constraints[], identifiers[], next_actions[] ...}) to searchable text. */
export function flattenFields(fields: unknown): string {
  const parts: string[] = [];
  const walk = (v: unknown, key?: string): void => {
    if (v === null || v === undefined) return;
    if (typeof v === "string") parts.push(key === undefined ? v : `${key}: ${v}`);
    else if (typeof v === "number" || typeof v === "boolean") parts.push(key === undefined ? String(v) : `${key}: ${v}`);
    else if (Array.isArray(v)) for (const x of v) walk(x, key);
    else if (typeof v === "object") {
      for (const k of Object.keys(v as object).sort()) walk((v as Record<string, unknown>)[k], k);
    }
  };
  walk(fields);
  return parts.join("\n");
}

/** Word tokens of a query for the porter table. */
export function wordTokens(text: string): string[] {
  return (text.normalize("NFKC").match(/[\p{L}\p{N}]+/gu) ?? []).map((t) => t.toLowerCase());
}

/**
 * Identifier and number tokens of a query for the trigram table: whitespace-separated runs that hold a digit,
 * an underscore or a joiner (`-./:`), or mixed case, at least 3 characters (trigram needs 3).
 */
export function identifierTokens(text: string): string[] {
  const out = new Set<string>();
  for (const raw of text.normalize("NFKC").split(/\s+/)) {
    const t = raw.replace(/^[^\p{L}\p{N}_]+|[^\p{L}\p{N}_]+$/gu, "");
    if (t.length < 3) continue;
    const isIdent = /\p{N}/u.test(t) || /[_\-./:]/.test(t) || /\p{Ll}\p{Lu}/u.test(t);
    if (!isIdent) continue;
    out.add(t);
    // Also the alphanumeric runs inside (E_ZX4471 -> ZX4471, 4471-ish parts) so partial ids match.
    for (const part of t.split(/[_\-./:]+/)) if (part.length >= 3 && part !== t) out.add(part);
  }
  return [...out];
}

/** Quote a token for an FTS5 MATCH expression (double quotes inside a string literal are fine with DQS=0). */
export function ftsQuote(token: string): string {
  return `"${token.replace(/"/g, '""')}"`;
}

/** A short snippet of text around the first query term found. */
export function snippet(text: string, terms: string[], width = 160): string {
  const lower = text.toLowerCase();
  let at = -1;
  for (const t of terms) {
    const i = lower.indexOf(t.toLowerCase());
    if (i >= 0 && (at < 0 || i < at)) at = i;
  }
  if (text.length <= width) return text;
  const start = Math.max(0, (at < 0 ? 0 : at) - Math.floor(width / 3));
  const end = Math.min(text.length, start + width);
  return `${start > 0 ? "…" : ""}${text.slice(start, end)}${end < text.length ? "…" : ""}`;
}
