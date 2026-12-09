// Fleet memory wiring (spec 011 design decision 4, T140).
// Overlord: intakes memory.propose (accept or reject with a reason) into the versioned fleet.db store and answers
// memory.pull with memory.items. Minion: receives memory.items, applies each item to a registered handler by item
// kind, keeps since_version in node.db, pulls once at start and on pullNow().
// v1.1.0 C1 stall fix (docs/78-v110-design.md section 1 M4 "Stall fix", section 2 C1): an item whose kind has no
// handler, or whose handler failed MAX_TRIES times, goes to node.db fleet_pull_skipped and the cursor moves on;
// registerHandler(kind) replays that kind's skipped rows.
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

import { FleetMemoryStore } from "../../fleet/src/fleetmem/store.ts";
import { intakeMemoryProposal } from "../../fleet/src/fleetmem/intake.ts";
import { serveMemoryPull } from "../../fleet/src/fleetmem/serve.ts";

export type Disposer = () => void | Promise<void>;

/** The slice of the aux-node FleetCorePort this wiring uses. */
export interface FleetMemoryPort {
  hello?(): Promise<{ role: string }>;
  call<T = unknown>(method: string, params?: unknown): Promise<T>;
  subscribe(kinds: string[], cb: (d: { from?: string; envelope: { kind: string; sender?: string; payload?: unknown } }) => void): () => void;
  ledgerAppend?(events: { kind: string; payload: Record<string, unknown>; sensitivity?: string }[]): Promise<unknown>;
}

export interface FleetMemoryDeps {
  /** fleet.send / fleet.subscribe of the local core (the FleetCorePort). */
  port: unknown;
  stateDir?: string;
  onError?: (err: unknown) => void;
  /** "overlord" wires the intake side; anything else the minion side. Default: asked from port.hello(). */
  role?: string;
  /** Overlord: the store (default: fleet.db under stateDir). */
  store?: FleetMemoryStore;
}

/** A handler that throws keeps the cursor below its item (retried on the next pull) this many times, then the item is skipped. */
export const MAX_TRIES = 3;

export type MemoryItemHandler = (item: unknown) => void | Promise<void>;

export interface FleetMemoryHandle {
  dispose: Disposer;
  /** Item handlers by item kind ("skill"), registered by wire_changes_minion.ts (T147). */
  registerHandler(kind: string, fn: MemoryItemHandler): void;
  pullNow(): Promise<void>;
}

interface ItemsMessage {
  version?: number;
  more?: boolean;
  items?: { kind: string; version: number }[];
}

function dbPath(stateDir: string | undefined, name: string): string {
  if (!stateDir) return ":memory:";
  fs.mkdirSync(stateDir, { recursive: true });
  return path.join(stateDir, name);
}

export function wireFleetMemory(deps: FleetMemoryDeps): FleetMemoryHandle {
  const port = deps.port as FleetMemoryPort;
  const onError = deps.onError ?? (() => {});
  const handlers = new Map<string, MemoryItemHandler>();
  let disposers: Disposer[] = [];
  let disposed = false;
  let sinceVersion = 0;
  let nodeDb: DatabaseSync | undefined;
  let ready: Promise<void> = Promise.resolve();
  let isOverlord = false;

  const send = (msg: { kind: string; to?: string; payload: unknown }) => port.call("fleet.send", msg);

  const startOverlord = (): void => {
    const store = deps.store ?? new FleetMemoryStore(dbPath(deps.stateDir, "fleet.db"));
    const append = (events: { kind: string; payload: Record<string, unknown>; sensitivity?: string }[]) =>
      port.ledgerAppend ? port.ledgerAppend(events) : Promise.resolve();
    const unsub = port.subscribe(["memory.propose", "memory.pull"], (d) => {
      const run =
        d.envelope.kind === "memory.propose"
          ? intakeMemoryProposal({ store, append }, d)
          : serveMemoryPull({ store, fleet: { send } }, d);
      run.catch(onError);
    });
    disposers.push(unsub);
    if (!deps.store) disposers.push(() => store.db.close());
  };

  const loadSince = (): void => {
    nodeDb = new DatabaseSync(dbPath(deps.stateDir, "node.db"));
    nodeDb.exec("CREATE TABLE IF NOT EXISTS fleet_pull_state (k TEXT PRIMARY KEY, v INTEGER NOT NULL)");
    // reason: "no handler" | "failed" (both replayed by registerHandler) | "retry" (above the cursor, counting tries)
    nodeDb.exec("CREATE TABLE IF NOT EXISTS fleet_pull_skipped (version INTEGER PRIMARY KEY, kind TEXT, reason TEXT, tries INTEGER)");
    const r = nodeDb.prepare("SELECT v FROM fleet_pull_state WHERE k = 'since_version'").get() as { v: number } | undefined;
    sinceVersion = r?.v ?? 0;
  };
  const saveSince = (v: number): void => {
    sinceVersion = v;
    nodeDb?.prepare("INSERT INTO fleet_pull_state (k, v) VALUES ('since_version', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v").run(v);
  };

  type SkippedRow = { version: number; kind: string; reason: string; tries: number };
  const skippedRow = (v: number): SkippedRow | undefined =>
    nodeDb?.prepare("SELECT version, kind, reason, tries FROM fleet_pull_skipped WHERE version = ?").get(v) as SkippedRow | undefined;
  const putSkipped = (v: number, kind: string, reason: string, tries: number): void => {
    nodeDb
      ?.prepare(
        "INSERT INTO fleet_pull_skipped (version, kind, reason, tries) VALUES (?, ?, ?, ?) " +
          "ON CONFLICT(version) DO UPDATE SET kind = excluded.kind, reason = excluded.reason, tries = excluded.tries",
      )
      .run(v, kind, reason, tries);
  };
  const dropSkipped = (v: number): void => void nodeDb?.prepare("DELETE FROM fleet_pull_skipped WHERE version = ?").run(v);
  /** Lowest skipped version at or below the cursor, above `after`, whose kind now has a handler. */
  const nextReplay = (after: number, kinds: string[]): number | undefined => {
    if (!nodeDb || kinds.length === 0) return undefined;
    const r = nodeDb
      .prepare(
        `SELECT MIN(version) AS v FROM fleet_pull_skipped WHERE reason != 'retry' AND version > ? AND version <= ? ` +
          `AND kind IN (${kinds.map(() => "?").join(", ")})`,
      )
      .get(after, sinceVersion, ...kinds) as { v: number | null } | undefined;
    return r?.v ?? undefined;
  };

  const pull = async (since = sinceVersion): Promise<void> => {
    await send({ kind: "memory.pull", payload: { since_version: since } });
  };

  let applying: Promise<void> = Promise.resolve();
  const apply = async (msg: ItemsMessage): Promise<void> => {
    const items = [...(msg.items ?? [])].sort((a, b) => a.version - b.version);
    for (const item of items) {
      const handler = handlers.get(item.kind);
      if (item.version <= sinceVersion) {
        // replay: only a skipped item whose kind has a handler now; a failure counts a try and never blocks
        const row = handler ? skippedRow(item.version) : undefined;
        if (!handler || !row || row.reason === "retry") continue;
        try {
          await handler(item);
          dropSkipped(item.version);
        } catch (err) {
          onError(err);
          putSkipped(item.version, item.kind, row.reason, row.tries + 1);
        }
        continue;
      }
      if (!handler) {
        // the handler may register later (registerHandler replays it); the cursor moves on past this item
        putSkipped(item.version, item.kind, "no handler", 0);
        saveSince(item.version);
        continue;
      }
      try {
        await handler(item);
      } catch (err) {
        onError(err);
        const tries = (skippedRow(item.version)?.tries ?? 0) + 1;
        if (tries < MAX_TRIES) {
          putSkipped(item.version, item.kind, "retry", tries);
          return; // keep since_version below this item so the next pull retries it
        }
        putSkipped(item.version, item.kind, "failed", tries); // one bad item cannot block all later ones
        saveSince(item.version);
        continue;
      }
      dropSkipped(item.version);
      saveSince(item.version);
    }
    if (!msg.more) return;
    // a replay page: carry on from its last item while skipped rows with a handler remain below the cursor
    const last = items.at(-1)?.version ?? sinceVersion;
    const replayLeft = last < sinceVersion && nextReplay(last, [...handlers.keys()]) !== undefined;
    await pull(replayLeft ? last : sinceVersion);
  };

  const startMinion = (): void => {
    loadSince();
    const unsub = port.subscribe(["memory.items"], (d) => {
      applying = applying.then(() => apply((d.envelope.payload ?? {}) as ItemsMessage)).catch(onError);
    });
    disposers.push(unsub, () => nodeDb?.close());
    pull().catch(onError);
  };

  // The minion side starts at construction: subscribes memory.items and pulls once.
  let minionStarted = false;
  const ensureMinion = async (): Promise<void> => {
    await ready;
    if (disposed || isOverlord || minionStarted) return;
    minionStarted = true;
    startMinion();
  };

  ready = (async () => {
    const role = deps.role ?? (port.hello ? (await port.hello()).role : "minion");
    if (disposed) return;
    isOverlord = role === "overlord";
    if (isOverlord) startOverlord();
    else if (!minionStarted) {
      minionStarted = true;
      startMinion();
    }
  })().catch(onError);

  return {
    async dispose() {
      disposed = true;
      await ready;
      await applying;
      for (const d of disposers) await d();
      disposers = [];
    },
    registerHandler(kind, fn) {
      handlers.set(kind, fn);
      // pull from min(skipped version of this kind) - 1 so its skipped items replay, else from the cursor
      void ensureMinion()
        .then(() => {
          if (!nodeDb || disposed) return undefined;
          const first = nextReplay(0, [kind]);
          return pull(first !== undefined ? first - 1 : sinceVersion);
        })
        .catch(onError);
    },
    async pullNow() {
      await ensureMinion();
      if (!disposed && !isOverlord) await pull();
    },
  };
}
