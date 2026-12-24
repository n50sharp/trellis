// Tests for the voice pack pins, folder rules and presence checks. No network; files are tiny fixtures.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  PIN_MARKER,
  VOICE_FILES,
  resolveVoiceDir,
  verify,
  voiceManifest,
  voiceStatus,
  type VoiceFileSpec,
} from "./assets.ts";

function tmp(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "voice-assets-"));
}

/** Lay out a directory as fetch-voice.sh would: marker + kept files for each archive, the file itself for plain pins. */
function lay(dir: string, files: readonly VoiceFileSpec[], skip: string[] = []): void {
  for (const f of files) {
    if (!f.archive) {
      if (skip.includes(f.relPath)) continue;
      fs.mkdirSync(path.dirname(path.join(dir, f.relPath)), { recursive: true });
      fs.writeFileSync(path.join(dir, f.relPath), Buffer.alloc(f.size, 1));
      continue;
    }
    const root = path.join(dir, f.relPath);
    fs.mkdirSync(root, { recursive: true });
    fs.writeFileSync(path.join(root, PIN_MARKER), `${f.sha256} ${f.size}\n`);
    for (const k of f.archive.keep) {
      if (skip.includes(`${f.relPath}/${k}`)) continue;
      if (k.endsWith("/")) {
        fs.mkdirSync(path.join(root, k), { recursive: true });
        fs.writeFileSync(path.join(root, k, "x"), "x");
      } else {
        fs.mkdirSync(path.dirname(path.join(root, k)), { recursive: true });
        fs.writeFileSync(path.join(root, k), "x");
      }
    }
  }
}

test("pins: every entry has a group, https url, size, 64-hex sha256 and licence; no guessed hash", () => {
  assert.ok(VOICE_FILES.length >= 4);
  for (const f of VOICE_FILES) {
    assert.match(f.group, /^(engine|stt|web)$/);
    assert.match(f.url, /^https:\/\//);
    assert.ok(f.size > 0);
    assert.match(f.sha256, /^[0-9a-f]{64}$/);
    assert.ok(f.licence.length > 0);
    assert.ok(f.archive, `${f.relPath} is an archive pin`);
    assert.ok(f.archive.keep.length > 0);
  }
  for (const g of ["engine", "stt", "web"]) assert.ok(VOICE_FILES.some((f) => f.group === g), `group ${g}`);
  const rels = VOICE_FILES.map((f) => f.relPath);
  assert.equal(new Set(rels).size, rels.length, "relPaths are unique");
});

test("pins: engine is a pinned sherpa-onnx version written in the url", () => {
  const e = VOICE_FILES.find((f) => f.group === "engine")!;
  assert.match(e.url, /registry\.npmjs\.org\/sherpa-onnx\/-\/sherpa-onnx-\d+\.\d+\.\d+\.tgz$/);
  assert.equal(e.archive!.kind, "tgz");
  assert.ok(e.archive!.keep.includes("sherpa-onnx-wasm-nodejs.wasm"));
});

test("manifest: one TSV line per pin: group, relPath, size, sha256, url, kind, keep", () => {
  const lines = voiceManifest();
  assert.equal(lines.length, VOICE_FILES.length);
  const f = VOICE_FILES[0]!;
  const cols = lines[0]!.split("\t");
  assert.equal(cols.length, 7);
  assert.equal(cols[0], f.group);
  assert.equal(cols[1], f.relPath);
  assert.equal(cols[2], String(f.size));
  assert.equal(cols[3], f.sha256);
  assert.equal(cols[4], f.url);
  assert.equal(cols[5], f.archive!.kind);
  assert.equal(cols[6], f.archive!.keep.join(","));
});

test("manifest: a base url replaces the host and keeps the file name", () => {
  const lines = voiceManifest("file:///srv/fx/");
  for (let i = 0; i < lines.length; i++) {
    const cols = lines[i]!.split("\t");
    assert.equal(cols[4], `file:///srv/fx/${path.posix.basename(VOICE_FILES[i]!.url)}`);
  }
});

test("manifest: no field is empty (bash read would collapse empty tab fields)", () => {
  for (const l of voiceManifest()) for (const c of l.split("\t")) assert.ok(c.length > 0);
});

test("resolveVoiceDir: TRELLIS_VOICE_DIR wins", () => {
  assert.equal(resolveVoiceDir({ TRELLIS_VOICE_DIR: "/x/voice", TRELLIS_AUX_STATE: "/s" }), "/x/voice");
});

test("resolveVoiceDir: else <aux state>/voice", () => {
  assert.equal(resolveVoiceDir({ TRELLIS_AUX_STATE: "/s/state" }), path.join("/s/state", "voice"));
});

test("resolveVoiceDir: blank values are ignored and the platform default state dir is used", () => {
  const d = resolveVoiceDir({ TRELLIS_VOICE_DIR: "  ", TRELLIS_AUX_STATE: "" }, { platform: "linux", exists: () => false, holdsFile: () => false });
  assert.equal(d, path.join("/var/lib/trellis/auxiliary/state", "voice"));
});

test("ax6: linux default voice folder: the new one, or the old one while the new one holds no file", () => {
  const now = "/var/lib/trellis/auxiliary/state";
  const old = "/var/lib/trellis/aux/state";
  const cases: [what: string, there: string[], filled: string[], want: string][] = [
    ["nothing on disk", [], [], now],
    ["only the old one", [old], [old], old],
    ["the new one is empty", [now, old], [old], old],
    ["the new one holds a file", [now, old], [now, old], now],
  ];
  for (const [what, there, filled, want] of cases) {
    const disk = { exists: (p: string) => there.includes(p), holdsFile: (d: string) => filled.includes(d) };
    assert.equal(resolveVoiceDir({}, { platform: "linux", ...disk }), path.join(want, "voice"), what);
  }
  const full = { exists: () => true, holdsFile: () => true };
  assert.equal(resolveVoiceDir({ TRELLIS_VOICE_DIR: "/my/voice" }, { platform: "linux", ...full }), "/my/voice", "TRELLIS_VOICE_DIR wins");
  assert.equal(resolveVoiceDir({ TRELLIS_AUX_STATE: "/my/state" }, { platform: "linux", ...full }), path.join("/my/state", "voice"), "TRELLIS_AUX_STATE wins");
});

test("ax6: win32 default voice folder, on a real disk: the new one, or the old one while the new one holds no file", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ax6-"));
  try {
    const now = path.join(tmp, "Trellis", "auxstate");
    const old = path.join(tmp, "Trellis", "aux", "state");
    const got = () => resolveVoiceDir({ ProgramData: tmp }, { platform: "win32" });
    assert.equal(got(), path.join(now, "voice"), "nothing on disk");
    fs.mkdirSync(old, { recursive: true });
    assert.equal(got(), path.join(old, "voice"), "only the old one");
    fs.mkdirSync(path.join(now, "sub"), { recursive: true });
    assert.equal(got(), path.join(old, "voice"), "the new one has only an empty folder in it");
    fs.writeFileSync(path.join(now, "sub", "x"), "x");
    assert.equal(got(), path.join(now, "voice"), "the new one has a file in a folder");
    const none = { exists: () => false, holdsFile: () => false };
    assert.equal(resolveVoiceDir({}, { platform: "win32", ...none }), path.join(path.join("C:\\ProgramData", "Trellis", "auxstate"), "voice"), "no ProgramData variable");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("voiceStatus: complete folder is available", () => {
  const d = tmp();
  lay(d, VOICE_FILES);
  const s = voiceStatus(d);
  assert.deepEqual(s, { available: true, engine: true, stt: true, tts: false, web: true, missing: [] });
});

test("voiceStatus: empty or missing folder reports everything missing", () => {
  const s = voiceStatus(path.join(tmp(), "nope"));
  assert.equal(s.available, false);
  assert.equal(s.stt, false);
  assert.equal(s.missing.length, VOICE_FILES.length);
});

test("voiceStatus: one file missing turns off only its group and names it", () => {
  const d = tmp();
  const stt = VOICE_FILES.find((f) => f.group === "stt")!;
  const key = stt.archive!.keep.find((k) => !k.endsWith("/"))!;
  lay(d, VOICE_FILES, [`${stt.relPath}/${key}`]);
  const s = voiceStatus(d);
  assert.equal(s.available, false);
  assert.equal(s.stt, false);
  assert.equal(s.engine, true);
  assert.equal(s.web, true);
  assert.deepEqual(s.missing, [`${stt.relPath}/${key}`]);
});

test("voiceStatus: wrong size (marker or plain file) counts as missing", () => {
  const d = tmp();
  lay(d, VOICE_FILES);
  const stt = VOICE_FILES.find((f) => f.group === "stt")!;
  fs.writeFileSync(path.join(d, stt.relPath, PIN_MARKER), `${stt.sha256} ${stt.size + 1}\n`);
  const s = voiceStatus(d);
  assert.equal(s.stt, false);
  assert.deepEqual(s.missing, [stt.relPath]);

  const plain: VoiceFileSpec[] = [
    { group: "web", relPath: "web/a.bin", url: "https://x/a.bin", size: 10, sha256: "0".repeat(64), licence: "MIT" },
  ];
  const d2 = tmp();
  fs.mkdirSync(path.join(d2, "web"));
  fs.writeFileSync(path.join(d2, "web/a.bin"), Buffer.alloc(9));
  assert.deepEqual(voiceStatus(d2, plain).missing, ["web/a.bin"]);
  fs.writeFileSync(path.join(d2, "web/a.bin"), Buffer.alloc(10));
  assert.deepEqual(voiceStatus(d2, plain).missing, []);
  assert.equal(voiceStatus(d2, plain).web, true);
});

test("voiceStatus: a marker for a different pin (older version) is not accepted", () => {
  const d = tmp();
  lay(d, VOICE_FILES);
  const e = VOICE_FILES.find((f) => f.group === "engine")!;
  fs.writeFileSync(path.join(d, e.relPath, PIN_MARKER), `${"a".repeat(64)} ${e.size}\n`);
  assert.equal(voiceStatus(d).engine, false);
});

test("verify: plain file checks sha256 on demand", () => {
  const d = tmp();
  const body = Buffer.from("hello voice");
  const spec: VoiceFileSpec[] = [
    {
      group: "web",
      relPath: "web/a.bin",
      url: "https://x/a.bin",
      size: body.length,
      sha256: crypto.createHash("sha256").update(body).digest("hex"),
      licence: "MIT",
    },
  ];
  fs.mkdirSync(path.join(d, "web"));
  fs.writeFileSync(path.join(d, "web/a.bin"), body);
  assert.deepEqual(verify(d, spec), { ok: true, problems: [] });
  fs.writeFileSync(path.join(d, "web/a.bin"), Buffer.from("hello voicX"));
  const r = verify(d, spec);
  assert.equal(r.ok, false);
  assert.match(r.problems[0]!, /web\/a\.bin.*sha256/);
});

test("verify: archive pins pass with the right marker and fail with a wrong one or a missing kept file", () => {
  const d = tmp();
  lay(d, VOICE_FILES);
  assert.deepEqual(verify(d), { ok: true, problems: [] });
  const w = VOICE_FILES.find((f) => f.group === "web")!;
  fs.writeFileSync(path.join(d, w.relPath, PIN_MARKER), `${"b".repeat(64)} ${w.size}\n`);
  const r = verify(d);
  assert.equal(r.ok, false);
  assert.match(r.problems.join("\n"), new RegExp(w.relPath));
});
