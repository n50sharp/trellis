import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

test("canvas app.mjs answers in plain words for x- tab canvas input and take_over, never an error code", () => {
  const src = fs.readFileSync(path.resolve(import.meta.dirname, "app.mjs"), "utf8");
  const plainMsg = "This is a tab of your own browser: use it directly; the agent is paused";
  assert.ok(src.includes(plainMsg), "expected plain-language pause message in app.mjs");
  assert.match(src, /state\.selectedPane\.startsWith\("x-"\)/, "expected x- prefix check for add-on panes");
  assert.match(
    src,
    /op === "take_over" && state\.selectedPane\.startsWith\("x-"\)/,
    "expected take_over on x- pane to show plain-language pause message",
  );
  assert.doesNotMatch(src, /startsWith\("ext-"\)/, "stale ext- prefix check should be removed");
});

test("ax29: the canvas badge says Owner in a group on a local network and the login in a Tailscale group", () => {
  const src = fs.readFileSync(path.resolve(import.meta.dirname, "app.mjs"), "utf8");
  const showOwnerSource = src.match(/^function showOwner\(badge, login\) \{[\s\S]*?^\}/m)?.[0];
  assert.ok(showOwnerSource, "app.mjs has function showOwner(badge, login)");
  const showOwner = new Function(`${showOwnerSource}; return showOwner;`)();
  const badgeOf = (login) => {
    const badge = { textContent: "", title: "" };
    showOwner(badge, login);
    return badge;
  };
  assert.deepEqual(badgeOf("owner"), { textContent: "Owner", title: "Signed in on this device" });
  assert.deepEqual(badgeOf("alice@example.test"), { textContent: "alice@example.test", title: "Tailnet owner" });
  assert.match(src.match(/^async function refreshPanes\(\) \{[\s\S]*?^\}/m)?.[0] ?? "", /showOwner\(el\.ownerLogin, data\.login\)/);
});
