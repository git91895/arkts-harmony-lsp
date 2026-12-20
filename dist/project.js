import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, extname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { TextDocument } from "vscode-languageserver-textdocument";
import { resolveOhpmFile } from "./harmony-project.js";
import { parseJson5 } from "./json5.js";
const projectRootMarkers = [
    "AppScope/app.json5",
    "hvigorfile.ts",
    "build-profile.json5",
    "oh-package.json5",
];
// Source walks skip `.hvigor`; the dependency map under `.hvigor/dependencyMap`
// is read separately by dependency-map.js and is not treated as project source.
const ignoredDirectories = new Set([".git", "node_modules", "oh_modules", "dist", "build", ".hvigor", ".preview"]);
const PROJECT_CACHE_TTL_MS = 30_000;
const projectDocumentCache = new Map();
const resolvableExtensions = [".ets", ".ts", ".d.ts"];
const builtinKitApis = {
    CoreFileKit: {
        exports: ["fileIo", "copy", "move"],
    },
    ArkUI: {
        exports: ["Row", "Column", "Text"],
    },
};
const builtinOhosApis = {
    "app.ability.common": {
        exports: ["AbilityStageContext", "Configuration", "HapModuleInfo"],
    },
};
function isHarmonyAppRoot(dir) {
    if (existsSync(join(dir, "AppScope/app.json5"))) {
        return true;
    }
    const profile = join(dir, "build-profile.json5");
    if (!existsSync(profile)) {
        return false;
    }
    try {
        return Boolean(parseJson5(readFileSync(profile, "utf8"))?.app);
    } catch {
        return false;
    }
}
function startDirectory(startPath) {
    try {
        return statSync(startPath).isDirectory() ? resolve(startPath) : resolve(dirname(startPath));
    } catch {
        return resolve(dirname(startPath));
    }
}
export function findHarmonyProjectRoot(startPath) {
    let current = startDirectory(startPath);
    let nearestMarker = null;
    for (let depth = 0; depth < 12; depth += 1) {
        if (isHarmonyAppRoot(current)) {
            return current;
        }
        if (!nearestMarker && projectRootMarkers.some((marker) => existsSync(join(current, marker)))) {
            nearestMarker = current;
        }
        const parent = dirname(current);
        if (parent === current) {
            break;
        }
        current = parent;
    }
    return nearestMarker;
}
export function detectArkTSProjectRoot(filePath) {
    return findHarmonyProjectRoot(filePath);
}
export function isArkTSSourceFile(filePath) {
    const extension = extname(filePath).toLowerCase();
    return extension === ".ets" || extension === ".ts";
}
export function listProjectSourceFiles(root) {
    const results = [];
    walkDirectory(root, results);
    return results.sort();
}
export function invalidateProjectContextCache() {
    projectDocumentCache.clear();
}
function readProjectDocument(filePath) {
    try {
        return TextDocument.create(pathToFileURL(filePath).toString(), languageIdForPath(filePath), 0, readFileSync(filePath, "utf8"));
    } catch {
        // Unreadable, locked, or concurrently deleted files must not break the request.
        return null;
    }
}
function cachedProjectDocuments(root) {
    const now = Date.now();
    const cached = projectDocumentCache.get(root);
    if (cached && now - cached.at < PROJECT_CACHE_TTL_MS) {
        return cached.documents;
    }
    if (projectDocumentCache.size > 32) {
        projectDocumentCache.clear();
    }
    const documents = listProjectSourceFiles(root).map(readProjectDocument).filter(Boolean);
    projectDocumentCache.set(root, { at: now, documents });
    return documents;
}
export function buildProjectContext(sourceUri, openDocuments) {
    if (!sourceUri.startsWith("file://")) {
        return { root: null, documents: openDocuments };
    }
    const sourcePath = fileURLToPath(sourceUri);
    const root = detectArkTSProjectRoot(sourcePath);
    if (!root) {
        return { root: null, documents: openDocuments };
    }
    const openDocumentMap = new Map(openDocuments.map((document) => [document.uri, document]));
    const documents = cachedProjectDocuments(root).map((document) => openDocumentMap.get(document.uri) ?? document);
    return { root, documents };
}
export function collectWorkspaceProjectContexts(openDocuments) {
    const roots = new Set();
    const contexts = [];
    for (const document of openDocuments) {
        if (!document.uri.startsWith("file://")) {
            continue;
        }
        const root = detectArkTSProjectRoot(fileURLToPath(document.uri));
        if (!root || roots.has(root)) {
            continue;
        }
        roots.add(root);
        contexts.push(buildProjectContext(document.uri, openDocuments));
    }
    if (contexts.length === 0) {
        contexts.push({ root: null, documents: openDocuments });
    }
    return contexts;
}
export function loadDocumentFromUri(uri, openDocuments) {
    const openDocument = openDocuments.find((document) => document.uri === uri);
    if (openDocument) {
        return openDocument;
    }
    if (!uri.startsWith("file://")) {
        return null;
    }
    const filePath = fileURLToPath(uri);
    if (!existsSync(filePath) || !isArkTSSourceFile(filePath)) {
        return null;
    }
    return TextDocument.create(uri, languageIdForPath(filePath), 0, readFileSync(filePath, "utf8"));
}
export function resolveImportedDocument(fromUri, specifier, documents) {
    if (specifier.startsWith(".")) {
        return resolveRelativeModule(fromUri, specifier, documents);
    }
    if (!fromUri.startsWith("file://")) {
        return null;
    }
    let fromFile;
    try {
        fromFile = fileURLToPath(fromUri);
    } catch {
        return null;
    }
    const resolved = resolveOhpmFile(fromFile, specifier);
    if (!resolved) {
        return null;
    }
    const uri = pathToFileURL(resolved).toString();
    const open = documents.find((document) => document.uri === uri);
    if (open) {
        return open;
    }
    try {
        return TextDocument.create(uri, languageIdForPath(resolved), 0, readFileSync(resolved, "utf8"));
    } catch {
        return null;
    }
}
export function resolveRelativeModule(fromUri, specifier, documents) {
    if (!fromUri.startsWith("file://") || !specifier.startsWith(".")) {
        return null;
    }
    const sourcePath = fileURLToPath(fromUri);
    const sourceDirectory = dirname(sourcePath);
    const candidateBase = resolve(sourceDirectory, specifier);
    const documentMap = new Map(documents.map((document) => [document.uri, document]));
    for (const filePath of buildModuleCandidates(candidateBase)) {
        const uri = pathToFileURL(filePath).toString();
        const openDocument = documentMap.get(uri);
        if (openDocument) {
            return openDocument;
        }
        if (existsSync(filePath) && isArkTSSourceFile(filePath)) {
            return TextDocument.create(uri, languageIdForPath(filePath), 0, readFileSync(filePath, "utf8"));
        }
    }
    return null;
}
const DEPENDENCY_WALK_LIMIT = 200;
function importSpecifiers(text) {
    const specifiers = [];
    const pattern = /(?:from\s*|import\s*\(\s*|import\s*)["']([^"']+)["']/gu;
    for (const match of text.matchAll(pattern)) {
        specifiers.push(match[1]);
    }
    return specifiers;
}
function uriForFile(filePath, openDocuments) {
    for (const document of openDocuments) {
        try {
            if (fileURLToPath(document.uri) === filePath) {
                return document.uri;
            }
        } catch {
            // ignore documents whose URI is not a file path
        }
    }
    return pathToFileURL(filePath).toString();
}
function resolveImportUri(fromUri, specifier, openDocuments) {
    if (specifier.startsWith(".")) {
        return resolveRelativeModule(fromUri, specifier, openDocuments)?.uri ?? null;
    }
    if (!fromUri.startsWith("file://")) {
        return null;
    }
    let fromFile;
    try {
        fromFile = fileURLToPath(fromUri);
    } catch {
        return null;
    }
    const resolved = resolveOhpmFile(fromFile, specifier);
    return resolved ? uriForFile(resolved, openDocuments) : null;
}
function readDependencyText(uri, openDocuments) {
    const openDocument = openDocuments.find((document) => document.uri === uri);
    if (openDocument) {
        return openDocument.getText();
    }
    try {
        return readFileSync(fileURLToPath(uri), "utf8");
    } catch {
        return null;
    }
}
// Open documents that import `changedUris`, including through a closed barrel
// (`Index` -> `./barrel` -> `./Foo`) and through a package specifier
// (`import { Foo } from '@bundle/lib'`). Package graphs are only entered from
// an open document; files reached that way are then followed by relative
// re-exports, so a dependency's own dependencies are not walked.
export function openCompilerDependents(openDocuments, changedUris) {
    const openUris = new Set(openDocuments.map((document) => document.uri));
    const importsOf = new Map();
    const pending = openDocuments.map((document) => ({ uri: document.uri, followPackages: true }));
    const queued = new Set(openUris);
    let scanned = 0;
    while (pending.length > 0 && scanned < DEPENDENCY_WALK_LIMIT) {
        const current = pending.pop();
        scanned += 1;
        const text = readDependencyText(current.uri, openDocuments);
        const targets = [];
        if (text !== null) {
            for (const specifier of importSpecifiers(text)) {
                if (!specifier.startsWith(".") && !current.followPackages) {
                    continue;
                }
                const target = resolveImportUri(current.uri, specifier, openDocuments);
                if (!target || target === current.uri) {
                    continue;
                }
                targets.push(target);
                if (!queued.has(target)) {
                    queued.add(target);
                    pending.push({ uri: target, followPackages: false });
                }
            }
        }
        importsOf.set(current.uri, targets);
    }
    const reverse = new Map();
    for (const [from, targets] of importsOf) {
        for (const target of targets) {
            let dependents = reverse.get(target);
            if (!dependents) {
                dependents = new Set();
                reverse.set(target, dependents);
            }
            dependents.add(from);
        }
    }
    const dependents = new Set();
    const queue = [...changedUris];
    const seen = new Set(changedUris);
    while (queue.length > 0) {
        const uri = queue.pop();
        for (const dependent of reverse.get(uri) ?? []) {
            if (seen.has(dependent)) {
                continue;
            }
            seen.add(dependent);
            if (openUris.has(dependent)) {
                dependents.add(dependent);
            }
            queue.push(dependent);
        }
    }
    return dependents;
}
export function resolveModuleSpecifier(fromUri, specifier, documents) {
    if (specifier.startsWith(".")) {
        const document = resolveRelativeModule(fromUri, specifier, documents);
        return document ? { kind: "relative", specifier, document } : null;
    }
    if (specifier.startsWith("@kit.")) {
        const rawModuleName = specifier.slice("@kit.".length);
        const api = builtinKitApis[rawModuleName] ?? { exports: [rawModuleName] };
        const moduleName = rawModuleName === "CoreFileKit" ? "CoreFileFileKit" : rawModuleName;
        return {
            kind: "kit",
            specifier,
            moduleName,
            api,
            document: buildVirtualModuleDocument(specifier, api.exports),
        };
    }
    if (specifier.startsWith("@ohos.")) {
        const moduleName = specifier.slice("@ohos.".length);
        const api = builtinOhosApis[moduleName] ?? { exports: [moduleName.split(".").at(-1) ?? moduleName] };
        return {
            kind: "ohos",
            specifier,
            moduleName,
            api,
            document: buildVirtualModuleDocument(specifier, api.exports),
        };
    }
    return null;
}
export function listRelativeModuleSpecifiers(fromUri, prefix, documents) {
    if (!fromUri.startsWith("file://")) {
        return [];
    }
    const sourcePath = fileURLToPath(fromUri);
    const sourceDirectory = dirname(sourcePath);
    const currentPrefix = prefix || ".";
    const normalizedPrefix = currentPrefix.replace(/\\/gu, "/");
    const specifiers = new Set();
    for (const document of documents) {
        if (!document.uri.startsWith("file://") || document.uri === fromUri) {
            continue;
        }
        const targetPath = fileURLToPath(document.uri);
        const relativePath = relative(sourceDirectory, targetPath).split(sep).join("/");
        const withoutExtension = stripModuleExtension(relativePath);
        const candidate = withoutExtension.startsWith(".") ? withoutExtension : `./${withoutExtension}`;
        if (candidate.startsWith(normalizedPrefix)) {
            specifiers.add(candidate);
        }
    }
    return [...specifiers].sort();
}
function walkDirectory(current, results) {
    let entries;
    try {
        entries = readdirSync(current, { withFileTypes: true });
    } catch {
        return;
    }
    for (const entry of entries) {
        const fullPath = join(current, entry.name);
        if (entry.isDirectory()) {
            if (!ignoredDirectories.has(entry.name)) {
                walkDirectory(fullPath, results);
            }
            continue;
        }
        if (!entry.isFile()) {
            continue;
        }
        if (isArkTSSourceFile(fullPath)) {
            results.push(fullPath);
        }
    }
}
function languageIdForPath(filePath) {
    return extname(filePath).toLowerCase() === ".ets" ? "arkts" : "typescript";
}
function buildModuleCandidates(candidateBase) {
    const candidates = new Set();
    if (extname(candidateBase)) {
        candidates.add(candidateBase);
    }
    for (const extension of resolvableExtensions) {
        candidates.add(`${candidateBase}${extension}`);
        candidates.add(join(candidateBase, `index${extension}`));
    }
    return [...candidates];
}
function stripModuleExtension(filePath) {
    for (const extension of resolvableExtensions) {
        if (filePath.endsWith(extension)) {
            return filePath.slice(0, -extension.length);
        }
    }
    return filePath;
}
function buildVirtualModuleDocument(specifier, exports) {
    const body = exports.length > 0 ? exports.map((name) => `export const ${name} = undefined;`).join("\n") : "export {};";
    return TextDocument.create(`arkts-lsp:${specifier}`, "typescript", 0, body);
}
