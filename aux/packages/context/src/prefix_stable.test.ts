// C7 (Kheira v1.1.0, M3, docs/78-v110-design.md section 1 M3 point 4 and section 2 C7):
// Guard test: the prefix hash and serialized prefix bytes stay identical across 5 mixed turns
// (different recalls, a notes edit, and a skill create).
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { PREFIX, Seq, turn } from "./fixtures.ts";
import { canonicalJson } from "./tokens.ts";
import { ContextCompiler, makePrefix, serializePrefix } from "./view.ts";

describe("C7 context prefix stability guard", () => {
  test("same prefix hash over 5 turns with different recalls, a notes edit, and a skill create", async () => {
    const c = new ContextCompiler({ budget: 10_000, tail_floor: 300 });
    const st = c.createState({ session_id: "s-c7", prefix: PREFIX });
    const seq = new Seq();

    const hash0 = c.prefixHash(st);
    const bytes0 = serializePrefix(c.prefixMessages(st));
    const prefixLen = c.prefixMessages(st).length;
    const hashes: string[] = [];
    let prevMsgs: string[] | null = null;

    const recalls = [
      [{ id: "mem-1", source: "memory", text: "deploy target is staging-1" }],
      [{ id: "mem-2", source: "memory", text: "owner prefers concise diffs" }],
      [{ id: "mem-3", source: "memory", text: "tests run on ryzen only" }],
      [{ id: "mem-4", source: "memory", text: "ledger is append-only" }],
      [{ id: "mem-5", source: "memory", text: "capsules freeze per epoch" }],
    ];

    for (let i = 0; i < 5; i++) {
      if (i === 1) {
        c.addContext(st, "Notes updated (will appear in the system prompt of the next session).");
      }
      if (i === 2) {
        c.addContext(
          st,
          "Skills updated:\n- deploy-check: Check deploy",
          { ...PREFIX, skillIndex: `${PREFIX.skillIndex}\n- deploy-check: Check deploy` },
        );
      }

      const built = c.build(st, {
        turn_id: `turn-${i + 1}`,
        text: `Turn ${i + 1} request`,
        retrieval: recalls[i],
      });

      assert.equal(c.prefixHash(st), hash0, `prefixHash changed at turn ${i + 1}`);
      assert.equal(
        serializePrefix(built.slice(0, prefixLen)),
        bytes0,
        `prefix bytes changed at turn ${i + 1}`,
      );
      hashes.push(c.prefixHash(st));

      // Every request extends the previous one (append-only suffix).
      const serialized = built.map((m) => canonicalJson(m));
      if (prevMsgs) {
        assert.deepEqual(
          serialized.slice(0, prevMsgs.length),
          prevMsgs,
          `previous messages rewritten at turn ${i + 1}`,
        );
      }

      await turn(c, st, seq, i + 1, `Turn ${i + 1} request`);
      prevMsgs = c.build(st, { turn_id: `turn-${i + 1}` }).map((m) => canonicalJson(m));
      assert.equal(st.epoch, 0);
    }

    assert.equal(new Set(hashes).size, 1, "all 5 turns share one prefix hash");
    assert.ok(!bytes0.includes("deploy-check"), "new skill did not leak into current epoch prefix");
    assert.ok(!bytes0.includes("Notes updated"), "notes update did not leak into current epoch prefix");
  });

  test("makePrefix is deterministic for identical inputs", () => {
    const a = makePrefix(PREFIX, [], undefined, (t) => t.length);
    const b = makePrefix({ ...PREFIX }, [], undefined, (t) => t.length);
    assert.equal(a.hash, b.hash);
    assert.equal(serializePrefix(a.messages), serializePrefix(b.messages));
  });
});
