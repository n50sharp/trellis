import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const staticDir = resolve(import.meta.dirname, "../../static");

test("shared Agent Chat input has rows >= 3 and 3-line min-height", () => {
  const mjs = readFileSync(resolve(staticDir, "assist-panel.mjs"), "utf8");
  assert.match(mjs, /input\.rows\s*=\s*([3-9]|\d{2,})\b/);
  assert.match(mjs, /input\.setAttribute\(\s*"rows"\s*,\s*"([3-9]|\d{2,})"\s*\)/);
  assert.match(mjs, /ev\.key\s*===\s*"Enter"\s*&&\s*!ev\.shiftKey/);

  const assistCss = readFileSync(resolve(staticDir, "assist-panel.css"), "utf8");
  const assistInputBlock = assistCss.match(/\.assist-input\s*\{[^}]*\}/)?.[0] ?? "";
  assert.match(assistInputBlock, /min-height:\s*calc\(1\.4em\s*\*\s*3\b/);

  const chatCss = readFileSync(resolve(staticDir, "chat.css"), "utf8");
  const boxBlock = chatCss.match(/\.assist-input-box\s*\{[^}]*\}/)?.[0] ?? "";
  assert.match(boxBlock, /min-height:\s*calc\(1\.4em\s*\*\s*3\b/);

  const boxInputBlock = chatCss.match(/\.assist-input-box\s*>\s*\.assist-input\s*\{[^}]*\}/)?.[0] ?? "";
  assert.match(boxInputBlock, /min-height:\s*calc\(1\.4em\s*\*\s*3\b/);
});
