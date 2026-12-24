// Plain-word list of chat commands shown when the owner types "help" or "what can I type".

export const CHAT_HINTS = [
  "open <app or address> [on <machine>]",
  "close the app",
  "stop",
  "new chat",
  "show my skills",
  "archive mission <name>",
  "delete mission <name>",
] as const;

/** Returns the 7-line plain list of chat commands, or undefined when the message is not a help request. */
export function chatHintsReply(text: unknown): string | undefined {
  if (typeof text !== "string") return undefined;
  const t = text.trim().replace(/[?!.]+$/, "").replace(/\s+/g, " ").toLowerCase();
  if (t === "help" || t === "what can i type") {
    return CHAT_HINTS.join("\n");
  }
  return undefined;
}
