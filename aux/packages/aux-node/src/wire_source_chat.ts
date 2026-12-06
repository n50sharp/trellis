// R134 SRC-3 (Kheira v1.0.8): the node's side of "use source code <folder>" in Agent Chat. One file for the overlord (wire_ui_overlord.ts)
// and a minion (wire_ui_minion.ts): the chat words, the chat flow of mission/src/assist/source_chat.ts built on this node's learn wiring
// (wire_learn.ts nodeSourceHost: apps open here, the ONE approval card, the live-app side), and the review card on the SAME two routes
// as the Learn API card. Reused: assist/learn_review.ts handleLearnReviewHttp (the routes and their error shape), the explore wiring
// pattern of wire_ui_*.ts (D73: Kheira matches the words in code and asks once before anything runs).
// SRC-5 (v1.0.8): audit (ledger source_* events) and say (progress lines) are passed on to the chat flow and the review cards; without a say sink the
// lines are put in front of the answer. Reused: nothing new (Hermes and pi have no chat-flow ledger; the sinks are the same as explore_chat deps).
// Design: docs/design/2026-12-06-r134-use-source-code.md (sections 2 and 5).
import type http from "node:http";
import { handleLearnReviewHttp } from "../../mission/src/assist/learn_review.ts";
import { splitCanvasHint } from "../../mission/src/assist/explore_chat.ts";
import { createSourceChat, createSourceReviews, matchSource, type SourceAuditKind, type SourceChatDeps, type SourceReviews, type SourceReviewsDeps } from "../../mission/src/assist/source_chat.ts";
import { setSourceHttp, type SourceHost } from "./wire_learn.ts";

const OWNER_MARK = "\n\nOwner: ";

/** The owner's own words of a chat turn: the overlord puts a work note before them ("...\n\nOwner: <words>"). */
export function ownerText(prompt: string): string {
  const i = prompt.lastIndexOf(OWNER_MARK);
  return splitCanvasHint(i >= 0 ? prompt.slice(i + OWNER_MARK.length) : prompt).text;
}

/** Is this chat turn a "use source code" request? Pure words (assist/source_chat.ts matchSource). */
export const asksSource = (prompt: string): boolean => matchSource(ownerText(prompt)) !== null;

export interface NodeSourceChatDeps {
  /** This node's learn wiring side (wire_learn.ts nodeSourceHost); null when the node has none. */
  host: () => SourceHost | null;
  /** Sends the saved skills on to the other machines (the overlord: its sync pass; a minion: the overlord collects them). */
  share?: SourceReviewsDeps["share"];
  /** Tests can swap the skill maker. */
  draft?: SourceChatDeps["draft"];
  /**
   * SRC-5: the node's ledger. One source_* event per step (started, facts, tested, saved), counts only. The overlord passes its ledger
   * append, a minion its core port's. A failure here never stops the run.
   */
  audit?: (kind: SourceAuditKind, payload: Record<string, unknown>) => unknown;
  /**
   * SRC-5: a progress line into the chat session while the run goes on. Without it the lines are put at the front of the final answer, so
   * the owner still sees every step.
   */
  say?: (session_id: string, line: string) => unknown;
}

export interface NodeSourceChat {
  asks(prompt: string): boolean;
  /** The plain line to answer with, or null when the turn is not a source request. A turn that is one never reaches the agent. */
  run(i: { prompt: string; session_id: string; agent?: string; signal?: AbortSignal }): Promise<string | null>;
  reviews: SourceReviews;
  close(): void;
}

/**
 * The review card's routes. GET /mission/api/assist/learn-reviews: this card's messages join the ops list (the response is wrapped, the
 * ops handler still answers). POST /mission/api/assist/learn-review: handled here when its review_id is one of ours, otherwise left
 * (with its body put back) to the ops handler.
 */
export function sourceReviewHttp(reviews: SourceReviews): (req: http.IncomingMessage, res: http.ServerResponse) => Promise<boolean> {
  return async (req, res) => {
    const url = new URL(req.url || "/", "http://mission.local");
    if (url.pathname === "/mission/api/assist/learn-reviews" && req.method === "GET") {
      const end = res.end.bind(res) as (chunk?: unknown, ...rest: unknown[]) => http.ServerResponse;
      res.end = ((chunk?: unknown, ...rest: unknown[]) => {
        try {
          const own = reviews.messages();
          const body = JSON.parse(typeof chunk === "string" ? chunk : Buffer.from(chunk as Uint8Array).toString("utf8")) as { messages?: Array<{ at?: string }> };
          if (own.length > 0 && Array.isArray(body.messages)) return end(JSON.stringify({ ...body, messages: [...body.messages, ...own].sort((a, b) => String(a.at).localeCompare(String(b.at))) }));
        } catch {
          // not the ops list: left as it is
        }
        return end(chunk, ...rest);
      }) as typeof res.end;
      return false;
    }
    if (url.pathname !== "/mission/api/assist/learn-review" || req.method !== "POST") return false;
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
    const raw = Buffer.concat(chunks);
    // put the body back for whoever reads it next
    (req as { [Symbol.asyncIterator]: unknown })[Symbol.asyncIterator] = async function* () {
      yield raw;
    };
    let id = "";
    try {
      id = String((JSON.parse(raw.toString("utf8") || "{}") as { review_id?: unknown }).review_id ?? "");
    } catch {
      return false;
    }
    if (!reviews.messages().some((m) => m.review.id === id)) return false;
    return handleLearnReviewHttp(reviews, req, res);
  };
}

/** A sink that may be sync or async and may throw: the record and the progress lines are never a gate. */
function quietly(fn: () => unknown): void {
  try {
    void Promise.resolve(fn()).catch(() => undefined);
  } catch {
    // not a gate
  }
}

export function createNodeSourceChat(d: NodeSourceChatDeps): NodeSourceChat {
  const audit = (kind: SourceAuditKind, payload: Record<string, unknown>): void => {
    if (d.audit) quietly(() => d.audit!(kind, payload));
  };
  const reviews = createSourceReviews({ ...(d.share ? { share: d.share } : {}), ...(d.audit ? { audit } : {}) });
  const handler = sourceReviewHttp(reviews);
  setSourceHttp(handler);
  return {
    asks: asksSource,
    reviews,
    async run(i) {
      const text = ownerText(i.prompt);
      if (!matchSource(text)) return null;
      const host = d.host();
      if (!host) return "This machine cannot read an app's code right now (its learning service is not running), so I did not start.";
      // SRC-5: with no chat sink the progress lines are kept and put in front of the answer
      const lines: string[] = [];
      const say: NonNullable<SourceChatDeps["say"]> = (session, line) => {
        if (d.say) quietly(() => d.say!(session, line));
        else lines.push(line);
      };
      const answer = await createSourceChat({
        panes: () => host.panes(),
        machine: host.machine(),
        target: (pane, o) => host.target(pane, o),
        approve: (card, o) => host.approve(card.text, o),
        reviews,
        say,
        audit,
        ...(d.draft ? { draft: d.draft } : {}),
      })({ text, session_id: i.session_id, ...(i.agent ? { agent: i.agent } : {}), ...(i.signal ? { signal: i.signal } : {}) });
      return answer !== null && lines.length > 0 ? `${lines.join("\n")}\n\n${answer}` : answer;
    },
    close() {
      setSourceHttp(null);
    },
  };
}
