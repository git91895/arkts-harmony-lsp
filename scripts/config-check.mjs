import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TextDocument } from "vscode-languageserver-textdocument";
import { collectProjectConfigDiagnostics } from "../dist/project-config-diagnostics.js";

const root = mkdtempSync(join(tmpdir(), "arkts-config-"));
const main = join(root, "entry/src/main");
mkdirSync(join(main, "ets/entryability"), { recursive: true });
mkdirSync(join(main, "resources/base/profile"), { recursive: true });
mkdirSync(join(main, "resources/base/element"), { recursive: true });
writeFileSync(join(main, "ets/entryability/EntryAbility.ets"), "");
writeFileSync(join(main, "resources/base/profile/main_pages.json"), JSON.stringify({ src: ["pages/Index"] }));
writeFileSync(join(main, "resources/base/element/string.json"), JSON.stringify({ string: [{ name: "label", value: "x" }] }));

function check(name, text) {
    const file = join(main, name);
    writeFileSync(file, text);
    const document = TextDocument.create("file://" + file, "json5", 1, text);
    return collectProjectConfigDiagnostics(document).map((item) => item.message);
}

const good = `{
  "module": {
    "name": "entry",
    "type": "entry",
    "mainElement": "EntryAbility",
    "pages": "$profile:main_pages",
    "abilities": [
      { "name": "EntryAbility", "srcEntry": "./ets/entryability/EntryAbility.ets", "label": "$string:label" }
    ]
  }
}
`;
assert.deepEqual(check("module.json5", good), []);

assert.deepEqual(check("module.json5", good.replace("./ets/entryability/EntryAbility.ets", "./ets/entryability/Missing.ets")),
    ["srcEntry not found: ./ets/entryability/Missing.ets"]);

assert.deepEqual(check("module.json5", good.replace("\"mainElement\": \"EntryAbility\"", "\"mainElement\": \"Nope\"")),
    ["mainElement 'Nope' does not match any ability."]);

assert.deepEqual(check("module.json5", good.replace("\"$profile:main_pages\"", "\"$profile:missing_pages\"")),
    ["Profile not found: $profile:missing_pages"]);

assert.deepEqual(check("module.json5", good.replace("\"$string:label\"", "\"$string:missing\"")),
    ["label resource not found: $string:missing"]);

assert.deepEqual(check("module.json5", good.replace('"name": "entry",', '"name": "entry", "deviceTypes": ["unknownDevice"], "type": "entry",')).slice(0, 1), ["Unknown device type 'unknownDevice'."]);

const appDir = join(root, "AppScope");
mkdirSync(join(appDir, "resources/base/element"), { recursive: true });
writeFileSync(join(appDir, "resources/base/element/string.json"), JSON.stringify({ string: [{ name: "app_name", value: "x" }] }));
const appFile = join(appDir, "app.json5");
writeFileSync(appFile, `{
  "app": {
    "bundleName": "com.example.demo",
    "versionCode": 1000000,
    "versionName": "1.0.0",
    "label": "$string:app_name"
  }
}
`);
assert.deepEqual(collectProjectConfigDiagnostics(TextDocument.create("file://" + appFile, "json5", 1, `{
  "app": { "bundleName": "com.example.demo", "versionCode": 1, "label": "$string:app_name" }
}
`)).map((item) => item.message), []);

console.log("config checks passed");
