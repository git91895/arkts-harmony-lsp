import assert from "node:assert/strict";
import { existsSync, writeFileSync, unlinkSync, mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TextDocument } from "vscode-languageserver-textdocument";
import { compilerAvailable } from "../dist/arkts-compiler.js";
import { requestCompilerDiagnostics, stopCompilerWorker } from "../dist/compiler-client.js";

if (!compilerAvailable()) {
    console.log("compiler check skipped: DevEco ohos-typescript not found");
    process.exit(0);
}

const root = mkdtempSync(join(tmpdir(), "arkts-compiler-"));
const pages = join(root, "entry/src/main/ets/pages");
mkdirSync(pages, { recursive: true });
const file = join(pages, "Index.ets");
const text = `@Entry
@Component
struct Index {
  build() {
    Column() {
      Text(this.title)
    }
  }
}
`;
writeFileSync(file, text);
try {
    const document = TextDocument.create("file://" + file, "arkts", 1, text);
    const diagnostics = await requestCompilerDiagnostics(document, { openDocuments: [{ uri: document.uri, text }] });
    const codes = diagnostics.map((item) => item.code);
    assert.ok(codes.includes("2339"), `expected a property error, got ${codes.join(", ")}`);
    console.log("compiler worker checks passed");
} finally {
    stopCompilerWorker();
    unlinkSync(file);
}
