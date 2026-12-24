// Stages a symlink-free aux slot (<releaseRoot>/aux/a) + <releaseRoot>/aux/state.json for trellisd serve.
// Mirrors core/e2e/e2e003_test.go stageAuxBundle003 + stripSDKTypes using Node's built-in stripTypeScriptTypes.

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { prepareBundlePermissions } from "./host.ts";

const TS_IMPORT_RE = /((?:from|import)\s*\(?\s*["'])(\.{1,2}\/[^"']+)\.ts(["'])/g;

function isTsFile(name: string): boolean {
  return name.endsWith(".ts") || name.endsWith(".mts") || name.endsWith(".cts");
}

function copyTreeNoSymlinks(srcDir: string, dstDir: string): void {
  fs.mkdirSync(dstDir, { recursive: true });
  for (const ent of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const src = path.join(srcDir, ent.name);
    const dst = path.join(dstDir, ent.name);
    const st = fs.statSync(src);
    if (st.isDirectory()) {
      copyTreeNoSymlinks(src, dst);
      continue;
    }
    if (!st.isFile() || ent.name.endsWith(".test.ts")) continue;
    fs.copyFileSync(src, dst);
  }
}

function copyThirdPartyPackage(srcDir: string, dstDir: string): void {
  fs.mkdirSync(dstDir, { recursive: true });
  for (const ent of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const src = path.join(srcDir, ent.name);
    const dst = path.join(dstDir, ent.name);
    if (ent.name === "node_modules" || ent.name === ".bin") continue;
    let st: fs.Stats;
    try {
      st = fs.statSync(src);
    } catch {
      continue;
    }
    if (st.isDirectory()) {
      copyThirdPartyPackage(src, dst);
      continue;
    }
    if (!st.isFile()) continue;
    if (isTsFile(ent.name) || ent.name.endsWith(".map")) continue;
    fs.copyFileSync(src, dst);
  }
}

function stripWorkspacePackageTypes(pkgDir: string): void {
  const walk = (d: string) => {
    for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, ent.name);
      if (ent.isDirectory()) {
        walk(p);
        continue;
      }
      if (!ent.name.endsWith(".ts")) continue;
      if (ent.name.endsWith(".test.ts") || ent.name.endsWith(".d.ts")) {
        fs.rmSync(p, { force: true });
        continue;
      }
      const raw = fs.readFileSync(p, "utf8");
      const js = stripTypeScriptTypes(raw, { mode: "strip" }).replace(TS_IMPORT_RE, "$1$2.js$3");
      fs.writeFileSync(p.slice(0, -3) + ".js", js, "utf8");
      fs.rmSync(p, { force: true });
    }
  };
  walk(path.join(pkgDir, "src"));
  const pj = path.join(pkgDir, "package.json");
  const rawPj = fs.readFileSync(pj, "utf8");
  fs.writeFileSync(pj, rawPj.replace(/(\.\/src\/[^"']*?)\.ts(["'])/g, "$1.js$2"), "utf8");
}

function resolveFrom(dir: string, name: string): string | null {
  let cur = dir;
  for (;;) {
    if (path.basename(cur) !== "node_modules") {
      const cand = path.join(cur, "node_modules", ...name.split("/"));
      if (fs.existsSync(cand) && fs.statSync(cand).isDirectory()) {
        return fs.realpathSync(cand);
      }
    }
    const parent = path.dirname(cur);
    if (parent === cur) return null;
    cur = parent;
  }
}

export function stageAuxSlot(auxDir: string, releaseRoot: string, nodeExe: string): {
  slotDir: string;
  cliMain: string;
  auxMain: string;
  agentMain: string;
} {
  const auxReal = fs.realpathSync(auxDir);
  const packagesDir = path.join(auxReal, "packages");
  const slotDir = path.join(releaseRoot, "aux", "a");
  const slotB = path.join(releaseRoot, "aux", "b");
  fs.mkdirSync(slotDir, { recursive: true });
  fs.mkdirSync(slotB, { recursive: true });

  const placed = new Map<string, string>();
  const workspaceToStrip: string[] = [];

  const placeDeps = (srcReal: string, dstPkg: string) => {
    const pj = JSON.parse(fs.readFileSync(path.join(srcReal, "package.json"), "utf8")) as {
      dependencies?: Record<string, string>;
      optionalDependencies?: Record<string, string>;
      peerDependencies?: Record<string, string>;
    };
    const deps: Array<{ name: string; required: boolean }> = [];
    const seen = new Set<string>();
    for (const n of Object.keys(pj.dependencies ?? {})) {
      seen.add(n);
      deps.push({ name: n, required: true });
    }
    for (const n of Object.keys(pj.optionalDependencies ?? {})) {
      if (!seen.has(n)) {
        seen.add(n);
        deps.push({ name: n, required: false });
      }
    }
    for (const n of Object.keys(pj.peerDependencies ?? {})) {
      if (!seen.has(n)) {
        seen.add(n);
        deps.push({ name: n, required: false });
      }
    }
    deps.sort((a, b) => a.name.localeCompare(b.name));

    for (const d of deps) {
      const real = resolveFrom(srcReal, d.name);
      if (!real) {
        if (d.required) {
          throw new Error(`missing dependency ${d.name} of ${srcReal} (run pnpm install --frozen-lockfile --offline in auxiliary/)`);
        }
        continue;
      }
      place(d.name, real, dstPkg);
    }
  };

  const place = (name: string, real: string, fromDst: string) => {
    let loc = "";
    for (let dir = fromDst; ; dir = path.dirname(dir)) {
      if (path.basename(dir) !== "node_modules") {
        const cand = path.join(dir, "node_modules", ...name.split("/"));
        const existing = placed.get(cand);
        if (existing) {
          if (existing === real) return;
          loc = path.join(fromDst, "node_modules", ...name.split("/"));
          break;
        }
      }
      if (dir === slotDir || path.dirname(dir) === dir) break;
    }
    if (!loc) loc = path.join(slotDir, "node_modules", ...name.split("/"));
    const conflict = placed.get(loc);
    if (conflict && conflict !== real) {
      throw new Error(`bundle conflict at ${loc}: ${conflict} vs ${real}`);
    }
    placed.set(loc, real);

    const relToPkgs = path.relative(packagesDir, real);
    if (!relToPkgs.startsWith("..") && !path.isAbsolute(relToPkgs)) {
      copyTreeNoSymlinks(path.join(real, "src"), path.join(loc, "src"));
      fs.copyFileSync(path.join(real, "package.json"), path.join(loc, "package.json"));
      workspaceToStrip.push(loc);
    } else {
      copyThirdPartyPackage(real, loc);
    }
    placeDeps(real, loc);
  };

  for (const pkg of ["aux-node", "agent-runtime", "cli"]) {
    const src = path.join(packagesDir, pkg);
    const dst = path.join(slotDir, "packages", pkg);
    copyTreeNoSymlinks(path.join(src, "src"), path.join(dst, "src"));
    fs.copyFileSync(path.join(src, "package.json"), path.join(dst, "package.json"));
    placeDeps(src, dst);
  }

  for (const ws of workspaceToStrip.sort()) {
    stripWorkspacePackageTypes(ws);
  }

  const stateJson = {
    current: "a",
    lkg: "a",
    probation_until: null,
    slots: {
      a: { bundle_hash: "e2e004", version: "4.0.0", status: "active" },
      b: { bundle_hash: "", version: "", status: "idle" },
    },
  };
  fs.writeFileSync(path.join(releaseRoot, "aux", "state.json"), JSON.stringify(stateJson, null, 2) + "\n", "utf8");

  prepareBundlePermissions(releaseRoot);

  const cliMain = path.join(slotDir, "packages", "cli", "src", "main.ts");
  const auxMain = path.join(slotDir, "packages", "aux-node", "src", "main.ts");
  const agentMain = path.join(slotDir, "packages", "agent-runtime", "src", "main.ts");

  // Self-check staged entrypoints
  const helpOut = execFileSync(nodeExe, [cliMain, "--help"], { encoding: "utf8" });
  if (!helpOut.includes("usage: trellis")) {
    throw new Error(`staged cli --help failed: ${helpOut}`);
  }
  const loopUrl = pathToFileURL(path.join(slotDir, "packages", "agent-runtime", "src", "loop.ts")).href;
  const loopCheck = execFileSync(
    nodeExe,
    ["-e", `import(${JSON.stringify(loopUrl)}).then(m=>{if(!m.AgentRuntime)throw new Error('missing AgentRuntime')})`],
    { encoding: "utf8" },
  );
  void loopCheck;

  const memUrl = pathToFileURL(path.join(slotDir, "packages", "aux-node", "src", "memory.ts")).href;
  execFileSync(
    nodeExe,
    ["-e", `import(${JSON.stringify(memUrl)}).then(m=>{if(!m.MemoryService)throw new Error('missing MemoryService')})`],
    { encoding: "utf8" },
  );

  return { slotDir, cliMain, auxMain, agentMain };
}
