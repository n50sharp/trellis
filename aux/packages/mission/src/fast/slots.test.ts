import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  collectCandidates,
  fillSlots,
  type FastChoice,
  type FastChooseFn,
  type FastChooseInput,
  type SlotOp,
} from "./slots.ts";

function pickMatching(
  matcher: (input: FastChooseInput) => string | undefined,
  confidence = 0.95,
): { decide: FastChooseFn; calls: FastChooseInput[] } {
  const calls: FastChooseInput[] = [];
  const decide: FastChooseFn = async (input) => {
    calls.push(input);
    const id = matcher(input) ?? "missing";
    const choice: FastChoice = {
      pick: id,
      confidence,
      margin: 0.4,
      model: "jev-latest",
      ms: 250,
      mode: "on",
    };
    return choice;
  };
  return { decide, calls };
}

describe("fast path slot filling (R76)", () => {
  it("never fills a value not in the message, enum, recent runs, or onScreen", async () => {
    const op: SlotOp = {
      name: "weather_get",
      description: "Get weather for a city",
      params: {
        city: { type: "string", required: true, description: "City name" },
      },
    };
    const candidates = collectCandidates("check weather please", op, [], {});
    // Even if decide tries to invent a value outside the candidate list, it must never be returned.
    const { decide } = pickMatching(() => "Paris");
    const result = await fillSlots(op, candidates, decide);
    assert.deepEqual(result, { need_big_model: true, slot: "city" });
  });

  it("never fills an invented value even when other candidates exist", async () => {
    const op: SlotOp = {
      name: "weather_get",
      description: "Get weather for a city",
      params: {
        city: { type: "string", required: true },
      },
    };
    const candidates = collectCandidates("check Tokyo weather", op, [], {});
    const { decide } = pickMatching(() => "London");
    const result = await fillSlots(op, candidates, decide);
    assert.deepEqual(result, { need_big_model: true, slot: "city" });
  });

  it("fills enum values from the op definition", async () => {
    const op: SlotOp = {
      name: "deploy_check",
      description: "Check deploy status",
      params: {
        env: { type: "string", required: true, enum: ["staging", "prod"] },
      },
    };
    const candidates = collectCandidates("check deploy", op, [], {});
    const { decide, calls } = pickMatching((input) =>
      input.options.find((o) => o.description === "prod")?.id,
    );
    const result = await fillSlots(op, candidates, decide);
    assert.deepEqual(result, { env: "prod" });
    assert.equal(calls.length, 1);
    assert.equal(calls[0]!.use, "slot");
    assert.ok(calls[0]!.options.some((o) => o.id === "missing"));
  });

  it("does not allow non-enum message values for an enum slot", async () => {
    const op: SlotOp = {
      name: "issue_filter",
      description: "Filter issues",
      params: {
        status: { type: "string", required: true, enum: ["open", "closed"] },
      },
    };
    const candidates = collectCandidates('filter "Pending" issues', op, [], {});
    const { decide, calls } = pickMatching((input) =>
      input.options.find((o) => o.description === "Pending")?.id,
    );
    const result = await fillSlots(op, candidates, decide);
    assert.deepEqual(result, { need_big_model: true, slot: "status" });
    assert.ok(!calls[0]!.options.some((o) => o.description === "Pending"));
  });

  it("fills values from the op's last 5 successful runs", async () => {
    const op: SlotOp = {
      name: "repo_status",
      description: "Check repository status",
      params: {
        repo: { type: "string", required: true },
      },
    };
    const recent = [
      { repo: "oldest-ignored" },
      { repo: "alpha" },
      { repo: "beta" },
      { repo: "gamma" },
      { repo: "delta" },
      { repo: "trellis" },
    ];
    const candidates = collectCandidates("check status", op, recent, {});
    const { decide, calls } = pickMatching((input) =>
      input.options.find((o) => o.description === "trellis")?.id,
    );
    const result = await fillSlots(op, candidates, decide);
    assert.deepEqual(result, { repo: "trellis" });
    assert.ok(!calls[0]!.options.some((o) => o.description === "oldest-ignored"));
  });

  it("returns need_big_model when any required slot is answered 'missing'", async () => {
    const op: SlotOp = {
      name: "flight_lookup",
      description: "Look up a flight",
      params: {
        code: { type: "string", required: true },
        date: { type: "string", required: true },
      },
    };
    const candidates = collectCandidates('check "UA123"', op, [], {});
    const { decide, calls } = pickMatching((input) => {
      if (input.question.includes("code")) {
        return input.options.find((o) => o.description === "UA123")?.id;
      }
      return "missing";
    });
    const result = await fillSlots(op, candidates, decide);
    assert.deepEqual(result, { need_big_model: true, slot: "date" });
    assert.equal(calls.length, 2);
  });

  it("returns need_big_model when decide is below the floor or returns a fallback", async () => {
    const op: SlotOp = {
      name: "weather_get",
      description: "Get weather",
      params: {
        city: { type: "string", required: true },
      },
    };
    const candidates = collectCandidates("weather in Tokyo", op, [], {});

    const low = pickMatching(
      (input) => input.options.find((o) => o.description === "Tokyo")?.id,
      0.7,
    );
    assert.deepEqual(await fillSlots(op, candidates, low.decide), {
      need_big_model: true,
      slot: "city",
    });

    const fb: FastChooseFn = async () => ({ fallback: "low_confidence" });
    assert.deepEqual(await fillSlots(op, candidates, fb), {
      need_big_model: true,
      slot: "city",
    });
  });

  it("returns {} immediately with no decide call for a learned R72 skill with no slots", async () => {
    const skill: SlotOp = {
      name: "earth: show cloud layer",
      description: "Toggle cloud layer on",
    };
    const candidates = collectCandidates("show cloud layer", skill, [], {
      apps: ["Google Earth"],
      machines: ["ryzen"],
    });
    const { decide, calls } = pickMatching(() => "missing");
    const result = await fillSlots(skill, candidates, decide);
    assert.deepEqual(result, {});
    assert.equal(calls.length, 0);
  });

  it("gathers numbers, dates, quoted text, capitalised words, and onScreen machine/app names", async () => {
    const op: SlotOp = {
      name: "log_search",
      description: "Search app logs",
      slots: {
        app: { type: "string", required: true },
        machine: { type: "string", required: true },
        since: { type: "string", required: true },
        limit: { type: "integer", required: true },
        query: { type: "string", required: true },
      },
    };
    const candidates = collectCandidates(
      'search "connection reset" since 2026-12-01 limit 25 on Ryzen',
      op,
      [],
      { machines: ["ryzen", "effibit01"], apps: ["Notepad"] },
    );
    const { decide } = pickMatching((input) => {
      if (input.question.includes("app")) return input.options.find((o) => o.description === "Notepad")?.id;
      if (input.question.includes("machine")) return input.options.find((o) => o.description === "effibit01")?.id;
      if (input.question.includes("since")) return input.options.find((o) => o.description === "2026-12-01")?.id;
      if (input.question.includes("limit")) return input.options.find((o) => o.description === "25")?.id;
      if (input.question.includes("query")) return input.options.find((o) => o.description === "connection reset")?.id;
      return "missing";
    });
    const result = await fillSlots(op, candidates, decide);
    assert.deepEqual(result, {
      app: "Notepad",
      machine: "effibit01",
      since: "2026-12-01",
      limit: 25,
      query: "connection reset",
    });
  });
});
