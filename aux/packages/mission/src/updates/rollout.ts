// Update rollout, node by node (spec 013 design decision 6, scenario 5; PRD E25-S01 and E25-S03; tasks.md Contracts
// update.offer / update_offered / update_result). Release dirs are scripts/release.sh output: VERSION, <os>-<arch>/
// trellisd[.exe] (+ .sig.json) and aux-<os>-<arch>.tar (+ .sig.json). The overlord aux offers a signed release to one
// node at a time (the overlord itself last), then waits for that node's replicated update_result.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

type Call = (method: string, params?: unknown) => Promise<unknown>;

export interface ReleaseTarget { name: string; kind: "core" | "aux"; os: string; arch: string }
export interface Release { version: string; targets: ReleaseTarget[] }
export interface NodeUpdateStatus {
  node: string; os: string; arch: string; core_version: string; aux_version: string;
  on_target: boolean; phase?: string; error?: string;
}
export interface UpdateResultEvent { offer_id: string; version?: string; phase: string; kind?: string; error?: string }

export interface UpdateRollout {
  releases(): Release[];
  rollout(req: { version: string; nodes?: string[]; by?: string }): Promise<{ ok: boolean; offer_ids: string[]; error?: string }>;
  status(): Promise<{ releases: Release[]; target: string | null; nodes: NodeUpdateStatus[] }>;
  /** Feed a replicated update_result event (the wire file calls this for each one it sees). */
  feed(ev: UpdateResultEvent): void;
}

interface Artifact extends ReleaseTarget { file: string }

export function createRollout(opts: {
  call: Call;
  append: (kind: string, payload: unknown) => Promise<unknown>;
  releasesDir: string;
  now: () => Date;
  /** drain_s put in each offer (default 600) */
  drainS?: number;
  /** wait for a node's result (default 15 min) */
  timeoutMs?: number;
  /** largest object sent to a minion in one piece (default 16 MiB, under fleet.send_object's 64 MiB cap) */
  partBytes?: number;
}): UpdateRollout {
  const timeoutMs = opts.timeoutMs ?? 15 * 60_000;
  const waiters = new Map<string, (e: UpdateResultEvent) => void>();
  const phases = new Map<string, { phase?: string; error?: string }>();
  const offerNode = new Map<string, string>();
  let target: string | null = null;

  function artifacts(version: string): Artifact[] {
    const out: Artifact[] = [];
    let dirs: fs.Dirent[] = [];
    try { dirs = fs.readdirSync(opts.releasesDir, { withFileTypes: true }); } catch { return out; }
    for (const d of dirs) {
      if (!d.isDirectory()) continue;
      const root = path.join(opts.releasesDir, d.name);
      let v = d.name;
      try { v = fs.readFileSync(path.join(root, "VERSION"), "utf8").trim() || d.name; } catch { /* dir name */ }
      if (v !== version) continue;
      for (const e of fs.readdirSync(root, { withFileTypes: true })) {
        const aux = /^aux-([a-z0-9]+)-([a-z0-9_]+)\.tar$/.exec(e.name);
        if (e.isFile() && aux) out.push({ name: "aux", kind: "aux", os: aux[1]!, arch: aux[2]!, file: path.join(root, e.name) });
        const dir = /^([a-z0-9]+)-([a-z0-9_]+)$/.exec(e.name);
        if (e.isDirectory() && dir) {
          for (const bin of ["trellisd", "trellisd.exe"]) {
            const f = path.join(root, e.name, bin);
            if (fs.existsSync(f)) out.push({ name: "trellisd", kind: "core", os: dir[1]!, arch: dir[2]!, file: f });
          }
        }
      }
    }
    return out;
  }

  function releases(): Release[] {
    let dirs: fs.Dirent[] = [];
    try { dirs = fs.readdirSync(opts.releasesDir, { withFileTypes: true }); } catch { return []; }
    const byVersion = new Map<string, Release>();
    for (const d of dirs) {
      if (!d.isDirectory()) continue;
      let v = d.name;
      try { v = fs.readFileSync(path.join(opts.releasesDir, d.name, "VERSION"), "utf8").trim() || d.name; } catch { /* dir name */ }
      if (byVersion.has(v)) continue;
      byVersion.set(v, {
        version: v,
        targets: artifacts(v).map(({ name, kind, os, arch }) => ({ name, kind, os, arch })),
      });
    }
    return [...byVersion.values()].sort((a, b) => a.version.localeCompare(b.version, undefined, { numeric: true }));
  }

  async function nodeList(): Promise<{ self: string; nodes: NodeUpdateStatus[] }> {
    const st = ((await opts.call("fleet.status")) ?? {}) as Record<string, any>;
    const health = new Map<string, any>();
    for (const h of st["health"] ?? []) health.set(h.node_id ?? h.node, h);
    // an overlord's fleet.status carries no node_id or arch: core.hello names this node and its core version
    let hello: Record<string, any> = {};
    try { hello = ((await opts.call("core.hello", {})) ?? {}) as Record<string, any>; } catch { /* no hello */ }
    const self = (hello["node_id"] as string | undefined) ?? "";
    const selfArch = process.arch === "x64" ? "amd64" : process.arch;
    const nodes: NodeUpdateStatus[] = [];
    for (const n of st["nodes"] ?? []) {
      if (["revoked", "pending", "denied"].includes(n.state)) continue;
      const id = n.node_id as string;
      const info = health.get(id)?.info ?? {};
      const p = phases.get(id) ?? {};
      nodes.push({
        node: id,
        os: n.os ?? "",
        arch: n.arch ?? info.arch ?? (id === self ? selfArch : ""),
        core_version: info.core_version ?? n.core_version ?? (id === self ? hello["core_version"] ?? "" : ""),
        aux_version: info.aux_version ?? n.aux_version ?? "",
        on_target: false,
        ...(p.phase ? { phase: p.phase } : {}),
        ...(p.error ? { error: p.error } : {}),
      });
    }
    // the overlord is not in its own registry: add it from core.hello, last
    if (self && !nodes.some((n) => n.node === self)) {
      nodes.push({
        node: self,
        os: process.platform === "win32" ? "windows" : process.platform,
        arch: selfArch,
        core_version: (hello["core_version"] as string | undefined) ?? "",
        aux_version: (hello["aux_version"] as string | undefined) ?? "",
        on_target: false,
        ...(phases.get(self)?.phase ? { phase: phases.get(self)!.phase } : {}),
        ...(phases.get(self)?.error ? { error: phases.get(self)!.error } : {}),
      });
    }
    return { self, nodes };
  }

  function waitResult(offerId: string): Promise<UpdateResultEvent | null> {
    return new Promise((resolve) => {
      const t = setTimeout(() => { waiters.delete(offerId); resolve(null); }, timeoutMs);
      waiters.set(offerId, (e) => { clearTimeout(t); waiters.delete(offerId); resolve(e); });
    });
  }

  function feed(ev: UpdateResultEvent): void {
    const node = offerNode.get(ev.offer_id);
    if (node) phases.set(node, { phase: ev.phase, ...(ev.error ? { error: ev.error } : {}) });
    if (ev.phase === "done" || ev.phase === "failed") waiters.get(ev.offer_id)?.(ev);
  }

  // blob.put takes at most 4 MiB a call, so a blob goes up in chunks of one upload (core stores the whole on the last).
  const CHUNK = 2 * 1024 * 1024;
  // fleet.send_object carries 64 MiB at most (fleetd MaxObjectBytes), a signed bundle with its runtime is more: a
  // file over PART goes to a minion cut into parts of at most PART, each its own object (the minion's core joins them).
  const PART = opts.partBytes ?? 16 * 1024 * 1024;
  type Blob = { ref: string; size: number; parts?: string[] };
  const cache = new Map<string, Promise<Blob>>();

  /** upload bytes [start, end) of the file as one blob, in chunks of one upload */
  async function upload(fd: number, start: number, end: number): Promise<{ ref: string; size: number }> {
    const uploadId = "up-" + crypto.randomUUID();
    const buf = Buffer.alloc(Math.min(CHUNK, Math.max(end - start, 1)));
    let off = start;
    for (;;) {
      const n = fs.readSync(fd, buf, 0, Math.min(buf.length, end - off), off);
      off += n;
      const final = off >= end || n === 0;
      const r = (await opts.call("blob.put", {
        data: buf.subarray(0, n).toString("base64"), content_type: "application/octet-stream", encoding: "base64",
        upload_id: uploadId, final,
      })) as { sha256?: string; size: number };
      if (final) {
        if (!r.sha256) throw new Error("blob.put returned no hash");
        return { ref: r.sha256, size: r.size };
      }
    }
  }

  function sha256Of(fd: number, total: number): string {
    const h = crypto.createHash("sha256");
    const buf = Buffer.alloc(CHUNK);
    for (let off = 0; off < total;) {
      const n = fs.readSync(fd, buf, 0, Math.min(CHUNK, total - off), off);
      if (n === 0) break;
      h.update(buf.subarray(0, n));
      off += n;
    }
    return "sha256:" + h.digest("hex");
  }

  /** the file as one blob, or (toPeer and bigger than PART) as parts with the hash of the whole as ref; once per file */
  function blob(file: string, toPeer: boolean): Promise<Blob> {
    const total = fs.statSync(file).size;
    const cut = toPeer && total > PART;
    const key = (cut ? "parts:" : "whole:") + file;
    let p = cache.get(key);
    if (!p) {
      p = (async () => {
        const fd = fs.openSync(file, "r");
        try {
          if (!cut) return await upload(fd, 0, total);
          const parts: string[] = [];
          for (let start = 0; start < total; start += PART) parts.push((await upload(fd, start, Math.min(start + PART, total))).ref);
          return { ref: sha256Of(fd, total), size: total, parts };
        } finally {
          fs.closeSync(fd);
        }
      })();
      p.catch(() => cache.delete(key));
      cache.set(key, p);
    }
    return p;
  }

  async function rollout(req: { version: string; nodes?: string[]; by?: string }) {
    const arts = artifacts(req.version);
    const offer_ids: string[] = [];
    if (arts.length === 0) return { ok: false, offer_ids, error: "unknown release " + req.version };
    target = req.version;
    cache.clear();
    const { self, nodes } = await nodeList();
    let list = nodes.filter((n) => !req.nodes || req.nodes.includes(n.node));
    list = [...list.filter((n) => n.node !== self), ...list.filter((n) => n.node === self)];
    for (const n of list) {
      // no arch reported: the only arch released for this os, else amd64
      const archs = [...new Set(arts.filter((a) => a.os === n.os).map((a) => a.arch))];
      const arch = n.arch || (archs.length === 1 ? archs[0]! : "amd64");
      const mine = arts.filter((a) => a.os === n.os && a.arch === arch);
      const picked = mine.filter((a) => (a.kind === "core" ? n.core_version !== req.version : n.aux_version !== req.version));
      if (picked.length === 0) continue;
      const targets: Record<string, unknown>[] = [];
      for (const a of picked) {
        const art = await blob(a.file, n.node !== self);
        const sig = await blob(a.file + ".sig.json", false);
        if (n.node !== self) {
          for (const ref of [...(art.parts ?? [art.ref]), sig.ref]) await opts.call("fleet.send_object", { to: n.node, ref });
        }
        targets.push({
          name: a.name, kind: a.kind, os: a.os, arch: a.arch, ref: art.ref, sig_ref: sig.ref, size: art.size, sha256: art.ref,
          ...(art.parts ? { parts: art.parts } : {}),
        });
      }
      const offer_id = crypto.randomUUID();
      const by = req.by ?? "owner";
      offerNode.set(offer_id, n.node);
      if (n.node === self) {
        // The overlord does not offer to itself over the fleet bus (it holds no work scope on itself): it applies
        // the signed targets here, last, and records the same update_offered / update_result a minion would.
        phases.set(n.node, { phase: "applying" });
        await opts.append("update_offered", {
          offer_id, version: req.version, node: n.node, targets: targets.map((t) => ({ name: t["name"], kind: t["kind"] })), by,
        });
        offer_ids.push(offer_id);
        const hasCore = targets.some((t) => t["kind"] === "core");
        try {
          const r = (await opts.call("release.apply", {
            targets: targets.map((t) => ({ name: t["name"], kind: t["kind"], ref: t["ref"], sig_ref: t["sig_ref"] })),
          })) as { ok?: boolean; restart?: boolean };
          if (r && r.ok === false) throw new Error("release.apply refused");
          if (!hasCore && !r?.restart) {
            phases.set(n.node, { phase: "done" });
            await opts.append("update_result", { offer_id, version: req.version, phase: "done", kind: "aux" });
          }
        } catch (e) {
          const error = String((e as Error).message ?? e);
          phases.set(n.node, { phase: "failed", error });
          await opts.append("update_result", { offer_id, version: req.version, phase: "failed", error });
          return { ok: false, offer_ids, error: `${n.node}: ${error}` };
        }
        continue;
      }
      phases.set(n.node, { phase: "offered" });
      const waiting = waitResult(offer_id);
      await opts.call("fleet.send", {
        kind: "update.offer", to: n.node,
        payload: { offer_id, version: req.version, targets, drain_s: opts.drainS ?? 600, by, at: opts.now().toISOString() },
      });
      await opts.append("update_offered", {
        offer_id, version: req.version, node: n.node, targets: targets.map((t) => ({ name: t["name"], kind: t["kind"] })), by,
      });
      offer_ids.push(offer_id);
      const res = await waiting;
      if (!res) {
        phases.set(n.node, { phase: "failed", error: "timeout" });
        return { ok: false, offer_ids, error: `${n.node}: no result in time` };
      }
      if (res.phase === "failed") return { ok: false, offer_ids, error: `${n.node}: ${res.error ?? "failed"}` };
    }
    return { ok: true, offer_ids };
  }

  async function status() {
    const { nodes } = await nodeList();
    for (const n of nodes) n.on_target = target !== null && n.core_version === target && n.aux_version === target;
    return { releases: releases(), target, nodes };
  }

  return { releases, rollout, status, feed };
}
