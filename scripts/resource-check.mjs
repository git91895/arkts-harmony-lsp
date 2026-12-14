import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TextDocument } from "vscode-languageserver-textdocument";
import { collectResourceDiagnostics } from "../dist/resource-diagnostics.js";

const root = mkdtempSync(join(tmpdir(), "arkts-res-"));
const resources = join(root, "entry/src/main/resources");
mkdirSync(join(resources, "base/media"), { recursive: true });
mkdirSync(join(resources, "base/element"), { recursive: true });
mkdirSync(join(resources, "rawfile"), { recursive: true });
writeFileSync(join(resources, "base/media/icon.png"), "");
writeFileSync(join(resources, "base/element/string.json"), JSON.stringify({ string: [{ name: "app_name", value: "x" }] }));
writeFileSync(join(resources, "base/element/float.json"), JSON.stringify({ float: [{ name: "gap", value: "8vp" }] }));
writeFileSync(join(resources, "rawfile/data.json"), "{}");
const source = join(root, "entry/src/main/ets/pages/Index.ets");
mkdirSync(join(root, "entry/src/main/ets/pages"), { recursive: true });

function messages(text) {
    writeFileSync(source, text);
    const document = TextDocument.create("file://" + source, "arkts", 1, text);
    return collectResourceDiagnostics(document).map((item) => item.message);
}

assert.deepEqual(messages("const a = $r('app.media.icon');\nconst b = $r('app.string.app_name');\nconst c = $r('app.float.gap');\nconst d = $rawfile('data.json');\n"), []);
assert.deepEqual(messages("const a = $r('app.media.missing');\n"), ["Resource not found: app.media.missing"]);
assert.deepEqual(messages("const a = $rawfile('nope.json');\n"), ["Rawfile not found: nope.json"]);
assert.deepEqual(messages("const a = $r('sys.color.ohos_id_color_text');\n"), []);

// A newly added string must be picked up without a restart.
assert.deepEqual(messages("const a = $r('app.string.fresh');\n"), ["Resource not found: app.string.fresh"]);
writeFileSync(join(resources, "base/element/string.json"), JSON.stringify({ string: [{ name: "app_name", value: "x" }, { name: "fresh", value: "y" }] }));
assert.deepEqual(messages("const a = $r('app.string.fresh');\n"), []);

console.log("resource checks passed");
