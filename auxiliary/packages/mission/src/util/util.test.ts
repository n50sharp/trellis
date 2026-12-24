import assert from "node:assert/strict";
import test from "node:test";
import { asRecord, optNum, optStr, strList, strOr } from "./coerce.ts";
import { clip, normSpace, originOf, words } from "./text.ts";

test("coerce: optStr", () => {
  assert.equal(optStr("hello"), "hello");
  assert.equal(optStr(""), undefined);
  assert.equal(optStr("   "), undefined);
  assert.equal(optStr(123), undefined);
  assert.equal(optStr(null), undefined);
  assert.equal(optStr(undefined), undefined);
  assert.equal(optStr({}), undefined);
});

test("coerce: strOr", () => {
  assert.equal(strOr("hello"), "hello");
  assert.equal(strOr(""), "");
  assert.equal(strOr("   "), "   ");
  assert.equal(strOr(123), "");
  assert.equal(strOr(null, "fallback"), "fallback");
  assert.equal(strOr(undefined, "x"), "x");
  assert.equal(strOr({}), "");
});

test("coerce: optNum", () => {
  assert.equal(optNum(42), 42);
  assert.equal(optNum(0), 0);
  assert.equal(optNum(-3.5), -3.5);
  assert.equal(optNum(Number.NaN), undefined);
  assert.equal(optNum(Number.POSITIVE_INFINITY), undefined);
  assert.equal(optNum("42"), undefined);
  assert.equal(optNum(null), undefined);
  assert.equal(optNum(undefined), undefined);
  assert.equal(optNum({}), undefined);
});

test("coerce: strList", () => {
  assert.deepEqual(strList(["a", "b"]), ["a", "b"]);
  assert.deepEqual(strList(["a", 1, null, "b", undefined, {}]), ["a", "b"]);
  assert.deepEqual(strList([]), []);
  assert.deepEqual(strList("abc"), []);
  assert.deepEqual(strList(null), []);
  assert.deepEqual(strList(undefined), []);
  assert.deepEqual(strList({}), []);
});

test("coerce: asRecord", () => {
  const obj = { a: 1 };
  assert.deepEqual(asRecord(obj), obj);
  assert.deepEqual(asRecord({}), {});
  assert.equal(asRecord(null), undefined);
  assert.equal(asRecord(undefined), undefined);
  assert.equal(asRecord([]), undefined);
  assert.equal(asRecord("str"), undefined);
  assert.equal(asRecord(123), undefined);
});

test("text: clip", () => {
  assert.equal(clip("hello", 10), "hello");
  assert.equal(clip("hello", 5), "hello");
  assert.equal(clip("hello world", 5), "hell…");
  assert.equal(clip("hello", 1), "h");
  assert.equal(clip("hello", 0), "");
  assert.equal(clip("", 5), "");
});

test("text: normSpace", () => {
  assert.equal(normSpace("  Hello   World \n\t "), "hello world");
  assert.equal(normSpace(""), "");
  assert.equal(normSpace("   "), "");
});

test("text: words", () => {
  assert.deepEqual(words("Hello, World! 123"), ["hello", "world", "123"]);
  assert.deepEqual(words(""), []);
  assert.deepEqual(words("   ---   "), []);
});

test("text: originOf", () => {
  assert.equal(originOf("https://example.com/path?q=1"), "https://example.com");
  assert.equal(originOf("http://localhost:3000/a"), "http://localhost:3000");
  assert.equal(originOf("not a url"), "");
  assert.equal(originOf(""), "");
});
