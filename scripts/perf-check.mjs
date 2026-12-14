import assert from "node:assert/strict";
import { TextDocument } from "vscode-languageserver-textdocument";
import { diskCache } from "../dist/disk-cache.js";
import { typeTexts } from "../dist/inferred-types.js";

let calls = 0;
const key = `perf-check:${Date.now()}`;
const first = diskCache(key, () => {
    calls += 1;
    return new Map([["a", 1]]);
});
const second = diskCache(key, () => {
    calls += 1;
    return new Map([["a", 1]]);
});
assert.equal(calls, 1);
assert.equal(first.get("a"), 1);
assert.equal(second.get("a"), 1);
assert.ok(second instanceof Map);

const document = TextDocument.create("file:///tmp/perf.ets", "arkts", 1, `interface Client { x: number }
export function f(list: Array<Client>): void {
  const y = list[0];
}
`);
assert.equal(typeTexts(document), typeTexts(document));

console.log("perf checks passed");
