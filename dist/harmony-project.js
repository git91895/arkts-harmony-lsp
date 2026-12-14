import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

const SOURCE_EXTENSIONS = [".ets", ".ts", ".d.ets", ".d.ts"];

export function resolveOhpmFile(fromFile, specifier) {
    if (!fromFile || !specifier || specifier.startsWith(".") || !specifier.includes("/")) {
        return null;
    }
    let dir = dirname(fromFile);
    for (let i = 0; i < 16; i += 1) {
        const candidate = join(dir, "oh_modules", ...specifier.split("/"));
        if (existsSync(candidate)) {
            return packageEntry(candidate);
        }
        const parent = dirname(dir);
        if (parent === dir) {
            break;
        }
        dir = parent;
    }
    return null;
}

function packageEntry(dir) {
    let resolved = dir;
    try {
        const stat = statSync(dir);
        if (!stat.isDirectory()) {
            return stat.isFile() ? dir : null;
        }
    }
    catch {
        return null;
    }
    let mainName = "index.ets";
    const manifest = join(resolved, "oh-package.json5");
    if (existsSync(manifest)) {
        const matched = readFileSync(manifest, "utf8").match(/"main"\s*:\s*"([^"]+)"/u);
        if (matched) {
            mainName = matched[1];
        }
    }
    return resolveSource(resolved, mainName);
}

function resolveSource(baseDir, specifier) {
    const direct = specifier.startsWith(".") || specifier.startsWith("/")
        ? resolve(baseDir, specifier)
        : join(baseDir, specifier);
    if (existsSync(direct)) {
        const stat = statSync(direct);
        if (stat.isFile()) {
            return direct;
        }
        if (stat.isDirectory()) {
            for (const ext of SOURCE_EXTENSIONS) {
                const indexFile = join(direct, `index${ext}`);
                if (existsSync(indexFile)) {
                    return indexFile;
                }
            }
        }
    }
    for (const ext of SOURCE_EXTENSIONS) {
        const withExt = `${direct}${ext}`;
        if (existsSync(withExt) && statSync(withExt).isFile()) {
            return withExt;
        }
    }
    return null;
}

export function findExportedSymbol(file, name, seen = new Set()) {
    if (!file || !name || seen.has(file)) {
        return null;
    }
    seen.add(file);
    const text = readText(file);
    if (text === null) {
        return null;
    }
    const lines = text.split(/\r?\n/u);
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
    const decl = new RegExp(String.raw`^\s*export\s+(default\s+)?(abstract\s+)?(declare\s+)?(?:@\w+(?:\([^)]*\))?\s+)*(struct|class|interface|function|enum|const|let|var|type|namespace)\s+${escaped}\b`, "u");
    for (let i = 0; i < lines.length; i += 1) {
        if (decl.test(lines[i])) {
            return { file, line: i };
        }
    }
    for (const line of lines) {
        const star = line.match(/^\s*export\s+\*\s+from\s*["']([^"']+)["']/u);
        if (star) {
            const next = resolveSource(dirname(file), star[1]);
            const hit = next ? findExportedSymbol(next, name, seen) : null;
            if (hit) {
                return hit;
            }
            continue;
        }
        const clause = line.match(/^\s*export\s+(?:type\s+)?\{([^}]+)\}\s+from\s*["']([^"']+)["']/u);
        if (!clause) {
            continue;
        }
        const next = resolveSource(dirname(file), clause[2]);
        if (!next) {
            continue;
        }
        for (const entry of clause[1].split(",")) {
            const part = entry.trim();
            if (!part) {
                continue;
            }
            const alias = part.match(/^(default|[A-Za-z_]\w*)\s+as\s+([A-Za-z_]\w*)$/u);
            const local = alias ? alias[2] : part;
            if (local !== name) {
                continue;
            }
            if (!alias) {
                return findExportedSymbol(next, part, seen) ?? { file: next, line: 0 };
            }
            if (alias[1] === "default") {
                return findDefaultExport(next, seen) ?? { file: next, line: 0 };
            }
            return findExportedSymbol(next, alias[1], seen) ?? { file: next, line: 0 };
        }
    }
    return null;
}

function findDefaultExport(file, seen) {
    const key = `${file}#default`;
    if (!file || seen.has(key)) {
        return null;
    }
    seen.add(key);
    const text = readText(file);
    if (text === null) {
        return null;
    }
    const lines = text.split(/\r?\n/u);
    for (let i = 0; i < lines.length; i += 1) {
        if (/^\s*export\s+default\b/u.test(lines[i])) {
            return { file, line: i };
        }
    }
    for (const line of lines) {
        const forwarded = line.match(/^\s*export\s+\{\s*default\s*\}\s+from\s*["']([^"']+)["']/u);
        if (!forwarded) {
            continue;
        }
        const next = resolveSource(dirname(file), forwarded[1]);
        const hit = next ? findDefaultExport(next, seen) : null;
        if (hit) {
            return hit;
        }
    }
    return null;
}

export function listExportNames(file, seen = new Set()) {
    if (!file || seen.has(file) || seen.size > 80) {
        return [];
    }
    seen.add(file);
    const text = readText(file);
    if (text === null) {
        return [];
    }
    const names = new Set();
    const lines = text.split(/\r?\n/u);
    const decl = /^\s*export\s+(?:default\s+)?(?:abstract\s+)?(?:declare\s+)?(?:@\w+(?:\([^)]*\))?\s+)*(?:struct|class|interface|function|enum|const|let|var|type|namespace)\s+([A-Za-z_]\w*)\b/u;
    for (const line of lines) {
        const match = line.match(decl);
        if (match) {
            names.add(match[1]);
        }
        const star = line.match(/^\s*export\s+\*\s+from\s*["']([^"']+)["']/u);
        if (star) {
            const next = resolveSource(dirname(file), star[1]);
            if (next) {
                for (const name of listExportNames(next, seen)) {
                    names.add(name);
                }
            }
            continue;
        }
        const clause = line.match(/^\s*export\s+(?:type\s+)?\{([^}]+)\}(?:\s+from\s*["']([^"']+)["'])?/u);
        if (!clause) {
            continue;
        }
        for (const entry of clause[1].split(",")) {
            const part = entry.trim();
            if (!part || part.startsWith("type ")) {
                continue;
            }
            const alias = part.match(/^(?:default|[A-Za-z_]\w*)\s+as\s+([A-Za-z_]\w*)$/u);
            const local = alias ? alias[1] : part.match(/^([A-Za-z_]\w*)/u)?.[1];
            if (local) {
                names.add(local);
            }
        }
    }
    return [...names].sort();
}

export function listOhpmSpecifiers(fromFile) {
    if (!fromFile) {
        return [];
    }
    const specs = new Set();
    let dir = dirname(fromFile);
    for (let i = 0; i < 16; i += 1) {
        const modules = join(dir, "oh_modules");
        if (existsSync(modules)) {
            collectPackages(modules, specs);
        }
        const parent = dirname(dir);
        if (parent === dir) {
            break;
        }
        dir = parent;
    }
    return [...specs].sort();
}

function collectPackages(modules, specs) {
    let entries = [];
    try {
        entries = readdirSync(modules);
    }
    catch {
        return;
    }
    for (const scope of entries) {
        if (scope.startsWith(".")) {
            continue;
        }
        const scopeDir = join(modules, scope);
        let stat;
        try {
            stat = statSync(scopeDir);
        }
        catch {
            continue;
        }
        if (!stat.isDirectory()) {
            continue;
        }
        if (!scope.startsWith("@")) {
            specs.add(scope);
            continue;
        }
        for (const name of readdirSync(scopeDir)) {
            if (!name.startsWith(".")) {
                specs.add(`${scope}/${name}`);
            }
        }
    }
}

export function importSpecifierPrefix(text, position) {
    const line = text.split(/\r?\n/u)[position.line] ?? "";
    const head = line.slice(0, Math.min(position.character, line.length));
    const match = head.match(/(?:from\s+|import\s+)["']([^"']*)$/u);
    return match ? match[1] : null;
}

export function unresolvedImportDiagnostics(text, canResolve) {
    const diagnostics = [];
    const lines = text.split(/\r?\n/u);
    const seen = new Set();
    for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
        const line = lines[lineIndex];
        const match = line.match(/from\s*["']([^"']+)["']/u) ?? line.match(/^\s*import\s*["']([^"']+)["']/u);
        if (!match || match.index === undefined) {
            continue;
        }
        const specifier = match[1];
        if (!specifier.startsWith("@") || seen.has(specifier)) {
            continue;
        }
        seen.add(specifier);
        if (canResolve(specifier)) {
            continue;
        }
        const start = line.indexOf(specifier, match.index);
        if (start < 0) {
            continue;
        }
        diagnostics.push({
            severity: 1,
            source: "arkts-lsp",
            message: `找不到模块“${specifier}”。需要本机 HarmonyOS SDK（OHOS_SDK_ROOT）或 oh_modules 里的 ohpm 依赖。`,
            range: {
                start: { line: lineIndex, character: start },
                end: { line: lineIndex, character: start + specifier.length },
            },
        });
    }
    return diagnostics;
}

function readText(file) {
    try {
        return readFileSync(file, "utf8");
    }
    catch {
        return null;
    }
}
