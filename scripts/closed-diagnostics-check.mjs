import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { collectProjectFileDiagnostics } from "../dist/project-diagnostics.js";
import { compilerAvailable } from "../dist/arkts-compiler.js";
import { stopCompilerWorker } from "../dist/compiler-client.js";

if (!compilerAvailable()) {
    console.log("SKIP: compiler not available");
    process.exit(0);
}

const root = mkdtempSync(join(tmpdir(), "arkts-closed-diag-"));
writeFileSync(join(root, "oh-package.json5"), JSON.stringify({ name: "closed" }));
writeFileSync(join(root, "build-profile.json5"), JSON.stringify({ app: { products: [{ name: "default" }] } }));
const file = join(root, "RecordUse.ets");
writeFileSync(file, `export function readCmd(root: Record<string, Object>): Object {
  return root['cmd'];
}
`);

const lightweight = await collectProjectFileDiagnostics(file, 100, { compilerDiagnostics: false });
const compiled = await collectProjectFileDiagnostics(file, 100, { compilerDiagnostics: true, projectProgram: false });
stopCompilerWorker();

assert.ok(
    lightweight.some((item) => String(item.message).includes("arkts-no-utility-types")),
    `lightweight should still flag Record: ${lightweight.map((item) => item.message).join(" | ")}`,
);
assert.ok(
    !compiled.some((item) => String(item.message).includes("arkts-no-utility-types") || String(item.message).includes("Record")),
    `closed compiler diagnostics should match the open-file compiler: ${compiled.map((item) => item.message).join(" | ")}`,
);

console.log("closed diagnostics checks passed");
