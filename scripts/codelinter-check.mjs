import assert from "node:assert/strict";
import { existsSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { TextDocument } from "vscode-languageserver-textdocument";
import { codeLinterAvailable, collectCodeLinterDiagnostics } from "../dist/code-linter.js";

if (!codeLinterAvailable()) {
    console.log("codelinter check skipped: DevEco Code Linter not found");
    process.exit(0);
}

const project = process.env.CODELINTER_PROJECT ?? "/Users/ext.liliuqi1/DevEcoStudioProjects/MyApplication";
const config = `${project}/code-linter.json5`;
if (!existsSync(config)) {
    console.log("codelinter check skipped: no code-linter.json5 in the sample project");
    process.exit(0);
}
const file = `${project}/entry/src/main/ets/pages/ZzCodeLinterCheck.ets`;
const text = `import cryptoFramework from '@ohos.security.cryptoFramework';

export function unsafe(data: string): string {
  const md = cryptoFramework.createMd('MD5');
  return md.algName;
}
`;
writeFileSync(file, text);
try {
    const document = TextDocument.create("file://" + file, "arkts", 1, text);
    const diagnostics = await collectCodeLinterDiagnostics(document);
    const rules = diagnostics.map((item) => item.code);
    assert.ok(rules.includes("@security/no-unsafe-hash"), `expected the MD5 rule, got ${rules.join(", ")}`);
    assert.ok(diagnostics.every((item) => item.range.start.line >= 0), "ranges must be zero based");
    console.log("codelinter checks passed");
} finally {
    unlinkSync(file);
}
