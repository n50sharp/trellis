// Pull curated fleet memory by version (spec 011 design decision 4; docs/spec/03-architecture.md 6.6, PRD E13-S03).
// pull() sends memory.pull {since_version}; apply(items) is called from the memory.items delivery.
import type { NodeDb } from "./db.ts";
import { estimateTokens, splitChunks } from "./text.ts";

export interface FleetItem {
  item_id: string;
  version: number;
  kind: string;
  text?: string;
  skill?: unknown;
  proposal_id?: string;
  approved_by?: string;
  valid_from?: string;
  supersedes?: string;
  [k: string]: unknown;
}

export interface FleetStore {
  sinceVersion(): number;
  setSinceVersion(v: number): void;
  /** Idempotent by item_id + version; returns false when already stored. */
  put(item: FleetItem): boolean;
}

export type FleetHandler = (item: FleetItem) => void | Promise<void>;

export interface FleetPull {
  pull(): Promise<void>;
  apply(msg: { version: number; items: FleetItem[]; more?: boolean } | FleetItem[], version?: number): Promise<number>;
}

const CURSOR = "fleet_pull";

/** FleetStore over node.db: items land in memory_items (scope fleet, fleet_version) and chunks; version in projection_cursor. */
export function nodeDbFleetStore(db: NodeDb): FleetStore {
  return {
    sinceVersion: () => db.cursor(CURSOR),
    setSinceVersion: (v) => db.setCursor(v, CURSOR),
    put(item) {
      const text = item.text ?? (item.skill !== undefined ? JSON.stringify(item.skill) : "");
      return db.tx(() => {
        const old = db.stmt("SELECT fleet_version FROM memory_items WHERE item_id = ?").get(item.item_id) as
          | { fleet_version: number | null }
          | undefined;
        if (old !== undefined && (old.fleet_version ?? -1) >= item.version) return false;
        const from = item.valid_from ?? new Date(0).toISOString();
        const events = JSON.stringify(item.proposal_id !== undefined ? [item.proposal_id] : []);
        db.stmt(
          "INSERT INTO memory_items(item_id, agent_id, scope, project, sensitivity, text, importance, valid_from, " +
            "supersedes, source_event_ids, fleet_version, event_ids) VALUES (?, NULL, 'fleet', NULL, 'internal', ?, 0.5, ?, ?, ?, ?, ?) " +
            "ON CONFLICT(item_id) DO UPDATE SET text = excluded.text, valid_from = excluded.valid_from, " +
            "supersedes = excluded.supersedes, source_event_ids = excluded.source_event_ids, fleet_version = excluded.fleet_version",
        ).run(item.item_id, text, from, item.supersedes ?? null, events, item.version, events);
        if (item.supersedes !== undefined) {
          db.stmt("UPDATE memory_items SET valid_to = ?, close_reason = 'superseded by fleet item' WHERE item_id = ? AND valid_to IS NULL").run(
            from,
            item.supersedes,
          );
        }
        const olds = db.stmt("SELECT chunk_id FROM chunks WHERE source = 'item' AND source_id = ?").all(item.item_id) as {
          chunk_id: string;
        }[];
        if (olds.length > 0) {
          db.embeddings.deleteChunksSync(olds.map((o) => o.chunk_id));
          db.stmt("DELETE FROM chunks WHERE source = 'item' AND source_id = ?").run(item.item_id);
        }
        const ins = db.stmt(
          "INSERT INTO chunks(chunk_id, source, source_id, part, text, tokens, agent_id, ts, kind, sensitivity) " +
            "VALUES (?, 'item', ?, ?, ?, ?, NULL, ?, 'fleet', 'internal')",
        );
        splitChunks(text).forEach((part, i) => ins.run(`it:${item.item_id}:${i}`, item.item_id, i, part, estimateTokens(part), from));
        return true;
      });
    },
  };
}

export function createFleetPull(deps: {
  send: (msg: { kind: "memory.pull"; payload: { since_version: number } }) => Promise<unknown> | unknown;
  store: FleetStore;
  handlers?: Record<string, FleetHandler>;
  now: () => number;
}): FleetPull {
  return {
    async pull() {
      await deps.send({ kind: "memory.pull", payload: { since_version: deps.store.sinceVersion() } });
    },
    async apply(msg, version) {
      const items = Array.isArray(msg) ? msg : msg.items;
      let max = version ?? (Array.isArray(msg) ? 0 : msg.version);
      let applied = 0;
      for (const item of items) {
        const handler = deps.handlers?.[item.kind];
        if (handler !== undefined) {
          await handler(item);
          applied++;
        } else if (deps.store.put(item)) applied++;
        if (item.version > max) max = item.version;
      }
      if (max > deps.store.sinceVersion()) deps.store.setSinceVersion(max);
      return applied;
    },
  };
}
