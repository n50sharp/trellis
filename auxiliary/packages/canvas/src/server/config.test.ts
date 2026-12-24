// Tests for the canvas settings: the default settings folder and the file the socket is read from
// (docs/v1.5.0/ax13-linux-folders.md 5.2 and 5.9).
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { readCanvasSocketFromAuxConfig, resolveAuxConfigDir } from "./config.ts";

test("ax6: linux default settings folder: the new one, or the old one while the new one holds no file", () => {
  const now = "/etc/trellis/auxiliary";
  const old = "/etc/trellis/aux";
  const cases: [what: string, there: string[], filled: string[], want: string][] = [
    ["nothing on disk", [], [], now],
    ["only the old one", [old], [old], old],
    ["the new one is empty", [now, old], [old], old],
    ["the new one holds a file", [now, old], [now, old], now],
  ];
  for (const [what, there, filled, want] of cases) {
    const disk = { exists: (p: string) => there.includes(p), holdsFile: (d: string) => filled.includes(d) };
    assert.equal(resolveAuxConfigDir(undefined, { env: {}, platform: "linux", ...disk }), want, what);
  }
  const full = { exists: () => true, holdsFile: () => true };
  const mine = { platform: "linux" as const, env: { TRELLIS_AUX_CONFIG: "/from/env" }, ...full };
  assert.equal(resolveAuxConfigDir("/from/arg", mine), "/from/arg", "the argument wins");
  assert.equal(resolveAuxConfigDir(undefined, mine), "/from/env", "then the variable");
});

test("ax6: win32 default settings folder, on a real disk: the new one, or the old one while the new one holds no file", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ax6-"));
  try {
    const now = path.join(tmp, "Trellis", "auxconf");
    const old = path.join(tmp, "Trellis", "config", "aux");
    const got = () => resolveAuxConfigDir(undefined, { env: { ProgramData: tmp }, platform: "win32" });
    assert.equal(got(), now, "nothing on disk");
    fs.mkdirSync(old, { recursive: true });
    assert.equal(got(), old, "only the old one");
    fs.mkdirSync(path.join(now, "sub"), { recursive: true });
    assert.equal(got(), old, "the new one has only an empty folder in it");
    fs.writeFileSync(path.join(now, "sub", "x"), "x");
    assert.equal(got(), now, "the new one has a file in a folder");
    const none = { exists: () => false, holdsFile: () => false };
    assert.equal(resolveAuxConfigDir(undefined, { env: {}, platform: "win32", ...none }), path.join("C:\\ProgramData", "Trellis", "auxconf"), "no ProgramData variable");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("ax6: the canvas socket is read from auxiliary.toml, else from aux.toml", () => {
  const cases: [what: string, files: string[], want: string | undefined][] = [
    ["neither", [], undefined],
    ["only the old one", ["aux.toml"], "/run/aux.toml.sock"],
    ["only the new one", ["auxiliary.toml"], "/run/auxiliary.toml.sock"],
    ["both", ["aux.toml", "auxiliary.toml"], "/run/auxiliary.toml.sock"],
  ];
  for (const [what, files, want] of cases) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ax6-"));
    try {
      for (const f of files) fs.writeFileSync(path.join(dir, f), `[canvas]\nsocket = "/run/${f}.sock"\n`);
      assert.equal(readCanvasSocketFromAuxConfig(dir), want, what);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});
