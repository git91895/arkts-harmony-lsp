import { existsSync, readFileSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { findExportedSymbol, resolveOhpmFile } from "./harmony-project.js";

const EXTENSIONS = [".d.ts", ".d.ets", ".ts", ".ets"];
const DEFAULT_SDK_ROOT = "/Applications/DevEco-Studio.app/Contents/sdk/default";

function sdkRoot() {
    const configured = process.env.OHOS_SDK_ROOT?.trim();
    const candidates = [
        configured,
        DEFAULT_SDK_ROOT,
        join(homedir(), "OpenHarmony/Sdk"),
        join(homedir(), "Library/OpenHarmony/Sdk"),
    ].filter(Boolean);
    for (const candidate of candidates) {
        if (existsSync(candidate)) {
            return candidate;
        }
    }
    return candidates[0] ?? "";
}

function resolveFlatSdk(specifier) {
    if (!specifier || specifier.startsWith(".") || specifier.includes("/") || !specifier.startsWith("@")) {
        return null;
    }
    const root = sdkRoot();
    const dirs = [
        join(root, "openharmony/ets/api"),
        join(root, "openharmony/ets/kits"),
        join(root, "openharmony/ets/arkts"),
        join(root, "hms/ets/api"),
        join(root, "hms/ets/kits"),
    ];
    for (const dir of dirs) {
        for (const ext of EXTENSIONS) {
            const file = join(dir, specifier + ext);
            if (existsSync(file)) {
                return file;
            }
        }
    }
    return null;
}

function resolveModuleFile(fromFile, specifier) {
    if (!specifier) {
        return null;
    }
    if (!specifier.startsWith(".")) {
        return resolveFlatSdk(specifier);
    }
    const base = resolve(dirname(fromFile), specifier);
    if (existsSync(base)) {
        return base;
    }
    for (const ext of EXTENSIONS) {
        const file = base + ext;
        if (existsSync(file)) {
            return file;
        }
    }
    return null;
}

function read(file) {
    try {
        return readFileSync(file, "utf8");
    }
    catch {
        return null;
    }
}

function location(file, line) {
    return {
        uri: pathToFileURL(file).toString(),
        range: {
            start: { line, character: 0 },
            end: { line, character: 0 },
        },
    };
}

function importBinding(text, localName) {
    const escaped = localName.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
    const namespace = text.match(new RegExp(String.raw`import\s+\*\s+as\s+${escaped}\s+from\s*["']([^"']+)["']`));
    if (namespace) {
        return { specifier: namespace[1], exportName: null };
    }
    const namedPattern = /^\s*import\s+(?:type\s+)?\{([^}]+)\}\s*from\s*["']([^"']+)["']/gmu;
    let named = namedPattern.exec(text);
    while (named) {
        for (const entry of named[1].split(",")) {
            const part = entry.trim();
            const alias = part.match(/^([A-Za-z_]\w*)\s+as\s+([A-Za-z_]\w*)$/u);
            const imported = alias ? alias[1] : part.match(/^([A-Za-z_]\w*)/u)?.[1];
            const local = alias ? alias[2] : imported;
            if (local === localName) {
                return { specifier: named[2], exportName: imported };
            }
        }
        named = namedPattern.exec(text);
    }
    const def = text.match(new RegExp(String.raw`import\s+(?:type\s+)?${escaped}\s+from\s*["']([^"']+)["']`));
    if (def) {
        return { specifier: def[1], exportName: "default" };
    }
    return null;
}

function followTypeLine(file, line, text, seen) {
    const inline = line.match(/=\s*import\(\s*["']([^"']+)["']\s*\)(?:\.([A-Za-z_]\w*))?/u);
    if (inline) {
        const next = resolveModuleFile(file, inline[1]);
        return next ? resolveExport(next, inline[2] ?? "default", seen) : null;
    }
    const dotted = line.match(/=\s*([A-Za-z_]\w*)\.([A-Za-z_]\w*)/u);
    if (!dotted) {
        return null;
    }
    const binding = importBinding(text, dotted[1]);
    const next = binding ? resolveModuleFile(file, binding.specifier) : null;
    return next ? resolveExport(next, dotted[2], seen) : null;
}

function resolveExport(file, exportName, seen) {
    const key = `${file}#${exportName}`;
    if (!file || seen.has(key)) {
        return null;
    }
    seen.add(key);
    const text = read(file);
    if (text === null) {
        return null;
    }
    if (exportName === "default") {
        const exported = text.match(/^export\s+default\s+(?:class\s+)?([A-Za-z_]\w*)/mu);
        if (!exported) {
            return null;
        }
        if (new RegExp(String.raw`^export\s+default\s+class\s+${exported[1]}\b`, "mu").test(text)) {
            return resolveExport(file, exported[1], seen);
        }
        return resolveExport(file, exported[1], seen);
    }
    const escaped = exportName.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
    const decl = new RegExp(String.raw`^\s*(?:export\s+)?(?:declare\s+)?(?:abstract\s+)?(class|interface|namespace|enum|function|const|type|module)\s+${escaped}\b`, "u");
    const lines = text.split(/\r?\n/u);
    for (let i = 0; i < lines.length; i += 1) {
        const match = lines[i].match(decl);
        if (!match) {
            continue;
        }
        const followed = followTypeLine(file, lines[i], text, seen);
        if (followed) {
            return followed;
        }
        return { file, line: i, kind: match[1] };
    }
    return null;
}

function classNameOf(symbol) {
    if (!symbol) {
        return null;
    }
    const line = read(symbol.file)?.split(/\r?\n/u)[symbol.line] ?? "";
    return line.match(/\b(?:class|interface)\s+([A-Za-z_]\w*)/u)?.[1] ?? null;
}

function classRegion(text, className) {
    const escaped = className.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
    const header = new RegExp(String.raw`^(?:export\s+)?(?:declare\s+)?(?:abstract\s+)?(?:class|interface)\s+${escaped}\b`, "mu");
    const match = header.exec(text);
    if (!match) {
        return null;
    }
    const brace = text.indexOf("{", match.index);
    if (brace < 0) {
        return null;
    }
    const headerText = text.slice(match.index, brace);
    const parent = headerText.match(/extends\s+([A-Za-z_]\w*)/u)?.[1] ?? null;
    let depth = 0;
    let end = brace;
    for (let i = brace; i < text.length; i += 1) {
        if (text[i] === "{") {
            depth += 1;
        }
        else if (text[i] === "}") {
            depth -= 1;
            if (depth === 0) {
                end = i;
                break;
            }
        }
    }
    const startLine = text.slice(0, brace).split(/\n/u).length;
    const endLine = text.slice(0, end).split(/\n/u).length - 1;
    return { parent, startLine, endLine };
}

function propertyOnLine(line) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("*") || trimmed.startsWith("/") || trimmed.startsWith("@")) {
        return null;
    }
    const accessor = trimmed.match(/^(?:readonly\s+)?(?:get|set)\s+([A-Za-z_]\w*)\b/u);
    if (accessor) {
        return { name: accessor[1], method: false };
    }
    const named = trimmed.match(/^(?:(?:public|private|protected|static|readonly|abstract|override|declare)\s+)*([A-Za-z_]\w*)\??\s*(\(|:)/u);
    if (!named || named[1] === "constructor" || named[1] === "class" || named[1] === "interface") {
        return null;
    }
    return { name: named[1], method: named[2] === "(" };
}

function findProperty(file, className, property, seen) {
    const key = `${file}#${className}#${property}`;
    if (!file || !className || seen.has(key)) {
        return null;
    }
    seen.add(key);
    const text = read(file);
    if (text === null) {
        return null;
    }
    const region = classRegion(text, className);
    if (!region) {
        return null;
    }
    const lines = text.split(/\r?\n/u);
    for (let i = region.startLine; i <= region.endLine && i < lines.length; i += 1) {
        const found = propertyOnLine(lines[i]);
        if (found?.name === property) {
            return { file, line: i, method: found.method, text: lines[i].trim() };
        }
    }
    if (!region.parent) {
        return null;
    }
    const binding = importBinding(text, region.parent);
    const parentFile = binding ? resolveModuleFile(file, binding.specifier) : null;
    const parent = parentFile ? resolveExport(parentFile, binding.exportName ?? "default", new Set()) : null;
    const parentClass = classNameOf(parent);
    return parentClass ? findProperty(parent.file, parentClass, property, seen) : null;
}

function listClassMembers(file, className, seen, into) {
    const key = `${file}#${className}`;
    if (!file || !className || seen.has(key)) {
        return;
    }
    seen.add(key);
    const text = read(file);
    if (text === null) {
        return;
    }
    const region = classRegion(text, className);
    if (!region) {
        return;
    }
    const lines = text.split(/\r?\n/u);
    for (let i = region.startLine; i <= region.endLine && i < lines.length; i += 1) {
        const found = propertyOnLine(lines[i]);
        if (!found || into.some((item) => item.name === found.name)) {
            continue;
        }
        into.push({
            name: found.name,
            kind: found.method ? 2 : 5,
            detail: lines[i].trim().slice(0, 180),
        });
    }
    if (!region.parent) {
        return;
    }
    const binding = importBinding(text, region.parent);
    const parentFile = binding ? resolveModuleFile(file, binding.specifier) : null;
    const parent = parentFile ? resolveExport(parentFile, binding.exportName ?? "default", new Set()) : null;
    const parentClass = classNameOf(parent);
    if (parentClass) {
        listClassMembers(parent.file, parentClass, seen, into);
    }
}

function namespaceMembers(symbol) {
    const text = read(symbol.file);
    if (text === null) {
        return [];
    }
    const lines = text.split(/\r?\n/u);
    const items = [];
    let depth = 0;
    let started = false;
    for (let i = symbol.line; i < lines.length; i += 1) {
        for (const character of lines[i]) {
            if (character === "{") {
                depth += 1;
                started = true;
            }
            else if (character === "}") {
                depth -= 1;
                if (started && depth === 0) {
                    return items;
                }
            }
        }
        if (!started || depth !== 1) {
            continue;
        }
        const match = lines[i].match(/^\s*export\s+(?:declare\s+)?(?:abstract\s+)?(?:class|interface|namespace|enum|function|const|type|module)\s+([A-Za-z_]\w*)/u);
        if (match) {
            items.push({ name: match[1], kind: 7, detail: lines[i].trim().slice(0, 180) });
        }
    }
    return items;
}

function listMembers(symbol) {
    if (!symbol) {
        return [];
    }
    if (symbol.kind === "namespace") {
        return namespaceMembers(symbol);
    }
    const className = classNameOf(symbol);
    const items = [];
    if (className) {
        listClassMembers(symbol.file, className, new Set(), items);
    }
    return items;
}

function fieldType(text, fieldName) {
    const escaped = fieldName.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
    const decl = new RegExp(String.raw`^\s*(?:@\w+(?:\([^)\n]*\))?\s+)*(?:(?:private|public|protected|readonly)\s+)*${escaped}\b(.*)$`, "u");
    for (const line of text.split(/\r?\n/u)) {
        const match = line.match(decl);
        if (!match) {
            continue;
        }
        const cast = match[1].match(/\bas\s+([A-Za-z_][\w.]*)/u);
        if (cast) {
            return cast[1];
        }
        const annotation = match[1].match(/^\s*:\s*([A-Za-z_][\w.]*)/u);
        if (annotation) {
            return annotation[1];
        }
    }
    return null;
}

let globalFunctions = null;

function globalFunction(name) {
    if (!globalFunctions) {
        globalFunctions = new Map();
        const dir = join(sdkRoot(), "openharmony/ets/component");
        if (existsSync(dir)) {
            const decl = /^declare\s+function\s+([A-Za-z_]\w*)\b/gmu;
            for (const entry of readdirSync(dir)) {
                if (!entry.endsWith(".d.ts") && !entry.endsWith(".d.ets")) {
                    continue;
                }
                const file = join(dir, entry);
                const text = read(file);
                if (text === null) {
                    continue;
                }
                decl.lastIndex = 0;
                let match = decl.exec(text);
                while (match) {
                    if (!globalFunctions.has(match[1])) {
                        const line = text.slice(0, match.index).split(/\n/u).length - 1;
                        globalFunctions.set(match[1], { file, line });
                    }
                    match = decl.exec(text);
                }
            }
        }
    }
    return globalFunctions.get(name) ?? null;
}

function functionReturnSymbol(fn) {
    const line = read(fn.file)?.split(/\r?\n/u)[fn.line] ?? "";
    const match = line.match(/\)\s*:\s*([A-Za-z_]\w*)/u);
    if (!match) {
        return null;
    }
    return resolveExport(fn.file, match[1], new Set());
}

function resolveDottedType(text, typeName, fromFile) {
    const parts = typeName.split(".");
    let symbol = resolveRoot(text, parts[0], fromFile);
    for (const part of parts.slice(1)) {
        symbol = memberSymbol(symbol, part);
    }
    return symbol;
}

function resolveRoot(text, name, fromFile) {
    const binding = importBinding(text, name);
    if (binding && fromFile) {
        const sdk = resolveFlatSdk(binding.specifier);
        if (sdk) {
            return resolveExport(sdk, binding.exportName ?? "default", new Set());
        }
        const ohpm = resolveOhpmFile(fromFile, binding.specifier);
        const exported = ohpm ? findExportedSymbol(ohpm, binding.exportName === "default" ? name : binding.exportName) : null;
        return exported ? { file: exported.file, line: exported.line, kind: "struct" } : null;
    }
    const fn = globalFunction(name);
    return fn ? { ...fn, kind: "function" } : null;
}

function memberSymbol(symbol, name) {
    if (!symbol) {
        return null;
    }
    if (symbol.kind === "namespace") {
        return resolveExport(symbol.file, name, new Set());
    }
    const className = classNameOf(symbol);
    const property = className ? findProperty(symbol.file, className, name, new Set()) : null;
    if (!property) {
        return null;
    }
    const typeName = property.text.match(/:\s*([A-Za-z_]\w*)/u)?.[1];
    if (!typeName) {
        return { file: property.file, line: property.line, kind: "field" };
    }
    const owner = read(property.file) ?? "";
    const binding = importBinding(owner, typeName);
    if (!binding) {
        return resolveExport(property.file, typeName, new Set());
    }
    const next = resolveModuleFile(property.file, binding.specifier);
    return next ? resolveExport(next, binding.exportName ?? "default", new Set()) : null;
}

function resolvePath(text, parts, fromFile) {
    if (parts[0] === "this") {
        if (parts.length < 2) {
            return null;
        }
        const typeName = fieldType(text, parts[1]);
        let symbol = typeName ? resolveDottedType(text, typeName, fromFile) : null;
        for (const part of parts.slice(2)) {
            symbol = memberSymbol(symbol, part);
        }
        return symbol;
    }
    let symbol = resolveRoot(text, parts[0], fromFile);
    for (const part of parts.slice(1)) {
        symbol = memberSymbol(symbol, part);
    }
    return symbol;
}

function targetAt(text, position, extend) {
    const line = text.split(/\r?\n/u)[position.line] ?? "";
    let end = Math.min(position.character, line.length);
    if (extend) {
        while (end < line.length && /[A-Za-z0-9_]/u.test(line[end] ?? "")) {
            end += 1;
        }
    }
    const head = line.slice(0, end);
    const call = head.match(/([A-Za-z_]\w*)\s*\([^();]*\)\s*\.\s*([A-Za-z_]\w*)?$/u);
    if (call && !head.slice(0, call.index).trimEnd().endsWith(".")) {
        return { kind: "call", name: call[1], prefix: call[2] ?? "" };
    }
    const path = head.match(/((?:this\.)?[A-Za-z_]\w*(?:\s*\.\s*[A-Za-z_]\w*)*)\s*\.\s*([A-Za-z_]\w*)?$/u);
    if (!path) {
        return null;
    }
    return {
        kind: "path",
        parts: path[1].split(/\s*\.\s*/u),
        prefix: path[2] ?? "",
    };
}

function itemsFor(symbol, prefix) {
    const needle = prefix.toLowerCase();
    return listMembers(symbol)
        .filter((item) => !needle || item.name.toLowerCase().startsWith(needle))
        .map((item) => ({
        label: item.name,
        kind: item.kind,
        detail: item.detail,
        insertText: item.name,
    }));
}

export function refineSdkLocation(hit) {
    if (!hit?.uri?.startsWith("file://")) {
        return hit ?? null;
    }
    let file;
    try {
        file = fileURLToPath(hit.uri);
    }
    catch {
        return hit;
    }
    const text = read(file);
    const line = text?.split(/\r?\n/u)[hit.range?.start?.line ?? 0];
    if (!line) {
        return hit;
    }
    const followed = followTypeLine(file, line, text, new Set());
    return followed ? location(followed.file, followed.line) : hit;
}

export function snippetForLocation(hit) {
    if (!hit?.uri?.startsWith("file://")) {
        return null;
    }
    let file;
    try {
        file = fileURLToPath(hit.uri);
    }
    catch {
        return null;
    }
    const lines = read(file)?.split(/\r?\n/u);
    if (!lines) {
        return null;
    }
    const start = hit.range?.start?.line ?? 0;
    const snippet = [];
    for (let i = start; i < Math.min(lines.length, start + 8); i += 1) {
        snippet.push(lines[i]);
        if (lines[i].includes(";") || (i > start && lines[i].trim() === "")) {
            break;
        }
    }
    const body = snippet.join("\n").trim();
    if (!body) {
        return null;
    }
    return {
        contents: {
            kind: "markdown",
            value: "```typescript\n" + body.slice(0, 700) + "\n```",
        },
    };
}

export function qualifiedDefinition(text, position, fromFile) {
    const target = targetAt(text, position, true);
    if (!target || !target.prefix) {
        return null;
    }
    if (target.kind === "call") {
        const fn = globalFunction(target.name);
        const returned = fn ? functionReturnSymbol(fn) : null;
        const className = classNameOf(returned);
        const property = className ? findProperty(returned.file, className, target.prefix, new Set()) : null;
        return property ? location(property.file, property.line) : null;
    }
    if (target.parts.length === 1 && target.parts[0] === "this") {
        return null;
    }
    const symbol = resolvePath(text, target.parts, fromFile);
    if (!symbol) {
        return null;
    }
    if (symbol.kind === "namespace") {
        const resolved = resolveExport(symbol.file, target.prefix, new Set());
        return resolved ? location(resolved.file, resolved.line) : null;
    }
    const className = classNameOf(symbol);
    const property = className ? findProperty(symbol.file, className, target.prefix, new Set()) : null;
    return property ? location(property.file, property.line) : null;
}

export function qualifiedCompletions(text, position, fromFile) {
    const target = targetAt(text, position, false);
    if (!target) {
        return null;
    }
    if (target.kind === "call") {
        const fn = globalFunction(target.name);
        const returned = fn ? functionReturnSymbol(fn) : null;
        const items = itemsFor(returned, target.prefix);
        return items.length > 0 ? items : null;
    }
    if (target.parts[0] === "this" && target.parts.length === 1) {
        return null;
    }
    const symbol = resolvePath(text, target.parts, fromFile);
    const items = itemsFor(symbol, target.prefix);
    return items.length > 0 ? items : null;
}

export function sdkCallSignature(text, position, fromFile) {
    const line = text.split(/\r?\n/u)[position.line] ?? "";
    const head = line.slice(0, Math.min(position.character, line.length));
    const method = head.match(/(?:([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*)\s*\.\s*)?([A-Za-z_]\w*)\s*\([^()]*$/u);
    if (!method) {
        return null;
    }
    const name = method[2];
    let label = null;
    if (!method[1]) {
        const fn = globalFunction(name);
        label = fn ? read(fn.file)?.split(/\r?\n/u)[fn.line]?.trim() ?? null : null;
    }
    else {
        const parts = method[1].split(".");
        const symbol = resolvePath(text, parts, fromFile);
        const className = classNameOf(symbol);
        const property = className ? findProperty(symbol.file, className, name, new Set()) : null;
        label = property?.text ?? null;
    }
    if (!label) {
        return null;
    }
    return {
        signatures: [{ label: label.slice(0, 240) }],
        activeSignature: 0,
        activeParameter: 0,
    };
}
