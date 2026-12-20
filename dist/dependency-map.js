import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { parseJson5 } from "./json5.js";

// Read-only view of hvigor's `.hvigor/dependencyMap/dependencyMap.json5` plus
// nearby oh-package-lock.json5 files. The language server never writes here
// and never runs `hvigor --sync` or `ohpm install`.

const MAP_RELATIVE = join(".hvigor", "dependencyMap", "dependencyMap.json5");
const cache = new Map();

function readJson5(file) {
    try {
        return parseJson5(readFileSync(file, "utf8"));
    } catch {
        return null;
    }
}

function stampOf(file) {
    try {
        return String(statSync(file).mtimeMs);
    } catch {
        return "0";
    }
}

function isInsideDirectory(baseDir, target) {
    const path = relative(baseDir, target);
    return path === "" || (!isAbsolute(path) && path !== ".." && !path.startsWith(`..${sep}`));
}

export function findDependencyMapFile(fromFile) {
    if (!fromFile) {
        return null;
    }
    let dir = fromFile;
    try {
        if (!statSync(dir).isDirectory()) {
            dir = dirname(fromFile);
        }
    } catch {
        dir = dirname(fromFile);
    }
    for (let depth = 0; depth < 16; depth += 1) {
        const candidate = join(dir, MAP_RELATIVE);
        if (existsSync(candidate)) {
            return { root: dir, file: candidate };
        }
        const parent = dirname(dir);
        if (parent === dir) {
            break;
        }
        dir = parent;
    }
    return null;
}

function resolveAgainst(baseDir, value) {
    if (typeof value !== "string" || !value.trim()) {
        return null;
    }
    const trimmed = value.trim().replace(/\\/gu, "/");
    return isAbsolute(trimmed) ? resolve(trimmed) : resolve(baseDir, trimmed);
}

function loadLockfile(dir) {
    const file = join(dir, "oh-package-lock.json5");
    if (!existsSync(file)) {
        return null;
    }
    const data = readJson5(file);
    if (!data || typeof data !== "object") {
        return null;
    }
    return { file, dir, data };
}

function moduleOhPackage(moduleDir, mappedFile) {
    const original = join(moduleDir, "oh-package.json5");
    if (existsSync(original)) {
        return { file: original, data: readJson5(original) };
    }
    if (mappedFile && existsSync(mappedFile)) {
        return { file: mappedFile, data: readJson5(mappedFile) };
    }
    return { file: original, data: null };
}

function mapStamp(found, map) {
    const parts = [
        `${found.file}:${stampOf(found.file)}`,
        `${join(found.root, "oh-package.json5")}:${stampOf(join(found.root, "oh-package.json5"))}`,
        `${join(found.root, "oh-package-lock.json5")}:${stampOf(join(found.root, "oh-package-lock.json5"))}`,
    ];
    for (const module of map?.modules ?? []) {
        parts.push(`${module.srcPath}:${stampOf(join(module.srcPath, "oh-package.json5"))}`);
        if (module.manifest?.file) {
            parts.push(`${module.manifest.file}:${stampOf(module.manifest.file)}`);
        }
    }
    for (const lock of map?.locks ?? []) {
        parts.push(`${lock.file}:${stampOf(lock.file)}`);
    }
    return parts.join("|");
}

function loadMap(fromFile) {
    const found = findDependencyMapFile(fromFile);
    if (!found) {
        return null;
    }
    const cached = cache.get(found.root);
    if (cached && cached.stamp === mapStamp(found, cached.map)) {
        return cached.map;
    }
    const data = readJson5(found.file);
    if (!data || typeof data !== "object") {
        cache.set(found.root, { stamp: mapStamp(found, null), map: null });
        return null;
    }
    const mapDir = dirname(found.file);
    const basePath = typeof data.basePath === "string" && data.basePath.trim()
        ? resolve(data.basePath.trim())
        : found.file;
    const modules = [];
    for (const entry of Array.isArray(data.modules) ? data.modules : []) {
        if (!entry || typeof entry.name !== "string" || typeof entry.srcPath !== "string") {
            continue;
        }
        // hvigor writes srcPath relative to dependencyMap.json5 itself
        // (`../../../entry`), so resolve against the file path, not its directory.
        let srcPath = resolveAgainst(basePath, entry.srcPath)
            ?? resolveAgainst(mapDir, entry.srcPath);
        if (srcPath && !existsSync(srcPath)) {
            const fromRoot = resolveAgainst(found.root, entry.srcPath.replace(/^(\.\.\/)+/u, "./"));
            if (fromRoot && existsSync(fromRoot)) {
                srcPath = fromRoot;
            }
        }
        if (!srcPath) {
            continue;
        }
        const mapped = typeof data.dependencyMap?.[entry.name] === "string"
            ? resolveAgainst(mapDir, data.dependencyMap[entry.name])
            : join(mapDir, entry.name, "oh-package.json5");
        const manifest = moduleOhPackage(srcPath, mapped);
        modules.push({
            name: entry.name,
            srcPath,
            packageName: typeof manifest.data?.name === "string" ? manifest.data.name : entry.name,
            manifest,
        });
    }
    if (data.dependencyMap && typeof data.dependencyMap === "object") {
        for (const [name, mappedPath] of Object.entries(data.dependencyMap)) {
            if (modules.some((module) => module.name === name)) {
                continue;
            }
            const mapped = resolveAgainst(mapDir, mappedPath);
            const srcGuess = mapped ? dirname(mapped) : null;
            if (!srcGuess) {
                continue;
            }
            const manifest = moduleOhPackage(srcGuess, mapped);
            modules.push({
                name,
                srcPath: srcGuess,
                packageName: typeof manifest.data?.name === "string" ? manifest.data.name : name,
                manifest,
            });
        }
    }
    const locks = [];
    const projectLock = loadLockfile(found.root);
    if (projectLock) {
        locks.push(projectLock);
    }
    for (const module of modules) {
        const lock = loadLockfile(module.srcPath);
        if (lock) {
            locks.push(lock);
        }
    }
    const map = {
        root: found.root,
        file: found.file,
        data,
        modules,
        locks,
    };
    if (cache.size >= 32) {
        cache.clear();
    }
    cache.set(found.root, { stamp: mapStamp(found, map), map });
    return map;
}

function currentModule(map, fromFile) {
    let best = null;
    for (const module of map.modules) {
        if (isInsideDirectory(module.srcPath, fromFile) || fromFile === module.srcPath) {
            if (!best || module.srcPath.length > best.srcPath.length) {
                best = module;
            }
        }
    }
    if (best) {
        return best;
    }
    let dir = dirname(fromFile);
    for (let depth = 0; depth < 12; depth += 1) {
        const hit = map.modules.find((module) => module.srcPath === dir);
        if (hit) {
            return hit;
        }
        const parent = dirname(dir);
        if (parent === dir) {
            break;
        }
        dir = parent;
    }
    return null;
}

function declaredDependencies(manifest) {
    const data = manifest?.data;
    if (!data || typeof data !== "object") {
        return {};
    }
    return {
        ...(data.dependencies && typeof data.dependencies === "object" ? data.dependencies : {}),
        ...(data.devDependencies && typeof data.devDependencies === "object" ? data.devDependencies : {}),
        ...(data.dynamicDependencies && typeof data.dynamicDependencies === "object" ? data.dynamicDependencies : {}),
    };
}

function findOhModulesPackage(startDir, specifier) {
    let dir = startDir;
    for (let depth = 0; depth < 16; depth += 1) {
        const candidate = join(dir, "oh_modules", ...specifier.split("/"));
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

function localLockTarget(map, specifier) {
    for (const lock of map.locks) {
        const packages = lock.data?.packages;
        if (!packages || typeof packages !== "object") {
            continue;
        }
        for (const entry of Object.values(packages)) {
            if (!entry || entry.name !== specifier || typeof entry.resolved !== "string") {
                continue;
            }
            if (/^https?:\/\//iu.test(entry.resolved)) {
                continue;
            }
            const target = resolveAgainst(lock.dir, entry.resolved);
            if (!target || !existsSync(target)) {
                continue;
            }
            try {
                const stat = statSync(target);
                if (stat.isDirectory()) {
                    return target;
                }
            } catch {
                continue;
            }
        }
    }
    return null;
}

function resolveDeclaredValue(map, module, specifier, value) {
    if (typeof value !== "string" || !value.trim()) {
        return findOhModulesPackage(module.srcPath, specifier);
    }
    const declared = value.trim();
    if (declared.startsWith("file:")) {
        const target = resolveAgainst(module.srcPath, declared.slice("file:".length));
        if (!target) {
            return null;
        }
        if (existsSync(target)) {
            try {
                const stat = statSync(target);
                if (stat.isDirectory() || stat.isFile()) {
                    if (stat.isFile() && /\.(har|tgz)$/iu.test(target)) {
                        return findOhModulesPackage(module.srcPath, specifier)
                            ?? findOhModulesPackage(map.root, specifier);
                    }
                    return target;
                }
            } catch {
                return null;
            }
        }
        return findOhModulesPackage(module.srcPath, specifier)
            ?? findOhModulesPackage(map.root, specifier);
    }
    if (declared.startsWith("@module:")) {
        const moduleName = declared.slice("@module:".length).trim();
        const hit = map.modules.find((entry) => entry.name === moduleName);
        return hit?.srcPath && existsSync(hit.srcPath) ? hit.srcPath : null;
    }
    return findOhModulesPackage(module.srcPath, specifier)
        ?? findOhModulesPackage(map.root, specifier)
        ?? localLockTarget(map, specifier);
}

export function resolveDependencyMapTarget(fromFile, specifier) {
    const map = loadMap(fromFile);
    if (!map) {
        return null;
    }
    const module = currentModule(map, fromFile);
    if (module) {
        const declared = declaredDependencies(module.manifest);
        if (Object.prototype.hasOwnProperty.call(declared, specifier)) {
            const resolved = resolveDeclaredValue(map, module, specifier, declared[specifier]);
            if (resolved) {
                return resolved;
            }
        }
        const byPackageName = map.modules.find((entry) => entry.packageName === specifier || entry.name === specifier);
        if (byPackageName && existsSync(byPackageName.srcPath) && byPackageName.srcPath !== module.srcPath) {
            return byPackageName.srcPath;
        }
    }
    const named = map.modules.find((entry) => entry.packageName === specifier || entry.name === specifier);
    if (named && existsSync(named.srcPath)) {
        return named.srcPath;
    }
    const locked = localLockTarget(map, specifier);
    if (locked) {
        return locked;
    }
    return findOhModulesPackage(map.root, specifier);
}

export function listDependencyMapSpecifiers(fromFile) {
    const map = loadMap(fromFile);
    if (!map) {
        return [];
    }
    const specs = new Set();
    const module = currentModule(map, fromFile);
    const manifests = module ? [module.manifest] : map.modules.map((entry) => entry.manifest);
    for (const manifest of manifests) {
        for (const name of Object.keys(declaredDependencies(manifest))) {
            specs.add(name);
        }
    }
    for (const entry of map.modules) {
        if (entry.packageName) {
            specs.add(entry.packageName);
        }
        specs.add(entry.name);
    }
    for (const lock of map.locks) {
        for (const pkg of Object.values(lock.data?.packages ?? {})) {
            if (pkg?.name) {
                specs.add(pkg.name);
            }
        }
    }
    return [...specs].sort();
}

export function loadDependencyMap(fromFile) {
    return loadMap(fromFile);
}

export function refreshDependencyMap(fromFile) {
    const found = findDependencyMapFile(fromFile);
    if (found) {
        cache.delete(found.root);
    } else {
        cache.clear();
    }
    return loadMap(fromFile);
}

export function clearDependencyMapCache() {
    cache.clear();
}

export function isDependencyMapPath(filePath) {
    if (!filePath) {
        return false;
    }
    const normalized = filePath.split(sep).join("/");
    return normalized.includes("/.hvigor/dependencyMap/")
        || normalized.endsWith("/oh-package-lock.json5")
        || normalized.endsWith("/oh-package.json5");
}
