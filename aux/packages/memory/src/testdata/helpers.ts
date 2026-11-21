// Test helpers: a fake in-memory ledger (append + read, like core.v1 ledger.append / ledger.read) and temp dirs.

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generateUuidV7, type LedgerAppendEventInput, type LedgerAppendReceipt, type LedgerEvent } from "@trellis/aux-sdk";

export class FakeLedger {
  readonly events: LedgerEvent[] = [];
  clock = Date.parse("2026-11-01T00:00:00.000Z");
  reads = 0;
  failNextAppend = false;

  #ts(): string {
    this.clock += 1000;
    return new Date(this.clock).toISOString();
  }

  push(e: Partial<LedgerEvent> & { kind: string }): LedgerEvent {
    const seq = this.events.length + 1;
    const ev: LedgerEvent = {
      seq,
      event_id: e.event_id ?? generateUuidV7(),
      node_id: "node-test",
      ts: e.ts ?? this.#ts(),
      agent_id: e.agent_id ?? "a1",
      session_id: e.session_id ?? "s1",
      turn_id: null,
      kind: e.kind,
      principal: e.principal ?? "agent:a1",
      sensitivity: e.sensitivity ?? "internal",
      payload: e.payload ?? {},
      payload_hash: "sha256:" + "0".repeat(64),
      prev_hash: "sha256:" + "0".repeat(64),
      hash: "sha256:" + String(seq).padStart(64, "0"),
    };
    this.events.push(ev);
    return ev;
  }

  userMsg(text: string, extra: Partial<LedgerEvent> = {}): LedgerEvent {
    return this.push({ kind: "user_msg", payload: { content: [{ type: "text", text }] }, ...extra });
  }

  assistantMsg(text: string, extra: Partial<LedgerEvent> = {}): LedgerEvent {
    return this.push({ kind: "assistant_msg", payload: { content: [{ type: "text", text }], model: "m" }, ...extra });
  }

  append = async (inputs: LedgerAppendEventInput[]): Promise<LedgerAppendReceipt[]> => {
    if (this.failNextAppend) {
      this.failNextAppend = false;
      throw new Error("ledger unavailable");
    }
    return inputs.map((inp) => {
      const extra: Partial<LedgerEvent> & { kind: string } = {
        kind: inp.kind,
        sensitivity: inp.sensitivity,
        payload: inp.payload,
        agent_id: inp.agent_id ?? null,
        session_id: inp.session_id ?? null,
      };
      const ev = this.push(extra);
      return { event_id: ev.event_id, seq: ev.seq, hash: ev.hash, ts: ev.ts };
    });
  };

  read = async (fromSeq: number, limit: number): Promise<{ events: LedgerEvent[] }> => {
    this.reads++;
    return { events: this.events.filter((e) => e.seq >= fromSeq).slice(0, limit) };
  };
}

export async function tempDirOnly(t: { after: (fn: () => Promise<void> | void) => void }, prefix = "trellis-mem-"): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  return dir;
}

export const NOW = Date.parse("2026-11-20T12:00:00.000Z");

import { openNodeDb, type NodeDb } from "../db.ts";

export interface Fixture {
  dir: string;
  path: string;
  ledger: FakeLedger;
  db: NodeDb;
  open(vectors?: boolean): NodeDb;
}

/** Temp dir + node.db + fake ledger; every db opened through it is closed before the dir is removed. */
export async function fixture(
  t: { after: (fn: () => Promise<void> | void) => void },
  opts: { vectors?: boolean } = {},
): Promise<Fixture> {
  const dir = await mkdtemp(join(tmpdir(), "trellis-mem-"));
  const path = join(dir, "node.db");
  const opened: NodeDb[] = [];
  const open = (vectors = opts.vectors ?? true): NodeDb => {
    const db = openNodeDb(path, { vectors });
    opened.push(db);
    return db;
  };
  t.after(async () => {
    for (const db of opened) await db.close();
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  return { dir, path, ledger: new FakeLedger(), db: open(), open };
}
