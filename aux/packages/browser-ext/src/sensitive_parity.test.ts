import test from "node:test";
import assert from "node:assert/strict";
import { redactSensitiveText, SECRET_TEXT_RE } from "./sensitive.ts";

test("redacts pane sensitive key suffixes (pwd, accesskey, credential)", () => {
  assert.equal(redactSensitiveText("dbPwd=hunter2"), "dbPwd=[REDACTED]");
  assert.equal(redactSensitiveText("awsAccessKey=AKIA1234567890"), "awsAccessKey=[REDACTED]");
  assert.equal(redactSensitiveText("userCredential=my-cred-val"), "userCredential=[REDACTED]");
});

test("preserves add-on substring redaction (tokenCount)", () => {
  assert.equal(redactSensitiveText("tokenCount=42"), "tokenCount=[REDACTED]");
});

test("exposes SECRET_TEXT_RE and redacts secret-looking values", () => {
  assert.equal(SECRET_TEXT_RE.test("api_key=abc123"), true);
  assert.equal(redactSensitiveText("sk-1234567890abcdef"), "[REDACTED]");
});
