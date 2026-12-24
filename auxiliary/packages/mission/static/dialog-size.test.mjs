import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const operateHtml = readFileSync(new URL("./operate.html", import.meta.url), "utf8");
const minionHtml = readFileSync(new URL("./minion-operate.html", import.meta.url), "utf8");
const operateCss = readFileSync(new URL("./operate.css", import.meta.url), "utf8");
const minionCss = readFileSync(new URL("./minion-operate.css", import.meta.url), "utf8");

function extractTagBlock(html, id) {
  const idx = html.indexOf(`id="${id}"`);
  assert.notEqual(idx, -1, `missing id="${id}"`);
  const start = html.lastIndexOf("<", idx);
  const tagMatch = html.slice(start).match(/^<([a-z0-9-]+)/i);
  assert.ok(tagMatch, `cannot parse tag for ${id}`);
  const tag = tagMatch[1];
  const openTagEnd = html.indexOf(">", idx);
  const classMatch = html.slice(start, openTagEnd + 1).match(/class="([^"]+)"/);
  const classes = classMatch ? classMatch[1].trim().split(/\s+/).sort() : [];

  let depth = 0;
  const re = new RegExp(`<\\/?${tag}\\b`, "gi");
  re.lastIndex = start;
  let m;
  let end = -1;
  while ((m = re.exec(html)) !== null) {
    if (m[0].startsWith("</")) {
      depth -= 1;
      if (depth === 0) {
        end = html.indexOf(">", m.index) + 1;
        break;
      }
    } else {
      depth += 1;
    }
  }
  assert.notEqual(end, -1, `unclosed <${tag}> for ${id}`);
  return { classes, block: html.slice(start, end) };
}

test("D47: operate.html and minion-operate.html give #restart-dialog the same dialog classes", () => {
  const op = extractTagBlock(operateHtml, "restart-dialog");
  const min = extractTagBlock(minionHtml, "restart-dialog");
  assert.deepEqual(op.classes, min.classes, "both pages must use the same classes on #restart-dialog");
  assert.ok(op.classes.includes("confirm-dialog"), "uses .confirm-dialog");
  assert.ok(op.classes.includes("restart-dialog"), "uses .restart-dialog");
});

test("D47: machine select and action buttons sit inside #restart-dialog", () => {
  const op = extractTagBlock(operateHtml, "restart-dialog");
  assert.match(op.block, /id="restart-node-select"/, "machine select sits inside #restart-dialog on operate.html");
  assert.match(op.block, /class="dialog-actions"/, "dialog-actions sits inside #restart-dialog on operate.html");
  assert.match(op.block, /id="restart-cancel-btn"/);
  assert.match(op.block, /id="restart-confirm-btn"/);

  const min = extractTagBlock(minionHtml, "restart-dialog");
  assert.match(min.block, /class="dialog-actions"/, "dialog-actions sits inside #restart-dialog on minion-operate.html");
  assert.match(min.block, /id="restart-cancel-btn"/);
  assert.match(min.block, /id="restart-confirm-btn"/);
});

test("D47: operate.css and minion-operate.css size .restart-dialog like .browser-dialog without clipping", () => {
  for (const [name, css] of [
    ["operate.css", operateCss],
    ["minion-operate.css", minionCss],
  ]) {
    assert.match(css, /\.confirm-dialog\s*\{/, `${name} defines .confirm-dialog`);
    const match = css.match(/\.restart-dialog\s*\{([^}]*)\}/);
    assert.ok(match, `${name} defines .restart-dialog`);
    assert.match(match[1], /34rem/, `${name} .restart-dialog uses 34rem like .browser-dialog`);
    assert.match(match[1], /overflow\s*:\s*visible/, `${name} .restart-dialog does not clip or scroll`);
  }
});
