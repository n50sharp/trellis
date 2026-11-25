// Spec 015 design decision 6 (T198): the Mission setup fields systems, sub_objectives and roles.
// systems -> apps: an http(s) string is a web app, anything else (a folder path, an application name) a desktop app.
import type { AppRecord } from "./store.ts";

export interface MissionRole {
  name: string;
  does: string;
}

function slug(s: string): string {
  const v = s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  return v === "" ? "app" : v;
}

export function systemsToApps(systems: string[]): AppRecord[] {
  return systems.map((raw): AppRecord => {
    const s = raw.trim();
    if (/^https?:\/\//i.test(s)) {
      try {
        return new URL(s).origin;
      } catch {
        return s;
      }
    }
    return { app_id: slug(s), name: s, source: "desktop", command: s };
  });
}
