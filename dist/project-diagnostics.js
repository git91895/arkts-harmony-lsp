import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { TextDocument } from "vscode-languageserver-textdocument";
import { collectArkTSDiagnostics, collectArkUIStructureDiagnostics } from "./arkts-diagnostics.js";
import { collectResourceDiagnostics } from "./resource-diagnostics.js";
import { collectPageDiagnostics } from "./page-diagnostics.js";
import { collectUnusedImportDiagnostics } from "./unused-diagnostics.js";
import { collectComponentArgumentDiagnostics } from "./component-args-diagnostics.js";
import { collectPageRouteDiagnostics } from "./page-route-diagnostics.js";
import { collectApiVersionDiagnostics } from "./api-version-diagnostics.js";
import { collectTypeDiagnostics } from "./type-diagnostics.js";
import { compilerAvailable, usingBundledCompiler } from "./arkts-compiler.js";
import { requestCompilerDiagnostics } from "./compiler-client.js";
import { findHarmonyProjectRoot } from "./project.js";
import { resolveOhpmFile, unresolvedImportDiagnostics } from "./harmony-project.js";
import { resolveSdkFile } from "./sdk-resolver.js";

// Closed files use the same official compiler rules as open files when the
// compiler is available. Lightweight ArkTS checks remain the fallback.

export function findProjectRoot(startPath) {
    return findHarmonyProjectRoot(startPath);
}

export function listProjectSources(root, limit = 400) {
    const files = [];
    const walk = (dir) => {
        if (files.length >= limit) {
            return;
        }
        let entries;
        try {
            entries = readdirSync(dir, { withFileTypes: true });
        } catch {
            return;
        }
        for (const entry of entries) {
            if (files.length >= limit) {
                return;
            }
            if (entry.isDirectory()) {
                if (["node_modules", "oh_modules", "build", ".git", ".hvigor", ".idea", "preview"].includes(entry.name)) {
                    continue;
                }
                walk(join(dir, entry.name));
            } else if (entry.name.endsWith(".ets")) {
                files.push(join(dir, entry.name));
            }
        }
    };
    walk(root);
    return files;
}

function compilerUsableFor(filePath, text, options = {}) {
    return options.compilerDiagnostics !== false
        && compilerAvailable()
        && /\.(ets|ts)$/u.test(filePath)
        && text.length <= 400_000;
}

function collectSafe(collect, document, maxProblems) {
    try {
        return collect(document, maxProblems);
    } catch {
        return [];
    }
}

export async function collectProjectFileDiagnostics(filePath, maxProblems = 100, options = {}) {
    let text;
    try {
        text = readFileSync(filePath, "utf8");
    } catch {
        return [];
    }
    const uri = pathToFileURL(filePath).toString();
    const document = TextDocument.create(uri, "arkts", 1, text);
    const compilerUsable = compilerUsableFor(filePath, text, options);
    const diagnostics = [];
    diagnostics.push(...unresolvedImportDiagnostics(text, (specifier) => Boolean(resolveSdkFile(specifier) || resolveOhpmFile(filePath, specifier))));
    diagnostics.push(...collectSafe(collectPageDiagnostics, document, maxProblems)
        .filter((item) => !compilerUsable || !String(item.message).startsWith("语法错误"))
        .map(({ severity, source, message, range }) => ({ severity, source, message, range })));
    if (compilerUsable) {
        diagnostics.push(...collectSafe(collectArkUIStructureDiagnostics, document, maxProblems));
        if (usingBundledCompiler()) {
            diagnostics.push(...collectSafe(collectTypeDiagnostics, document, maxProblems));
        }
    } else {
        diagnostics.push(...collectSafe(collectArkTSDiagnostics, document, maxProblems));
        diagnostics.push(...collectSafe(collectTypeDiagnostics, document, maxProblems));
    }
    for (const collect of [
        collectResourceDiagnostics,
        collectUnusedImportDiagnostics,
        collectComponentArgumentDiagnostics,
        collectPageRouteDiagnostics,
        collectApiVersionDiagnostics,
    ]) {
        diagnostics.push(...collectSafe(collect, document, maxProblems));
    }
    if (compilerUsable) {
        let failed = false;
        const compiled = await requestCompilerDiagnostics(document, {
            maxProblems,
            projectProgram: options.projectProgram !== false,
            ignoredCodes: options.ignoredCodes,
            reportImplicitAny: options.reportImplicitAny === true,
            onFailure: () => {
                failed = true;
            },
        });
        if (failed) {
            diagnostics.push(...collectSafe(collectArkTSDiagnostics, document, maxProblems));
            diagnostics.push(...collectSafe(collectTypeDiagnostics, document, maxProblems));
        } else {
            diagnostics.push(...compiled);
        }
    }
    return diagnostics.slice(0, maxProblems);
}

export async function collectProjectDiagnostics(root, options = {}) {
    const limit = options.limit ?? 400;
    const openUris = new Set(options.openUris ?? []);
    const onFile = options.onFile ?? (() => {});
    const files = listProjectSources(root, limit);
    let checked = 0;
    for (const filePath of files) {
        const uri = pathToFileURL(filePath).toString();
        if (openUris.has(uri)) {
            continue;
        }
        const diagnostics = await collectProjectFileDiagnostics(filePath, options.maxProblems ?? 100, options);
        onFile(uri, diagnostics);
        checked += 1;
        options.onProgress?.(checked, files.length);
        if (checked % 10 === 0) {
            await new Promise((resolve) => setImmediate(resolve));
        }
    }
    return checked;
}
