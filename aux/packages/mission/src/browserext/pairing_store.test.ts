// D64 (Kheira v1.0.1): the browser add-on's pairing is kept on this machine, so a Kheira restart or update does not unpair it.
// Real files in a temp dir. Only a hash of the session secret is stored, and the file is readable by the owner account only.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { createFilePairingStore, createMemoryPairingStore, hashToken } from "./pairing_store.ts";

const dir = (): string => mkdtempSync(path.join(tmpdir(), "pairing-"));
const rec = (n: number) => ({ sid: n.toString(16).padStart(6, "0"), hash: hashToken(`token-${n}`), last_seen: 1_000_000 + n });

test("D64: hashToken is a stable sha-256 hex that is not the token", () => {
  assert.match(hashToken("abc"), /^[0-9a-f]{64}$/);
  assert.equal(hashToken("abc"), hashToken("abc"));
  assert.notEqual(hashToken("abc"), hashToken("abd"));
  assert.equal(hashToken("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
});

test("D64: save then load returns the same records (a restart reads what was saved); a missing file is an empty list", () => {
  const f = path.join(dir(), "browser-pairing.json");
  const s = createFilePairingStore(f);
  assert.deepEqual(s.load(), []);
  s.save([rec(1), rec(2)]);
  assert.deepEqual(createFilePairingStore(f).load(), [rec(1), rec(2)]);
  s.save([]);
  assert.deepEqual(createFilePairingStore(f).load(), []);
});

test("D64: the file holds the hash only, never the session secret, and nobody but the owner can read it", () => {
  const d = dir();
  const f = path.join(d, "sub", "browser-pairing.json");
  createFilePairingStore(f).save([{ sid: "a1b2c3", hash: hashToken("SECRET-TOKEN-VALUE"), last_seen: 5 }]);
  const text = readFileSync(f, "utf8");
  assert.ok(!text.includes("SECRET-TOKEN-VALUE"));
  assert.ok(text.includes(hashToken("SECRET-TOKEN-VALUE")));
  if (process.platform !== "win32") assert.equal(statSync(f).mode & 0o777, 0o600, "owner read/write only");
});

test("D64: saving replaces the file whole and leaves no temp file behind", () => {
  const d = dir();
  const f = path.join(d, "browser-pairing.json");
  const s = createFilePairingStore(f);
  for (let i = 0; i < 5; i++) s.save([rec(i)]);
  assert.deepEqual(readdirSync(d), ["browser-pairing.json"]);
  assert.deepEqual(s.load(), [rec(4)]);
});

test("D64: a damaged or hand-edited file loads as what is valid in it (never throws, never trusts a bad row)", () => {
  const d = dir();
  const f = path.join(d, "browser-pairing.json");
  writeFileSync(f, "{ not json");
  assert.deepEqual(createFilePairingStore(f).load(), []);
  writeFileSync(f, JSON.stringify({ version: 1, pairings: [rec(1), { sid: "zz", hash: "nothex", last_seen: 1 }, { sid: "abcdef", hash: hashToken("x"), last_seen: "late" }, null, "x", rec(2)] }));
  assert.deepEqual(createFilePairingStore(f).load(), [rec(1), rec(2)]);
  writeFileSync(f, JSON.stringify([1, 2]));
  assert.deepEqual(createFilePairingStore(f).load(), []);
});

test("D64: the memory store keeps what it is given (for tests and for a node with no state folder)", () => {
  const m = createMemoryPairingStore([rec(1)]);
  assert.deepEqual(m.load(), [rec(1)]);
  m.save([rec(2)]);
  assert.deepEqual(m.load(), [rec(2)]);
  assert.deepEqual(m.records(), [rec(2)]);
});
