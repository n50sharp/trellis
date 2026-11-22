// T079 (spec 007 design decision 16, stories E24-S02 / E24-S06): detached artifact signatures.
// Format: docs/spec/05-design.md section 7.1 "Signature envelope for artifacts". The signed bytes are the
// RFC 8785 (JCS) form of every field except `signers`, exactly as core/internal/envelope SignArtifact and
// VerifyArtifact compute them. Node 26, no dependency: Ed25519 from node:crypto, JCS for the flat object.
//
//   node sign-artifact.mts sign <file> --kind K --name N --version V [--expires RFC3339] [--min-core V]
//                                 [--key-id ID] --key-file PATH [--out PATH]
//   node sign-artifact.mts verify <file> --pub KEY [--sig PATH] [--now RFC3339]
//   node sign-artifact.mts pubkey --key-file PATH
//
// The key file holds an Ed25519 private key as PKCS#8 PEM (`openssl genpkey -algorithm ed25519`) or as base64 or
// hex of the 32-byte seed or the 64-byte Go form (seed || public). It is read by path and never printed.
// --pub is a base64 raw public key, a file holding one (or SPKI PEM), or an owner-keys.json file
// ({"keys": {"<id>": "<base64>"}} or the bare map), as parsed by envelope.ParseOwnerKeys.

import { createHash, createPrivateKey, createPublicKey, sign as edSign, verify as edVerify } from "node:crypto";
import type { KeyObject } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export const KINDS = ["core", "platform", "aux", "t1", "policy", "gatepack", "metadata"] as const;
export const DEFAULT_KEY_ID = "owner-release-dev-2026";
const FIELDS = ["v", "kind", "name", "version", "sha256", "size", "min_core", "expires", "signers"];
const PKCS8_ED25519_PREFIX = Buffer.from("302e020100300506032b657004220420", "hex");
const SPKI_ED25519_PREFIX = Buffer.from("302a300506032b6570032100", "hex");

export interface Signer {
  key_id: string;
  sig: string;
}

export interface ArtifactSig {
  v: number;
  kind: string;
  name: string;
  version: string;
  sha256: string;
  size: number;
  min_core?: string;
  expires: string;
  signers: Signer[];
}

export class SignError extends Error {}

// jcs returns RFC 8785 canonical JSON for a flat object of strings and safe integers: members sorted by UTF-16
// code units (the default JS string order), strings and integers serialized as ECMAScript JSON.stringify does.
export function jcs(obj: Record<string, string | number>): string {
  const parts = Object.keys(obj)
    .sort()
    .map((k) => {
      const v = obj[k];
      if (typeof v === "number" && !Number.isSafeInteger(v)) throw new SignError(`jcs: ${k} is not a safe integer`);
      if (typeof v !== "number" && typeof v !== "string") throw new SignError(`jcs: ${k} is not flat`);
      return `${JSON.stringify(k)}:${JSON.stringify(v)}`;
    });
  return `{${parts.join(",")}}`;
}

function unsigned(meta: ArtifactSig): Record<string, string | number> {
  const out: Record<string, string | number> = {
    v: meta.v,
    kind: meta.kind,
    name: meta.name,
    version: meta.version,
    sha256: meta.sha256,
    size: meta.size,
    expires: meta.expires,
  };
  if (meta.min_core) out.min_core = meta.min_core; // Go: `json:"min_core,omitempty"`
  return out;
}

function decodeRaw(text: string): Buffer | null {
  const t = text.trim();
  if (/^[0-9a-fA-F]+$/.test(t) && (t.length === 64 || t.length === 128)) return Buffer.from(t, "hex");
  if (/^[A-Za-z0-9+/]+={0,2}$/.test(t)) {
    const b = Buffer.from(t, "base64");
    if (b.toString("base64") === t) return b;
  }
  return null;
}

export function loadPrivateKey(path: string): KeyObject {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    throw new SignError(`cannot read key file ${path}`);
  }
  if (text.includes("-----BEGIN")) {
    const key = createPrivateKey(text);
    if (key.asymmetricKeyType !== "ed25519") throw new SignError(`key file ${path} is not an Ed25519 key`);
    return key;
  }
  const raw = decodeRaw(text);
  if (!raw || (raw.length !== 32 && raw.length !== 64)) throw new SignError(`key file ${path} is not an Ed25519 key`);
  const key = createPrivateKey({ key: Buffer.concat([PKCS8_ED25519_PREFIX, raw.subarray(0, 32)]), format: "der", type: "pkcs8" });
  if (raw.length === 64 && !rawPublic(createPublicKey(key)).equals(raw.subarray(32))) {
    throw new SignError(`key file ${path}: public half does not match the seed`);
  }
  return key;
}

export function rawPublic(key: KeyObject): Buffer {
  return key.export({ format: "der", type: "spki" }).subarray(SPKI_ED25519_PREFIX.length);
}

function publicFromRaw(raw: Buffer): KeyObject {
  if (raw.length !== 32) throw new SignError("public key is not 32 bytes");
  return createPublicKey({ key: Buffer.concat([SPKI_ED25519_PREFIX, raw]), format: "der", type: "spki" });
}

// loadTrust returns key_id -> public key, or a single key under "" that every signer must match.
export function loadTrust(spec: string): Map<string, KeyObject> {
  const text = existsSync(spec) ? readFileSync(spec, "utf8") : spec;
  const trust = new Map<string, KeyObject>();
  if (text.trim().startsWith("{")) {
    const doc = JSON.parse(text);
    const keys: Record<string, unknown> = doc && typeof doc.keys === "object" && doc.keys ? doc.keys : doc;
    for (const [id, b64] of Object.entries(keys)) {
      const raw = typeof b64 === "string" ? decodeRaw(b64) : null;
      if (!id.trim() || !raw) throw new SignError(`owner keys: invalid ed25519 public key for "${id}"`);
      trust.set(id, publicFromRaw(raw));
    }
    if (trust.size === 0) throw new SignError("owner keys: no keys provided");
    return trust;
  }
  if (text.includes("-----BEGIN")) {
    trust.set("", createPublicKey(text));
    return trust;
  }
  const raw = decodeRaw(text);
  if (!raw) throw new SignError("--pub is not a base64 Ed25519 public key");
  trust.set("", publicFromRaw(raw));
  return trust;
}

export interface SignOptions {
  kind: string;
  name: string;
  version: string;
  expires: string;
  minCore?: string;
  keyId: string;
}

export function signArtifact(artifact: Buffer, opts: SignOptions, key: KeyObject): ArtifactSig {
  if (!(KINDS as readonly string[]).includes(opts.kind)) throw new SignError(`unknown kind "${opts.kind}"`);
  if (!opts.name || !opts.version || !opts.keyId) throw new SignError("name, version and key id are required");
  if (Number.isNaN(Date.parse(opts.expires)) || !/^\d{4}-\d\d-\d\dT.*(Z|[+-]\d\d:\d\d)$/.test(opts.expires)) {
    throw new SignError(`expires "${opts.expires}" is not RFC 3339`);
  }
  const meta: ArtifactSig = {
    v: 1,
    kind: opts.kind,
    name: opts.name,
    version: opts.version,
    sha256: "sha256:" + createHash("sha256").update(artifact).digest("hex"),
    size: artifact.length,
    ...(opts.minCore ? { min_core: opts.minCore } : {}),
    expires: opts.expires,
    signers: [],
  };
  const sig = edSign(null, Buffer.from(jcs(unsigned(meta)), "utf8"), key);
  meta.signers.push({ key_id: opts.keyId, sig: sig.toString("base64") });
  return meta;
}

// verifyArtifact mirrors envelope.VerifyArtifact: known fields only, v 1, size, sha256, expiry, and every signer
// verified by a trusted key.
export function verifyArtifact(sigText: string, artifact: Buffer, trust: Map<string, KeyObject>, now = new Date()): ArtifactSig {
  let meta: ArtifactSig;
  try {
    meta = JSON.parse(sigText);
  } catch {
    throw new SignError("malformed signature JSON");
  }
  if (!meta || typeof meta !== "object" || Array.isArray(meta)) throw new SignError("signature is not an object");
  for (const k of Object.keys(meta)) if (!FIELDS.includes(k)) throw new SignError(`unknown artifact sig field "${k}"`);
  if (meta.v !== 1) throw new SignError(`unknown version ${meta.v}`);
  if (meta.size !== artifact.length) throw new SignError(`size mismatch: got ${artifact.length}, want ${meta.size}`);
  const digest = "sha256:" + createHash("sha256").update(artifact).digest("hex");
  if (meta.sha256 !== digest) throw new SignError(`sha256 mismatch: got ${digest}, want ${meta.sha256}`);
  const exp = Date.parse(meta.expires);
  if (Number.isNaN(exp) || now.getTime() > exp) throw new SignError(`expired or invalid expires "${meta.expires}"`);
  if (!Array.isArray(meta.signers) || meta.signers.length === 0) throw new SignError("no signers present");
  const msg = Buffer.from(jcs(unsigned(meta)), "utf8");
  for (const s of meta.signers) {
    const pub = trust.get(s.key_id) ?? trust.get("");
    if (!pub) throw new SignError(`key_id "${s.key_id}" not in trust store`);
    const sig = Buffer.from(String(s.sig), "base64");
    if (sig.length !== 64 || sig.toString("base64") !== s.sig || !edVerify(null, msg, pub, sig)) {
      throw new SignError(`ed25519 verification failed for key_id "${s.key_id}"`);
    }
  }
  return meta;
}

function parseFlags(argv: string[]): { pos: string[]; flags: Map<string, string> } {
  const pos: string[] = [];
  const flags = new Map<string, string>();
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const eq = a.indexOf("=");
      if (eq > 0) flags.set(a.slice(2, eq), a.slice(eq + 1));
      else if (i + 1 < argv.length) flags.set(a.slice(2), argv[++i]);
      else throw new SignError(`flag ${a} needs a value`);
    } else pos.push(a);
  }
  return { pos, flags };
}

function need(flags: Map<string, string>, name: string): string {
  const v = flags.get(name);
  if (!v) throw new SignError(`--${name} is required`);
  return v;
}

const USAGE = `usage:
  sign-artifact.mts sign <file> --kind K --name N --version V [--expires RFC3339] [--min-core V] [--key-id ID] --key-file PATH [--out PATH]
  sign-artifact.mts verify <file> --pub KEY|FILE [--sig PATH] [--now RFC3339]
  sign-artifact.mts pubkey --key-file PATH`;

export function main(argv: string[], out = process.stdout, err = process.stderr): number {
  try {
    const [cmd, ...rest] = argv;
    const { pos, flags } = parseFlags(rest);
    if (cmd === "sign" && pos.length === 1) {
      const key = loadPrivateKey(need(flags, "key-file"));
      const expires = flags.get("expires") ?? new Date(Date.now() + 90 * 86400_000).toISOString().replace(/\.\d+Z$/, "Z");
      const meta = signArtifact(
        readFileSync(pos[0]),
        { kind: need(flags, "kind"), name: need(flags, "name"), version: need(flags, "version"), expires, minCore: flags.get("min-core"), keyId: flags.get("key-id") ?? DEFAULT_KEY_ID },
        key,
      );
      const dest = flags.get("out") ?? `${pos[0]}.sig.json`;
      writeFileSync(dest, JSON.stringify(meta, null, 2) + "\n");
      out.write(`signed ${pos[0]} -> ${dest} (kind ${meta.kind}, key_id ${meta.signers[0].key_id})\n`);
      return 0;
    }
    if (cmd === "verify" && pos.length === 1) {
      const sigPath = flags.get("sig") ?? `${pos[0]}.sig.json`;
      const now = flags.has("now") ? new Date(need(flags, "now")) : new Date();
      const meta = verifyArtifact(readFileSync(sigPath, "utf8"), readFileSync(pos[0]), loadTrust(need(flags, "pub")), now);
      out.write(`ok ${pos[0]} (kind ${meta.kind}, name ${meta.name}, version ${meta.version})\n`);
      return 0;
    }
    if (cmd === "pubkey" && pos.length === 0) {
      out.write(rawPublic(createPublicKey(loadPrivateKey(need(flags, "key-file")))).toString("base64") + "\n");
      return 0;
    }
    err.write(USAGE + "\n");
    return 2;
  } catch (e) {
    err.write(`sign-artifact: ${e instanceof Error ? e.message : String(e)}\n`);
    return 1;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  process.exitCode = main(process.argv.slice(2));
}
