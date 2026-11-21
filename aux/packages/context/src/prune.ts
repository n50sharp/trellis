// T0 deterministic prune (docs/spec/research/13-memory-context-selfmod.md 2.3 trigger T0 and compact() step 1;
// E08-S03 criterion 1: deterministic prune runs before any model call). No model call happens here.
import { headByTokens, tailByTokens } from "./tokens.ts";
import type { Message, PutBlobFn, TokenCounter, ViewItem } from "./types.ts";

export const HEAD_TOKENS = 600;
export const TAIL_TOKENS = 300;

export function blobMarker(sha: string): string {
  return `[blob:${sha}, use history_expand]`;
}

export function ledgerMarker(eventId: string): string {
  return `[full output in ledger event ${eventId}, use history_expand]`;
}

export interface PruneOptions {
  blobTokens: number;
  countTokens: TokenCounter;
  eventId: string;
  putBlob?: PutBlobFn;
  headTokens?: number;
  tailTokens?: number;
}

export interface PruneResult {
  text: string;
  pruned: boolean;
  blob?: string;
}

/** A tool result above blobTokens becomes head + tail + marker; the full bytes go to putBlob when given. */
export async function pruneToolResultText(text: string, o: PruneOptions): Promise<PruneResult> {
  const total = o.countTokens(text);
  if (total <= o.blobTokens) return { text, pruned: false };
  const head = headByTokens(text, o.headTokens ?? HEAD_TOKENS, o.countTokens);
  const tail = tailByTokens(text.slice(head.length), o.tailTokens ?? TAIL_TOKENS, o.countTokens);
  const omitted = Math.max(0, total - o.countTokens(head) - o.countTokens(tail));
  let marker: string;
  let blob: string | undefined;
  if (o.putBlob) {
    blob = await o.putBlob(new TextEncoder().encode(text));
    marker = blobMarker(blob);
  } else {
    marker = ledgerMarker(o.eventId);
  }
  return { text: `${head}\n[... about ${omitted} tokens omitted ...]\n${tail}\n${marker}`, pruned: true, blob };
}

/** One-line digest of a tool result, used for old tool outputs outside the verbatim tail. */
export function oneLineDigest(item: ViewItem): string {
  const first = item.sourceText.split(/\r?\n/).find((l) => l.trim().length > 0) ?? "";
  const snippet = first.length > 120 ? `${first.slice(0, 120)}...` : first;
  const where = item.blob ? blobMarker(item.blob) : ledgerMarker(item.event_id);
  return `[tool ${item.toolName ?? "result"}: ${snippet.trim()} (${item.tokens} tokens) ${where}]`;
}

/**
 * Reduces every tool result before `tailStart` to one line (in place) and returns the tokens reclaimed.
 * Deterministic: the same items always give the same digests.
 */
export function digestOldToolResults(items: ViewItem[], tailStart: number, count: TokenCounter): number {
  let reclaimed = 0;
  for (let i = 0; i < tailStart && i < items.length; i++) {
    const it = items[i];
    if (it.kind !== "tool_result" || it.digested) continue;
    const line = oneLineDigest(it);
    const m = it.message as Message & { role: "toolResult" };
    const next = { ...m, content: [{ type: "text" as const, text: line }] } as Message;
    const tokens = count(line);
    reclaimed += it.tokens - tokens;
    items[i] = { ...it, message: next, tokens, digested: true };
  }
  return reclaimed;
}
