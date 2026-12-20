import assert from "node:assert/strict";
import { TextDocument } from "vscode-languageserver-textdocument";
import { resolveCompletionItem } from "../dist/completion.js";
import { prepareRename } from "../dist/navigation.js";
import { buildServerCapabilities } from "../dist/server-capabilities.js";
import { sdkImportFor } from "../dist/sdk-imports.js";

const capabilities = buildServerCapabilities();
assert.equal(capabilities.renameProvider.prepareProvider, true);
assert.equal(capabilities.completionProvider.resolveProvider, true);

const text = `function helper(value: number): number {
  return value;
}
`;
const document = TextDocument.create("file:///tmp/rename-prepare.ets", "arkts", 1, text);

function positionOf(source, needle, offset = 0) {
    const index = source.indexOf(needle);
    assert.ok(index >= 0, `missing ${needle}`);
    const target = index + offset;
    const before = source.slice(0, target);
    return { line: before.split("\n").length - 1, character: target - (before.lastIndexOf("\n") + 1) };
}

const prepared = prepareRename(document, positionOf(text, "helper", 1));
assert.equal(prepared.placeholder, "helper");
assert.deepEqual(prepared.range, {
    start: { line: 0, character: 9 },
    end: { line: 0, character: 15 },
});
assert.equal(prepareRename(document, { line: 0, character: 0 }), null);
assert.equal(prepareRename(document, positionOf(text, "{")), null);
assert.equal(prepareRename(document, positionOf(text, "value:", 0)).placeholder, "value");

const localItem = resolveCompletionItem({
    label: "helper",
    detail: "Workspace symbol",
    data: { uri: document.uri, label: "helper" },
}, [document]);
assert.match(String(localItem.documentation?.value ?? ""), /function helper/u);
assert.match(String(localItem.documentation?.value ?? ""), /rename-prepare\.ets/u);

if (sdkImportFor("UIAbility")) {
    const sdkItem = resolveCompletionItem({ label: "UIAbility", kind: 7 });
    assert.match(String(sdkItem.documentation?.value ?? ""), /@kit\.AbilityKit|@ohos\.app\.ability/u);
}

console.log("lsp feature checks passed");
