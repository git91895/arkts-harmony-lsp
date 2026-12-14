import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { TextDocument } from "vscode-languageserver-textdocument";
import { collectArkTSDiagnostics } from "./arkts-diagnostics.js";
import { collectResourceDiagnostics } from "./resource-diagnostics.js";
import { collectPageDiagnostics } from "./page-diagnostics.js";
import { collectUnusedImportDiagnostics } from "./unused-diagnostics.js";
import { collectComponentArgumentDiagnostics } from "./component-args-diagnostics.js";
import { collectPageRouteDiagnostics } from "./page-route-diagnostics.js";
import { collectApiVersionDiagnostics } from "./api-version-diagnostics.js";

// Diagnostics for files that are not open in the editor. Only the analyses that
// do not need a full TypeScript program run here; the compiler stays per-document.

const ROOT_MARKERS = ["build-profile.json5", "oh-package.json5"];

export function findProjectRoot(startPath) {
    let current = startPath;
    for (let depth = 0; depth < 12; depth += 1) {
        if (ROOT_MARKERS.some((marker) => existsSync(join(current, marker)))) {
            return current;
        }
        const parent = dirname(current);
        if (parent === current) {
            break;
        }
        current = parent;
    }
    return null;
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

export function collectProjectFileDiagnostics(filePath, maxProblems = 100) {
    let text;
    try {
        text = readFileSync(filePath, "utf8");
    } catch {
        return [];
    }
    const uri = pathToFileURL(filePath).toString();
    const document = TextDocument.create(uri, "arkts", 1, text);
    const diagnostics = [];
    for (const collect of [
        collectArkTSDiagnostics,
        collectResourceDiagnostics,
        collectPageDiagnostics,
        collectUnusedImportDiagnostics,
        collectComponentArgumentDiagnostics,
        collectPageRouteDiagnostics,
        collectApiVersionDiagnostics,
    ]) {
        try {
            diagnostics.push(...collect(document, maxProblems));
        } catch {
            continue;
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
        const diagnostics = collectProjectFileDiagnostics(filePath, options.maxProblems ?? 100);
        onFile(uri, diagnostics);
        checked += 1;
        if (checked % 10 === 0) {
            await new Promise((resolve) => setImmediate(resolve));
        }
    }
    return checked;
}
