// Rule drafts on disk (spec 013 design decision 2, E10-S02): saved drafts are not live until published.
import fs from "node:fs";
import path from "node:path";
import type { Draft, RuleRow } from "./model.ts";

export interface DraftSaveInput {
  rows: RuleRow[];
  raw: string;
  note?: string;
  by: string;
}

export interface Drafts {
  get(): Draft | null;
  put(d: Omit<Draft, "updated_at">): Draft;
  save(d: DraftSaveInput): Draft;
  clear(): void;
}

/** Store and load the unpublished rules draft under `<dir>/draft.json`. */
export function createDrafts(opts: { dir: string; now: () => Date }): Drafts {
  const filePath = path.join(opts.dir, "draft.json");

  function get(): Draft | null {
    try {
      const text = fs.readFileSync(filePath, "utf8");
      return JSON.parse(text) as Draft;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw err;
    }
  }

  function put(d: Omit<Draft, "updated_at">): Draft {
    const draft: Draft = {
      rows: d.rows,
      raw: d.raw,
      ...(d.note !== undefined ? { note: d.note } : {}),
      updated_by: d.updated_by,
      updated_at: opts.now().toISOString(),
    };
    fs.mkdirSync(opts.dir, { recursive: true });
    const tmpPath = path.join(opts.dir, `draft.json.tmp-${process.pid}`);
    fs.writeFileSync(tmpPath, JSON.stringify(draft, null, 2) + "\n", "utf8");
    fs.renameSync(tmpPath, filePath);
    return draft;
  }

  function save(d: DraftSaveInput): Draft {
    return put({
      rows: d.rows,
      raw: d.raw,
      ...(d.note !== undefined ? { note: d.note } : {}),
      updated_by: d.by,
    });
  }

  function clear(): void {
    fs.rmSync(filePath, { force: true });
  }

  return { get, put, save, clear };
}
