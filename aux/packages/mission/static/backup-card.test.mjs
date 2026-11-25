// T185: DOM-free & FakeDocument tests for backup-card.mjs and backup-card.css (imported by src/backup/card.static.test.ts).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { FakeDocument } from "../src/kanban/fakedom.ts";
import { buildBackupCardModel, renderBackupCard, renderBackupCardState } from "./backup-card.mjs";

test("buildBackupCardModel formats ok, failed, and never-run states", () => {
  const okModel = buildBackupCardModel({
    last: {
      backup_id: "trellis-backup-20261125T030000Z",
      ok: true,
      target: "/var/trellis/backup",
      files: 6,
      bytes: 2048,
      duration_ms: 85,
      integrity: "ok",
      ts: "2026-11-25T03:00:00Z",
      kept: 7,
    },
    target: "/var/trellis/backup",
    key_fp: "sha256:fp1",
    next_run: "2026-11-26T03:00:00Z",
  });
  assert.equal(okModel.status, "ok");
  assert.match(okModel.summary, /^Last backup 2026-11-25T03:00:00Z: integrity ok, 2\.0 KB, kept 7$/);
  assert.equal(okModel.target, "/var/trellis/backup");
  assert.equal(okModel.nextRun, "2026-11-26T03:00:00Z");

  const failedModel = buildBackupCardModel({
    last: {
      backup_id: "trellis-backup-20261125T030000Z",
      ok: false,
      target: "/var/trellis/backup",
      files: 0,
      bytes: 0,
      duration_ms: 5,
      integrity: "failed",
      error: "no owner backup key: run trellisd backup init-key --out <file> and keep that file off this machine",
    },
    target: "/var/trellis/backup",
    key_fp: null,
    next_run: "2026-11-26T03:00:00Z",
  });
  assert.equal(failedModel.status, "failed");
  assert.match(failedModel.summary, /trellisd backup init-key --out/);

  const neverModel = buildBackupCardModel({
    last: null,
    target: "/var/trellis/backup",
    key_fp: null,
    next_run: null,
  });
  assert.equal(neverModel.status, "never");
  assert.match(neverModel.summary, /No backup has run yet/i);
  assert.match(neverModel.keyNotice ?? "", /trellisd backup init-key --out/);
  assert.equal(neverModel.nextRun, "Not scheduled");
});

test("renderBackupCard renders ok, failed, never-run, and triggers POST /mission/api/backup/run on click", async () => {
  const doc = new FakeDocument();
  const slot = doc.createElement("div");

  let postCount = 0;
  let currentStatus = {
    last: {
      backup_id: "trellis-backup-20261125T030000Z",
      ok: true,
      target: "/var/trellis/backup",
      files: 6,
      bytes: 1536,
      duration_ms: 40,
      integrity: "ok",
      ts: "2026-11-25T03:00:00Z",
      kept: 7,
    },
    target: "/var/trellis/backup",
    key_fp: "sha256:fp1",
    next_run: "2026-11-26T03:00:00Z",
  };

  const handle = renderBackupCard(slot, {
    fetch: async (url, init) => {
      if (url === "/mission/api/backup" && (!init || init.method === "GET")) {
        return { ok: true, json: async () => currentStatus };
      }
      if (url === "/mission/api/backup/run" && init?.method === "POST") {
        postCount += 1;
        currentStatus = {
          ...currentStatus,
          last: {
            backup_id: "trellis-backup-20261125T120000Z",
            ok: false,
            target: "/var/trellis/backup",
            files: 0,
            bytes: 0,
            duration_ms: 10,
            integrity: "failed",
            error: "checksum mismatch",
          },
        };
        return { ok: true, json: async () => currentStatus.last };
      }
      throw new Error(`unexpected fetch: ${url}`);
    },
  });

  await handle.ready;

  const card = slot.querySelector(".backup-card");
  assert.ok(card);
  assert.match(slot.querySelector(".backup-summary").textContent, /integrity ok, 1\.5 KB, kept 7/);
  assert.equal(slot.querySelector(".backup-target").textContent, "/var/trellis/backup");
  assert.equal(slot.querySelector(".backup-next").textContent, "2026-11-26T03:00:00Z");

  const btn = slot.querySelector(".backup-run-btn");
  assert.ok(btn);
  assert.equal(btn.textContent, "Back up now");

  await btn.click();
  await handle.pending;
  assert.equal(postCount, 1);
  assert.ok(slot.querySelector(".backup-card").classList.contains("is-failed"));
  assert.match(slot.querySelector(".backup-summary").textContent, /checksum mismatch/);

  // Never-run state check.
  renderBackupCardState(slot, { last: null, target: "/srv/backup", key_fp: null, next_run: null }, { doc });
  assert.match(slot.querySelector(".backup-summary").textContent, /No backup has run yet/i);
  assert.match(slot.querySelector(".backup-key-warn").textContent, /trellisd backup init-key/);

  // Zero innerHTML writes.
  assert.equal(slot.all().reduce((n, e) => n + e.innerHTMLWrites, 0), 0);
});

test("backup-card.mjs never uses innerHTML and backup-card.css uses ember tokens", () => {
  const js = readFileSync(new URL("./backup-card.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(js, /innerHTML|outerHTML|insertAdjacentHTML|document\.write/);

  const css = readFileSync(new URL("./backup-card.css", import.meta.url), "utf8");
  assert.match(css, /var\(--/);
  assert.match(css, /var\(--block|var\(--danger/);
});
