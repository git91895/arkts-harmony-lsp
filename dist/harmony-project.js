import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { listDependencyMapSpecifiers, resolveDependencyMapTarget } from "./dependency-map.js";
import { parseJson5 } from "./json5.js";
import { devEcoHomeCandidates } from "./deveco-paths.js";

const SOURCE_EXTENSIONS = [".ets", ".ts", ".d.ets", ".d.ts"];

function isSafePackageSpecifier(specifier) {
    if (!specifier || specifier.startsWith(".") || specifier.startsWith("/")
        || /^[A-Za-z]:/u.test(specifier) || specifier.includes("\0")) {
        return false;
    }
    const segments = specifier.split(/[\\/]/u);
    return !segments.some((segment) => segment === "" || segment === "." || segment === "..");
}

function splitOhpmSpecifier(specifier) {
    const parts = specifier.split("/");
    if (specifier.startsWith("@")) {
        if (parts.length < 2) {
            return { packageName: specifier, subpath: "" };
        }
        return { packageName: `${parts[0]}/${parts[1]}`, subpath: parts.slice(2).join("/") };
    }
    return { packageName: parts[0], subpath: parts.slice(1).join("/") };
}

function findOhModulesPackageDir(fromFile, packageName) {
    let dir = dirname(fromFile);
    for (let i = 0; i < 16; i += 1) {
        const candidate = join(dir, "oh_modules", ...packageName.split("/"));
        if (existsSync(candidate)) {
            try {
                if (statSync(candidate).isDirectory()) {
                    return candidate;
                }
            } catch {
                // Keep walking if the candidate disappeared.
            }
        }
        const parent = dirname(dir);
        if (parent === dir) {
            break;
        }
        dir = parent;
    }
    return null;
}

function resolvePackageTarget(packageDir, subpath) {
    if (!subpath) {
        return packageEntry(packageDir);
    }
    let root = packageDir;
    try {
        if (!statSync(packageDir).isDirectory()) {
            root = packageRootOf(packageDir) ?? dirname(packageDir);
        }
    } catch {
        return null;
    }
    return resolveSource(root, subpath, root);
}

export function resolveOhpmPackage(fromFile, packageName) {
    if (!fromFile || !packageName || packageName.startsWith("@ohos.") || packageName.startsWith("@kit.") || packageName.startsWith("@system.")) {
        return null;
    }
    if (!isSafePackageSpecifier(packageName)) {
        return null;
    }
    const mapped = resolveDependencyMapTarget(fromFile, packageName);
    if (mapped) {
        const entry = resolvePackageTarget(mapped, "");
        if (entry) {
            return entry;
        }
    }
    const walked = findOhModulesPackageDir(fromFile, packageName);
    return walked ? packageEntry(walked) : null;
}

function resolveHvigorPackage(packageName, subpath) {
    const folders = {
        "@ohos/hvigor": "hvigor",
        "@ohos/hvigor-ohos-plugin": "hvigor-ohos-plugin",
    };
    const folder = folders[packageName];
    if (!folder) {
        return null;
    }
    for (const home of devEcoHomeCandidates()) {
        const dir = join(home, "tools/hvigor", folder);
        if (!existsSync(dir)) {
            continue;
        }
        const entry = resolvePackageTarget(dir, subpath);
        if (entry) {
            return entry;
        }
    }
    return null;
}

export function resolveOhpmFile(fromFile, specifier) {
    if (!fromFile || !isSafePackageSpecifier(specifier)) {
        return null;
    }
    const { packageName, subpath } = splitOhpmSpecifier(specifier);
    const mapped = resolveDependencyMapTarget(fromFile, packageName);
    if (mapped) {
        const entry = resolvePackageTarget(mapped, subpath);
        if (entry) {
            return entry;
        }
    }
    const hvigor = resolveHvigorPackage(packageName, subpath);
    if (hvigor) {
        return hvigor;
    }
    // `@ohos.*` / `@kit.*` / `@system.*` stay on the SDK resolver. Local HAR
    // names such as `location` have no slash and still live under oh_modules.
    if (packageName.startsWith("@ohos.") || packageName.startsWith("@kit.") || packageName.startsWith("@system.")) {
        return null;
    }
    const walked = findOhModulesPackageDir(fromFile, packageName);
    return walked ? resolvePackageTarget(walked, subpath) : null;
}

function packageEntry(dir) {
    let resolved = dir;
    try {
        const stat = statSync(dir);
        if (!stat.isDirectory()) {
            if (!stat.isFile()) {
                return null;
            }
            // A direct file specifier (`@scope/pkg/file.ets`) never goes through
            // the manifest resolver, so the same package-root check has to happen
            // here. Otherwise a symlink at that path can point outside the package.
            const root = packageRootOf(resolved) ?? dirname(resolved);
            return isAllowedPath(root, resolved) ? resolved : null;
        }
    }
    catch {
        return null;
    }
    const manifest = join(resolved, "oh-package.json5");
    let declaredMain = null;
    let declaredTypes = null;
    if (existsSync(manifest)) {
        try {
            const data = parseJson5(readFileSync(manifest, "utf8"));
            declaredMain = typeof data?.main === "string" ? data.main : null;
            declaredTypes = typeof data?.types === "string" && data.types ? data.types : null;
        } catch {
            declaredMain = null;
            declaredTypes = null;
        }
    }
    // An explicit main is authoritative: a rejected path must not fall through
    // to Index.ets, otherwise a malicious package can hide a bad main.
    if (declaredMain) {
        return resolveSource(resolved, declaredMain, resolved);
    }
    if (declaredTypes) {
        const typed = resolveSource(resolved, declaredTypes, resolved);
        if (typed) {
            return typed;
        }
    }
    for (const candidate of ["Index.ets", "index.ets", "Index.d.ets", "index.d.ets", "Index.ts", "index.ts"]) {
        const hit = resolveSource(resolved, candidate, resolved);
        if (hit) {
            return hit;
        }
    }
    return resolveSource(resolved, ".", resolved);
}

function isInsideDirectory(baseDir, target) {
    const path = relative(baseDir, target);
    return path === "" || (!isAbsolute(path) && path !== ".." && !path.startsWith(`..${sep}`));
}

function isInsideRealDirectory(baseDir, target) {
    try {
        return isInsideDirectory(realpathSync(baseDir), realpathSync(target));
    } catch {
        return false;
    }
}

function isAllowedPath(baseDir, target) {
    return isInsideDirectory(baseDir, target) && isInsideRealDirectory(baseDir, target);
}

function packageRootOf(file) {
    let current = dirname(file);
    while (true) {
        if (basename(current) === "oh_modules") {
            const parts = relative(current, file).split(sep);
            if (parts.length < 2) {
                return null;
            }
            if (parts[0].startsWith("@")) {
                return parts.length >= 3 ? join(current, parts[0], parts[1]) : null;
            }
            return join(current, parts[0]);
        }
        const parent = dirname(current);
        if (parent === current) {
            return null;
        }
        current = parent;
    }
}

function resolveSource(baseDir, specifier, confineRoot = null) {
    const direct = specifier.startsWith(".") || specifier.startsWith("/")
        ? resolve(baseDir, specifier)
        : join(baseDir, specifier);
    if (confineRoot && !isInsideDirectory(confineRoot, direct)) {
        return null;
    }
    if (existsSync(direct)) {
        const stat = statSync(direct);
        if (stat.isFile()) {
            return !confineRoot || isAllowedPath(confineRoot, direct) ? direct : null;
        }
        if (stat.isDirectory()) {
            for (const ext of SOURCE_EXTENSIONS) {
                const indexFile = join(direct, `index${ext}`);
                if (existsSync(indexFile)) {
                    if (!confineRoot || isAllowedPath(confineRoot, indexFile)) {
                        return indexFile;
                    }
                }
            }
        }
    }
    for (const ext of SOURCE_EXTENSIONS) {
        const withExt = `${direct}${ext}`;
        if (existsSync(withExt) && statSync(withExt).isFile()
            && (!confineRoot || isAllowedPath(confineRoot, withExt))) {
            return withExt;
        }
    }
    return null;
}

export function findExportedSymbol(file, name, seen = new Set(), packageRoot = packageRootOf(file)) {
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
            const next = resolveSource(dirname(file), star[1], packageRoot);
            const hit = next ? findExportedSymbol(next, name, seen, packageRoot) : null;
            if (hit) {
                return hit;
            }
            continue;
        }
        const clause = line.match(/^\s*export\s+(?:type\s+)?\{([^}]+)\}\s+from\s*["']([^"']+)["']/u);
        if (!clause) {
            continue;
        }
        const next = resolveSource(dirname(file), clause[2], packageRoot);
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
                return findExportedSymbol(next, part, seen, packageRoot) ?? { file: next, line: 0 };
            }
            if (alias[1] === "default") {
                return findDefaultExport(next, seen, packageRoot) ?? { file: next, line: 0 };
            }
            return findExportedSymbol(next, alias[1], seen, packageRoot) ?? { file: next, line: 0 };
        }
    }
    return null;
}

function findDefaultExport(file, seen, packageRoot = packageRootOf(file)) {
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
        const next = resolveSource(dirname(file), forwarded[1], packageRoot);
        const hit = next ? findDefaultExport(next, seen, packageRoot) : null;
        if (hit) {
            return hit;
        }
    }
    return null;
}

export function listExportNames(file, seen = new Set(), packageRoot = packageRootOf(file)) {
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
            const next = resolveSource(dirname(file), star[1], packageRoot);
            if (next) {
                for (const name of listExportNames(next, seen, packageRoot)) {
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
    const specs = new Set(listDependencyMapSpecifiers(fromFile));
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
