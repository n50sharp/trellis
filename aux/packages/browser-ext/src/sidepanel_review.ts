// K21 (v1.2.0): the Keep / Drop / Save card of a review ("use source code") in the side panel's chat. It is the pages' ONE card
// (mission/static/chat-cards.mjs createReviewCards); scripts/build.mjs ships chat-cards.mjs and page-kit.mjs into the add-on and points
// this import at them. Kept out of index.ts: only the side panel loads it.
import { createReviewCards } from "../../mission/static/chat-cards.mjs";
import { type AssistChatMessage, authHeaders } from "./sidepanel_api.ts";
import { normalizeNodeOrigin } from "./protocol.ts";

/** The cards on the node's own routes, read with the add-on's session token. under(messages): msg_id -> the card right under that answer. */
export function createSidepanelReviews(
  d: { doc: Document; node: () => { nodeOrigin: string; sessionToken?: string }; errorLine: { textContent: string | null }; redraw: () => void },
  fetchImpl: typeof fetch = globalThis.fetch,
): { under(messages: AssistChatMessage[]): Map<string, HTMLElement> } {
  const doFetch = (url: string, init: RequestInit = {}): Promise<Response> => {
    const n = d.node();
    return fetchImpl(`${normalizeNodeOrigin(n.nodeOrigin)}${url}`, { ...init, headers: { ...(init.headers as Record<string, string>), ...authHeaders(n.sessionToken) } });
  };
  return createReviewCards({ doc: d.doc, doFetch, base: "/mission/api", errorLine: d.errorLine, redraw: d.redraw });
}
