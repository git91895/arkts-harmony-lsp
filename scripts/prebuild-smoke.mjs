import { createRequire } from "node:module";

// Loads the vendored tree-sitter-arkts prebuild for this process platform.
// CI runs this on darwin-x64 and linux-arm64 so a missing or unloadable
// binary fails on the matching runner instead of only being listed in npm pack.

const require = createRequire(import.meta.url);
const Parser = require("tree-sitter");
const ArkTS = require("tree-sitter-arkts");
const parser = new Parser();
parser.setLanguage(ArkTS);
const tree = parser.parse("struct S { build() {} }");
if (tree.rootNode.type !== "program" && tree.rootNode.type !== "source_file") {
    throw new Error(`unexpected root node: ${tree.rootNode.type}`);
}
console.log(`prebuild smoke ok: ${process.platform}-${process.arch} ${tree.rootNode.type}`);
