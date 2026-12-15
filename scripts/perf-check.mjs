import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { TextDocument } from "vscode-languageserver-textdocument";
import { diskCache } from "../dist/disk-cache.js";
import { typeTexts } from "../dist/inferred-types.js";
import { buildProjectContext, invalidateProjectContextCache, listProjectSourceFiles } from "../dist/project.js";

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

// Project-wide requests must not walk installed ohpm packages and should reuse
// a short-lived document cache until a watcher event invalidates it.
const project = mkdtempSync(join(tmpdir(), "arkts-project-"));
try {
    const pages = join(project, "entry/src/main/ets/pages");
    mkdirSync(pages, { recursive: true });
    mkdirSync(join(project, "oh_modules/dependency"), { recursive: true });
    writeFileSync(join(project, "oh-package.json5"), "{}");
    writeFileSync(join(pages, "Index.ets"), "export function source(): number {\n  return 1;\n}\n");
    writeFileSync(join(project, "oh_modules/dependency/Dep.ets"), "export function dependency(): number {\n  return 2;\n}\n");
    const files = listProjectSourceFiles(project);
    assert.ok(files.some((file) => file.endsWith("pages/Index.ets")), "project source missing");
    assert.ok(!files.some((file) => file.includes("oh_modules")), "oh_modules must not be indexed");

    const uri = pathToFileURL(join(pages, "Index.ets")).toString();
    const open = [TextDocument.create(uri, "arkts", 1, "const open = 1;\n")];
    const first = buildProjectContext(uri, open);
    const second = buildProjectContext(uri, open);
    assert.equal(first.documents.length, 1);
    assert.equal(second.documents[0].getText(), "const open = 1;\n", "open document must override the cached disk copy");
    invalidateProjectContextCache();
    const third = buildProjectContext(uri, open);
    assert.equal(third.documents[0].getText(), "const open = 1;\n");
} finally {
    rmSync(project, { recursive: true, force: true });
}

console.log("perf checks passed");
