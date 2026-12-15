import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";

// Reads the project's build-profile.json5 (the app level one) so checks can use
// the same compatibleSdkVersion that the build uses.

const cache = new Map();

function parseJson5(text) {
    const stripped = text
        .replace(/\/\*[\s\S]*?\*\//gu, (match) => match.replace(/[^\n]/gu, " "))
        .replace(/\/\/[^\n]*/gu, (match) => match.replace(/[^\n]/gu, " "))
        .replace(/,(\s*[}\]])/gu, "$1");
    return JSON.parse(stripped);
}

export function findBuildProfile(filePath) {
    let dir = dirname(filePath);
    for (let depth = 0; depth < 10; depth += 1) {
        const candidate = join(dir, "build-profile.json5");
        if (existsSync(candidate)) {
            const data = safeParse(candidate);
            if (data?.app) {
                return candidate;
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

function safeParse(file) {
    const stamp = `${file}:${statSync(file).mtimeMs}`;
    if (cache.has(stamp)) {
        return cache.get(stamp);
    }
    let data = null;
    try {
        data = parseJson5(readFileSync(file, "utf8"));
    } catch {
        data = null;
    }
    cache.set(stamp, data);
    return data;
}

export function sdkVersionOf(value) {
    if (typeof value === "number" && Number.isFinite(value)) {
        return value;
    }
    if (typeof value !== "string") {
        return null;
    }
    const match = /\((\d+)\)/u.exec(value);
    if (match) {
        return Number(match[1]);
    }
    const numeric = Number(value);
    return Number.isFinite(numeric) ? numeric : null;
}

export function findModuleJson(filePath) {
    let dir = dirname(filePath);
    for (let depth = 0; depth < 10; depth += 1) {
        const candidate = join(dir, "module.json5");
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

export function declaredPermissions(filePath) {
    const file = findModuleJson(filePath);
    if (!file) {
        return null;
    }
    const data = safeParse(file);
    const list = data?.module?.requestPermissions;
    if (!Array.isArray(list)) {
        return new Set();
    }
    return new Set(list.map((item) => item?.name).filter(Boolean));
}

export function compatibleSdkVersion(filePath) {
    const profile = findBuildProfile(filePath);
    if (!profile) {
        return null;
    }
    const data = safeParse(profile);
    const product = data?.app?.products?.[0];
    return sdkVersionOf(product?.compatibleSdkVersion ?? product?.targetSdkVersion);
}

function firstProduct(filePath) {
    const profile = findBuildProfile(filePath);
    if (!profile) {
        return null;
    }
    return safeParse(profile)?.app?.products?.[0] ?? null;
}

export function arkTSVersion(filePath) {
    const value = firstProduct(filePath)?.arkTSVersion;
    return value === "1.0" || value === "1.1" ? value : null;
}

export function compatibleSdkVersionStage(filePath) {
    const value = firstProduct(filePath)?.compatibleSdkVersionStage;
    return typeof value === "string" && value.length > 0 ? value : null;
}
