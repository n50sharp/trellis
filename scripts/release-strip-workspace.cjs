// release.sh helper: strip TypeScript types from the workspace packages copied under node_modules/@trellis/* in an aux
// bundle. Node refuses to strip types for files under node_modules (ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING), and a
// bundle may not hold symlinks, so the copies ship as plain .js (same as core/e2e/e2e009 stripSDKTypes). Since M8 (v1.2.0)
// these are the only copies in the bundle: release.sh moves packages/* here, and aux-node runs from them.
//   node scripts/release-strip-workspace.cjs <bundle dir>
const fs = require("node:fs"), path = require("node:path"), { stripTypeScriptTypes } = require("node:module");
const root = process.argv[2];
// Every relative path string that ends in .ts names a file that is .js after this script: import specifiers, and since
// M8 (v1.2.0, aux runs from these copies) also paths built at run time, e.g. new URL("./engine_worker.ts",
// import.meta.url) in mission/src/voice/engine.ts and BACKGROUND_ENTRYPOINT in aux-node/src/background.ts.
const re = /(["'])(\.{1,2}\/[^"'\n]+)\.ts\1/g;
const walk = (d) => {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) { walk(p); continue; }
    if (!e.name.endsWith(".ts")) continue;
    if (e.name.endsWith(".test.ts") || e.name.endsWith(".d.ts")) { fs.rmSync(p); continue; }
    const js = stripTypeScriptTypes(fs.readFileSync(p, "utf8"), { mode: "strip" }).replace(re, "$1$2.js$1");
    fs.writeFileSync(p.slice(0, -3) + ".js", js);
    fs.rmSync(p);
  }
};
const pkgs = [];
const find = (d) => {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    if (!e.isDirectory()) continue;
    const p = path.join(d, e.name);
    if (path.basename(path.dirname(p)) === "@trellis" && path.basename(path.dirname(path.dirname(p))) === "node_modules") pkgs.push(p);
    find(p);
  }
};
find(root);
for (const dir of pkgs) {
  if (fs.existsSync(path.join(dir, "src"))) walk(path.join(dir, "src"));
  const pj = path.join(dir, "package.json");
  if (fs.existsSync(pj)) fs.writeFileSync(pj, fs.readFileSync(pj, "utf8").replace(/(\.\/src\/[^"']*?)\.ts(["'])/g, "$1.js$2"));
}
console.log("stripped " + pkgs.length + " workspace copies");
