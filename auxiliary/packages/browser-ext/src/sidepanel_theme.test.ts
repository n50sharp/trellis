import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const cssPath = path.join(pkgRoot, "static", "sidepanel.css");
const extImgPath = path.join(pkgRoot, "static", "img", "startup.jpg");
const missionImgPath = path.resolve(pkgRoot, "../mission/static/img/startup.jpg");
const buildScript = path.join(pkgRoot, "scripts", "build.mjs");

function sha256(buf: Buffer): string {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

test("sidepanel.css uses bundled img/startup.jpg centered on pyramid with scrim and no http urls", () => {
  const css = fs.readFileSync(cssPath, "utf8");
  assert.match(css, /url\(["']?img\/startup\.jpg["']?\)/, "expected img/startup.jpg in sidepanel.css");
  assert.match(css, /65%\s+52%/, "expected background-position 65% 52% in sidepanel.css");
  assert.match(css, /cover/, "expected background-size cover in sidepanel.css");
  assert.match(css, /fixed/, "expected fixed background attachment in sidepanel.css");
  assert.match(css, /linear-gradient\([^)]*rgba\(/, "expected linear-gradient scrim in sidepanel.css");
  assert.doesNotMatch(css, /https?:\/\//i, "sidepanel.css must not contain http/https URLs (MV3)");
});

test("static/img/startup.jpg matches mission/static/img/startup.jpg and is bundled in built zip", () => {
  assert.ok(fs.existsSync(extImgPath), "auxiliary/packages/browser-ext/static/img/startup.jpg must exist");
  const missionHash = sha256(fs.readFileSync(missionImgPath));
  const extHash = sha256(fs.readFileSync(extImgPath));
  assert.equal(extHash, missionHash, "browser-ext startup.jpg hash must equal mission copy");

  const tmpOut = fs.mkdtempSync(path.join(os.tmpdir(), "trellis-ext-theme-"));
  try {
    execFileSync(process.execPath, [buildScript, "--out", tmpOut], { stdio: "pipe" });
    const zipPath = path.join(tmpOut, "trellis-browser-ext.zip");
    assert.ok(fs.existsSync(zipPath), "built zip must exist");

    const zipImgHex = execFileSync(
      "python3",
      [
        "-c",
        `import hashlib, sys, zipfile
with zipfile.ZipFile(sys.argv[1]) as zf:
    data = zf.read("img/startup.jpg")
print(hashlib.sha256(data).hexdigest())`,
        zipPath,
      ],
      { encoding: "utf8" },
    ).trim();
    assert.equal(zipImgHex, missionHash, "img/startup.jpg inside built zip must match mission copy");
  } finally {
    fs.rmSync(tmpOut, { recursive: true, force: true });
  }
});
