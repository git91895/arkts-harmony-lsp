import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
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
assert.deepEqual(check("module.json5", `{
  "module": {
    // comment
    "name": "entry",
    "type": "entry",
    "mainElement": "EntryAbility",
    "pages": "$profile:main_pages",
    "abilities": [
      { "name": "EntryAbility", "srcEntry": "./ets/entryability/EntryAbility.ets", "label": "$string:label" },
    ],
  },
}`), []);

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

const ohPackage = join(root, "oh-package.json5");
writeFileSync(ohPackage, `{
  "name": "demo",
  "dependencies": {
    "ghost": "1.0.0",
    "local": "file:./missing-lib"
  }
}
`);
const ohMessages = collectProjectConfigDiagnostics(
    TextDocument.create("file://" + ohPackage, "json5", 1, `{
  "name": "demo",
  "dependencies": {
    "ghost": "1.0.0",
    "local": "file:./missing-lib"
  }
}
`),
).map((item) => item.message);
assert.ok(ohMessages.some((message) => message.includes("ghost") && message.includes("oh_modules")));
assert.ok(ohMessages.some((message) => message.includes("file:./missing-lib")));

const urlPackage = join(root, "url-oh-package.json5");
writeFileSync(urlPackage, `{
  "name": "demo",
  "homepage": "https://example.com/docs",
  "dependencies": {}
}
`);
assert.deepEqual(collectProjectConfigDiagnostics(
    TextDocument.create("file://" + urlPackage, "json5", 1, readFileSync(urlPackage, "utf8")),
).map((item) => item.message), []);

const vendorDir = join(root, "oh_modules/@ohos/hypium");
mkdirSync(vendorDir, { recursive: true });
const vendorPackage = join(vendorDir, "oh-package.json5");
writeFileSync(vendorPackage, `{
  "name": "@ohos/hypium",
  "repository": "https://gitee.com/openharmony/testfwk_arkxtest",
  "dependencies": { "missing": "1.0.0" }
}
`);
assert.deepEqual(collectProjectConfigDiagnostics(
    TextDocument.create("file://" + vendorPackage, "json5", 1, readFileSync(vendorPackage, "utf8")),
).map((item) => item.message), []);

const generatedDir = join(root, ".hvigor/dependencyMap");
mkdirSync(generatedDir, { recursive: true });
const generatedPackage = join(generatedDir, "oh-package.json5");
writeFileSync(generatedPackage, `{
  "name": "demo",
  "dependencies": { "gfalibrary": "file:./har/gfalibrary.har" }
}
`);
assert.deepEqual(collectProjectConfigDiagnostics(
    TextDocument.create("file://" + generatedPackage, "json5", 1, readFileSync(generatedPackage, "utf8")),
).map((item) => item.message), []);

const hvigorConfig = join(root, "hvigor/hvigor-config.json5");
mkdirSync(join(root, "hvigor"), { recursive: true });
writeFileSync(hvigorConfig, `{
  "modelVersion": "6.0.2",
  "execution": {
    // keep comments
    "daemon": true,
  },
}
`);
assert.deepEqual(collectProjectConfigDiagnostics(
    TextDocument.create("file://" + hvigorConfig, "json5", 1, readFileSync(hvigorConfig, "utf8")),
).map((item) => item.message), []);
writeFileSync(hvigorConfig, "{");
assert.equal(collectProjectConfigDiagnostics(
    TextDocument.create("file://" + hvigorConfig, "json5", 1, readFileSync(hvigorConfig, "utf8")),
)[0]?.code, "config-syntax");

console.log("config checks passed");
