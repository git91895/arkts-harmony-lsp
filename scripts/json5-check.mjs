import assert from "node:assert/strict";
import { TextDocument } from "vscode-languageserver-textdocument";
import { parseJson5, parseJson5Tree } from "../dist/json5.js";
import { collectHierarchicalDocumentSymbols } from "../dist/symbols.js";

assert.deepEqual(parseJson5(`{
  // comment
  name: 'demo',
  homepage: "https://example.com/docs",
  nested: { url: 'https://lbs.qq.com/' },
  list: [1, 2,],
}`), {
    name: "demo",
    homepage: "https://example.com/docs",
    nested: { url: "https://lbs.qq.com/" },
    list: [1, 2],
});

assert.equal(parseJson5(`{ "main": "index.ets" }`).main, "index.ets");
assert.throws(() => parseJson5("{"), SyntaxError);

const hamock = `/*
 * Copyright
 *     http://www.apache.org/licenses/LICENSE-2.0
 */
{
  name: '@ohos/hamock',
  main: 'index.ets',
  types: 'index.d.ts'
}
`;
assert.equal(parseJson5(hamock).name, "@ohos/hamock");
assert.equal(parseJson5(hamock).main, "index.ets");

assert.deepEqual(parseJson5(`{
  "targets": [
    { "name": "default" },
    { "name": "ohosTest" },
  ],
}`).targets.map((item) => item.name), ["default", "ohosTest"]);
assert.equal(parseJson5(`{
  "module": {
    // keep comments
    "name": "entry",
  }
}`).module.name, "entry");

const outlineText = `{
  // keep comments
  module: {
    name: 'entry',
    deviceTypes: ['phone', 'tablet'],
  },
}
`;
const outlineTree = parseJson5Tree(outlineText);
assert.equal(outlineTree.properties[0].key, "module");
assert.equal(outlineTree.properties[0].value.properties[0].key, "name");
const outlineSymbols = collectHierarchicalDocumentSymbols(
    TextDocument.create("file:///tmp/module.json5", "json5", 1, outlineText),
);
assert.equal(outlineSymbols[0].name, "module");
assert.deepEqual(outlineSymbols[0].children.map((item) => item.name), ["name", "deviceTypes"]);
assert.deepEqual(outlineSymbols[0].children[1].children.map((item) => item.name), ["[0]", "[1]"]);

console.log("json5 checks passed");
