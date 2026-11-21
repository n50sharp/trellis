// Automatic retrieval gate (card T034 step 4): skip memory.recall for trivial prompts.
const ACKS = new Set([
  "ok", "okay", "k", "kk", "thanks", "thank you", "thx", "ty", "yes", "no", "yep", "yeah", "nope", "sure",
  "cool", "great", "nice", "got it", "sounds good", "done", "y", "n", "hi", "hello",
]);

/** True for prompts shorter than 12 characters or only an acknowledgement (any case). */
export function isTrivialPrompt(text: string): boolean {
  const t = text.trim();
  if (t.length < 12) return true;
  const norm = t.toLowerCase().replace(/[\s!.,?]+$/g, "").replace(/\s+/g, " ");
  return ACKS.has(norm);
}
