// D64 (Kheira v1.0.1): the browser add-on's pairing is kept on this machine so a Kheira restart or update does not unpair it.
// A file in the node's existing state folder holds, per pairing, a short session id, a SHA-256 of the session secret (never the
// secret itself) and when the browser was last seen. The file is written whole (temp file, then rename) and is readable by the
// owner account only (mode 0600; on Windows the state folder's own access rules apply, as for the node's other state files).
import { createHash, randomBytes } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";

export interface PairingRecord {
  /** The 6-hex session id (part of every pane id of this pairing, so it stays the same across a restart). */
  sid: string;
  /** SHA-256 hex of the session token the add-on holds. */
  hash: string;
  /** Epoch ms of the last time the browser was connected or active. */
  last_seen: number;
}

export interface PairingStore {
  load(): PairingRecord[];
  /** Replaces what is stored with `records`. May throw; the caller reports it and carries on in memory. */
  save(records: PairingRecord[]): void;
}

export const PAIRING_FILE = "browser-pairing.json";

export const hashToken = (token: string): string => createHash("sha256").update(token, "utf8").digest("hex");

const SID = /^[0-9a-f]{6}$/;
const HASH = /^[0-9a-f]{64}$/;

function valid(r: unknown): r is PairingRecord {
  if (!r || typeof r !== "object") return false;
  const o = r as Record<string, unknown>;
  return typeof o.sid === "string" && SID.test(o.sid) && typeof o.hash === "string" && HASH.test(o.hash) && typeof o.last_seen === "number" && Number.isFinite(o.last_seen);
}

/** The pairings in a JSON file; a missing, damaged or hand-edited file gives what is valid in it (never throws). */
export function createFilePairingStore(file: string): PairingStore {
  return {
    load() {
      try {
        const v = JSON.parse(readFileSync(file, "utf8")) as unknown;
        const rows = v && typeof v === "object" && !Array.isArray(v) ? (v as { pairings?: unknown }).pairings : undefined;
        return Array.isArray(rows) ? rows.filter(valid).map((r) => ({ sid: r.sid, hash: r.hash, last_seen: r.last_seen })) : [];
      } catch {
        return [];
      }
    },
    save(records) {
      mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
      const tmp = `${file}.${randomBytes(4).toString("hex")}.tmp`;
      try {
        writeFileSync(tmp, JSON.stringify({ version: 1, pairings: records.map((r) => ({ sid: r.sid, hash: r.hash, last_seen: r.last_seen })) }), { mode: 0o600 });
        try {
          chmodSync(tmp, 0o600);
        } catch {
          /* a file system with no modes (Windows): the folder's own access rules apply */
        }
        renameSync(tmp, file);
      } catch (e) {
        try {
          unlinkSync(tmp);
        } catch {
          /* nothing to clean */
        }
        throw e;
      }
    },
  };
}

/** Keeps the pairings in memory (tests, and a node with no state folder). */
export function createMemoryPairingStore(initial: PairingRecord[] = []): PairingStore & { records(): PairingRecord[] } {
  let rows = initial.map((r) => ({ ...r }));
  return {
    load: () => rows.map((r) => ({ ...r })),
    save: (records) => {
      rows = records.map((r) => ({ ...r }));
    },
    records: () => rows.map((r) => ({ ...r })),
  };
}
