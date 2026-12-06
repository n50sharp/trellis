import test from "node:test";
import assert from "node:assert/strict";
import { appName, breakVariant, changesApp, cloneLearned, editLearned, isBenchFolder, learnedBlock, paneFor, paneOrigin, realSkills, slug } from "../live-skills.mjs";
import { fakeFolder, fakeSkill } from "./fake-realm.mjs";

const gev = (name = "Show flights", extra = {}) => fakeFolder("learned-god-s-eye-view-show-flights", { ...fakeSkill({ app: "God's Eye View", origin: "http://127.0.0.1:8082", name, test: { status: "working", at: "x" } }), uid: "a".repeat(32), content_sha: "b".repeat(64), made_on: "ryzen", made_by: "explore", ...extra });

test("cloneLearned: new name, folder and objective; the old share fields go, the real test result stays", () => {
  const files = [...gev(), { path: "references/test-ryzen.json", content: "{}" }];
  const c = cloneLearned(files, { tag: "abc12", label: "ok" });
  const d = learnedBlock(c.files.find((f) => f.path === "SKILL.md").content).data;
  assert.equal(d.name, "Show flights abc12 ok");
  assert.equal(c.name, d.name);
  assert.equal(d.goal.objective, "Show flights (abc12 ok)", "the objective is what the shared identity comes from");
  for (const k of ["uid", "content_sha", "made_on", "made_by"]) assert.equal(d[k], undefined, k);
  assert.equal(d.test.status, "working");
  assert.match(c.folder, /^learned-sh-abc12-ok-show-flights$/);
  assert.match(c.files[0].content, new RegExp(`^name: ${c.folder}$`, "m"));
  assert.ok(!c.files.some((f) => f.path.startsWith("references/")), "older kept test files are not copied");
  assert.ok(isBenchFolder(c.folder) && !isBenchFolder("learned-god-s-eye-view-show-flights"));
  assert.equal(d.app.origin, "http://127.0.0.1:8082", "same app, same address");
});

test("cloneLearned never edits what it is given, and refuses a folder that is not a learned skill", () => {
  const files = gev(); const before = JSON.stringify(files);
  cloneLearned(files, { tag: "abc12" });
  assert.equal(JSON.stringify(files), before);
  assert.throws(() => cloneLearned([{ path: "SKILL.md", content: "# no steps block" }], { tag: "abc12" }), /not a learned skill/);
  assert.throws(() => editLearned([], (d) => d), /not a learned skill/);
});

test("breakVariant spoils the first step only, keeps the name and objective, and says no when nothing can be spoiled", () => {
  const v = breakVariant(gev());
  const d = learnedBlock(v.find((f) => f.path === "SKILL.md").content).data;
  assert.equal(d.name, "Show flights");
  assert.equal(d.goal.objective, "Show flights");
  assert.match(d.tool.endpoint, /-missing$/);
  assert.match(d.tool.steps[0].tool, /-missing$/);
  assert.equal(d.uid, undefined); assert.equal(d.test, undefined);
  const none = fakeFolder("learned-x", { ...fakeSkill({ app: "A", origin: "http://a", name: "N" }), tool: undefined, steps: [{ kind: "scroll" }] });
  assert.equal(breakVariant(none), null);
});

test("changesApp: only a tool step of kind change", () => {
  assert.equal(changesApp(fakeFolder("learned-x", fakeSkill({ app: "A", origin: "http://a", name: "N", kind: "change" }))), true);
  assert.equal(changesApp(gev()), false);
  assert.equal(changesApp([{ path: "SKILL.md", content: "x" }]), false);
});

test("realSkills keeps the real learned skills with an address, working and short first, never the bench's own", () => {
  const row = (id, extra = {}) => ({ id, app: { name: "A", origin: "http://a" }, steps: 3, ...extra });
  const out = realSkills([row("app-driver-x"), row("learned-a", { test: { status: "untested" }, steps: 1 }), row("learned-b", { test: { status: "working" }, steps: 9 }), row("learned-sh-abc12-x"), row("learned-c", { app: { name: "A" } })]);
  assert.deepEqual(out.map((s) => s.id), ["learned-b", "learned-a"]);
});

test("paneFor and paneOrigin find the tab of an app by its title", () => {
  const panes = [{ pane_id: "1", title: "God's Eye View", url: "http://127.0.0.1:8082/x" }, { pane_id: "2", title: "Example Domain", app: "https://example.com" }, { pane_id: "3", title: "" }];
  assert.equal(paneFor(panes, "god's eye view").pane_id, "1");
  assert.equal(paneFor(panes, "Example Domain").pane_id, "2");
  assert.equal(paneFor(panes, "Nothing"), null);
  assert.equal(paneFor(panes, ""), null);
  assert.equal(paneOrigin(panes[0]), "http://127.0.0.1:8082");
  assert.equal(paneOrigin(panes[1]), "https://example.com");
  assert.equal(appName({ app: { name: "X" } }), "X");
  assert.equal(slug("God's Eye  View!"), "god-s-eye-view");
});
