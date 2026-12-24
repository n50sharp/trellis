// Test helpers: temp agent homes, a fake ledger append, the Hermes fixtures. Not a test file itself.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { AppendEvent } from "./common.ts";

export const TESTDATA = path.join(path.dirname(fileURLToPath(import.meta.url)), "testdata");
export const FIXTURES = path.join(TESTDATA, "skills");

export function tempHome(prefix = "trellis-skills-"): string {
  return fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
}

export function rmrf(p: string): void {
  fs.rmSync(p, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}

/** A home with the two Hermes fixtures copied to <home>/skills/. */
export function homeWithFixtures(): string {
  const home = tempHome();
  fs.cpSync(FIXTURES, path.join(home, "skills"), { recursive: true });
  return home;
}

export interface FakeLedger {
  events: AppendEvent[];
  append(events: AppendEvent[]): Promise<unknown>;
  fail: boolean;
}

export function fakeLedger(): FakeLedger {
  const l: FakeLedger = {
    events: [],
    fail: false,
    async append(events) {
      if (l.fail) throw new Error("ledger unavailable");
      l.events.push(...events);
      return events.map((_, i) => ({ event_id: `ev-${l.events.length - events.length + i + 1}` }));
    },
  };
  return l;
}

/** Every file under `root` as relative path -> bytes (hex), for before/after comparisons. */
export function snapshotTree(root: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (d: string, rel: string) => {
    if (!fs.existsSync(d)) return;
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(path.join(d, e.name), r);
      else out[r] = fs.readFileSync(path.join(d, e.name)).toString("hex");
    }
  };
  walk(root, "");
  return out;
}

export const fixedNow = () => new Date("2026-11-21T12:00:00.000Z");
