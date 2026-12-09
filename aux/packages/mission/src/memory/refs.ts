// v1.1.0 C9 (docs/78-v110-design.md 1 M1 "Each row carries a stable id", 6.5): the refs the owner reads on the Memory page
// and says in chat, and the chat tools take (never a free-text match):
//   item:<item_id>                       a memory item
//   note:<agent>:<file>:<index>:<fp>     one notes entry; fp = the first 12 hex of the sha256 of the entry text
//   skill:<name>                         a skill
//   change:<job_id>                      a change made in the background (undo)
// Source (Hermes Agent v1.0, MIT, Copyright (c) Nous Research): agent/learning_graph.py memory_fingerprint / memory_node_id
// (the text is the identity, the index only the position) and agent/learning_mutations.py _parse_memory_id /
// _resolve_fingerprint / _locate_memory (a list that shifted under the owner still resolves to the entry they named; a ref
// whose text is gone is stale, never "the entry now at that index"). The fingerprint itself is skills/src/notes.ts entryKey
// (C8 already ported memory_fingerprint there: one copy).

import { entryKey, parseEntries } from "../../../skills/src/notes.ts";

export type NotesFileName = "memory" | "user";

export type MemoryRef =
  | { kind: "item"; item_id: string }
  | { kind: "note"; agent: string; file: NotesFileName; index: number; fp: string }
  | { kind: "skill"; name: string }
  | { kind: "change"; job_id: string };

/** Hermes memory_fingerprint: 12 hex of the sha256 of the (normalised, trimmed) entry text. */
export function noteFingerprint(entry: string): string {
  return entryKey(entry);
}

export const itemRef = (itemId: string): string => `item:${itemId}`;
export const skillRef = (name: string): string => `skill:${name}`;
export const changeRef = (jobId: string): string => `change:${jobId}`;

/** Hermes memory_node_id: position for the occurrence, text for identity. */
export function noteRef(agent: string, file: NotesFileName, index: number, entry: string): string {
  return `note:${agent}:${file}:${index}:${noteFingerprint(entry)}`;
}

const NOTE_RE = /^note:([a-z0-9][a-z0-9_-]{0,63}):(memory|user):(\d{1,6}):([0-9a-f]{12})$/;

/** Parses a ref; null when it is not one of the four shapes (the tools then answer "use a ref from the list"). */
export function parseRef(ref: unknown): MemoryRef | null {
  if (typeof ref !== "string") return null;
  const r = ref.trim();
  if (r.startsWith("item:")) {
    const id = r.slice(5);
    return /^[A-Za-z0-9._-]{1,128}$/.test(id) ? { kind: "item", item_id: id } : null;
  }
  if (r.startsWith("note:")) {
    const m = NOTE_RE.exec(r);
    return m ? { kind: "note", agent: m[1]!, file: m[2] as NotesFileName, index: Number(m[3]), fp: m[4]! } : null;
  }
  if (r.startsWith("skill:")) {
    const name = r.slice(6);
    return /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(name) ? { kind: "skill", name } : null;
  }
  if (r.startsWith("change:")) {
    const id = r.slice(7);
    return /^[A-Za-z0-9:._-]{1,160}$/.test(id) ? { kind: "change", job_id: id } : null;
  }
  return null;
}

/**
 * Hermes _resolve_fingerprint / _locate_memory: the index of the entry the ref names, or -1 when its text is gone (stale ref).
 * The entry at the ref's index is taken when its text still matches; otherwise the first entry with the same fingerprint
 * (an earlier entry was removed and the list shifted).
 */
export function locateNote(entries: readonly string[], ref: { index: number; fp: string }): number {
  const at = entries[ref.index];
  if (at !== undefined && noteFingerprint(at) === ref.fp) return ref.index;
  return entries.findIndex((e) => noteFingerprint(e) === ref.fp);
}

/** The entries of a notes file's text (skills/src/notes.ts parseEntries: the `§` line separates entries). */
export function notesEntries(text: string): string[] {
  return parseEntries(text);
}
