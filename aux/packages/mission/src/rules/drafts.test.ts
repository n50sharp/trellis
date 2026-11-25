import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createDrafts } from "./drafts.ts";
import type { RuleRow } from "./model.ts";

test("drafts save, load, and clear in <dir>/draft.json", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "trellis-drafts-"));
  try {
    const dir = path.join(tmp, "rules");
    const fixed = new Date("2026-11-25T10:00:00.000Z");
    const drafts = createDrafts({ dir, now: () => fixed });

    assert.equal(drafts.get(), null);

    const rows: RuleRow[] = [
      {
        id: "deny-example",
        effect: "forbid",
        who: { any_agent: true },
        kind: "endpoint",
        endpoint: { host: "*.example.test" },
      },
    ];
    const saved = drafts.save({
      rows,
      raw: "// raw",
      note: "block example",
      by: "human:owner",
    });

    assert.equal(saved.updated_by, "human:owner");
    assert.equal(saved.updated_at, "2026-11-25T10:00:00.000Z");
    assert.ok(fs.existsSync(path.join(dir, "draft.json")));

    const loaded = drafts.get();
    assert.deepEqual(loaded, saved);

    drafts.clear();
    assert.equal(drafts.get(), null);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
