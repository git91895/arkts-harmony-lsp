import { existsSync, readFileSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { findExportedSymbol, resolveOhpmFile } from "./harmony-project.js";

const DEFAULT_SDK_ROOT = "/Applications/DevEco-Studio.app/Contents/sdk/default";
const EXTENSIONS = [".d.ts", ".d.ets", ".ts", ".ets"];

function hasEts(dir) {
    return existsSync(join(dir, "openharmony/ets")) || existsSync(join(dir, "hms/ets"));
}

// The configured/default path may be the SDK itself, or a `sdk` directory that
// contains `default/` or version-numbered directories.
export function normalizeSdkRoot(candidate) {
    if (!candidate || !existsSync(candidate)) {
        return null;
    }
    if (hasEts(candidate)) {
        return candidate;
    }
    if (hasEts(join(candidate, "default"))) {
        return join(candidate, "default");
    }
    try {
        const versions = readdirSync(candidate, { withFileTypes: true })
            .filter((entry) => entry.isDirectory())
            .map((entry) => entry.name)
            .filter((name) => hasEts(join(candidate, name)))
            .sort((left, right) => left.localeCompare(right, undefined, { numeric: true }));
        if (versions.length > 0) {
            return join(candidate, versions[versions.length - 1]);
        }
    } catch {
        return null;
    }
    return null;
}

function defaultSdkRoots() {
    const roots = [];
    if (process.platform === "win32") {
        for (const base of [process.env.ProgramFiles, process.env["ProgramFiles(x86)"], process.env.LOCALAPPDATA]) {
            if (base) {
                roots.push(join(base, "Huawei/DevEco Studio/sdk/default"));
                roots.push(join(base, "Huawei/DevEco Studio/sdk"));
            }
        }
        roots.push(join(homedir(), "AppData/Local/Huawei/DevEco Studio/sdk/default"));
    } else if (process.platform === "darwin") {
        roots.push(DEFAULT_SDK_ROOT);
        roots.push(join(homedir(), "Library/OpenHarmony/Sdk"));
    }
    roots.push(join(homedir(), "OpenHarmony/Sdk"));
    return roots;
}

export function sdkRootCandidates() {
    const configured = process.env.OHOS_SDK_ROOT?.trim();
    return [configured, ...defaultSdkRoots()].filter((candidate) => Boolean(candidate));
}

export function sdkRoot() {
    const candidates = sdkRootCandidates();
    for (const candidate of candidates) {
        const normalized = normalizeSdkRoot(candidate);
        if (normalized) {
            return normalized;
        }
    }
    return candidates[0] ?? "";
}

function searchDirs() {
    const root = sdkRoot();
    return [
        join(root, "openharmony/ets/api"),
        join(root, "openharmony/ets/kits"),
        join(root, "openharmony/ets/arkts"),
        join(root, "hms/ets/api"),
        join(root, "hms/ets/kits"),
    ];
}

export function resolveSdkFile(specifier) {
    if (!specifier || specifier.startsWith(".") || specifier.includes("/")) {
        return null;
    }
    if (!specifier.startsWith("@")) {
        return null;
    }
    for (const dir of searchDirs()) {
        for (const ext of EXTENSIONS) {
            const file = join(dir, specifier + ext);
            if (existsSync(file)) {
                return file;
            }
        }
    }
    return null;
}

function declarationLine(text, name) {
    const lines = text.split(/\r?\n/u);
    if (name) {
        const escaped = name.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
        const decl = new RegExp(String.raw`^\s*(export\s+)?(declare\s+)?(abstract\s+)?(class|interface|namespace|enum|function|const|type|module)\s+${escaped}\b`, "u");
        for (let i = 0; i < lines.length; i += 1) {
            if (decl.test(lines[i])) {
                return i;
            }
        }
        const exported = new RegExp(String.raw`^\s*export\s+default\s+${escaped}\b`, "u");
        for (let i = 0; i < lines.length; i += 1) {
            if (exported.test(lines[i])) {
                return i;
            }
        }
    }
    for (let i = 0; i < lines.length; i += 1) {
        if (/^\s*(export\s+)?(declare\s+)/u.test(lines[i])) {
            return i;
        }
    }
    return 0;
}

function location(file, name) {
    const text = readFileSync(file, "utf8");
    const line = declarationLine(text, name);
    return {
        uri: pathToFileURL(file).toString(),
        range: {
            start: { line, character: 0 },
            end: { line, character: 0 },
        },
    };
}

function followImport(file, importedName) {
    const text = readFileSync(file, "utf8");
    for (const line of text.split(/\r?\n/u)) {
        const from = line.match(/^\s*import\s+(.+?)\s+from\s*["']([^"']+)["']/u);
        if (!from) {
            continue;
        }
        const clause = from[1];
        const specifier = from[2];
        const next = resolveSdkFile(specifier);
        if (!next) {
            continue;
        }
        const brace = clause.match(/^([A-Za-z_]\w*)\s*,\s*\{([^}]*)\}$/u);
        const onlyBrace = clause.match(/^\{([^}]*)\}$/u);
        const onlyDefault = clause.match(/^([A-Za-z_]\w*)$/u);
        if (brace && brace[1] === importedName) {
            return location(next, importedName);
        }
        const names = brace ? brace[2] : onlyBrace ? onlyBrace[1] : "";
        if (names) {
            for (const entry of names.split(",")) {
                const part = entry.trim();
                if (!part) {
                    continue;
                }
                const alias = part.match(/^([A-Za-z_]\w*)\s+as\s+([A-Za-z_]\w*)$/u);
                const imported = alias ? alias[1] : part;
                const local = alias ? alias[2] : part;
                if (local === importedName) {
                    return location(next, imported);
                }
            }
        }
        if (onlyDefault && onlyDefault[1] === importedName) {
            return location(next, importedName);
        }
    }
    return location(file, importedName);
}

function importsIn(text) {
    const found = [];
    const lines = text.split(/\r?\n/u);
    for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
        const line = lines[lineIndex];
        const named = line.match(/^\s*import\s+(?:type\s+)?\{([^}]*)\}\s*from\s*["']([^"']+)["']/u);
        if (named) {
            const clauseOffset = line.indexOf(named[1]);
            for (const entry of named[1].split(",")) {
                const part = entry.trim();
                if (!part) {
                    continue;
                }
                const alias = part.match(/^([A-Za-z_]\w*)\s+as\s+([A-Za-z_]\w*)$/u);
                const importedName = alias ? alias[1] : part;
                const localName = alias ? alias[2] : part;
                const needle = alias ? ` as ${localName}` : localName;
                const at = line.indexOf(needle, clauseOffset);
                if (at < 0) {
                    continue;
                }
                const localOffset = at + (alias ? 4 : 0);
                found.push({
                    importedName,
                    localName,
                    specifier: named[2],
                    line: lineIndex,
                    start: localOffset,
                    end: localOffset + localName.length,
                });
            }
        }
        const def = line.match(/^\s*import\s+(?:type\s+)?([A-Za-z_]\w*)\s+from\s*["']([^"']+)["']/u);
        if (def) {
            const localOffset = line.indexOf(def[1]);
            found.push({
                importedName: def[1],
                localName: def[1],
                specifier: def[2],
                line: lineIndex,
                start: localOffset,
                end: localOffset + def[1].length,
            });
        }
        const spec = line.match(/from\s*["']([^"']+)["']/u) ?? line.match(/^\s*import\s*["']([^"']+)["']/u);
        if (spec && spec.index !== undefined) {
            const specifier = spec[1];
            const start = line.indexOf(specifier, spec.index);
            if (start >= 0) {
                found.push({
                    specifierOnly: true,
                    specifier,
                    line: lineIndex,
                    start,
                    end: start + specifier.length,
                });
            }
        }
    }
    return found;
}

function covers(item, position) {
    return item.line === position.line && position.character >= item.start && position.character <= item.end;
}

export function sdkDefinitionForDocument(text, position, documentUri) {
    const fromFile = documentUri?.startsWith("file://") ? fileURLToPath(documentUri) : null;
    const items = importsIn(text);
    const atCursor = items.find((item) => covers(item, position));
    const word = wordAt(text, position);
    const binding = atCursor && !atCursor.specifierOnly
        ? atCursor
        : items.find((item) => !item.specifierOnly && item.localName === word);
    if (atCursor?.specifierOnly) {
        return resolveExternalLocation(atCursor.specifier, null, fromFile);
    }
    if (!binding) {
        const member = memberDeclarationAt(text, position, word);
        if (member) {
            return member;
        }
        const attribute = componentAttributeDefinition(text, position, word);
        if (attribute) {
            return attribute;
        }
        const enumMember = enumMemberDefinition(text, position, word);
        if (enumMember) {
            return enumMember;
        }
        return globalDeclarationAt(text, position, word);
    }
    return resolveExternalLocation(binding.specifier, binding.importedName, fromFile);
}

function resolveExternalLocation(specifier, importedName, fromFile) {
    const sdk = resolveSdkFile(specifier);
    if (sdk) {
        return importedName ? followImport(sdk, importedName) : location(sdk, null);
    }
    const ohpm = resolveOhpmFile(fromFile, specifier);
    if (!ohpm) {
        return null;
    }
    if (!importedName) {
        return fileLocation(ohpm, 0);
    }
    const hit = findExportedSymbol(ohpm, importedName);
    return fileLocation(hit?.file ?? ohpm, hit?.line ?? 0);
}

function fileLocation(file, line) {
    return {
        uri: pathToFileURL(file).toString(),
        range: {
            start: { line, character: 0 },
            end: { line, character: 0 },
        },
    };
}

let globalDecls = null;

function globalDeclarationIndex() {
    if (globalDecls) {
        return globalDecls;
    }
    const map = new Map();
    const dir = join(sdkRoot(), "openharmony/ets/component");
    if (existsSync(dir)) {
        const decl = /^\s*declare\s+(const|class|function|enum|interface|namespace)\s+([A-Za-z_]\w*)\b/gmu;
        for (const name of readdirSync(dir)) {
            if (!name.endsWith(".d.ts") && !name.endsWith(".d.ets")) {
                continue;
            }
            const file = join(dir, name);
            const text = readFileSync(file, "utf8");
            decl.lastIndex = 0;
            let match = decl.exec(text);
            while (match) {
                const symbol = match[2];
                if (!symbol.endsWith("Attribute") && !symbol.endsWith("Interface") && !symbol.endsWith("Instance")) {
                    const kind = match[1];
                    const previous = map.get(symbol);
                    if (!previous || (previous.kind !== "const" && kind === "const")) {
                        const line = text.slice(0, match.index).split(/\n/u).length - 1;
                        map.set(symbol, { file, line, kind });
                    }
                }
                match = decl.exec(text);
            }
        }
    }
    globalDecls = map;
    return map;
}

function qualifierBefore(text, position, word) {
    const line = text.split(/\r?\n/u)[position.line] ?? "";
    const at = line.lastIndexOf(word, position.character);
    if (at <= 0 || line[at - 1] !== ".") {
        return null;
    }
    let start = at - 1;
    while (start > 0 && /[A-Za-z0-9_]/u.test(line[start - 1] ?? "")) {
        start -= 1;
    }
    const name = line.slice(start, at - 1);
    return name.length > 0 ? name : null;
}

function memberDeclarationAt(text, position, word) {
    const qualifier = word ? qualifierBefore(text, position, word) : null;
    if (!qualifier) {
        return null;
    }
    const binding = importsIn(text).find((item) => !item.specifierOnly && item.localName === qualifier);
    if (!binding) {
        return null;
    }
    const file = resolveSdkFile(binding.specifier);
    if (!file) {
        return null;
    }
    return location(file, word);
}

function isMemberAccess(text, position, word) {
    const line = text.split(/\r?\n/u)[position.line] ?? "";
    const at = line.lastIndexOf(word, position.character);
    if (at <= 0) {
        return false;
    }
    return line[at - 1] === ".";
}

function declaredInFile(text, word) {
    const escaped = word.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
    return new RegExp(String.raw`^\s*(export\s+)?(abstract\s+)?(struct|class|function|interface|enum|const|let|var)\s+${escaped}\b`, "mu").test(text);
}

function globalDeclarationAt(text, position, word) {
    if (!word || isMemberAccess(text, position, word) || declaredInFile(text, word)) {
        return null;
    }
    const hit = globalDeclarationIndex().get(word);
    if (!hit) {
        return null;
    }
    return {
        uri: pathToFileURL(hit.file).toString(),
        range: {
            start: { line: hit.line, character: 0 },
            end: { line: hit.line, character: 0 },
        },
    };
}

function textUntil(text, position) {
    const lines = text.split(/\r?\n/u);
    const parts = [];
    for (let i = 0; i < position.line && i < lines.length; i += 1) {
        parts.push(lines[i]);
    }
    const current = lines[position.line] ?? "";
    parts.push(current.slice(0, Math.min(position.character, current.length)));
    return parts.join("\n");
}

function stringMask(text) {
    const mask = new Uint8Array(text.length);
    let i = 0;
    while (i < text.length) {
        const c = text[i];
        const next = text[i + 1];
        if (c === "/" && next === "/") {
            while (i < text.length && text[i] !== "\n") {
                mask[i] = 1;
                i += 1;
            }
            continue;
        }
        if (c === "/" && next === "*") {
            mask[i] = 1;
            mask[i + 1] = 1;
            i += 2;
            while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) {
                mask[i] = 1;
                i += 1;
            }
            if (i < text.length) {
                mask[i] = 1;
                mask[i + 1] = 1;
                i += 2;
            }
            continue;
        }
        if (c === "'" || c === "\"" || c === "`") {
            mask[i] = 1;
            i += 1;
            while (i < text.length) {
                mask[i] = 1;
                if (text[i] === "\\") {
                    if (i + 1 < text.length) {
                        mask[i + 1] = 1;
                    }
                    i += 2;
                    continue;
                }
                if (text[i] === c) {
                    i += 1;
                    break;
                }
                i += 1;
            }
            continue;
        }
        i += 1;
    }
    return mask;
}

function skipBack(text, mask, index) {
    while (index > 0 && (mask[index - 1] || /\s/u.test(text[index - 1] ?? ""))) {
        index -= 1;
    }
    return index;
}

function matchOpen(text, mask, closeIndex, openCh, closeCh) {
    let depth = 0;
    for (let i = closeIndex; i >= 0; i -= 1) {
        if (mask[i]) {
            continue;
        }
        if (text[i] === closeCh) {
            depth += 1;
        }
        else if (text[i] === openCh) {
            depth -= 1;
            if (depth === 0) {
                return i;
            }
        }
    }
    return -1;
}

function matchForward(text, mask, openIndex, openCh, closeCh) {
    let depth = 0;
    for (let i = openIndex; i < text.length; i += 1) {
        if (mask[i]) {
            continue;
        }
        if (text[i] === openCh) {
            depth += 1;
        }
        else if (text[i] === closeCh) {
            depth -= 1;
            if (depth === 0) {
                return i;
            }
        }
    }
    return -1;
}

function componentNameBefore(text, mask, index) {
    while (index > 0) {
        index = skipBack(text, mask, index);
        const close = text[index - 1];
        if (close === "}") {
            const open = matchOpen(text, mask, index - 1, "{", "}");
            if (open < 0) {
                return null;
            }
            index = open;
            continue;
        }
        if (close !== ")") {
            return null;
        }
        const open = matchOpen(text, mask, index - 1, "(", ")");
        if (open < 0) {
            return null;
        }
        let nameEnd = skipBack(text, mask, open);
        if (text[nameEnd - 1] === ">") {
            const generic = matchOpen(text, mask, nameEnd - 1, "<", ">");
            if (generic >= 0) {
                nameEnd = skipBack(text, mask, generic);
            }
        }
        let nameStart = nameEnd;
        while (nameStart > 0 && /[A-Za-z0-9_]/u.test(text[nameStart - 1] ?? "")) {
            nameStart -= 1;
        }
        const name = text.slice(nameStart, nameEnd);
        if (!name) {
            return null;
        }
        const prev = skipBack(text, mask, nameStart);
        if (text[prev - 1] === ".") {
            index = prev - 1;
            continue;
        }
        return name;
    }
    return null;
}

function componentCallBefore(text, position) {
    const before = textUntil(text, position);
    const dot = before.match(/\.([A-Za-z_]\w*)?$/u);
    if (!dot) {
        return null;
    }
    const mask = stringMask(before);
    const index = skipBack(before, mask, before.length - dot[0].length);
    const component = componentNameBefore(before, mask, index);
    if (!component || !/^[A-Z]/u.test(component)) {
        return null;
    }
    return { component, prefix: dot[1] ?? "" };
}

let classLocationsCache = null;
let typeAliasCache = null;
const classMethodCache = new Map();
const classFieldCache = new Map();
const componentAttributeCache = new Map();
const componentOptionCache = new Map();

function declarationDirs() {
    const root = sdkRoot();
    return [join(root, "openharmony/ets/component"), join(root, "hms/ets/api")];
}

function classLocations() {
    if (classLocationsCache) {
        return classLocationsCache;
    }
    const map = new Map();
    const sources = [];
    for (const dir of declarationDirs()) {
        if (!existsSync(dir)) {
            continue;
        }
        for (const name of readdirSync(dir)) {
            if (!name.endsWith(".d.ts") && !name.endsWith(".d.ets")) {
                continue;
            }
            const file = join(dir, name);
            const text = readFileSync(file, "utf8");
            sources.push({ file, text, mask: stringMask(text) });
        }
    }
    const patterns = [
        /(?:export\s+)?declare\s+(?:abstract\s+)?class\s+([A-Za-z_]\w*)\b/g,
        /(?:export\s+)?(?:declare\s+)?interface\s+([A-Za-z_]\w*)\b/g,
    ];
    for (const pattern of patterns) {
        for (const source of sources) {
            pattern.lastIndex = 0;
            let match = pattern.exec(source.text);
            while (match) {
                if (!source.mask[match.index] && !map.has(match[1])) {
                    map.set(match[1], { file: source.file, text: source.text, mask: source.mask, index: match.index });
                }
                match = pattern.exec(source.text);
            }
        }
    }
    classLocationsCache = map;
    return map;
}

function classChunk(loc) {
    let open = -1;
    for (let i = loc.index; i < loc.text.length; i += 1) {
        if (loc.mask[i]) {
            continue;
        }
        if (loc.text[i] === "{") {
            open = i;
            break;
        }
        if (loc.text[i] === ";") {
            return null;
        }
    }
    if (open < 0) {
        return null;
    }
    const close = matchForward(loc.text, loc.mask, open, "{", "}");
    if (close < 0) {
        return null;
    }
    return {
        head: loc.text.slice(loc.index, open),
        body: loc.text.slice(open + 1, close),
        mask: loc.mask.subarray(open + 1, close),
        bodyStart: open + 1,
    };
}

function compactSignature(value) {
    const flat = value.replace(/\s+/gu, " ").trim();
    return flat.length > 96 ? `${flat.slice(0, 93)}...` : flat;
}

function inheritedNames(head) {
    const named = head.match(/(?:class|interface)\s+[A-Za-z_]\w*/u);
    if (!named || named.index === undefined) {
        return [];
    }
    let i = named.index + named[0].length;
    while (i < head.length && /\s/u.test(head[i] ?? "")) {
        i += 1;
    }
    if (head[i] === "<") {
        const close = matchForward(head, new Uint8Array(head.length), i, "<", ">");
        if (close >= 0) {
            i = close + 1;
        }
    }
    const clause = head.slice(i).match(/\bextends\s+([^<{]+)/u);
    if (!clause) {
        return [];
    }
    const names = [];
    for (const part of clause[1].split(",")) {
        const name = part.trim().match(/^([A-Za-z_]\w*)/u)?.[1];
        if (name) {
            names.push(name);
        }
    }
    return names;
}

function methodsInBody(body, mask) {
    const methods = [];
    const seen = new Set();
    let i = 0;
    let depth = 0;
    while (i < body.length) {
        if (mask[i]) {
            i += 1;
            continue;
        }
        const c = body[i];
        if (depth === 0 && /[A-Za-z_]/u.test(c ?? "")) {
            const start = i;
            i += 1;
            while (i < body.length && /[A-Za-z0-9_]/u.test(body[i] ?? "")) {
                i += 1;
            }
            const name = body.slice(start, i);
            let j = i;
            while (j < body.length && (mask[j] || /\s/u.test(body[j] ?? ""))) {
                j += 1;
            }
            if (body[j] === "<") {
                const generic = matchForward(body, mask, j, "<", ">");
                if (generic >= 0) {
                    j = generic + 1;
                    while (j < body.length && (mask[j] || /\s/u.test(body[j] ?? ""))) {
                        j += 1;
                    }
                }
            }
            if (body[j] === "(" && name !== "constructor") {
                const close = matchForward(body, mask, j, "(", ")");
                if (close >= 0) {
                    let end = close + 1;
                    while (end < body.length && body[end] !== ";" && body[end] !== "{") {
                        end += 1;
                    }
                    if (!seen.has(name)) {
                        seen.add(name);
                        methods.push({ name, signature: compactSignature(body.slice(j, close + 1)) });
                    }
                    if (body[end] === "{") {
                        const block = matchForward(body, mask, end, "{", "}");
                        i = block < 0 ? end + 1 : block + 1;
                    }
                    else {
                        i = end + 1;
                    }
                    continue;
                }
            }
            continue;
        }
        if (c === "(" || c === "{" || c === "[") {
            depth += 1;
        }
        else if (c === ")" || c === "}" || c === "]") {
            depth = Math.max(0, depth - 1);
        }
        i += 1;
    }
    return methods;
}

function mergeMethods(first, second) {
    const merged = [];
    const seen = new Set();
    for (const method of [...first, ...second]) {
        if (seen.has(method.name)) {
            continue;
        }
        seen.add(method.name);
        merged.push(method);
    }
    return merged;
}

function methodsForClass(name, stack = new Set()) {
    const cached = classMethodCache.get(name);
    if (cached) {
        return cached;
    }
    if (stack.has(name)) {
        return [];
    }
    stack.add(name);
    const loc = classLocations().get(name);
    if (!loc) {
        classMethodCache.set(name, []);
        return [];
    }
    const chunk = classChunk(loc);
    if (!chunk) {
        classMethodCache.set(name, []);
        return [];
    }
    let merged = methodsInBody(chunk.body, chunk.mask);
    for (const parentName of inheritedNames(chunk.head)) {
        merged = mergeMethods(merged, methodsForClass(parentName, stack));
    }
    classMethodCache.set(name, merged);
    return merged;
}

function methodOffsetInBody(body, mask, methodName) {
    let i = 0;
    let depth = 0;
    while (i < body.length) {
        if (mask[i]) {
            i += 1;
            continue;
        }
        const c = body[i];
        if (depth === 0 && /[A-Za-z_]/u.test(c ?? "")) {
            const start = i;
            i += 1;
            while (i < body.length && /[A-Za-z0-9_]/u.test(body[i] ?? "")) {
                i += 1;
            }
            const name = body.slice(start, i);
            let j = i;
            while (j < body.length && (mask[j] || /\s/u.test(body[j] ?? ""))) {
                j += 1;
            }
            if (body[j] === "<") {
                const generic = matchForward(body, mask, j, "<", ">");
                if (generic >= 0) {
                    j = generic + 1;
                    while (j < body.length && (mask[j] || /\s/u.test(body[j] ?? ""))) {
                        j += 1;
                    }
                }
            }
            if (body[j] === "(" && name === methodName) {
                return start;
            }
            if (body[j] === "(") {
                const close = matchForward(body, mask, j, "(", ")");
                if (close >= 0) {
                    let end = close + 1;
                    while (end < body.length && body[end] !== ";" && body[end] !== "{") {
                        end += 1;
                    }
                    if (body[end] === "{") {
                        const block = matchForward(body, mask, end, "{", "}");
                        i = block < 0 ? end + 1 : block + 1;
                    }
                    else {
                        i = end + 1;
                    }
                    continue;
                }
            }
            continue;
        }
        if (c === "(" || c === "{" || c === "[") {
            depth += 1;
        }
        else if (c === ")" || c === "}" || c === "]") {
            depth = Math.max(0, depth - 1);
        }
        i += 1;
    }
    return -1;
}

function parameterType(className, methodName) {
    const loc = classLocations().get(className);
    if (!loc?.file) {
        return null;
    }
    const chunk = classChunk(loc);
    if (!chunk) {
        return null;
    }
    const offset = methodOffsetInBody(chunk.body, chunk.mask, methodName);
    if (offset < 0) {
        return null;
    }
    let cursor = offset + methodName.length;
    while (cursor < chunk.body.length && (chunk.mask[cursor] || /\s/u.test(chunk.body[cursor] ?? ""))) {
        cursor += 1;
    }
    if (chunk.body[cursor] !== "(") {
        return null;
    }
    const close = matchForward(chunk.body, chunk.mask, cursor, "(", ")");
    if (close < 0) {
        return null;
    }
    const first = splitTop(chunk.body.slice(cursor + 1, close), ",")[0];
    if (!first) {
        return null;
    }
    const pieces = splitTop(first, ":");
    return pieces.length > 1 ? pieces.slice(1).join(":").trim() : null;
}

function skipComment(text, index) {
    if (text[index] === "/" && text[index + 1] === "/") {
        let cursor = index + 2;
        while (cursor < text.length && text[cursor] !== "\n") {
            cursor += 1;
        }
        return cursor;
    }
    if (text[index] === "/" && text[index + 1] === "*") {
        let cursor = index + 2;
        while (cursor < text.length && !(text[cursor] === "*" && text[cursor + 1] === "/")) {
            cursor += 1;
        }
        return Math.min(text.length, cursor + 2);
    }
    return index;
}

function stripComments(text) {
    let result = "";
    for (let i = 0; i < text.length; i += 1) {
        const skipped = skipComment(text, i);
        if (skipped !== i) {
            result += " ";
            i = skipped - 1;
            continue;
        }
        result += text[i];
    }
    return result;
}

function readTypeAlias(source, from) {
    let cursor = from;
    while (cursor < source.length && /\s/u.test(source[cursor] ?? "")) {
        cursor += 1;
    }
    if (source[cursor] === "{") {
        let depth = 0;
        for (let i = cursor; i < source.length; i += 1) {
            const skipped = skipComment(source, i);
            if (skipped !== i) {
                i = skipped - 1;
                continue;
            }
            if (source[i] === "{") {
                depth += 1;
            }
            else if (source[i] === "}") {
                depth -= 1;
                if (depth === 0) {
                    return stripComments(source.slice(cursor, i + 1)).replace(/\s+/gu, " ").trim();
                }
            }
        }
        return null;
    }
    const mask = stringMask(source);
    let depth = 0;
    const start = cursor;
    for (; cursor < source.length; cursor += 1) {
        if (mask[cursor]) {
            continue;
        }
        const skipped = skipComment(source, cursor);
        if (skipped !== cursor) {
            cursor = skipped - 1;
            continue;
        }
        const mark = source[cursor];
        if (mark === "<" || mark === "(" || mark === "[" || mark === "{") {
            depth += 1;
        }
        else if (mark === ">" || mark === ")" || mark === "]" || mark === "}") {
            depth = Math.max(0, depth - 1);
        }
        else if (mark === ";" && depth === 0) {
            break;
        }
    }
    const value = stripComments(source.slice(start, cursor)).replace(/\s+/gu, " ").trim();
    return value || null;
}

function typeAliasMap() {
    if (typeAliasCache) {
        return typeAliasCache;
    }
    const aliases = new Map();
    const pattern = /declare\s+type\s+([A-Za-z_]\w*)\s*=\s*/gu;
    for (const dir of declarationDirs()) {
        let names;
        try {
            names = readdirSync(dir).filter((name) => name.endsWith(".d.ts") || name.endsWith(".d.ets"));
        }
        catch {
            continue;
        }
        for (const name of names) {
            let source;
            try {
                source = readFileSync(join(dir, name), "utf8");
            }
            catch {
                continue;
            }
            pattern.lastIndex = 0;
            let match = pattern.exec(source);
            while (match) {
                if (!aliases.has(match[1])) {
                    const value = readTypeAlias(source, match.index + match[0].length);
                    if (value) {
                        aliases.set(match[1], value);
                    }
                }
                match = pattern.exec(source);
            }
        }
    }
    typeAliasCache = aliases;
    return aliases;
}

function expandTypeText(typeText, seen = new Set()) {
    const parts = [];
    for (const part of splitTop(typeText, "|")) {
        const trimmed = part.trim();
        const name = trimmed.match(/^([A-Za-z_]\w*)$/u)?.[1];
        if (name && !seen.has(name)) {
            const alias = typeAliasMap().get(name);
            if (alias) {
                seen.add(name);
                parts.push(expandTypeText(alias, seen));
                continue;
            }
        }
        if (trimmed) {
            parts.push(trimmed);
        }
    }
    return parts.join(" | ");
}

function methodLocation(className, methodName, stack = new Set()) {
    if (!className || stack.has(className)) {
        return null;
    }
    stack.add(className);
    const loc = classLocations().get(className);
    if (!loc?.file) {
        return null;
    }
    const chunk = classChunk(loc);
    if (!chunk) {
        return null;
    }
    const offset = methodOffsetInBody(chunk.body, chunk.mask, methodName);
    if (offset >= 0) {
        const absolute = chunk.bodyStart + offset;
        return {
            file: loc.file,
            line: loc.text.slice(0, absolute).split(/\n/u).length - 1,
        };
    }
    for (const parentName of inheritedNames(chunk.head)) {
        const inherited = methodLocation(parentName, methodName, stack);
        if (inherited) {
            return inherited;
        }
    }
    return null;
}

function componentAttributeDefinition(text, position, word) {
    if (!word || !isMemberAccess(text, position, word)) {
        return null;
    }
    const line = text.split(/\r?\n/u)[position.line] ?? "";
    const at = line.lastIndexOf(word, position.character);
    if (at < 0) {
        return null;
    }
    const call = componentCallBefore(text, { line: position.line, character: at + word.length });
    if (!call || call.prefix !== word || !/^[A-Z]/u.test(call.component)) {
        return null;
    }
    const hit = methodLocation(`${call.component}Attribute`, word) ?? methodLocation("CommonMethod", word);
    return hit ? fileLocation(hit.file, hit.line) : null;
}

function enumMemberDefinition(text, position, word) {
    const qualifier = word ? qualifierBefore(text, position, word) : null;
    if (!qualifier) {
        return null;
    }
    const owner = globalDeclarationIndex().get(qualifier);
    if (!owner || owner.kind !== "enum") {
        return null;
    }
    let source;
    try {
        source = readFileSync(owner.file, "utf8");
    }
    catch {
        return null;
    }
    const lines = source.split(/\r?\n/u);
    const escaped = word.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
    const member = new RegExp(String.raw`^\s*${escaped}\b`, "u");
    let depth = 0;
    let started = false;
    for (let i = owner.line; i < lines.length; i += 1) {
        if (started && depth === 1 && member.test(lines[i])) {
            return fileLocation(owner.file, i);
        }
        for (const character of lines[i]) {
            if (character === "{") {
                depth += 1;
                started = true;
            }
            else if (character === "}") {
                depth -= 1;
                if (started && depth === 0) {
                    return null;
                }
            }
        }
    }
    return null;
}

const FIELD_MODIFIERS = new Set(["readonly", "public", "private", "protected", "static", "abstract", "override", "declare", "get", "set"]);
const SCALAR_TYPES = new Set(["string", "number", "boolean", "void", "any", "undefined", "null", "never", "unknown", "object", "bigint", "symbol"]);

function splitTop(text, separator) {
    const mask = stringMask(text);
    const parts = [];
    let depth = 0;
    let start = 0;
    for (let i = 0; i < text.length; i += 1) {
        if (mask[i]) {
            continue;
        }
        const c = text[i];
        if (c === "(" || c === "{" || c === "[" || c === "<") {
            depth += 1;
        }
        else if (c === ")" || c === "}" || c === "]" || c === ">") {
            depth = Math.max(0, depth - 1);
        }
        else if (c === separator && depth === 0) {
            parts.push(text.slice(start, i));
            start = i + 1;
        }
    }
    parts.push(text.slice(start));
    return parts;
}

function fieldsInBody(body, mask) {
    const fields = [];
    const seen = new Set();
    let i = 0;
    let depth = 0;
    while (i < body.length) {
        if (mask[i]) {
            i += 1;
            continue;
        }
        const c = body[i];
        if (depth === 0 && /[A-Za-z_]/u.test(c ?? "")) {
            const start = i;
            i += 1;
            while (i < body.length && /[A-Za-z0-9_]/u.test(body[i] ?? "")) {
                i += 1;
            }
            const name = body.slice(start, i);
            if (FIELD_MODIFIERS.has(name)) {
                continue;
            }
            let j = i;
            while (j < body.length && (mask[j] || /\s/u.test(body[j] ?? ""))) {
                j += 1;
            }
            if (body[j] === "?") {
                j += 1;
                while (j < body.length && (mask[j] || /\s/u.test(body[j] ?? ""))) {
                    j += 1;
                }
            }
            if (body[j] === "(") {
                const close = matchForward(body, mask, j, "(", ")");
                let end = close < 0 ? j + 1 : close + 1;
                while (end < body.length && body[end] !== ";") {
                    end += 1;
                }
                i = end + 1;
                continue;
            }
            if (body[j] !== ":") {
                continue;
            }
            let end = j + 1;
            let typeDepth = 0;
            for (; end < body.length; end += 1) {
                if (mask[end]) {
                    continue;
                }
                const mark = body[end];
                if (mark === "{" || mark === "(" || mark === "[" || mark === "<") {
                    typeDepth += 1;
                }
                else if (mark === "}" || mark === ")" || mark === "]" || mark === ">") {
                    typeDepth = Math.max(0, typeDepth - 1);
                }
                else if (mark === ";" && typeDepth === 0) {
                    break;
                }
            }
            if (!seen.has(name)) {
                seen.add(name);
                fields.push({ name, signature: compactSignature(body.slice(j + 1, end)) });
            }
            i = end + 1;
            continue;
        }
        if (c === "(" || c === "{" || c === "[") {
            depth += 1;
        }
        else if (c === ")" || c === "}" || c === "]") {
            depth = Math.max(0, depth - 1);
        }
        i += 1;
    }
    return fields;
}

function fieldsForType(name, stack = new Set()) {
    const cached = classFieldCache.get(name);
    if (cached) {
        return cached;
    }
    if (stack.has(name) || !name || SCALAR_TYPES.has(name)) {
        return [];
    }
    stack.add(name);
    const loc = classLocations().get(name);
    if (!loc) {
        classFieldCache.set(name, []);
        return [];
    }
    const chunk = classChunk(loc);
    if (!chunk) {
        classFieldCache.set(name, []);
        return [];
    }
    let merged = fieldsInBody(chunk.body, chunk.mask);
    for (const parentName of inheritedNames(chunk.head)) {
        merged = mergeMethods(merged, fieldsForType(parentName, stack));
    }
    classFieldCache.set(name, merged);
    return merged;
}

function typeRefs(typeText) {
    const refs = [];
    for (const part of splitTop(typeText, "|")) {
        const trimmed = part.trim().replace(/&[^=]*$/u, "").trim();
        if (!trimmed || trimmed.endsWith("[]") || trimmed.startsWith("Array<") || trimmed.startsWith("ReadonlyArray<")) {
            continue;
        }
        if (trimmed.startsWith("{")) {
            const close = matchForward(trimmed, stringMask(trimmed), 0, "{", "}");
            if (close > 0) {
                refs.push({ inline: trimmed.slice(0, close + 1) });
            }
            continue;
        }
        const wrapped = trimmed.match(/^(?:Partial|Required|Readonly|NonNullable)\s*<\s*([A-Za-z_]\w*)/u);
        const named = wrapped?.[1] ?? trimmed.match(/^([A-Za-z_]\w*)/u)?.[1];
        if (named && !SCALAR_TYPES.has(named)) {
            refs.push({ name: named });
        }
    }
    return refs;
}

function fieldsFromTypeText(typeText) {
    const fields = [];
    const seen = new Set();
    for (const ref of typeRefs(typeText)) {
        let list = [];
        if (ref.inline) {
            const mask = stringMask(ref.inline);
            list = fieldsInBody(ref.inline.slice(1, -1), mask.subarray(1, ref.inline.length - 1));
        }
        else if (ref.name) {
            list = fieldsForType(ref.name);
        }
        for (const field of list) {
            if (seen.has(field.name)) {
                continue;
            }
            seen.add(field.name);
            fields.push(field);
        }
    }
    return fields;
}

function overloadParamTypes(body, mask, argumentIndex) {
    const found = [];
    let i = 0;
    let depth = 0;
    while (i < body.length) {
        if (mask[i]) {
            i += 1;
            continue;
        }
        const c = body[i];
        if (depth === 0 && c === "(") {
            let prev = i - 1;
            while (prev >= 0 && (mask[prev] || /\s/u.test(body[prev] ?? ""))) {
                prev -= 1;
            }
            const close = matchForward(body, mask, i, "(", ")");
            if (close < 0) {
                break;
            }
            if (!/[A-Za-z0-9_?]/u.test(body[prev] ?? "")) {
                const params = splitTop(body.slice(i + 1, close), ",");
                const param = params[argumentIndex];
                if (param) {
                    const pieces = splitTop(param, ":");
                    if (pieces.length > 1) {
                        found.push(pieces.slice(1).join(":").trim());
                    }
                }
            }
            i = close + 1;
            continue;
        }
        if (c === "(" || c === "{" || c === "[") {
            depth += 1;
        }
        else if (c === ")" || c === "}" || c === "]") {
            depth = Math.max(0, depth - 1);
        }
        i += 1;
    }
    return found;
}

function optionsFor(component, argumentIndex) {
    const key = `${component}#${argumentIndex}`;
    const cached = componentOptionCache.get(key);
    if (cached) {
        return cached;
    }
    const loc = classLocations().get(`${component}Interface`);
    if (!loc) {
        componentOptionCache.set(key, []);
        return [];
    }
    const chunk = classChunk(loc);
    if (!chunk) {
        componentOptionCache.set(key, []);
        return [];
    }
    const fields = [];
    const seen = new Set();
    for (const typeText of overloadParamTypes(chunk.body, chunk.mask, argumentIndex)) {
        for (const field of fieldsFromTypeText(typeText)) {
            if (seen.has(field.name)) {
                continue;
            }
            seen.add(field.name);
            fields.push(field);
        }
    }
    componentOptionCache.set(key, fields);
    return fields;
}

function optionsCallBefore(text, position) {
    const before = textUntil(text, position);
    const mask = stringMask(before);
    const prefix = before.match(/([A-Za-z_]\w*)?$/u)?.[1] ?? "";
    let index = skipBack(before, mask, before.length - prefix.length);
    const last = before[index - 1];
    if (last === ":" || last === ".") {
        return null;
    }
    let depthBrace = 0;
    let depthParen = 0;
    let objectStart = -1;
    for (let i = index - 1; i >= 0; i -= 1) {
        if (mask[i]) {
            continue;
        }
        const c = before[i];
        if (c === "}") {
            depthBrace += 1;
        }
        else if (c === "{") {
            if (depthBrace === 0 && depthParen === 0) {
                objectStart = i;
                break;
            }
            depthBrace = Math.max(0, depthBrace - 1);
        }
        else if (c === ")") {
            depthParen += 1;
        }
        else if (c === "(") {
            if (depthParen === 0 && depthBrace === 0) {
                return null;
            }
            depthParen = Math.max(0, depthParen - 1);
        }
    }
    if (objectStart < 0) {
        return null;
    }
    const prev = skipBack(before, mask, objectStart);
    if (before[prev - 1] !== "(" && before[prev - 1] !== ",") {
        return null;
    }
    let depth = 0;
    let paren = -1;
    for (let i = objectStart - 1; i >= 0; i -= 1) {
        if (mask[i]) {
            continue;
        }
        if (before[i] === ")") {
            depth += 1;
        }
        else if (before[i] === "(") {
            if (depth === 0) {
                paren = i;
                break;
            }
            depth -= 1;
        }
    }
    if (paren < 0) {
        return null;
    }
    let commas = 0;
    let argDepth = 0;
    for (let i = paren + 1; i < objectStart; i += 1) {
        if (mask[i]) {
            continue;
        }
        const c = before[i];
        if (c === "(" || c === "{" || c === "[") {
            argDepth += 1;
        }
        else if (c === ")" || c === "}" || c === "]") {
            argDepth = Math.max(0, argDepth - 1);
        }
        else if (c === "," && argDepth === 0) {
            commas += 1;
        }
    }
    let nameEnd = skipBack(before, mask, paren);
    if (before[nameEnd - 1] === ">") {
        const generic = matchOpen(before, mask, nameEnd - 1, "<", ">");
        if (generic >= 0) {
            nameEnd = skipBack(before, mask, generic);
        }
    }
    let nameStart = nameEnd;
    while (nameStart > 0 && /[A-Za-z0-9_]/u.test(before[nameStart - 1] ?? "")) {
        nameStart -= 1;
    }
    const component = before.slice(nameStart, nameEnd);
    if (!component || !/^[A-Z]/u.test(component)) {
        return null;
    }
    const beforeName = skipBack(before, mask, nameStart);
    if (before[beforeName - 1] === ".") {
        return null;
    }
    return { component, prefix, argumentIndex: commas };
}

function attributesFor(component) {
    const cached = componentAttributeCache.get(component);
    if (cached) {
        return cached;
    }
    const own = methodsForClass(`${component}Attribute`);
    const common = methodsForClass("CommonMethod");
    const merged = own.length > 0 ? mergeMethods(own, common) : common;
    componentAttributeCache.set(component, merged);
    return merged;
}

function completionItems(entries, owner, prefix, kind) {
    const needle = prefix.toLowerCase();
    return entries
        .filter((entry) => !needle || entry.name.toLowerCase().startsWith(needle))
        .map((entry) => ({
        label: entry.name,
        kind,
        detail: `${entry.signature}  ${owner}`,
        insertText: entry.name,
    }));
}

export function componentAttributeCompletions(text, position, documentUri) {
    const call = componentCallBefore(text, position);
    if (call) {
        const methods = attributesFor(call.component);
        if (methods.length === 0) {
            return null;
        }
        return completionItems(methods, call.component, call.prefix, 2);
    }
    const options = optionsCallBefore(text, position);
    if (!options) {
        return null;
    }
    const fields = optionsFor(options.component, options.argumentIndex);
    const resolved = fields.length > 0 ? fields : structFieldsFor(text, options.component, documentUri);
    if (resolved.length === 0) {
        return null;
    }
    return completionItems(resolved, options.component, options.prefix, 5);
}

function structFieldsFor(text, component, documentUri) {
    const escaped = component.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
    let source = new RegExp(String.raw`(?:export\s+)?struct\s+${escaped}\b`, "u").test(text) ? text : null;
    const fromFile = documentUri?.startsWith("file://") ? fileURLToPath(documentUri) : null;
    if (!source && fromFile) {
        const binding = importsIn(text).find((item) => !item.specifierOnly && item.localName === component);
        const entry = binding ? resolveOhpmFile(fromFile, binding.specifier) : null;
        const exported = entry ? findExportedSymbol(entry, binding.importedName || component) : null;
        if (exported?.file) {
            try {
                source = readFileSync(exported.file, "utf8");
            }
            catch {
                source = null;
            }
        }
    }
    if (!source) {
        return [];
    }
    const fields = [];
    const seen = new Set();
    const props = /@(?:Prop|Param|Link|ObjectLink|Provide|Consume|Event|BuilderParam|Require)\b(?:\([^)\n]*\))?\s+([A-Za-z_]\w*)/gu;
    let match = props.exec(source);
    while (match) {
        if (!seen.has(match[1])) {
            seen.add(match[1]);
            fields.push({ name: match[1], signature: match[1] });
        }
        match = props.exec(source);
    }
    return fields;
}

function wordAt(text, position) {
    const line = text.split(/\r?\n/u)[position.line] ?? "";
    const isWord = (value) => /[A-Za-z0-9_]/u.test(value);
    let start = Math.min(position.character, line.length);
    while (start > 0 && isWord(line[start - 1] ?? "")) {
        start -= 1;
    }
    let end = start;
    while (end < line.length && isWord(line[end] ?? "")) {
        end += 1;
    }
    return start === end ? null : line.slice(start, end);
}

let sdkModuleCache = null;

export function isSdkComponentName(name) {
    const hit = globalDeclarationIndex().get(name);
    return hit?.kind === "const" || hit?.kind === "function";
}

const enumMemberCache = new Map();
/**
 * Member names of an SDK declared enum, e.g. FontWeight or TextOverflow.
 * Returns null when the name is not an SDK enum.
 */
export function sdkEnumMembers(name) {
    if (enumMemberCache.has(name)) {
        return enumMemberCache.get(name);
    }
    const hit = globalDeclarationIndex().get(name);
    if (!hit || hit.kind !== "enum") {
        enumMemberCache.set(name, null);
        return null;
    }
    let members = null;
    try {
        const text = readFileSync(hit.file, "utf8");
        const declaration = new RegExp(`\\benum\\s+${name}\\b[^{]*\\{`, "u").exec(text);
        const open = declaration ? declaration.index + declaration[0].length - 1 : -1;
        if (open >= 0) {
            let depth = 0;
            let end = open;
            for (; end < text.length; end += 1) {
                if (text[end] === "{") {
                    depth += 1;
                } else if (text[end] === "}") {
                    depth -= 1;
                    if (depth === 0) {
                        end += 1;
                        break;
                    }
                }
            }
            const body = text.slice(open + 1, end - 1)
                .replace(/\/\*[\s\S]*?\*\//gu, " ")
                .replace(/\/\/[^\n]*/gu, " ");
            members = new Set();
            for (const match of body.matchAll(/^\s*([A-Za-z_$][\w$]*)\s*(?:=|,|$)/gmu)) {
                members.add(match[1]);
            }
        }
    } catch {
        members = null;
    }
    enumMemberCache.set(name, members);
    return members;
}

export function listSdkComponentFiles() {
    const dir = sdkComponentDir();
    if (!dir) {
        return [];
    }
    return readdirSync(dir).filter((name) => name.endsWith(".d.ts")).map((name) => join(dir, name));
}

export function sdkApiDir() {
    const dir = join(sdkRoot(), "openharmony/ets/api");
    return existsSync(dir) ? dir : null;
}

export function sdkComponentDir() {
    const dir = join(sdkRoot(), "openharmony/ets/component");
    return existsSync(dir) ? dir : null;
}

export function isSdkValueName(name) {
    return globalDeclarationIndex().has(name);
}

export function attributeParameterType(component, methodName) {
    const raw = parameterType(`${component}Attribute`, methodName) ?? parameterType("CommonMethod", methodName);
    return raw ? expandTypeText(raw) : null;
}

export function attributeObjectFields(component, methodName) {
    const parameter = attributeParameterType(component, methodName);
    if (!parameter) {
        return [];
    }
    return fieldsFromTypeText(parameter).map((entry) => ({
        name: entry.name,
        type: expandTypeText(entry.signature),
    }));
}

export function isKnownComponentAttribute(component, name) {
    if (!isSdkComponentName(component)) {
        return true;
    }
    return attributesFor(component).some((entry) => entry.name === name);
}

export function clearSdkCaches() {
    globalDecls = null;
    classLocationsCache = null;
    classMethodCache.clear();
    classFieldCache.clear();
    componentAttributeCache.clear();
    componentOptionCache.clear();
    sdkModuleCache = null;
    typeAliasCache = null;
}

export function listSdkModuleSpecifiers() {
    if (sdkModuleCache) {
        return sdkModuleCache;
    }
    const specs = new Set();
    for (const dir of searchDirs()) {
        if (!existsSync(dir)) {
            continue;
        }
        for (const name of readdirSync(dir)) {
            const stripped = name.replace(/\.(d\.ets|d\.ts|ets|ts)$/u, "");
            if (stripped !== name && stripped.startsWith("@")) {
                specs.add(stripped);
            }
        }
    }
    sdkModuleCache = [...specs].sort();
    return sdkModuleCache;
}

export function sdkHoverForDocument(text, position, documentUri) {
    const hit = sdkDefinitionForDocument(text, position, documentUri);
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
    let source;
    try {
        source = readFileSync(file, "utf8");
    }
    catch {
        return null;
    }
    const lines = source.split(/\r?\n/u);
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

export function componentSignatureHelp(text, position) {
    const before = textUntil(text, position);
    const mask = stringMask(before);
    let depth = 0;
    let paren = -1;
    for (let i = before.length - 1; i >= 0; i -= 1) {
        if (mask[i]) {
            continue;
        }
        const c = before[i];
        if (c === ")") {
            depth += 1;
        }
        else if (c === "(") {
            if (depth === 0) {
                paren = i;
                break;
            }
            depth -= 1;
        }
    }
    if (paren < 0) {
        return null;
    }
    let nameEnd = paren;
    while (nameEnd > 0 && /\s/u.test(before[nameEnd - 1] ?? "")) {
        nameEnd -= 1;
    }
    let nameStart = nameEnd;
    while (nameStart > 0 && /[A-Za-z0-9_]/u.test(before[nameStart - 1] ?? "")) {
        nameStart -= 1;
    }
    const method = before.slice(nameStart, nameEnd);
    if (!method) {
        return null;
    }
    const component = componentOwningCall(before.slice(0, nameStart));
    if (!component) {
        return null;
    }
    const methods = attributesFor(component).filter((entry) => entry.name === method);
    if (methods.length === 0) {
        return null;
    }
    let activeParameter = 0;
    let argDepth = 0;
    for (let i = paren + 1; i < before.length; i += 1) {
        if (mask[i]) {
            continue;
        }
        const c = before[i];
        if (c === "(" || c === "{" || c === "[") {
            argDepth += 1;
        }
        else if (c === ")" || c === "}" || c === "]") {
            argDepth = Math.max(0, argDepth - 1);
        }
        else if (c === "," && argDepth === 0) {
            activeParameter += 1;
        }
    }
    return {
        signatures: methods.map((entry) => ({
            label: entry.signature.startsWith("(") ? `${method}${entry.signature}` : `${method}: ${entry.signature}`,
        })),
        activeSignature: 0,
        activeParameter,
    };
}

function componentOwningCall(beforeMethod) {
    const mask = stringMask(beforeMethod);
    let index = beforeMethod.length;
    while (index > 0) {
        index = skipBack(beforeMethod, mask, index);
        const previous = beforeMethod[index - 1];
        if (previous === ")") {
            const open = matchOpen(beforeMethod, mask, index - 1, "(", ")");
            if (open < 0) {
                return null;
            }
            index = open;
            continue;
        }
        if (previous === ".") {
            index -= 1;
            continue;
        }
        let start = index;
        while (start > 0 && /[A-Za-z0-9_]/u.test(beforeMethod[start - 1] ?? "")) {
            start -= 1;
        }
        const name = beforeMethod.slice(start, index);
        return /^[A-Z]/u.test(name) ? name : null;
    }
    return null;
}
