// Pure TypeScript BERT WordPiece tokenizer reading HuggingFace tokenizer.json + tokenizer_config.json.
// Specification references:
// - docs/spikes/M1-embedding.md §6 (all-MiniLM-L6-v2 WordPiece tokenization, no external runtime deps)
// - docs/spec/01-prd.md E03-S02

import fs from "node:fs";

export interface TokenizerJson {
  added_tokens?: Array<{ id: number; content: string; special?: boolean }>;
  normalizer?: {
    type?: string;
    clean_text?: boolean;
    handle_chinese_chars?: boolean;
    strip_accents?: boolean | null;
    lowercase?: boolean;
  };
  model?: {
    type?: string;
    unk_token?: string;
    continuing_subword_prefix?: string;
    max_input_chars_per_word?: number;
    vocab?: Record<string, number>;
  };
}

export interface TokenizerConfigJson {
  cls_token?: string | { content: string };
  sep_token?: string | { content: string };
  pad_token?: string | { content: string };
  unk_token?: string | { content: string };
  do_lower_case?: boolean;
  strip_accents?: boolean | null;
  tokenize_chinese_chars?: boolean;
  model_max_length?: number;
}

export interface EncodedText {
  inputIds: number[];
  attentionMask: number[];
}

function tokenContent(v: string | { content: string } | undefined, fallback: string): string {
  if (typeof v === "string" && v.length > 0) return v;
  if (v && typeof v === "object" && typeof v.content === "string" && v.content.length > 0) return v.content;
  return fallback;
}

function isChineseChar(cp: number): boolean {
  return (
    (cp >= 0x4e00 && cp <= 0x9fff) ||
    (cp >= 0x3400 && cp <= 0x4dbf) ||
    (cp >= 0x20000 && cp <= 0x2a6df) ||
    (cp >= 0x2a700 && cp <= 0x2b73f) ||
    (cp >= 0x2b740 && cp <= 0x2b81f) ||
    (cp >= 0x2b820 && cp <= 0x2ceaf) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0x2f800 && cp <= 0x2fa1f)
  );
}

function isPunctuation(ch: string): boolean {
  const cp = ch.codePointAt(0)!;
  if ((cp >= 33 && cp <= 47) || (cp >= 58 && cp <= 64) || (cp >= 91 && cp <= 96) || (cp >= 123 && cp <= 126)) {
    return true;
  }
  return /\p{P}/u.test(ch);
}

function isControl(ch: string): boolean {
  if (ch === "\t" || ch === "\n" || ch === "\r") return false;
  return /\p{C}/u.test(ch);
}

function isWhitespace(ch: string): boolean {
  if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r") return true;
  return /\p{Z}/u.test(ch);
}

export const DEFAULT_MAX_TOKENS = 512;

export class BertWordPieceTokenizer {
  readonly vocab: Map<string, number>;
  readonly addedTokens: Map<string, number>;
  readonly clsId: number;
  readonly sepId: number;
  readonly padId: number;
  readonly unkId: number;
  readonly prefix: string;
  readonly maxWordChars: number;
  readonly lowercase: boolean;
  readonly stripAccents: boolean;
  readonly cleanText: boolean;
  readonly handleChineseChars: boolean;
  readonly maxTokens: number;

  constructor(tokJson: TokenizerJson, tokCfg: TokenizerConfigJson = {}, maxTokens = DEFAULT_MAX_TOKENS) {
    const rawVocab = tokJson.model?.vocab;
    if (!rawVocab || typeof rawVocab !== "object") {
      throw new Error("tokenizer.json missing model.vocab");
    }
    this.vocab = new Map(Object.entries(rawVocab));
    this.addedTokens = new Map<string, number>();
    for (const t of tokJson.added_tokens ?? []) {
      if (typeof t.content === "string" && typeof t.id === "number") {
        this.addedTokens.set(t.content, t.id);
        if (!this.vocab.has(t.content)) this.vocab.set(t.content, t.id);
      }
    }
    const unkTok = tokJson.model?.unk_token ?? tokenContent(tokCfg.unk_token, "[UNK]");
    const clsTok = tokenContent(tokCfg.cls_token, "[CLS]");
    const sepTok = tokenContent(tokCfg.sep_token, "[SEP]");
    const padTok = tokenContent(tokCfg.pad_token, "[PAD]");

    this.unkId = this.vocab.get(unkTok) ?? 100;
    this.clsId = this.vocab.get(clsTok) ?? 101;
    this.sepId = this.vocab.get(sepTok) ?? 102;
    this.padId = this.vocab.get(padTok) ?? 0;

    this.prefix = tokJson.model?.continuing_subword_prefix ?? "##";
    this.maxWordChars = tokJson.model?.max_input_chars_per_word ?? 100;

    const norm = tokJson.normalizer;
    this.cleanText = norm?.clean_text ?? true;
    this.handleChineseChars = norm?.handle_chinese_chars ?? tokCfg.tokenize_chinese_chars ?? true;
    this.lowercase = norm?.lowercase ?? tokCfg.do_lower_case ?? true;
    const rawStrip = norm?.strip_accents ?? tokCfg.strip_accents;
    this.stripAccents = rawStrip === null || rawStrip === undefined ? this.lowercase : rawStrip;

    const cfgMax = typeof tokCfg.model_max_length === "number" && tokCfg.model_max_length > 0
      ? tokCfg.model_max_length
      : DEFAULT_MAX_TOKENS;
    this.maxTokens = Math.max(3, Math.min(maxTokens, cfgMax));
  }

  static fromFiles(tokenizerJsonPath: string, tokenizerConfigPath?: string, maxTokens = DEFAULT_MAX_TOKENS): BertWordPieceTokenizer {
    const tokJson = JSON.parse(fs.readFileSync(tokenizerJsonPath, "utf8")) as TokenizerJson;
    const tokCfg = tokenizerConfigPath && fs.existsSync(tokenizerConfigPath)
      ? (JSON.parse(fs.readFileSync(tokenizerConfigPath, "utf8")) as TokenizerConfigJson)
      : {};
    return new BertWordPieceTokenizer(tokJson, tokCfg, maxTokens);
  }

  #normalize(text: string): string {
    let out = "";
    for (const ch of text) {
      const cp = ch.codePointAt(0)!;
      if (this.cleanText && (cp === 0 || cp === 0xfffd || isControl(ch))) continue;
      if (isWhitespace(ch)) out += " ";
      else if (this.handleChineseChars && isChineseChar(cp)) out += ` ${ch} `;
      else out += ch;
    }
    if (this.lowercase) out = out.toLowerCase();
    if (this.stripAccents) out = out.normalize("NFD").replace(/\p{Mn}/gu, "");
    return out;
  }

  #pretokenize(normalized: string): string[] {
    const words: string[] = [];
    for (const wsTok of normalized.split(/\s+/)) {
      if (!wsTok) continue;
      let cur = "";
      for (const ch of wsTok) {
        if (isPunctuation(ch)) {
          if (cur) {
            words.push(cur);
            cur = "";
          }
          words.push(ch);
        } else {
          cur += ch;
        }
      }
      if (cur) words.push(cur);
    }
    return words;
  }

  #wordPiece(word: string): number[] {
    const chars = [...word];
    if (chars.length > this.maxWordChars) return [this.unkId];
    const sub: number[] = [];
    let start = 0;
    while (start < chars.length) {
      let end = chars.length;
      let found: number | undefined;
      while (start < end) {
        const piece = (start > 0 ? this.prefix : "") + chars.slice(start, end).join("");
        const id = this.vocab.get(piece);
        if (id !== undefined) {
          found = id;
          break;
        }
        end--;
      }
      if (found === undefined) return [this.unkId];
      sub.push(found);
      start = end;
    }
    return sub;
  }

  encode(text: string, maxTokens = this.maxTokens): EncodedText {
    const cap = Math.max(2, maxTokens);
    const innerCap = cap - 2;
    const inner: number[] = [];

    for (const word of this.#pretokenize(this.#normalize(text))) {
      for (const id of this.#wordPiece(word)) {
        inner.push(id);
        if (inner.length >= innerCap) break;
      }
      if (inner.length >= innerCap) break;
    }

    const inputIds = [this.clsId, ...inner, this.sepId];
    const attentionMask = new Array<number>(inputIds.length).fill(1);
    return { inputIds, attentionMask };
  }
}
