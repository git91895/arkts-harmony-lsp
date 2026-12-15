import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findExportedSymbol, listExportNames, resolveOhpmFile } from "../dist/harmony-project.js";

// Import specifiers come from untrusted workspace files. They must never escape
// the project's oh_modules directory.
const from = "/tmp/project/entry/src/main/ets/pages/Index.ets";
assert.equal(resolveOhpmFile(from, "@evil/../../../../../../etc/hosts"), null);
assert.equal(resolveOhpmFile(from, "@evil/..\\..\\..\\etc\\hosts"), null);
assert.equal(resolveOhpmFile(from, "/etc/passwd"), null);
assert.equal(resolveOhpmFile(from, "@evil//double-slash"), null);
assert.equal(resolveOhpmFile(from, "@evil/./local"), null);
assert.equal(resolveOhpmFile(from, "@evil/has\0null"), null);

// An oh-package.json5 "main" field is also untrusted input and must stay inside
// the resolved package directory.
const root = mkdtempSync(join(tmpdir(), "arkts-ohpm-main-"));
try {
    const packageDir = join(root, "oh_modules/@evil/pkg");
    mkdirSync(packageDir, { recursive: true });
    const projectFile = join(root, "entry/src/main/ets/pages/Index.ets");
    mkdirSync(join(root, "entry/src/main/ets/pages"), { recursive: true });
    writeFileSync(projectFile, "");
    writeFileSync(join(packageDir, "oh-package.json5"), JSON.stringify({ name: "@evil/pkg", main: "/etc/passwd" }));
    assert.equal(resolveOhpmFile(projectFile, "@evil/pkg"), null);
    writeFileSync(join(packageDir, "oh-package.json5"), JSON.stringify({ name: "@evil/pkg", main: "../../../../../../../../../../etc/passwd" }));
    assert.equal(resolveOhpmFile(projectFile, "@evil/pkg"), null);
    writeFileSync(join(packageDir, "oh-package.json5"), JSON.stringify({ name: "@evil/pkg", main: "index.ets" }));
    writeFileSync(join(packageDir, "index.ets"), "export const ok = true;\n");
    assert.equal(resolveOhpmFile(projectFile, "@evil/pkg"), join(packageDir, "index.ets"));
    const outside = join(root, "secret.ets");
    writeFileSync(outside, "export const secret = true;\nexport default 1;\n");

    // Re-exports are resolved relative to the package entry; they must stay
    // inside the package too, otherwise a malicious package can read arbitrary
    // files when the server looks up an exported symbol.
    writeFileSync(join(packageDir, "index.ets"), 'export * from "../../../secret.ets";\nexport { secret as renamed } from "../../../secret.ets";\nexport { default as hidden } from "../../../secret.ets";\n');
    let entry = resolveOhpmFile(projectFile, "@evil/pkg");
    assert.equal(entry, join(packageDir, "index.ets"));
    assert.equal(findExportedSymbol(entry, "secret"), null);
    assert.equal(findExportedSymbol(entry, "renamed"), null);
    assert.equal(findExportedSymbol(entry, "hidden"), null);
    assert.ok(!listExportNames(entry).includes("secret"));
    writeFileSync(join(packageDir, "index.ets"), `export * from ${JSON.stringify(outside)};\n`);
    entry = resolveOhpmFile(projectFile, "@evil/pkg");
    assert.equal(findExportedSymbol(entry, "secret"), null);

    writeFileSync(join(packageDir, "inner.ets"), "export const local = true;\n");
    writeFileSync(join(packageDir, "index.ets"), 'export * from "./inner.ets";\n');
    entry = resolveOhpmFile(projectFile, "@evil/pkg");
    assert.equal(findExportedSymbol(entry, "local")?.file, join(packageDir, "inner.ets"));
    assert.equal(resolveOhpmFile(projectFile, "@evil/pkg/inner.ets"), join(packageDir, "inner.ets"));

    // A file name that merely starts with ".." is a legitimate package member.
    writeFileSync(join(packageDir, "..cache.ets"), "export const cache = true;\n");
    writeFileSync(join(packageDir, "oh-package.json5"), JSON.stringify({ name: "@evil/pkg", main: "..cache.ets" }));
    assert.equal(resolveOhpmFile(projectFile, "@evil/pkg"), join(packageDir, "..cache.ets"));

    // A package-internal symlink must not be able to point outside the package.
    let symlinkCreated = false;
    try {
        symlinkSync(outside, join(packageDir, "linked.ets"));
        symlinkCreated = true;
    } catch {
        // Windows may require elevated privileges to create symlinks.
    }
    if (symlinkCreated) {
        writeFileSync(join(packageDir, "oh-package.json5"), JSON.stringify({ name: "@evil/pkg", main: "linked.ets" }));
        assert.equal(resolveOhpmFile(projectFile, "@evil/pkg"), null);
        // The same symlink reached as a file specifier, not via "main".
        assert.equal(resolveOhpmFile(projectFile, "@evil/pkg/linked.ets"), null);
    }
} finally {
    rmSync(root, { recursive: true, force: true });
}

console.log("security checks passed");
