import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { DiagnosticSeverity } from "vscode-languageserver/node.js";
import { getDecoratorName, parseArkTS } from "./parser.js";

// DevEco checks that every `@Entry` page is listed in main_pages.json and that
// router targets actually exist in that list. The compiler does not do this, so
// it is implemented here.

const cache = new Map();

function findMainPages(filePath) {
    let dir = dirname(filePath);
    for (let depth = 0; depth < 8; depth += 1) {
        const candidate = join(dir, "resources/base/profile/main_pages.json");
        if (existsSync(candidate)) {
            return candidate;
        }
        const parent = dirname(dir);
        if (parent === dir) {
            break;
        }
        dir = parent;
    }
    return null;
}

function loadPages(file) {
    const stamp = `${file}:${statSync(file).mtimeMs}`;
    const cached = cache.get(stamp);
    if (cached) {
        return cached;
    }
    let pages = new Set();
    try {
        const data = JSON.parse(readFileSync(file, "utf8"));
        for (const entry of data?.src ?? []) {
            pages.add(String(entry).replace(/^\/+/u, ""));
        }
    } catch {
        pages = null;
    }
    cache.set(stamp, pages);
    return pages;
}

function pageNameFor(filePath) {
    // <module>/src/main/ets/pages/Index.ets -> pages/Index
    const marker = "/src/main/ets/";
    const index = filePath.indexOf(marker);
    if (index < 0) {
        return null;
    }
    return filePath.slice(index + marker.length).replace(/\.ets$/u, "");
}

export function collectPageRouteDiagnostics(document, maxProblems = 20) {
    if (!document.uri.startsWith("file://") || !document.uri.endsWith(".ets")) {
        return [];
    }
    const filePath = fileURLToPath(document.uri);
    const mainPages = findMainPages(filePath);
    if (!mainPages) {
        return [];
    }
    const pages = loadPages(mainPages);
    if (!pages) {
        return [];
    }
    const tree = parseArkTS(document);
    if (!tree) {
        return [];
    }
    const diagnostics = [];
    const push = (node, message, severity) => {
        if (diagnostics.length >= maxProblems) {
            return;
        }
        diagnostics.push({
            severity,
            range: { start: node.startPosition, end: node.endPosition },
            message,
            code: "page-route",
            source: "arkts-lsp",
        });
    };
    const pageName = pageNameFor(filePath);
    if (pageName && /\/src\/main\//u.test(filePath) && hasEntry(tree)) {
        if (!pages.has(pageName)) {
            push(tree.rootNode.children.find((child) => child.type === "struct_declaration") ?? tree.rootNode,
                `Page '${pageName}' is not registered in main_pages.json.`, DiagnosticSeverity.Warning);
        }
    }
    const visit = (node) => {
        if (node.type === "call_expression" || node.type === "component_statement") {
            const callee = node.children[0];
            const name = callee?.type === "identifier" ? callee.text
                : callee?.type === "member_expression" ? callee.children[1]?.text : null;
            if (name === "loadContent" || name === "pushUrl" || name === "replaceUrl") {
                const argument = node.children.find((child) => child.type === "arguments")?.children[0];
                const target = routeTarget(argument);
                if (target) {
                    const normalized = target.split("?")[0].split("#")[0].replace(/^\/+/u, "");
                    if (normalized && !pages.has(normalized)) {
                        push(argument, `Page '${target}' is not found in main_pages.json.`, DiagnosticSeverity.Error);
                    }
                }
            }
        }
        for (const child of node.children) {
            visit(child);
        }
    };
    visit(tree.rootNode);
    return diagnostics;
}

function routeTarget(node) {
    if (!node) {
        return null;
    }
    if (node.type === "string") {
        return node.text.replace(/^['"`]|['"`]$/gu, "");
    }
    if (node.type === "object") {
        for (const pair of node.children) {
            const key = pair.children?.[0]?.text;
            if ((key === "url" || key === "'url'" || key === '"url"') && pair.children[1]?.type === "string") {
                return pair.children[1].text.replace(/^['"`]|['"`]$/gu, "");
            }
        }
    }
    return null;
}

function hasEntry(tree) {
    let found = false;
    const visit = (node) => {
        if (node.type === "struct_declaration") {
            for (const child of node.children) {
                if (child.type === "decorator" && getDecoratorName(child) === "Entry") {
                    found = true;
                    return;
                }
            }
        }
        for (const child of node.children) {
            visit(child);
        }
    };
    visit(tree.rootNode);
    return found;
}
