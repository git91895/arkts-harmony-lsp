import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DiagnosticSeverity } from "vscode-languageserver/node.js";
import { parseArkTS } from "./parser.js";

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
