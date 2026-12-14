import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { sdkApiDir, sdkComponentDir } from "./sdk-resolver.js";
import { diskCache, sdkStamp } from "./disk-cache.js";

// Members of SDK-declared types, used for completion on values whose declared
// type comes from the SDK (`context: common.UIAbilityContext`).

const cache = new Map();

function candidateDirs() {
    const api = sdkApiDir();
    const dirs = [];
    if (api) {
        dirs.push(join(api, "application"), join(api, "global"), api);
    }
    const component = sdkComponentDir();
    if (component) {
        dirs.push(component);
    }
    return dirs;
}

function parseMembers(body) {
    const members = new Map();
    for (const line of body.split("\n")) {
        const method = /^\s+(?:static\s+)?(?:get\s+|set\s+)?([A-Za-z_$][\w$]*)\s*[(:<]/u.exec(line);
        if (method && !["constructor", "readonly", "static", "get", "set", "new"].includes(method[1])) {
            members.set(method[1], 2);
        }
        const property = /^\s+(?:readonly\s+)?([A-Za-z_$][\w$]*)\s*\??\s*:/u.exec(line);
        if (property) {
            members.set(property[1], 10);
        }
    }
    return members;
}

export function findSdkTypeFile(typeName) {
    return findDeclarationFile(typeName);
}

function findDeclarationFile(typeName) {
    for (const dir of candidateDirs()) {
        if (!existsSync(dir)) {
            continue;
        }
        const direct = join(dir, `${typeName}.d.ts`);
        if (existsSync(direct)) {
            return direct;
        }
    }
    // `UIContext` lives in `@ohos.arkui.UIContext.d.ts`, so fall back to a scan
    // over the file names that mention the type.
    for (const dir of candidateDirs()) {
        if (!existsSync(dir)) {
            continue;
        }
        for (const entry of readdirSync(dir)) {
            if (!entry.endsWith(".d.ts") || !entry.toLowerCase().includes(typeName.toLowerCase())) {
                continue;
            }
            const candidate = join(dir, entry);
            try {
                const text = stripComments(readFileSync(candidate, "utf8"));
                const declaration = new RegExp(`(?:declare\\s+)?(?:abstract\\s+)?(?:class|interface)\\s+${typeName}\\b`, "u");
                if (declaration.test(text)) {
                    return candidate;
                }
            } catch {
                continue;
            }
        }
    }
    return null;
}

function stripComments(text) {
    return text.replace(/\/\*[\s\S]*?\*\//gu, " ").replace(/\/\/[^\n]*/gu, " ");
}

function memberNamesOf(file, typeName) {
    let text;
    try {
        text = stripComments(readFileSync(file, "utf8"));
    } catch {
        return null;
    }
    let declaration = new RegExp(`(?:declare\\s+)?(?:abstract\\s+)?(?:class|interface)\\s+${typeName}\\b([^{]*)\\{`, "u");
    let match = declaration.exec(text);
    if (!match) {
        // `type Foo = { ... }` declares the members inline; `type Foo = Bar`
        // aliases another declaration.
        const alias = new RegExp(`type\\s+${typeName}\\s*=\\s*(\\{[\\s\\S]*?\\}|[A-Za-z_$][\\w$.]*(?:<[^>]*>)?)\\s*;`, "u").exec(text);
        if (!alias) {
            return null;
        }
        const value = alias[1].trim();
        if (value.startsWith("{")) {
            const body = value.slice(1, -1);
            const members = parseMembers(body);
            return { members, bases: [] };
        }
        return { members: new Map(), bases: [value.split(".").pop().replace(/<.*/u, "")] };
    }
    const bases = [];
    const extendsMatch = /extends\s+([\w.$,\s]+)$/u.exec(match[1].trim());
    if (extendsMatch) {
        for (const base of extendsMatch[1].split(",")) {
            const name = base.trim().split(".").pop();
            if (name) {
                bases.push(name);
            }
        }
    }
    let depth = 1;
    let index = match.index + match[0].length;
    const bodyStart = index;
    while (index < text.length && depth > 0) {
        if (text[index] === "{") {
            depth += 1;
        } else if (text[index] === "}") {
            depth -= 1;
        }
        index += 1;
    }
    const body = text.slice(bodyStart, index - 1);
    return { members: parseMembers(body), bases };
}

export function membersFromFile(file, typeName) {
    const parsed = memberNamesOf(file, typeName);
    if (!parsed) {
        return null;
    }
    const merged = new Map();
    for (const base of parsed.bases) {
        for (const [name, kind] of sdkTypeMembers(base) ?? []) {
            merged.set(name, kind);
        }
    }
    for (const [name, kind] of parsed.members) {
        merged.set(name, kind);
    }
    return merged;
}

export function sdkMemberSignature(typeName, memberName) {
    const file = findSdkTypeFile(typeName);
    if (!file) {
        return null;
    }
    let text;
    try {
        text = stripComments(readFileSync(file, "utf8"));
    } catch {
        return null;
    }
    const declaration = new RegExp(`(?:declare\\s+)?(?:abstract\\s+)?(?:class|interface)\\s+${typeName}\\b[^{]*\\{`, "u").exec(text);
    if (!declaration) {
        return null;
    }
    let depth = 1;
    let index = declaration.index + declaration[0].length;
    const start = index;
    while (index < text.length && depth > 0) {
        if (text[index] === "{") {
            depth += 1;
        } else if (text[index] === "}") {
            depth -= 1;
        }
        index += 1;
    }
    const body = text.slice(start, index - 1);
    const method = new RegExp(`^\\s*(?:static\\s+)?(?:get\\s+|set\\s+)?${memberName}\\s*\\([^)]*\\)\\s*:[^;{]+`, "mu").exec(body);
    if (method) {
        return method[0].trim();
    }
    const property = new RegExp(`^\\s*(?:readonly\\s+)?${memberName}\\s*\\??\\s*:[^;]+`, "mu").exec(body);
    return property ? property[0].trim() : null;
}

export function sdkTypeMembers(typeName, seen = new Set()) {
    if (!typeName) {
        return null;
    }
    if (seen.size === 0) {
        if (cache.has(typeName)) {
            return cache.get(typeName) ?? null;
        }
        const stamp = sdkStamp(sdkApiDir() ?? "");
        const merged = diskCache(`type-members:${stamp}:${typeName}`, () => computeTypeMembers(typeName, new Set()));
        cache.set(typeName, merged);
        return merged;
    }
    return computeTypeMembers(typeName, seen);
}

function computeTypeMembers(typeName, seen) {
    if (seen.has(typeName)) {
        return null;
    }
    seen.add(typeName);
    const file = findDeclarationFile(typeName);
    const parsed = file ? memberNamesOf(file, typeName) : null;
    if (!parsed) {
        cache.set(typeName, null);
        return null;
    }
    const merged = new Map();
    for (const base of parsed.bases) {
        const inherited = sdkTypeMembers(base, seen);
        for (const [name, kind] of inherited ?? []) {
            merged.set(name, kind);
        }
    }
    for (const [name, kind] of parsed.members) {
        merged.set(name, kind);
    }
    cache.set(typeName, merged);
    return merged;
}

// Best-effort: the last qualified segment, useful for `common.UIAbilityContext`.
export function lastTypeSegment(typeText) {
    if (typeof typeText !== "string") {
        return null;
    }
    const parts = typeText.split(".").map((part) => part.trim()).filter(Boolean);
    return parts.length > 0 ? parts[parts.length - 1] : null;
}

export function sdkTypeDirs() {
    return candidateDirs();
}

export function listSdkTypeFiles() {
    const files = [];
    for (const dir of candidateDirs()) {
        if (!existsSync(dir)) {
            continue;
        }
        for (const entry of readdirSync(dir)) {
            if (entry.endsWith(".d.ts")) {
                files.push(join(dir, entry));
            }
        }
    }
    return files;
}
