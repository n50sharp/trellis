import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const staticDir = resolve(import.meta.dirname, "../static");

test("browser add-on sidepanel chat input has rows >= 3 and 3-line min-height", () => {
  const html = readFileSync(resolve(staticDir, "sidepanel.html"), "utf8");
  const textareaMatch = html.match(/<textarea[^>]*id="chat-input"[^>]*>/);
  assert.ok(textareaMatch, "chat-input textarea should exist");
  const rowsMatch = textareaMatch[0].match(/rows="(\d+)"/);
  assert.ok(rowsMatch, "chat-input textarea should have rows attribute");
  assert.ok(Number(rowsMatch[1]) >= 3, `expected rows >= 3, got ${rowsMatch[1]}`);

  const css = readFileSync(resolve(staticDir, "sidepanel.css"), "utf8");
  const inputBlock = css.match(/\.assist-input\s*\{[^}]*\}/)?.[0] ?? "";
  assert.match(inputBlock, /min-height:\s*calc\(1\.4em\s*\*\s*3\b/);
});
