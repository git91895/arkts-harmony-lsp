import assert from "node:assert/strict";
import { TextDocument } from "vscode-languageserver-textdocument";
import { findLocalDeclaration } from "../dist/local-definition.js";

function positionOf(text, needle, offset = 0) {
    const index = text.indexOf(needle);
    assert.ok(index >= 0, `missing ${needle}`);
    const target = index + offset;
    const before = text.slice(0, target);
    return { line: before.split("\n").length - 1, character: target - (before.lastIndexOf("\n") + 1) };
}

const text = `interface Client { isPrivate: boolean }
export function makeClient(): Client {
  return { isPrivate: false };
}

export function f(): void {
  const made = makeClient();
  console.log(made.isPrivate);
}
`;
const document = TextDocument.create("file:///tmp/definition.ets", "arkts", 1, text);
const declaration = findLocalDeclaration(document, positionOf(text, "made.isPrivate", 1));
assert.deepEqual(declaration.range, { start: { line: 6, character: 8 }, end: { line: 6, character: 12 } });

const parameter = findLocalDeclaration(document, positionOf(text, "isPrivate", 1));
assert.equal(parameter, null);

assert.equal(findLocalDeclaration(document, positionOf(text, "makeClient();", 1)).range.start.line, 1);

const shadowText = `const c = 1;
export function f(): void {
  const c = 2;
  console.log(c);
}
export function g(): void {
  console.log(c);
}
`;
const shadowDocument = TextDocument.create("file:///tmp/definition-shadow.ets", "arkts", 1, shadowText);
const firstCall = positionOf(shadowText, "console.log(c)", 12);
const lastIndex = shadowText.lastIndexOf("console.log(c)");
const lastCall = { line: shadowText.slice(0, lastIndex).split("\n").length - 1, character: lastIndex - (shadowText.slice(0, lastIndex).lastIndexOf("\n") + 1) + 12 };
assert.equal(findLocalDeclaration(shadowDocument, firstCall).range.start.line, 2);
assert.equal(findLocalDeclaration(shadowDocument, lastCall).range.start.line, 0);

console.log("definition checks passed");
