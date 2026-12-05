// D108b (Kheira v1.0.7): small pure helpers of the runner (arguments, browser lookup, file store, result shape). No browser, no network.
import { existsSync, mkdirSync, writeFileSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/** --url ADDR --minutes N --out DIR [--chrome PATH] [--aux DIR] [--test-ms N] [--commit SHA] [--label TEXT] */
export function parseArgs(argv) {
  const o = { minutes: 15, testMs: 30_000 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const v = argv[i + 1];
    if (a === "--url" && v) (o.url = v), i++;
    else if (a === "--minutes" && v) (o.minutes = Number(v)), i++;
    else if (a === "--out" && v) (o.out = v), i++;
    else if (a === "--chrome" && v) (o.chrome = v), i++;
    else if (a === "--aux" && v) (o.aux = v), i++;
    else if (a === "--test-ms" && v) (o.testMs = Number(v)), i++;
    else if (a === "--commit" && v) (o.commit = v), i++;
    else if (a === "--label" && v) (o.label = v), i++;
    else throw new Error(`unknown or incomplete argument: ${a}`);
  }
  if (!o.url) throw new Error("--url is required (the address the God's Eye View copy is served on)");
  if (!o.out) throw new Error("--out is required (a folder for the skills and the result)");
  if (!(o.minutes > 0 && o.minutes <= 120)) throw new Error("--minutes must be between 0 and 120");
  return o;
}

/** where a headless Chrome may be: the given path, CHROME / TRELLIS_TEST_CHROME, Kheira's own install, Playwright's cache, then the usual names */
export function browserCandidates(env = process.env, home = homedir()) {
  const out = [env.CHROME, env.TRELLIS_TEST_CHROME, "/opt/trellis/chrome-headless-shell/chrome-headless-shell"];
  for (const root of [join(home, ".cache/ms-playwright")]) {
    try {
      for (const d of readdirSync(root).sort().reverse()) {
        if (d.startsWith("chromium_headless_shell")) out.push(join(root, d, "chrome-headless-shell-linux64/chrome-headless-shell"));
        else if (d.startsWith("chromium-")) out.push(join(root, d, "chrome-linux/chrome"), join(root, d, "chrome-linux64/chrome"));
      }
    } catch {
      // no cache
    }
  }
  out.push("/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium", "/usr/bin/chromium-browser");
  return out.filter(Boolean);
}

export function findBrowser(given, exists = existsSync, env = process.env, home = homedir()) {
  if (given) return exists(given) ? given : undefined;
  return browserCandidates(env, home).find((p) => exists(p));
}

/** the skills store of the learn service, kept as plain files in a temporary folder (SKILL.md per skill) */
export function fileSkillStore(dir, now = () => new Date().toISOString()) {
  mkdirSync(dir, { recursive: true });
  const skills = new Map();
  const write = (s) => {
    const d = join(dir, s.id);
    mkdirSync(d, { recursive: true });
    writeFileSync(join(d, "SKILL.md"), s.text);
  };
  return {
    async create(id, text) {
      const s = { id, text, updated_at: now() };
      skills.set(id, s);
      write(s);
    },
    async list() {
      return [...skills.values()].map((s) => ({ ...s }));
    },
    async patch(id, oldText, newText) {
      const s = skills.get(id);
      if (!s) throw new Error(`no skill ${id}`);
      if (!s.text.includes(oldText)) throw new Error(`skill ${id}: the text to replace is not there`);
      s.text = s.text.replace(oldText, newText);
      s.updated_at = now();
      write(s);
    },
    async archive(id) {
      skills.delete(id);
    },
    async writeFile(id, rel, content) {
      const d = join(dir, id, ...rel.split("/").slice(0, -1));
      mkdirSync(d, { recursive: true });
      writeFileSync(join(dir, id, rel), content);
    },
  };
}

/** one saved skill as the scorer reads it */
export function scorerSkill({ info, data }) {
  return {
    id: info.id,
    name: info.name,
    title: info.title,
    app: { name: info.app?.name ?? "", origin: info.app?.origin ?? "" },
    steps: info.steps,
    goal: data?.goal ? { text: data.goal.text, objective: data.goal.objective, check: data.goal.check } : undefined,
    test: data?.test ? { status: data.test.status, reason: data.test.reason } : { status: "untested" },
    read_ops: data?.read_ops ?? [],
  };
}

/** the single status line the Ryzen script ends with */
export function exploreScoreLine(r) {
  return `EXPLORE_SCORE covers=${r.covers} working=${r.working}`;
}
