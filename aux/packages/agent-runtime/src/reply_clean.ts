// A model's final reply must be plain words for the owner. Some models (DeepSeek and others) leak their own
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

// v131d (docs/101-v131d-dsml-tool-call-as-text.md): a model can write its tool call as ordinary text in DSML markup, the bars U+FF5C
// (never ASCII in the 8 measured replies; both accepted): <｜DSML｜parameter name="x">..</｜DSML｜parameter></｜DSML｜invoke></｜DSML｜tool_calls>.
// The opening tool_calls/invoke tags are missing in the stored text, so match any DSML tag of the call family, not the envelope.
const DSML_CALL_TAG = /[｜|]DSML[｜|](?:tool_calls|invoke|parameter)\b/;

/** True when text carries DSML tool-call markup: a call the model wrote as words, which no tool ever ran. */
export function hasDsmlToolCall(text: string): boolean {
  return DSML_CALL_TAG.test(text);
}

/** "OK OK" -> "OK"; "A.\n\nA.\n\nA." -> "A.". Only when the whole reply is one unit said again and again. */
function foldRepeat(t: string): string {
  const m = /^([\s\S]+?)(?:\s+\1)+$/.exec(t);
  return m ? m[1]! : t;
}
