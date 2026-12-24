// Tests for provider error classifier cases (context overflow codes, byte-cap 400s,
// 403 rate-limit reset windows, Cloudflare/HTML error pages, and Nous 402/401 handling).

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, test } from "node:test";

import { classifyProviderError, claudeUpstreamLog, type ClassifyOptions } from "./errors.ts";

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

  const K54_RESET = { "anthropic-ratelimit-unified-reset": "1797433200" };
  const k54Err = (message: string, type = "api_error") => JSON.stringify({ type: "error", error: { type, message } });
  const k54Classify = (status: number, body: string, secretName: string, headers: Record<string, string> = {}) =>
    classifyProviderError(makeMsg(`${status} ${body}`), makeOpts({ status, secretName, headers: new Headers(headers) }));
  const k54NotInstalled = k54Err('claude: Claude Code is not installed on this machine: exec: "claude": executable file not found in $PATH');
  const k54Extra = {
    message: "Claude says this needs extra usage or a billing change on your plan. Kheira stopped and did not switch to a paid provider.",
    hint: "Check your plan at claude.ai/settings/usage, or pick another model yourself.",
  };

  const k54Aborts: Array<[string, number, string, Record<string, string>, { message: string; hint: string }]> = [
    ["429 with the unified reset header", 429, k54Err("rate limited", "rate_limit_error"), K54_RESET, {
      message: "Your Claude plan's usage limit is used up. It resets on Wed, 16 Dec at 15:00 UTC; try again after that.",
      hint: "Wait for the reset, or pick another model yourself.",
    }],
    // v1.3.2 cs1a (f): a 401 names the machine (the agent's own host: agent and bridge share it) and points at Welcome
    ["401", 401, k54Err("invalid bearer token", "authentication_error"), {}, {
      message: `Claude is not signed in for Kheira on ${os.hostname()}, or the sign-in has expired. Open Welcome on that machine and press Sign in to Claude.`,
      hint: "Welcome > Claude > Sign in to Claude.",
    }],
    ["402 without a core code", 402, k54Err("payment required", "billing_error"), {}, k54Extra],
    ["400 out of extra usage", 400, k54Err("You're out of extra usage", "invalid_request_error"), {}, k54Extra],
    ["429 out of extra usage, no reset header", 429, k54Err("You're out of extra usage", "rate_limit_error"), {}, k54Extra],
    ["503 Claude Code not installed", 503, k54NotInstalled, {}, {
      message: "Claude Code is not installed on this machine. Install it from https://claude.com/claude-code, run claude auth login, then try again.",
      hint: "Install Claude Code on this machine, then run claude auth login.",
    }],
  ];
  for (const [name, status, body, headers, want] of k54Aborts) {
    test(`K54 claude subscription ${name} aborts with the owner sentence`, () => {
      assert.deepEqual(k54Classify(status, body, "claude", headers), {
        kind: "provider", code: "E_PROVIDER", class: "abort", status, ...want,
      });
    });
  }

  const k54Pins: Array<[string, number, string, string, Record<string, string>, Record<string, unknown>]> = [
    ["other provider 429 with the reset header retries", 429, k54Err("rate limited"), "anthropic", K54_RESET, { kind: "provider", class: "retry" }],
    ["other provider 429 with retry-after 30 retries after 30 s", 429, k54Err("rate limited"), "anthropic", { "retry-after": "30" }, { kind: "provider", class: "retry", retryAfterMs: 30000 }],
    ["other provider 401 rotates the credential", 401, k54Err("invalid x-api-key"), "anthropic", {}, { kind: "provider", class: "rotate_credential" }],
    ["other provider 503 with the not-installed text retries", 503, k54NotInstalled, "anthropic", {}, { kind: "provider", class: "retry" }],
    ["claude 429 without the reset header retries", 429, k54Err("rate limited"), "claude", {}, { kind: "provider", class: "retry" }],
    ["claude plain 503 retries", 503, k54Err("service unavailable"), "claude", {}, { kind: "provider", class: "retry" }],
    ["claude 402 E_CAP_REACHED stays a budget stop", 402, JSON.stringify({ error: { code: "E_CAP_REACHED", message: "day budget reached", details: { budget: { period: "day" } } } }), "claude", {}, { kind: "budget_stop" }],
  ];
  for (const [name, status, body, secretName, headers, want] of k54Pins) {
    test(`K54 pin: ${name}`, () => {
      const res = k54Classify(status, body, secretName, headers) as unknown as Record<string, unknown>;
      assert.deepEqual(Object.fromEntries(Object.keys(want).map((k) => [k, res[k]])), want);
    });
  }
});

// v1.3.6 k62p: Claude Opus 5.5 [1m] was refused on Ryzen with the generic billing sentence and the raw upstream
// status and text were logged nowhere. The sentence now names the 1M-context variant, and the raw answer is logged.
describe("k62p Claude [1m] extra usage", () => {
  const body = JSON.stringify({ type: "error", error: { type: "billing_error", message: "Extra usage is required for long context requests." } });
  const classify = (modelId: string | undefined, status = 429) =>
    classifyProviderError(makeMsg(`${status} ${body}`), makeOpts({ status, secretName: "claude", modelId, headers: new Headers() }));

  for (const status of [402, 429]) {
    test(`${status} 'extra usage' on a [1m] model names the 1M-context variant`, () => {
      assert.deepEqual(classify("claude-opus-5-5[1m]", status), {
        kind: "provider", code: "E_PROVIDER", class: "abort", status,
        message: "Claude says the 1M-context variant (claude-opus-5-5[1m]) needs extra usage on this plan. Kheira stopped and did not switch to a paid provider.",
        hint: "Pick the same model without [1m], or check your plan at claude.ai/settings/usage.",
      });
    });
  }

  test("'extra usage' on a model without [1m] keeps the generic sentence", () => {
    for (const modelId of ["claude-opus-5-5", undefined]) {
      const res = classify(modelId);
      assert.equal(res.kind === "provider" && res.message, "Claude says this needs extra usage or a billing change on your plan. Kheira stopped and did not switch to a paid provider.");
    }
  });

  test("claudeUpstreamLog holds the raw status, the model and the message, cut to 500 characters", () => {
    const line = JSON.parse(claudeUpstreamLog("ops", "claude-opus-5-5[1m]", 429, `429 ${body}`));
    assert.deepEqual(line, { level: "warn", msg: "claude upstream answer", agent: "ops", model: "claude-opus-5-5[1m]", status: 429, raw: `429 ${body}` });
    const long = JSON.parse(claudeUpstreamLog("ops", "m", undefined, "x".repeat(900)));
    assert.equal(long.raw.length, 500);
    assert.equal(long.status, null);
  });

  test("claudeUpstreamLog hides tokens", () => {
    const raw = "401 bad sk-ant-oat01-AbCdEf_123-xyz and Bearer eyJhbGciOi.payload.sig and x-api-key: secretvalue1234567890";
    const text = claudeUpstreamLog("ops", "m", 401, raw);
    assert.doesNotMatch(text, /AbCdEf|eyJhbGciOi|secretvalue/);
    assert.match(text, /bad /);
  });
});

// v1.4.0 cu19b: Anthropic refuses Claude Code / third-party requests with a 400 invalid_request_error saying
// "Third-party apps now draw from your extra usage, not your plan limits." Name that exact cause on the claude plan.
describe("cu19b Claude refuses a third-party app", () => {
  const thirdPartyMsg = "Third-party apps now draw from your extra usage, not your plan limits.";
  const body = (message: string, type = "invalid_request_error") =>
    JSON.stringify({ type: "error", error: { type, message } });
  const classify = (status: number, message: string, secretName: string, modelId?: string, type = "invalid_request_error") =>
    classifyProviderError(
      makeMsg(`${status} ${body(message, type)}`),
      makeOpts({ status, secretName, modelId, headers: new Headers() }),
    );
  const wantOldExtraMsg =
    "Claude says this needs extra usage or a billing change on your plan. Kheira stopped and did not switch to a paid provider.";

  test("400 third-party-app refusal aborts with the third-party extra usage wording for plain and [1m] models", () => {
    for (const modelId of ["claude-opus-5-5", "claude-opus-5-5[1m]"]) {
      assert.deepEqual(classify(400, thirdPartyMsg, "claude", modelId), {
        kind: "provider",
        code: "E_PROVIDER",
        class: "abort",
        status: 400,
        message: "Anthropic counts this request as a third-party app and bills it to extra usage, it is not a plan limit; add extra usage credit at claude.ai/settings/usage or pick another model; Kheira stopped and did not switch",
        hint: "Add extra usage credit at claude.ai/settings/usage, or pick another model yourself.",
      });
    }
  });

  test("402 payment required and plain 400 out of extra usage keep the old wording", () => {
    const r402 = classify(402, "payment required", "claude", "claude-opus-5-5", "billing_error");
    assert.equal(r402.kind, "provider");
    assert.equal(r402.message, wantOldExtraMsg);

    const r400 = classify(400, "You're out of extra usage", "claude", "claude-opus-5-5", "invalid_request_error");
    assert.equal(r400.kind, "provider");
    assert.equal(r400.message, wantOldExtraMsg);
  });

  test("other provider with the same 400 third-party-app text does not get Claude subscription wording", () => {
    const rawBody = body(thirdPartyMsg);
    const res = classify(400, thirdPartyMsg, "anthropic", "claude-opus-5-5");
    assert.equal(res.kind, "provider");
    assert.equal(res.code, "E_PROVIDER");
    assert.equal(res.message, `400 ${rawBody}`);
    assert.ok(!res.message.includes("Anthropic counts this request as a third-party app"));
    assert.ok(!res.message.includes("Claude says this needs extra usage"));
  });

  test("claudeUpstreamLog for third-party refusal appends redacted 500-char JSON line to logs/boot.log", () => {
    const raw =
      `400 ${body(thirdPartyMsg)} ` +
      `sk-ant-oat01-AbCdEf_123-xyz Bearer eyJhbGciOi.payload.sig x-api-key: secretval123 ` +
      "detail ".repeat(100);
    assert.ok(raw.length > 500);

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cu19b-boot-log-"));
    try {
      const logFile = path.join(tmp, "logs", "boot.log");
      fs.mkdirSync(path.dirname(logFile), { recursive: true });
      fs.appendFileSync(logFile, `${claudeUpstreamLog("ops", "claude-opus-5-5", 400, raw)}\n`, "utf8");

      const lines = fs.readFileSync(logFile, "utf8").trim().split("\n");
      assert.equal(lines.length, 1);
      for (const line of lines) {
        assert.doesNotMatch(line, /AbCdEf|eyJhbGciOi|secretval123/);
        const parsed = JSON.parse(line) as { status: unknown; msg: unknown; raw: string };
        assert.equal(parsed.status, 400);
        assert.equal(parsed.msg, "claude upstream answer");
        assert.equal(parsed.raw.length, 500);
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
