// The Learn API review card in Agent Chat (R75-3). One chat message per review, drawn like the approval messages: the text is
// plain words (PLAIN_REPLY), the buttons are Keep / Drop / Rename on each op and Save at the bottom. The data and the rules live in
// learn/ops_review.ts (LearnOpsService); this file is the page's way in:
//   GET  /mission/api/assist/learn-reviews                                    -> { messages: LearnReviewMessage[] }
//   POST /mission/api/assist/learn-review {review_id, action:"keep"|"drop"|"rename", op_id, name?}  -> { review }
//   POST /mission/api/assist/learn-review {review_id, action:"save"|"close"}                        -> { review }
// Same rules as the approval route: the answer carries { error: { code, message } } and the message is a sentence for the owner.
import type http from "node:http";
import { LearnError } from "../learn/types.ts";
import type { LearnOpsService, LearnReviewMessage } from "../learn/ops_review.ts";

export type { LearnReview, LearnReviewMessage, ReviewOp } from "../learn/ops_review.ts";

const STATUS: Record<string, number> = { E_BAD_REQUEST: 400, E_NOT_FOUND: 404, E_CONFLICT: 409 };

export type LearnReviews = Pick<LearnOpsService, "messages" | "decide" | "save" | "close" | "review">;

/** The review messages for the chat list (merge them with the approval messages by `at`). */
export function learnReviewMessages(reviews: Pick<LearnOpsService, "messages">): LearnReviewMessage[] {
  return reviews.messages();
}

/** False when the request is not one of this route's. */
export async function handleLearnReviewHttp(reviews: LearnReviews, req: http.IncomingMessage, res: http.ServerResponse): Promise<boolean> {
  const url = new URL(req.url || "/", "http://mission.local");
  const list = url.pathname === "/mission/api/assist/learn-reviews" && req.method === "GET";
  const act = url.pathname === "/mission/api/assist/learn-review" && req.method === "POST";
  if (!list && !act) return false;
  const send = (status: number, body: unknown): void => {
    res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
    res.end(JSON.stringify(body));
  };
  if (list) return send(200, { messages: reviews.messages() }), true;
  try {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
    let body: Record<string, unknown> = {};
    try {
      const v = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
      if (v && typeof v === "object" && !Array.isArray(v)) body = v as Record<string, unknown>;
    } catch {
      throw new LearnError("E_BAD_REQUEST", "JSON body must be an object");
    }
    const reviewId = typeof body.review_id === "string" ? body.review_id : "";
    if (!reviewId) throw new LearnError("E_BAD_REQUEST", "review_id is required");
    if (body.action === "save") return send(200, { review: await reviews.save(reviewId) }), true;
    if (body.action === "close") return send(200, { review: reviews.close(reviewId) }), true;
    const opId = typeof body.op_id === "string" ? body.op_id : "";
    if (!opId) throw new LearnError("E_BAD_REQUEST", "op_id is required");
    send(200, { review: reviews.decide(reviewId, opId, { action: body.action, name: body.name }) });
  } catch (e) {
    const code = (e as { code?: string }).code ?? "E_INTERNAL";
    send(STATUS[code] ?? 502, { error: { code, message: (e as Error).message } });
  }
  return true;
}
