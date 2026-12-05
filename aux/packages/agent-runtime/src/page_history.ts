// D108i (CHANGELOG.md row D108i, Kheira v1.0.7; card t_c4bc2f29; architecture A10): older page views in a conversation go to the
// model as one line each; only a pane's newest full view and the changes after it are sent again. Used before every model call by
// loop.ts and, for a delegate's child, delegate.ts. The words and the rules are in @trellis/tools page_view.ts; the ledger keeps
// every view as it was given.

import { trimPageViews } from "@trellis/tools";

/** The tools whose results can hold a page view. */
const PAGE_TOOLS: ReadonlySet<string> = new Set(["pane_open", "pane_snapshot", "pane_act", "run_skill"]);

interface HistoryMessage {
  role: string;
  toolName?: string;
  content?: unknown;
}
type Block = { type: string; text?: string };

/** `replaced` holds a new message for every index that changed; `present` the ids of the views still readable. */
export function trimPageHistory<M>(messages: readonly M[]): { replaced: Map<number, M>; present: Set<string> } {
  const texts = messages.map((m) => {
    const h = m as HistoryMessage;
    if (h.role !== "toolResult" || !PAGE_TOOLS.has(h.toolName ?? "") || !Array.isArray(h.content)) return undefined;
    return (h.content as Block[])[0]?.text;
  });
  const trimmed = trimPageViews(texts);
  const replaced = new Map<number, M>();
  for (const [i, text] of trimmed.replaced) {
    const content = (messages[i] as HistoryMessage).content as Block[];
    replaced.set(i, { ...messages[i]!, content: [{ type: "text", text }, ...content.slice(1)] });
  }
  return { replaced, present: trimmed.present };
}
