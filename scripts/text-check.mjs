import assert from "node:assert/strict";
import { TextDocument } from "vscode-languageserver-textdocument";
import { getCallContextAtPosition } from "../dist/text.js";

function context(text) {
    const document = TextDocument.create("file:///tmp/text-check.ets", "arkts", 1, text);
    return getCallContextAtPosition(document, { line: 0, character: text.length });
}

assert.deepEqual(context("foo([1, "), { callee: "foo", argumentIndex: 0 });
assert.deepEqual(context("foo({ a: 1, "), { callee: "foo", argumentIndex: 0 });
assert.deepEqual(context("foo(1, { a: 2 }, "), { callee: "foo", argumentIndex: 2 });
assert.deepEqual(context("foo(bar(1, 2), "), { callee: "foo", argumentIndex: 1 });
assert.deepEqual(context("obj.foo([1, 2], "), { callee: "obj.foo", argumentIndex: 1 });
assert.deepEqual(context("foo(/a, b/, "), { callee: "foo", argumentIndex: 1 });
assert.deepEqual(context("foo(/a\\/, b/, "), { callee: "foo", argumentIndex: 1 });
assert.deepEqual(context("foo(a / b, "), { callee: "foo", argumentIndex: 1 });
assert.deepEqual(context("foo(a++ / b, "), { callee: "foo", argumentIndex: 1 });
assert.deepEqual(context("foo(a-- / b, "), { callee: "foo", argumentIndex: 1 });
assert.deepEqual(context('foo(`a, ${bar(1, '), { callee: "bar", argumentIndex: 1 });
assert.deepEqual(context('foo(`${bar(1, 2)}, `, '), { callee: "foo", argumentIndex: 1 });
assert.deepEqual(context('foo(`${a, b}`, '), { callee: "foo", argumentIndex: 1 });
assert.deepEqual(context('foo(`a, b`, '), { callee: "foo", argumentIndex: 1 });

console.log("text checks passed");
