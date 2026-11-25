// Recommended-action cards and order grouping (spec 012 scenarios 2 and 3). STUB(T160): the body comes with that card.
import type http from "node:http";

function unavailable(what: string): never {
  throw Object.assign(new Error(`E_UNAVAILABLE: ${what} (T160)`), { code: "E_UNAVAILABLE" });
}

export interface RecommendationsDeps {
  append: (events: Array<{ kind: string; payload: Record<string, unknown> }>) => Promise<unknown>;
  steer: (task_id: string, text: string) => Promise<unknown> | unknown;
  now: () => Date;
}
export interface Recommendations {
  done(rec_id: string, by: string, note?: string): Promise<unknown>;
  dismiss(rec_id: string, by: string, note?: string): Promise<unknown>;
}

export function createRecommendations(_deps: RecommendationsDeps): Recommendations {
  return unavailable("createRecommendations");
}

export async function handleRecommendation(_deps: RecommendationsDeps & { recommendations?: Recommendations }, _req: http.IncomingMessage, _res: http.ServerResponse): Promise<void> {
  return unavailable("handleRecommendation");
}

export function createOrderGrouping(): unknown {
  return unavailable("createOrderGrouping");
}
