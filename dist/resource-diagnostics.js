import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { DiagnosticSeverity } from "vscode-languageserver/node.js";
import { parseArkTS } from "./parser.js";
import { escapeRegExp } from "./text.js";

// DevEco resolves `$r('app.media.icon')` and `$rawfile('a.json')` against the
// module's resources directory and reports a missing resource. This check walks
// the same directories.

const cache = new Map();

function findResourceRoots(filePath) {
    const roots = [];
    let dir = dirname(filePath);
    for (let depth = 0; depth < 10; depth += 1) {
        for (const candidate of [join(dir, "src/main/resources"), join(dir, "AppScope/resources")]) {
            if (existsSync(candidate) && !roots.includes(candidate)) {
                roots.push(candidate);
            }
        }
        const parent = dirname(dir);
        if (parent === dir) {
            break;
        }
        dir = parent;
    }
    return roots;
}

function listFiles(dir, prefix = "") {
    const names = [];
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
        if (entry.isDirectory()) {
            names.push(...listFiles(join(dir, entry.name), relative));
        } else {
            names.push(relative);
        }
    }
    return names;
}

function readJsonKeys(file) {
    try {
        const data = JSON.parse(readFileSync(file, "utf8"));
        const keys = new Set();
        const arrays = Array.isArray(data) ? [data] : Object.values(data ?? {}).filter(Array.isArray);
        for (const list of arrays) {
            for (const entry of list) {
                if (entry?.name) {
                    keys.add(entry.name);
                }
            }
        }
        return keys;
    } catch {
        return new Set();
    }
}

function resourceStamp(root) {
    const parts = [];
    try {
        parts.push(statSync(root).mtimeMs);
        for (const qualifier of readdirSync(root)) {
            const dir = join(root, qualifier);
            parts.push(statSync(dir).mtimeMs);
            for (const sub of ["media", "rawfile", "element"]) {
                const directory = join(dir, sub);
                if (!existsSync(directory)) {
                    continue;
                }
                parts.push(statSync(directory).mtimeMs);
                for (const name of readdirSync(directory)) {
                    try {
                        parts.push(statSync(join(directory, name)).mtimeMs);
                    } catch {
                        continue;
                    }
                }
            }
        }
    } catch {
        return "missing";
    }
    return parts.join(":");
}

function loadResources(root) {
    const key = `${root}:${resourceStamp(root)}`;
    const cached = cache.get(key);
    if (cached) {
        return cached;
    }
    const index = new Map();
    const rawRoot = join(root, "rawfile");
    if (existsSync(rawRoot)) {
        for (const name of listFiles(rawRoot)) {
            index.set(`rawfile.${name}`, true);
        }
    }
    // Every qualifier directory can define a resource, not just `base`.
    for (const qualifier of readdirSync(root)) {
        const dir = join(root, qualifier);
        if (existsSync(join(dir, "media"))) {
            for (const name of readdirSync(join(dir, "media"))) {
                const dot = name.lastIndexOf(".");
                index.set(`media.${dot > 0 ? name.slice(0, dot) : name}`, true);
                index.set(`media.${name}`, true);
            }
        }
        if (existsSync(join(dir, "rawfile"))) {
            for (const name of listFiles(join(dir, "rawfile"))) {
                index.set(`rawfile.${name}`, true);
            }
        }
        const element = join(dir, "element");
        if (!existsSync(element)) {
            continue;
        }
        for (const name of readdirSync(element)) {
            if (!name.endsWith(".json")) {
                continue;
            }
            const type = basename(name, ".json");
            for (const key of readJsonKeys(join(element, name))) {
                index.set(`${type}.${key}`, true);
            }
        }
    }
    if (cache.size > 32) {
        cache.clear();
    }
    cache.set(key, index);
    return index;
}

export function collectResourceDiagnostics(document, maxProblems = 50) {
    if (!document.uri.startsWith("file://") || !/\.(ets|ts)$/u.test(document.uri)) {
        return [];
    }
    const filePath = fileURLToPath(document.uri);
    const roots = findResourceRoots(filePath);
    if (roots.length === 0) {
        return [];
    }
    const tree = parseArkTS(document);
    if (!tree) {
        return [];
    }
    const index = new Map();
    for (const root of roots) {
        for (const [key, value] of loadResources(root)) {
            index.set(key, value);
        }
    }
    const diagnostics = [];
    const visit = (node) => {
        if (diagnostics.length >= maxProblems) {
            return;
        }
        if (node.type === "call_expression" && node.children[0]?.type === "identifier") {
            const callee = node.children[0].text;
            const argument = node.children.find((child) => child.type === "arguments")?.children[0];
            if ((callee === "$r" || callee === "$rawfile") && argument?.type === "string") {
                const literal = argument.text.replace(/^['"`]|['"`]$/gu, "");
                contextOf(node, literal, callee);
            }
        }
        for (const child of node.children) {
            visit(child);
        }
    };
    const contextOf = (node, literal, callee) => {
        if (callee === "$rawfile") {
            if (!index.has(`rawfile.${literal.replace(/^\/+/u, "")}`)) {
                push(node, `Rawfile not found: ${literal}`);
            }
            return;
        }
        const match = /^app\.([a-zA-Z]+)\.(.+)$/u.exec(literal);
        if (!match) {
            return;
        }
        const [, type, name] = match;
        if (!index.has(`${type}.${name}`)) {
            push(node, `Resource not found: ${literal}`);
        }
    };
    const push = (node, message) => {
        diagnostics.push({
            severity: DiagnosticSeverity.Warning,
            range: { start: node.startPosition, end: node.endPosition },
            message,
            code: "resource-not-found",
            source: "arkts-lsp",
        });
    };
    visit(tree.rootNode);
    return diagnostics;
}

// Go to definition for `$r('app.media.icon')` and `$rawfile('a.json')`.
// A string argument resolves to the resource file; a non-literal argument is
// left alone so the identifier can still jump to its declaration.
export function findResourceDefinition(document, position) {
    if (!document?.uri?.startsWith("file://") || !/\.(ets|ts)$/u.test(document.uri)) {
        return null;
    }
    const tree = parseArkTS(document);
    if (!tree) {
        return null;
    }
    const call = resourceCallAt(tree.rootNode, position);
    if (!call) {
        return null;
    }
    const filePath = fileURLToPath(document.uri);
    const roots = findResourceRoots(filePath);
    const files = resolveResourceFiles(roots, call.callee, call.literal);
    return files.map((hit) => ({
        uri: pathToFileURL(hit.file).href,
        range: hit.range,
    }));
}

function resourceCallAt(node, position) {
    if (!containsPosition(node, position)) {
        return null;
    }
    for (const child of node.children) {
        const nested = resourceCallAt(child, position);
        if (nested) {
            return nested;
        }
    }
    if (node.type !== "call_expression" || node.children[0]?.type !== "identifier") {
        return null;
    }
    const callee = node.children[0].text;
    if (callee !== "$r" && callee !== "$rawfile") {
        return null;
    }
    const argument = node.children.find((child) => child.type === "arguments")?.children[0];
    if (argument?.type !== "string") {
        return null;
    }
    const fragment = argument.children.find((child) => child.type === "string_fragment");
    const literal = (fragment?.text ?? argument.text.replace(/^['"`]|['"`]$/gu, "")).trim();
    if (!literal) {
        return null;
    }
    return { callee, literal };
}

function containsPosition(node, position) {
    const start = node.startPosition;
    const end = node.endPosition;
    if (!start || !end) {
        return false;
    }
    if (position.line < start.line || position.line > end.line) {
        return false;
    }
    if (position.line === start.line && position.character < start.character) {
        return false;
    }
    // tree-sitter end positions are exclusive.
    if (position.line === end.line && position.character >= end.character) {
        return false;
    }
    return true;
}

function resolveResourceFiles(roots, callee, literal) {
    const hits = [];
    if (callee === "$rawfile") {
        for (const root of roots) {
            hits.push(...rawfileHits(root, literal));
        }
        return hits;
    }
    const match = /^app\.([A-Za-z][A-Za-z0-9_]*)\.(.+)$/u.exec(literal);
    if (!match) {
        return hits;
    }
    const [, type, name] = match;
    for (const root of roots) {
        if (type === "media") {
            hits.push(...mediaHits(root, name));
        }
        else if (type === "profile") {
            hits.push(...profileHits(root, name));
        }
        else {
            hits.push(...elementHits(root, type, name));
        }
    }
    return hits;
}

function qualifierDirs(root) {
    let entries = [];
    try {
        entries = readdirSync(root, { withFileTypes: true });
    }
    catch {
        return [];
    }
    return entries
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name)
        .sort((left, right) => (left === "base" ? -1 : right === "base" ? 1 : left.localeCompare(right)));
}

function mediaHits(root, name) {
    const hits = [];
    for (const qualifier of qualifierDirs(root)) {
        const media = join(root, qualifier, "media");
        if (!existsSync(media)) {
            continue;
        }
        let names = [];
        try {
            names = readdirSync(media);
        }
        catch {
            continue;
        }
        for (const fileName of names.sort()) {
            if (!mediaNameMatches(fileName, name)) {
                continue;
            }
            const file = join(media, fileName);
            if (isFileInside(media, file)) {
                hits.push(fileHit(file));
            }
        }
    }
    return hits;
}

function mediaNameMatches(fileName, name) {
    if (fileName === name) {
        return true;
    }
    if (fileName.endsWith(".9.png") && fileName.slice(0, -".9.png".length) === name) {
        return true;
    }
    const dot = fileName.lastIndexOf(".");
    const stem = dot > 0 ? fileName.slice(0, dot) : fileName;
    return stem === name;
}

function elementHits(root, type, name) {
    if (!isSafeFileName(type)) {
        return [];
    }
    const hits = [];
    for (const qualifier of qualifierDirs(root)) {
        const file = join(root, qualifier, "element", `${type}.json`);
        const range = nameRangeIn(file, name);
        if (range && isFileInside(root, file)) {
            hits.push({ file, range });
        }
    }
    return hits;
}

function profileHits(root, name) {
    if (!isSafeFileName(name)) {
        return [];
    }
    const hits = [];
    const fileName = name.endsWith(".json") ? name : `${name}.json`;
    for (const qualifier of qualifierDirs(root)) {
        const file = join(root, qualifier, "profile", fileName);
        if (isFileInside(root, file)) {
            hits.push(fileHit(file));
        }
    }
    return hits;
}

function rawfileHits(root, literal) {
    const cleaned = literal.replace(/^\/+/u, "").replace(/\\/gu, "/");
    const parts = cleaned.split("/");
    if (parts.some((part) => part === "" || part === "." || part === ".." || part.includes("\0"))) {
        return [];
    }
    const hits = [];
    const candidates = [join(root, "rawfile", ...parts)];
    for (const qualifier of qualifierDirs(root)) {
        candidates.push(join(root, qualifier, "rawfile", ...parts));
    }
    for (const file of candidates) {
        if (isFileInside(root, file)) {
            hits.push(fileHit(file));
        }
    }
    return hits;
}

function nameRangeIn(file, name) {
    if (!existsSync(file)) {
        return null;
    }
    let text = "";
    try {
        text = readFileSync(file, "utf8");
    }
    catch {
        return null;
    }
    const pattern = new RegExp(`["']name["']\\s*:\\s*(["'])(${escapeRegExp(name)})\\1`, "u");
    const match = pattern.exec(text);
    if (!match) {
        return null;
    }
    const value = match[2];
    const start = match.index + match[0].length - value.length - 1;
    return offsetRange(text, start, value.length);
}

function offsetRange(text, start, length) {
    const pos = (index) => {
        const before = text.slice(0, index);
        const line = before.split("\n").length - 1;
        return { line, character: index - (before.lastIndexOf("\n") + 1) };
    };
    return { start: pos(start), end: pos(start + length) };
}

function fileHit(file) {
    return { file, range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } } };
}

function isSafeFileName(name) {
    return /^[A-Za-z0-9_.-]+$/u.test(name) && !name.includes("..");
}

function isFileInside(root, file) {
    const rel = relative(resolve(root), resolve(file));
    if (rel.startsWith("..") || isAbsolute(rel)) {
        return false;
    }
    try {
        return statSync(file).isFile();
    }
    catch {
        return false;
    }
}
