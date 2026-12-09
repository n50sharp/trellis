// Tests for E1 provider error classifier cases (context overflow codes, byte-cap 400s,
// 403 rate-limit reset windows, Cloudflare/HTML error pages, and R190 Nous 402/401 handling).

import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { classifyProviderError, type ClassifyOptions } from "./errors.ts";

function makeMsg(errorMessage: string, extra?: Record<string, unknown>) {
  return {
    role: "assistant",
    content: [],
    stopReason: "error",
    errorMessage,
    ...extra,
  } as never;
}

function makeOpts(overrides: Partial<ClassifyOptions> = {}): ClassifyOptions {
  return {
    secretName: "anthropic",
    fallbackChain: [],
    triedModels: new Set<string>(),
    ...overrides,
  };
}

describe("@trellis/agent-runtime E1 error classifier", () => {
  test("1. context overflow reported in error.code classifies as compress with non-empty plain hint", () => {
    const cases = [
      `400 {"error":{"code":"context_window_exceeded","message":"Invalid request"}}`,
      `400 {"error":{"code":"context_length_exceeded","message":"Bad request"}}`,
      `400 {"error":{"code":"max_tokens_exceeded","message":"Invalid request"}}`,
    ];

    for (const errorMessage of cases) {
      const res = classifyProviderError(makeMsg(errorMessage), makeOpts({ status: 400 }));
      assert.equal(res.kind, "provider");
      assert.equal(res.class, "compress");
      assert.equal(typeof res.hint, "string");
      assert.ok(res.hint.trim().length > 0, `expected non-empty hint for ${errorMessage}`);
    }
  });

  test("2. byte-cap 400s classify as compress, while non-request-size 400s do not", () => {
    const positiveCases = [
      "400 Request size exceeds the limit of 33554432",
      "400 request body too large, must be less than 20MB",
      "400 decoded body exceeds 50331648 bytes",
      "400 Request content length exceeds limit",
    ];

    for (const errorMessage of positiveCases) {
      const res = classifyProviderError(makeMsg(errorMessage), makeOpts({ status: 400 }));
      assert.equal(res.kind, "provider");
      assert.equal(res.class, "compress", `expected compress for ${errorMessage}`);
      assert.equal(typeof res.hint, "string");
      assert.ok(res.hint.trim().length > 0, `expected non-empty hint for ${errorMessage}`);
    }

    const negativeCases = [
      "400 response body size too large",
      "400 tools[0].description content length exceeds maximum allowed",
    ];

    for (const errorMessage of negativeCases) {
      const res = classifyProviderError(makeMsg(errorMessage), makeOpts({ status: 400 }));
      assert.ok(
        !(res.kind === "provider" && res.class === "compress"),
        `expected NOT compress for ${errorMessage}`,
      );
    }
  });

  test("3. 403 with a reset window classifies as retry rate limit with parsed retryAfterMs", () => {
    const first = classifyProviderError(
      makeMsg("403 HTTP 403 (reset after 2m)"),
      makeOpts({ status: 403 }),
    );
    assert.equal(first.kind, "provider");
    assert.equal(first.class, "retry");
    assert.equal(first.status, 403);
    assert.equal(first.retryAfterMs, 120000);
    assert.equal(typeof first.hint, "string");
    assert.ok(first.hint.trim().length > 0);

    const second = classifyProviderError(
      makeMsg("403 Rate limited, resets in 30s"),
      makeOpts({ status: 403 }),
    );
    assert.equal(second.kind, "provider");
    assert.equal(second.class, "retry");
    assert.equal(second.status, 403);
    assert.equal(second.retryAfterMs, 30000);
  });

  test("4. Cloudflare and HTML error pages classify as retry", () => {
    const cf = classifyProviderError(
      makeMsg(
        "403 <!DOCTYPE html><html><title>Attention Required! | Cloudflare</title>Cloudflare Ray ID: 12345</html>",
      ),
      makeOpts({ status: 403 }),
    );
    assert.equal(cf.kind, "provider");
    assert.equal(cf.class, "retry");
    assert.equal(cf.status, 403);
    assert.equal(typeof cf.hint, "string");
    assert.ok(cf.hint.trim().length > 0);

    const blocked = classifyProviderError(
      makeMsg("403 Sorry, you have been blocked"),
      makeOpts({ status: 403 }),
    );
    assert.equal(blocked.kind, "provider");
    assert.equal(blocked.class, "retry");

    const badGateway = classifyProviderError(
      makeMsg("502 <html><body>502 Bad Gateway</body></html>"),
      makeOpts({ status: 502 }),
    );
    assert.equal(badGateway.kind, "provider");
    assert.equal(badGateway.class, "retry");
  });

  test("5. (R190) Nous 402 plan/usage window limit is aborted with reset hint, distinct from prepaid credits", () => {
    const windowExhausted = classifyProviderError(
      makeMsg(
        `402 {"error":{"code":"usage_window_and_credits_exhausted","message":"Your included usage for today is used up and you have no top-up credits.","resets_at":"2026-12-10T03:00:00Z"}}`,
      ),
      makeOpts({ status: 402, secretName: "nous" }),
    );
    assert.equal(windowExhausted.kind, "provider");
    assert.equal(windowExhausted.class, "abort");
    assert.equal(windowExhausted.status, 402);
    assert.equal(windowExhausted.hint, "Nous plan limit reached, resets at 2026-12-10T03:00:00Z");

    const windowExhaustedViaProvider = classifyProviderError(
      makeMsg(
        `402 {"error":{"code":"usage_window_and_credits_exhausted","message":"Your included usage for today is used up and you have no top-up credits.","resets_at":"2026-12-10T03:00:00Z"}}`,
        { provider: "nous" },
      ),
      makeOpts({ status: 402, secretName: "other" }),
    );
    assert.equal(windowExhaustedViaProvider.kind, "provider");
    assert.equal(windowExhaustedViaProvider.class, "abort");
    assert.equal(windowExhaustedViaProvider.status, 402);
    assert.equal(
      windowExhaustedViaProvider.hint,
      "Nous plan limit reached, resets at 2026-12-10T03:00:00Z",
    );

    const planLimitMsg = classifyProviderError(
      makeMsg(`402 {"error":{"message":"Nous plan limit reached, resets at 15:00 UTC"}}`),
      makeOpts({ status: 402, secretName: "nous" }),
    );
    assert.equal(planLimitMsg.kind, "provider");
    assert.equal(planLimitMsg.class, "abort");
    assert.equal(planLimitMsg.status, 402);
    assert.equal(planLimitMsg.hint, "Nous plan limit reached, resets at 15:00 UTC");

    const prepaidCredits = classifyProviderError(
      makeMsg(`402 {"error":{"code":"insufficient_credits","message":"Insufficient credits"}}`),
      makeOpts({ status: 402, secretName: "nous" }),
    );
    assert.equal(prepaidCredits.kind, "provider");
    assert.equal(prepaidCredits.class, "abort");
    assert.ok(!prepaidCredits.hint.includes("Nous plan limit reached"));
  });

  test("6. (R190) 401 on Nous subscription aborts with sign-in hint, while API keys and other providers rotate", () => {
    for (const secretName of ["nous", "provider.nous"]) {
      const res = classifyProviderError(
        makeMsg(`401 {"error":{"message":"Unauthorized"}}`),
        makeOpts({ status: 401, secretName }),
      );
      assert.equal(res.kind, "provider");
      assert.equal(res.class, "abort");
      assert.equal(res.status, 401);
      assert.equal(res.hint, "Nous sign-in expired: sign in again on the overlord Welcome page");
    }

    for (const secretName of ["nous_api_key", "anthropic"]) {
      const res = classifyProviderError(
        makeMsg(`401 {"error":{"message":"Invalid API key"}}`),
        makeOpts({ status: 401, secretName }),
      );
      assert.equal(res.kind, "provider");
      assert.equal(res.class, "rotate_credential");
    }
  });
});
