import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TextDocument } from "vscode-languageserver-textdocument";
import { codeLinterAvailable, collectCodeLinterDiagnostics, findCodeLinterCli } from "../dist/code-linter.js";

if (!codeLinterAvailable()) {
    console.log("SKIP: DevEco Code Linter not found; set DEVECO_CODELINTER_CLI to run this check.");
    if (process.env.REQUIRE_CODELINTER === "1") {
        console.error("REQUIRE_CODELINTER=1 was set, so a missing Code Linter is a failure.");
        process.exit(1);
    }
    process.exit(0);
}

const cli = findCodeLinterCli();
const project = mkdtempSync(join(tmpdir(), "arkts-codelinter-"));
const home = join(project, "home");
mkdirSync(home, { recursive: true });
const pages = join(project, "entry/src/main/ets/pages");
mkdirSync(pages, { recursive: true });

// The Code Linter locates the project through these DevEco manifest files.
writeFileSync(join(project, "build-profile.json5"), JSON.stringify({
    app: {
        products: [{
            name: "default",
            compatibleSdkVersion: "6.0.2(22)",
            targetSdkVersion: "6.0.2(22)",
            runtimeOS: "HarmonyOS",
        }],
    },
    modules: [{ name: "entry", srcPath: "./entry" }],
}));
writeFileSync(join(project, "hvigorfile.ts"), "");
writeFileSync(join(project, "oh-package.json5"), JSON.stringify({ name: "codelinter-check", version: "1.0.0", dependencies: {} }));
writeFileSync(join(project, "entry/build-profile.json5"), "{}");
writeFileSync(join(project, "entry/oh-package.json5"), JSON.stringify({ name: "entry", version: "1.0.0", dependencies: {} }));
writeFileSync(join(project, "entry/src/main/module.json5"), JSON.stringify({
    module: {
        name: "entry",
        type: "entry",
        mainElement: "EntryAbility",
        deviceTypes: ["phone"],
        pages: "$profile:main_pages",
        abilities: [{ name: "EntryAbility", srcEntry: "./ets/entryability/EntryAbility.ets" }],
    },
}));
writeFileSync(join(project, "code-linter.json5"), JSON.stringify({
    files: ["**/*.ets", "**/*.ts"],
    ignore: [],
    ruleSet: [
        "plugin:@performance/recommended",
        "plugin:@typescript-eslint/recommended",
        "plugin:@security/recommended",
    ],
    rules: { "@security/no-unsafe-hash": "error" },
}));
const file = join(pages, "ZzCodeLinterCheck.ets");
const text = `import cryptoFramework from '@ohos.security.cryptoFramework';

// console.log('info')

export function unsafe(data: string): string {
  const md = cryptoFramework.createMd('MD5');
  return md.algName;
}

@Entry
@Component
struct LinterPage {
  private data: string[] = ['1', '2', '3'];

  build() {
    Column() {
      ForEach(this.data, (item: string, index: number) => {
        Text(item)
      })
    }
  }
}
`;
writeFileSync(file, text);
const document = TextDocument.create("file://" + file, "arkts", 1, text);
const tsFile = join(pages, "ZzCodeLinterTypes.ts");
const tsText = `let loose: any = 1;

export function value() {
  return loose;
}
`;
writeFileSync(tsFile, tsText);
const tsDocument = TextDocument.create("file://" + tsFile, "typescript", 1, tsText);

// Redirect the CLI's ~/.codelinter log directory into the fixture so this test
// never touches the developer's home directory.
const previousHome = process.env.HOME;
const previousProfile = process.env.USERPROFILE;
const previousCli = process.env.DEVECO_CODELINTER_CLI;
process.env.HOME = home;
if (process.platform === "win32") {
    process.env.USERPROFILE = home;
}
process.env.DEVECO_CODELINTER_CLI = cli;
try {
    const diagnostics = await collectCodeLinterDiagnostics(document);
    const rules = diagnostics.map((item) => item.code);
    assert.ok(rules.includes("@security/no-unsafe-hash"), `expected the MD5 rule, got ${rules.join(", ")}`);
    assert.ok(rules.includes("@security/no-commented-code"), `expected the commented-code rule, got ${rules.join(", ")}`);
    assert.ok(rules.includes("@performance/foreach-args-check"), `expected the ForEach rule, got ${rules.join(", ")}`);
    assert.ok(diagnostics.every((item) => item.range.start.line >= 0), "ranges must be zero based");
    const tsDiagnostics = await collectCodeLinterDiagnostics(tsDocument);
    const tsRules = tsDiagnostics.map((item) => item.code);
    assert.ok(tsRules.includes("@typescript-eslint/no-explicit-any"), `expected the TypeScript rule, got ${tsRules.join(", ")}`);
    assert.ok(tsRules.includes("@typescript-eslint/explicit-function-return-type"), `expected the return-type rule, got ${tsRules.join(", ")}`);
    console.log("codelinter checks passed");
} finally {
    if (previousHome === undefined) {
        delete process.env.HOME;
    } else {
        process.env.HOME = previousHome;
    }
    if (previousProfile === undefined) {
        delete process.env.USERPROFILE;
    } else {
        process.env.USERPROFILE = previousProfile;
    }
    if (previousCli === undefined) {
        delete process.env.DEVECO_CODELINTER_CLI;
    } else {
        process.env.DEVECO_CODELINTER_CLI = previousCli;
    }
    rmSync(project, { recursive: true, force: true });
}
