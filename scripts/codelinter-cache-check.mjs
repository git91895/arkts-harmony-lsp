import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TextDocument } from "vscode-languageserver-textdocument";
import { collectCodeLinterDiagnostics } from "../dist/code-linter.js";

// The DevEco Code Linter CLI can exit non-zero while still writing a complete
// report. Use a fake CLI to verify that such a report is cached instead of
// being recomputed on every request.

const root = mkdtempSync(join(tmpdir(), "arkts-codelinter-cache-"));
const log = join(root, "calls.log");
const fakeCli = join(root, "fake-codelinter.mjs");
const config = join(root, "code-linter.json5");
const sourceFile = join(root, "Example.ets");
const source = "export const value = 1;\n";
writeFileSync(config, "{}");
writeFileSync(sourceFile, source);
writeFileSync(fakeCli, `import { appendFileSync, writeFileSync } from "node:fs";
const args = process.argv.slice(2);
const output = args[args.indexOf("-o") + 1];
const input = args[args.length - 1];
appendFileSync(process.env.FAKE_CLI_LOG, "call\\n");
writeFileSync(output, JSON.stringify([{
  filePath: input,
  messages: [{ line: 1, column: 1, severity: "error", message: "fake finding", rule: "@fake/rule" }],
}]));
process.exit(1);
`);

const previousCli = process.env.DEVECO_CODELINTER_CLI;
const previousLog = process.env.FAKE_CLI_LOG;
process.env.DEVECO_CODELINTER_CLI = fakeCli;
process.env.FAKE_CLI_LOG = log;
try {
    const document = TextDocument.create("file://" + sourceFile, "arkts", 1, source);
    const first = await collectCodeLinterDiagnostics(document);
    assert.equal(first.length, 1);
    assert.equal(first[0].code, "@fake/rule");
    assert.equal(readFileSync(log, "utf8").trim().split("\n").length, 1, "the CLI should run once");
    const second = await collectCodeLinterDiagnostics(document);
    assert.equal(second.length, 1);
    assert.equal(readFileSync(log, "utf8").trim().split("\n").length, 1, "a valid report must be cached even on a non-zero exit");
    console.log("codelinter cache checks passed");
} finally {
    if (previousCli === undefined) {
        delete process.env.DEVECO_CODELINTER_CLI;
    } else {
        process.env.DEVECO_CODELINTER_CLI = previousCli;
    }
    if (previousLog === undefined) {
        delete process.env.FAKE_CLI_LOG;
    } else {
        process.env.FAKE_CLI_LOG = previousLog;
    }
    rmSync(root, { recursive: true, force: true });
}
