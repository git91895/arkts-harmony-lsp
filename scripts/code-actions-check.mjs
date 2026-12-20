import assert from "node:assert/strict";
import { TextDocument } from "vscode-languageserver-textdocument";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { buildCreateMethodActions, buildMissingImportActions, buildOhPackageActions, buildOrganizeImportsAction, buildQuickFixActions, buildSuggestionActions, wrapInTryCatch } from "../dist/code-actions.js";
import { sdkImportFor } from "../dist/sdk-imports.js";

let sequence = 0;
function doc(text) {
    sequence += 1;
    return TextDocument.create(`file:///tmp/action-${sequence}.ets`, "arkts", 1, text);
}

const importText = `import { A, B } from './x';
import Other from './y';

const value = 1;
`;
const importDocument = doc(importText);
const importActions = buildQuickFixActions(importDocument, [{
    code: "unused-import",
    range: { start: { line: 0, character: 9 }, end: { line: 0, character: 10 } },
    message: "Unused import 'A'.",
}]);
assert.equal(importActions.length, 1);
assert.deepEqual(importActions[0].edit.changes[importDocument.uri][0], {
    range: { start: { line: 0, character: 9 }, end: { line: 0, character: 12 } },
    newText: "",
});

const structText = `@Component
struct Page {
  @State title: string = '';
}
`;
const structDocument = doc(structText);
const structActions = buildQuickFixActions(structDocument, [{
    code: "struct-missing-build",
    range: { start: { line: 1, character: 7 }, end: { line: 1, character: 11 } },
    message: "struct 缺少 build() 方法。",
}]);
assert.equal(structActions.length, 1);
assert.deepEqual(structActions[0].edit.changes[structDocument.uri][0], {
    range: { start: { line: 3, character: 0 }, end: { line: 3, character: 0 } },
    newText: "  build() {\n  }\n",
});

const suggestionDocument = doc(`var count = 1;\n`);
const suggestionActions = buildSuggestionActions(suggestionDocument, [{
    code: "5",
    range: { start: { line: 0, character: 0 }, end: { line: 0, character: 3 } },
    message: 'Use "let" instead of "var" (arkts-no-var)',
}]);
assert.equal(suggestionActions[0].title, "Change 'var' to 'let'");

const didYouMean = buildSuggestionActions(suggestionDocument, [{
    code: "2552",
    range: { start: { line: 0, character: 0 }, end: { line: 0, character: 10 } },
    message: "Cannot find name 'Component2'. Did you mean 'Component'?",
}]);
assert.equal(didYouMean[0].title, "Change to 'Component'");

const throwingText = `async function f(ctx: Context): Promise<void> {
  const prefs = await preferences.getPreferences(ctx, 'cfg');
  console.log(prefs);
}
`;
const throwingDocument = doc(throwingText);
const throwingEdit = wrapInTryCatch(throwingDocument, {
    code: "28040",
    range: { start: { line: 1, character: 2 }, end: { line: 1, character: 61 } },
    message: "Function may throw exceptions. Special handling is required.",
});
assert.deepEqual(throwingEdit.range, { start: { line: 1, character: 0 }, end: { line: 1, character: 61 } });
assert.ok(throwingEdit.newText.includes("try {"));
assert.ok(throwingEdit.newText.includes("} catch (error) {"));
assert.equal(throwingEdit.newText.includes("console.log(prefs)"), false);

const insideTry = `async function f(ctx: Context): Promise<void> {
  try {
    const prefs = await preferences.getPreferences(ctx, 'cfg');
  } catch (error) {
  }
}
`;
assert.equal(wrapInTryCatch(doc(insideTry), {
    code: "28040",
    range: { start: { line: 2, character: 4 }, end: { line: 2, character: 63 } },
    message: "",
}), null);

const organizeText = `import { b } from './b';
import { a } from './a';

const value = 1;
`;
const organizeDocument = doc(organizeText);
const organizeAction = buildOrganizeImportsAction(organizeDocument);
assert.equal(organizeAction.title, "Organize imports");
assert.equal(organizeAction.edit.changes[organizeDocument.uri][0].newText, "import { a } from './a';\nimport { b } from './b';");
assert.equal(buildOrganizeImportsAction(doc("import { a } from './a';\n\nconst value = 1;\n")), null);

const splitImports = `import { b } from './b';
import { a } from './a';

export const value = 1;

import { d } from './d';
import { c } from './c';
`;
const splitDocument = doc(splitImports);
const splitAction = buildOrganizeImportsAction(splitDocument);
assert.equal(splitAction.edit.changes[splitDocument.uri].length, 2);
assert.equal(splitAction.edit.changes[splitDocument.uri][0].newText, "import { a } from './a';\nimport { b } from './b';");

const methodDocument = doc(`@Component
struct Page {
  build() {
    Column() {
    }
  }
}
`);
const methodActions = buildCreateMethodActions(methodDocument, [{
    code: "2339",
    range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } },
    message: "Property 'helper' does not exist on type 'Page'.",
}]);
assert.equal(methodActions[0].title, "Create method 'helper'");
assert.ok(methodActions[0].edit.changes[methodDocument.uri][0].newText.includes("helper(): void {"));

const targetDocument = doc(`export class Helper {
  static value = 1;
}
`);
const usageDocument = doc(`const v = Helper.value;
`);
const missingImportActions = buildMissingImportActions(usageDocument, [{
    code: "2304",
    range: { start: { line: 0, character: 10 }, end: { line: 0, character: 16 } },
    message: "Cannot find name 'Helper'.",
}], { documents: [targetDocument, usageDocument] });
assert.ok(/^Import 'Helper' from '\.\/action-\d+'$/u.test(missingImportActions[0].title), missingImportActions[0].title);

const sdkWindow = sdkImportFor("window");
if (sdkWindow) {
    assert.ok(["@kit.ArkUI", "@ohos.window"].includes(sdkWindow.specifier), sdkWindow.specifier);
}

const kitAbility = sdkImportFor("UIAbility");
if (kitAbility) {
    assert.equal(kitAbility.specifier, "@kit.AbilityKit");
}

const ohpmRoot = mkdtempSync(join(tmpdir(), "arkts-ohpm-import-"));
mkdirSync(join(ohpmRoot, "entry/src/main/ets"), { recursive: true });
mkdirSync(join(ohpmRoot, "oh_modules/@bundle/lib"), { recursive: true });
writeFileSync(join(ohpmRoot, "oh-package.json5"), "{}\n");
writeFileSync(join(ohpmRoot, "oh_modules/@bundle/lib/oh-package.json5"), JSON.stringify({ name: "@bundle/lib", main: "index.ets" }));
writeFileSync(join(ohpmRoot, "oh_modules/@bundle/lib/index.ets"), "export class BundleHelper {}\n");
const ohpmUsagePath = join(ohpmRoot, "entry/src/main/ets/Index.ets");
const ohpmUsage = TextDocument.create(pathToFileURL(ohpmUsagePath).href, "arkts", 1, "const helper = BundleHelper;\n");
const ohpmActions = buildMissingImportActions(ohpmUsage, [{
    code: "2304",
    range: { start: { line: 0, character: 15 }, end: { line: 0, character: 27 } },
    message: "Cannot find name 'BundleHelper'.",
}]);
assert.equal(ohpmActions[0]?.title, "Import 'BundleHelper' from '@bundle/lib'");

const ohPackageText = `{
  "name": "demo",
  "dependencies": {
    "ghost": "1.0.0"
  }
}
`;
const ohPackageDocument = TextDocument.create("file:///tmp/oh-package.json5", "json5", 1, ohPackageText);
const ohPackageActions = buildOhPackageActions(ohPackageDocument, [{
    code: "oh-package-not-installed",
    range: { start: { line: 3, character: 5 }, end: { line: 3, character: 12 } },
    message: "Dependency 'ghost' is declared but not installed under oh_modules.",
}]);
assert.equal(ohPackageActions[0].title, "Remove dependency 'ghost'");
assert.equal(ohPackageActions[0].edit.changes[ohPackageDocument.uri][0].range.start.line, 3);

console.log("code action checks passed");
