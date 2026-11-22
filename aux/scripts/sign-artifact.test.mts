// T079 (spec 007 design decision 16): tests for sign-artifact.mts, design 7.1 signature envelope.

import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { jcs, loadPrivateKey, loadTrust, main, rawPublic, signArtifact, verifyArtifact } from "./sign-artifact.mts";

const dir = mkdtempSync(join(tmpdir(), "sign-artifact-"));
after(() => rmSync(dir, { recursive: true, force: true }));

const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const pemPath = join(dir, "release.pem");
writeFileSync(pemPath, privateKey.export({ format: "pem", type: "pkcs8" }));
const pubB64 = rawPublic(publicKey).toString("base64");
const opts = { kind: "core", name: "trellisd-linux-amd64", version: "0.3.1", expires: "2099-01-01T00:00:00Z", keyId: "k1" };

function sink() {
  let s = "";
  return { write: (c: string) => ((s += c), true), get text() { return s; } } as unknown as NodeJS.WriteStream & { text: string };
}

test("jcs sorts members by UTF-16 code units and matches JSON.stringify for scalars", () => {
  assert.equal(jcs({ b: 1, a: "x\u2028\"", A: 0 }), '{"A":0,"a":"x\u2028\\"","b":1}');
  assert.throws(() => jcs({ a: 1.5 }));
});

test("sign then verify round trip, and the envelope has the 7.1 fields", () => {
  const art = Buffer.from("hello artifact");
  const meta = signArtifact(art, opts, privateKey);
  assert.deepEqual(Object.keys(meta), ["v", "kind", "name", "version", "sha256", "size", "expires", "signers"]);
  assert.match(meta.sha256, /^sha256:[0-9a-f]{64}$/);
  assert.equal(meta.size, art.length);
  assert.equal(Buffer.from(meta.signers[0].sig, "base64").length, 64);
  verifyArtifact(JSON.stringify(meta), art, loadTrust(pubB64));
  verifyArtifact(JSON.stringify(meta), art, loadTrust(JSON.stringify({ keys: { k1: pubB64 } })));
});

test("verify refuses a flipped byte, a wrong key, an unknown key id, an expired or extended envelope", () => {
  const art = Buffer.from("payload bytes");
  const meta = signArtifact(art, { ...opts, minCore: "0.3.0" }, privateKey);
  const trust = loadTrust(pubB64);
  const flipped = Buffer.from(art);
  flipped[3] ^= 0x01;
  assert.throws(() => verifyArtifact(JSON.stringify(meta), flipped, trust), /sha256 mismatch/);
  const other = rawPublic(generateKeyPairSync("ed25519").publicKey).toString("base64");
  assert.throws(() => verifyArtifact(JSON.stringify(meta), art, loadTrust(other)), /verification failed/);
  assert.throws(() => verifyArtifact(JSON.stringify(meta), art, loadTrust(JSON.stringify({ k2: pubB64 }))), /not in trust store/);
  assert.throws(() => verifyArtifact(JSON.stringify({ ...meta, version: "0.3.2" }), art, trust), /verification failed/);
  assert.throws(() => verifyArtifact(JSON.stringify({ ...meta, extra: 1 }), art, trust), /unknown artifact sig field/);
  assert.throws(() => verifyArtifact(JSON.stringify(meta), art, trust, new Date("2100-01-01T00:00:00Z")), /expired/);
});

test("raw seed and 64-byte Go key files load to the same key as PEM", () => {
  const der = privateKey.export({ format: "der", type: "pkcs8" });
  const seed = der.subarray(der.length - 32);
  const seedPath = join(dir, "seed.b64");
  writeFileSync(seedPath, seed.toString("base64") + "\n");
  const goPath = join(dir, "go.hex");
  writeFileSync(goPath, Buffer.concat([seed, rawPublic(publicKey)]).toString("hex"));
  for (const p of [seedPath, goPath, pemPath]) {
    const art = Buffer.from(p);
    verifyArtifact(JSON.stringify(signArtifact(art, opts, loadPrivateKey(p))), art, loadTrust(pubB64));
  }
  const bad = join(dir, "bad.hex");
  writeFileSync(bad, Buffer.concat([seed, Buffer.alloc(32)]).toString("hex"));
  assert.throws(() => loadPrivateKey(bad), /does not match/);
});

test("CLI sign writes <file>.sig.json without printing the key; verify and pubkey work", () => {
  const art = join(dir, "trellisd");
  writeFileSync(art, "binary\0bytes");
  const out = sink();
  const err = sink();
  const code = main(["sign", art, "--kind", "core", "--name", "trellisd-linux-amd64", "--version", "1.2.3", "--key-id", "k1", "--key-file", pemPath], out, err);
  assert.equal(code, 0, err.text);
  assert.ok(!out.text.includes("PRIVATE") && !err.text.includes("PRIVATE"));
  const meta = JSON.parse(readFileSync(art + ".sig.json", "utf8"));
  assert.match(meta.expires, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
  const pk = sink();
  assert.equal(main(["pubkey", "--key-file", pemPath], pk, sink()), 0);
  assert.equal(pk.text.trim(), pubB64);
  assert.equal(main(["verify", art, "--pub", pubB64], sink(), sink()), 0);
  writeFileSync(art, "binary\0bytez");
  const verr = sink();
  assert.equal(main(["verify", art, "--pub", pubB64], sink(), verr), 1);
  assert.match(verr.text, /mismatch/);
  assert.equal(main(["sign", art, "--kind", "nope", "--name", "n", "--version", "1", "--key-file", pemPath], sink(), sink()), 1);
  assert.equal(main(["bogus"], sink(), sink()), 2);
});
