// D44 (v0.11.1): a model's final reply must be plain words for the owner. Some models (DeepSeek and others) leak their own
// tool-call markup or control tokens into the text, or say the same answer twice. cleanReply removes that and nothing else:
// a clean answer comes back exactly as it went in (apart from trimming).

// A DeepSeek block: <｜tool▁calls▁begin｜> ... <｜tool▁calls▁end｜> (fullwidth bars, a lower-one-eighth block). Closed, or open to the end.
const DS_BLOCK = /<[｜|]\s*tool[▁_ ]calls?[▁_ ]begin\s*[｜|]>[\s\S]*?(?:<[｜|]\s*tool[▁_ ]calls?[▁_ ]end\s*[｜|]>|$)/gi;
// <tool_call>..</tool_call> and its cousins, closed or open to the end.
const XML_BLOCK = /<(tool_calls?|function_calls?|tool_use)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi;
// Any leftover control token: <｜...｜> or <|...|> (end of sentence, im_end, tool sep, ...).
const CONTROL = /<[｜|][^<>｜|\n]{1,60}[｜|]>/g;

/** Removes leaked tool-call markup and control tokens, and folds an answer that was said twice in a row. */
export function cleanReply(text: string): string {
  if (!text) return text;
  let t = text.replace(DS_BLOCK, " ").replace(XML_BLOCK, " ").replace(CONTROL, " ");
  if (t === text) return foldRepeat(text.trim());
  t = t.replace(/[ \t]{2,}/g, " ").replace(/ *\n */g, "\n").replace(/\n{3,}/g, "\n\n");
  return foldRepeat(t.trim());
}

/** "OK OK" -> "OK"; "A.\n\nA.\n\nA." -> "A.". Only when the whole reply is one unit said again and again. */
function foldRepeat(t: string): string {
  const m = /^([\s\S]+?)(?:\s+\1)+$/.exec(t);
  return m ? m[1]! : t;
}
