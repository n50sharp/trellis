import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { intakeRepo, isDeniedFileName } from "./intake.ts";
import { redactSourceText } from "./facts.ts";
import { extractFacts } from "./extract.ts";

function withTempDir(fn: (dir: string) => Promise<void> | void): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "trellis-intake-test-"));
  const lockedPaths: string[] = [];
  const track = (p: string) => {
    lockedPaths.push(p);
    return p;
  };
  return Promise.resolve()
    .then(() => fn(dir))
    .finally(() => {
      for (const p of lockedPaths) {
        try {
          chmodSync(p, 0o644);
        } catch {
          // ignore cleanup errors
        }
      }
      rmSync(dir, { recursive: true, force: true });
    });
  void track;
}

test("isDeniedFileName matches secret and credential files", () => {
  for (const name of [
    ".env",
    ".env.local",
    "cert.pem",
    "priv.key",
    "id_rsa",
    "credentials.json",
    "my-secret.txt",
    ".npmrc",
    ".netrc",
    ".git-credentials",
  ]) {
    assert.equal(isDeniedFileName(name), true, `expected denied: ${name}`);
  }
  for (const name of [".env.example", ".env.sample", "index.ts", "README.md", "package.json"]) {
    assert.equal(isDeniedFileName(name), false, `expected allowed: ${name}`);
  }
});

test("deny list files are never opened and skippedDeny is counted", async () => {
  const dir = mkdtempSync(join(tmpdir(), "trellis-deny-test-"));
  const deniedNames = [
    ".env",
    ".env.local",
    "cert.pem",
    "priv.key",
    "id_rsa",
    "credentials.json",
    "my-secret.txt",
    ".npmrc",
    ".netrc",
    ".git-credentials",
  ];
  const locked: string[] = [];
  try {
    writeFileSync(join(dir, "index.ts"), "export const ok = 1;\n");
    for (const name of deniedNames) {
      const p = join(dir, name);
      writeFileSync(p, `CANARY_DENIED_${name}=super_secret_value\n`);
      chmodSync(p, 0o000);
      locked.push(p);
    }

    const res = await intakeRepo(dir);
    assert.equal(res.ok, true);
    assert.equal(res.stats.skippedDeny, deniedNames.length);
    const rels = res.files.map((f) => f.relPath);
    for (const name of deniedNames) {
      assert.equal(rels.includes(name), false, `denied file should not be in files: ${name}`);
    }
    const serialized = JSON.stringify(res);
    assert.equal(serialized.includes("CANARY_DENIED_"), false);
    assert.equal(serialized.includes("super_secret_value"), false);
  } finally {
    for (const p of locked) {
      try {
        chmodSync(p, 0o644);
      } catch {
        // ignore
      }
    }
    rmSync(dir, { recursive: true, force: true });
  }
});

test(".env.example and .env.sample extract envKeys and drop all values", async () => {
  await withTempDir(async (dir) => {
    writeFileSync(
      join(dir, ".env.example"),
      "# comment\nWEATHER_API_KEY=CANARY_ENV_VALUE_1\nDATABASE_URL=\"CANARY_ENV_VALUE_2\"\n",
    );
    writeFileSync(join(dir, ".env.sample"), "PORT=CANARY_ENV_VALUE_3\nMAP_TOKEN=CANARY_ENV_VALUE_4\n");
    writeFileSync(join(dir, "app.ts"), "export const x = 1;\n");

    const res = await intakeRepo(dir);
    assert.equal(res.ok, true);
    assert.ok(res.envKeys.includes("WEATHER_API_KEY"));
    assert.ok(res.envKeys.includes("DATABASE_URL"));
    assert.ok(res.envKeys.includes("PORT"));
    assert.ok(res.envKeys.includes("MAP_TOKEN"));

    const serialized = JSON.stringify(res);
    for (const canary of [
      "CANARY_ENV_VALUE_1",
      "CANARY_ENV_VALUE_2",
      "CANARY_ENV_VALUE_3",
      "CANARY_ENV_VALUE_4",
    ]) {
      assert.equal(serialized.includes(canary), false, `canary value leaked: ${canary}`);
    }
  });
});

test("skips excluded dirs, binary files, oversized files, and external symlinks", async () => {
  const dir = mkdtempSync(join(tmpdir(), "trellis-skip-test-"));
  const outsideDir = mkdtempSync(join(tmpdir(), "trellis-outside-test-"));
  try {
    writeFileSync(join(dir, "keep.ts"), "export const keep = true;\n");

    for (const skipDir of ["node_modules", ".git", "build", "dist", "out", "coverage", "vendor", "graft"]) {
      mkdirSync(join(dir, skipDir), { recursive: true });
      writeFileSync(join(dir, skipDir, "ignored.ts"), `export const ignored_${skipDir} = 1;\n`);
    }

    // Binary file (NUL byte in first 8 KB)
    writeFileSync(join(dir, "binary.dat"), Buffer.from([0x41, 0x42, 0x00, 0x43, 0x44]));

    // File > 256 KB
    writeFileSync(join(dir, "huge.ts"), "a".repeat(256 * 1024 + 10));

    // Symlink pointing outside temp repo root
    const outsideFile = join(outsideDir, "outside.ts");
    writeFileSync(outsideFile, "export const OUTSIDE_CANARY = 'secret';\n");
    symlinkSync(outsideFile, join(dir, "escape.ts"));

    const res = await intakeRepo(dir);
    assert.equal(res.ok, true);
    assert.deepEqual(
      res.files.map((f) => f.relPath),
      ["keep.ts"],
    );
    assert.ok(res.stats.skippedOther >= 3);
    assert.equal(JSON.stringify(res).includes("OUTSIDE_CANARY"), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(outsideDir, { recursive: true, force: true });
  }
});

test("caps stop cleanly with ok: false, empty files, and stoppedReason", async () => {
  await withTempDir(async (dir) => {
    for (let i = 0; i < 5; i++) {
      writeFileSync(join(dir, `file${i}.ts`), `export const v${i} = "${"x".repeat(60)}";\n`);
    }

    const resFiles = await intakeRepo(dir, { maxFiles: 3 });
    assert.equal(resFiles.ok, false);
    assert.equal(resFiles.files.length, 0);
    assert.equal(resFiles.stoppedReason?.cap, "max_files");
    assert.ok(resFiles.stoppedReason?.message && resFiles.stoppedReason.message.length > 0);

    const resBytes = await intakeRepo(dir, { maxBytes: 100 });
    assert.equal(resBytes.ok, false);
    assert.equal(resBytes.files.length, 0);
    assert.equal(resBytes.stoppedReason?.cap, "max_bytes");
    assert.ok(resBytes.stoppedReason?.message && resBytes.stoppedReason.message.length > 0);

    const resTime = await intakeRepo(dir, { maxMs: 0 });
    assert.equal(resTime.ok, false);
    assert.equal(resTime.files.length, 0);
    assert.equal(resTime.stoppedReason?.cap, "max_time");
    assert.ok(resTime.stoppedReason?.message && resTime.stoppedReason.message.length > 0);
  });
});

test("redacts secret-looking strings in code files and redactSourceText", async () => {
  const secret = "sk-proj-abc1234567890abcdef";
  assert.equal(redactSourceText(`const key = "${secret}";`).includes(secret), false);

  await withTempDir(async (dir) => {
    writeFileSync(join(dir, "config.ts"), `export const apiKey = "${secret}";\n`);
    const res = await intakeRepo(dir);
    assert.equal(res.ok, true);
    assert.equal(res.files.length, 1);
    assert.equal(res.files[0]!.content.includes(secret), false);
  });
});

test("broken inputs return ok: false with plain error", async () => {
  await withTempDir(async (dir) => {
    const missing = join(dir, "does-not-exist");
    const resMissing = await intakeRepo(missing);
    assert.equal(resMissing.ok, false);
    assert.equal(resMissing.files.length, 0);
    assert.ok(resMissing.error && resMissing.error.length > 0);

    const filePath = join(dir, "not-a-dir.txt");
    writeFileSync(filePath, "hello\n");
    const resFile = await intakeRepo(filePath);
    assert.equal(resFile.ok, false);
    assert.equal(resFile.files.length, 0);
    assert.ok(resFile.error && resFile.error.length > 0);
  });
});

test("intakeRepo and extractFacts do not import or spawn child_process", async () => {
  for (const fname of ["intake.ts", "extract.ts", "facts.ts"]) {
    const src = readFileSync(join(import.meta.dirname, fname), "utf8");
    assert.equal(/\bchild_process\b/.test(src), false, `${fname} must not reference child_process`);
  }

  await withTempDir(async (dir) => {
    writeFileSync(join(dir, "index.ts"), "export const hello = 'world';\n");
    const intake = await intakeRepo(dir);
    const facts = extractFacts(intake);
    assert.equal(intake.ok, true);
    assert.equal(facts.root, intake.root);
  });
});

test("skills_guard rules: deny/allow names, suspicious binary extensions, and redactSourceText", async () => {
  assert.equal(isDeniedFileName(".pgpass"), true);
  assert.equal(isDeniedFileName(".pypirc"), true);
  assert.equal(isDeniedFileName("id_rsa.pub"), false);

  assert.equal(redactSourceText('api_key = "1234567890abcdefghij"').includes("1234567890abcdefghij"), false);
  assert.equal(redactSourceText('api_key = "MY_ENV_VAR_NAME"').includes("MY_ENV_VAR_NAME"), true);

  await withTempDir(async (dir) => {
    writeFileSync(join(dir, "keep.ts"), "export const ok = true;\n");
    writeFileSync(join(dir, "lib.dll"), "not-really-binary-content");
    writeFileSync(join(dir, "app.exe"), "not-really-binary-content");

    const res = await intakeRepo(dir);
    assert.equal(res.ok, true);
    assert.deepEqual(
      res.files.map((f) => f.relPath),
      ["keep.ts"],
    );
    assert.ok(res.stats.skippedOther >= 2);
  });
});
