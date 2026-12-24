// Tests for the canvas settings: the default settings folder and the file the socket is read from
// (docs/v1.5.0/ax13-linux-folders.md 5.2 and 5.9).
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { readCanvasSocketFromAuxConfig, resolveAuxConfigDir, resolveCanvasSocketPath } from "./config.ts";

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

function withCanvasDir(fn: (configDir: string) => void): void {
  const saved = process.env.TRELLIS_CANVAS_SOCKET;
  delete process.env.TRELLIS_CANVAS_SOCKET;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ax16-"));
  try {
    fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    if (saved === undefined) delete process.env.TRELLIS_CANVAS_SOCKET;
    else process.env.TRELLIS_CANVAS_SOCKET = saved;
  }
}

test("ax16: GUARD canvas socket in a given old folder stays there", { skip: process.platform === "win32" }, () => {
  withCanvasDir((configDir) => {
    const opts = { configDir, socketDir: "/run/trellis/aux" };
    assert.equal(resolveCanvasSocketPath(opts), "/run/trellis/aux/canvas.sock");
  });
});

test("ax16: linux default canvas socket is in /run/trellis/auxiliary", { skip: process.platform === "win32" }, () => {
  withCanvasDir((configDir) => {
    assert.equal(resolveCanvasSocketPath({ configDir }), "/run/trellis/auxiliary/canvas.sock");
  });
});

test("ax16: canvas socket order: argument, variable, settings file, socketDir", { skip: process.platform === "win32" }, () => {
  withCanvasDir((configDir) => {
    const opts = { configDir, socketDir: "/tmp/x16" };
    assert.equal(resolveCanvasSocketPath(opts), "/tmp/x16/canvas.sock");
    fs.writeFileSync(path.join(configDir, "auxiliary.toml"), '[canvas]\nsocket = "/tmp/file16.sock"\n');
    assert.equal(resolveCanvasSocketPath(opts), "/tmp/file16.sock");
    process.env.TRELLIS_CANVAS_SOCKET = "/tmp/env16.sock";
    assert.equal(resolveCanvasSocketPath(opts), "/tmp/env16.sock");
    assert.equal(resolveCanvasSocketPath({ ...opts, socketPath: "/tmp/arg16.sock" }), "/tmp/arg16.sock");
  });
});
