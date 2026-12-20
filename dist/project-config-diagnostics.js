import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DiagnosticSeverity } from "vscode-languageserver/node.js";
import { findDependencyMapFile, loadDependencyMap } from "./dependency-map.js";
import { parseJson5 } from "./json5.js";

// DevEco validates module.json5 / app.json5: the srcEntry files must exist, the
// profile and resource references must resolve, and the app identity fields must
// be well formed. Those checks are implemented here.

const cache = new Map();

const DEVICE_TYPES = new Set(["default", "tablet", "tv", "wearable", "car", "2in1", "phone", "pc"]);
const MODULE_TYPES = new Set(["entry", "feature", "shared", "har"]);
const EXTENSION_TYPES = new Set([
    "form", "workScheduler", "inputMethod", "service", "accessibility", "dataShare", "fileShare",
    "staticSubscriber", "wallpaper", "backup", "window", "thumbnail", "preview", "print", "push",
    "driver", "remoteNotification", "autoFill", "embeddedUI", "insightIntentUI", "appService",
]);

export function isGeneratedOrVendorConfig(filePath) {
    const normalized = String(filePath ?? "").split(/[/\\]/u).join("/");
    return normalized.includes("/oh_modules/") || normalized.includes("/.hvigor/");
}

function positionOf(text, value) {
    for (const needle of [`"${value}"`, `'${value}'`]) {
        const index = text.indexOf(needle);
        if (index >= 0) {
            const before = text.slice(0, index);
            const line = before.split("\n").length - 1;
            const character = index - (before.lastIndexOf("\n") + 1);
            return {
                start: { line, character },
                end: { line, character: character + needle.length },
            };
        }
    }
    return { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } };
}

function elementNames(file) {
    try {
        const data = JSON.parse(readFileSync(file, "utf8"));
        const names = new Set();
        for (const list of Object.values(data ?? {})) {
            if (!Array.isArray(list)) {
                continue;
            }
            for (const entry of list) {
                if (entry?.name) {
                    names.add(entry.name);
                }
            }
        }
        return names;
    } catch {
        return new Set();
    }
}

function resourceIndex(resourcesDir) {
    const key = `${resourcesDir}:${resourceStamp(resourcesDir)}`;
    const cached = cache.get(key);
    if (cached) {
        return cached;
    }
    const index = new Map();
    if (!existsSync(resourcesDir)) {
        cacheSet(key, index);
        return index;
    }
    const walk = (dir) => {
        let entries;
        try {
            entries = readdirSync(dir, { withFileTypes: true });
        } catch {
            return;
        }
        for (const entry of entries) {
            const full = join(dir, entry.name);
            if (entry.isDirectory()) {
                if (entry.name === "element" || entry.name === "media" || entry.name === "profile" || entry.name === "rawfile") {
                    const type = entry.name;
                    if (type === "element") {
                        for (const file of readdirSync(full)) {
                            if (!file.endsWith(".json")) {
                                continue;
                            }
                            const kind = basename(file, ".json");
                            for (const name of elementNames(join(full, file))) {
                                index.set(`${kind}:${name}`, true);
                            }
                        }
                    } else {
                        for (const file of readdirSync(full)) {
                            const name = file.slice(0, file.lastIndexOf(".") === -1 ? undefined : file.lastIndexOf("."));
                            index.set(`${type}:${name}`, true);
                            index.set(`${type}:${file}`, true);
                        }
                    }
                } else {
                    walk(full);
                }
            }
        }
    };
    walk(resourcesDir);
    cacheSet(key, index);
    return index;
}

function cacheSet(key, index) {
    if (cache.size >= 32) {
        cache.clear();
    }
    cache.set(key, index);
}

function resourceStamp(root) {
    const parts = [];
    const walk = (dir) => {
        let entries;
        try {
            entries = readdirSync(dir, { withFileTypes: true });
            parts.push(statSync(dir).mtimeMs);
        } catch {
            return;
        }
        for (const entry of entries) {
            const full = join(dir, entry.name);
            try {
                parts.push(statSync(full).mtimeMs);
            } catch {
                continue;
            }
            if (!entry.isDirectory()) {
                continue;
            }
            if (["element", "media", "profile", "rawfile"].includes(entry.name)) {
                try {
                    for (const file of readdirSync(full)) {
                        try {
                            parts.push(statSync(join(full, file)).mtimeMs);
                        } catch {
                            // skip entries that disappear while we scan
                        }
                    }
                } catch {
                    // unreadable resource directory
                }
            } else {
                walk(full);
            }
        }
    };
    walk(root);
    return parts.join(":");
}

export function collectProjectConfigDiagnostics(document, maxProblems = 50) {
    if (!document.uri.startsWith("file://")) {
        return [];
    }
    const filePath = fileURLToPath(document.uri);
    const name = basename(filePath);
    const knownConfig = name === "module.json5" || name === "app.json5" || name === "build-profile.json5" || name === "oh-package.json5";
    if (!knownConfig && !filePath.endsWith(".json5")) {
        return [];
    }
    if (isGeneratedOrVendorConfig(filePath)) {
        return [];
    }
    const text = document.getText();
    let config;
    try {
        config = parseJson5(text);
    } catch (error) {
        const message = String(error?.message ?? "Invalid JSON5");
        return [{
            severity: DiagnosticSeverity.Error,
            range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } },
            message: `Invalid JSON5: ${message}`,
            code: "config-syntax",
            source: "arkts-lsp",
        }];
    }
    if (!knownConfig) {
        return [];
    }
    const diagnostics = [];
    const push = (value, message, severity, code = "config") => {
        if (diagnostics.length >= maxProblems) {
            return;
        }
        diagnostics.push({
            severity,
            range: positionOf(text, value),
            message,
            code,
            source: "arkts-lsp",
        });
    };
    if (name === "app.json5") {
        checkApp(config, filePath, push);
    } else if (name === "build-profile.json5") {
        checkBuildProfile(config, filePath, push);
    } else if (name === "oh-package.json5") {
        checkOhPackage(config, filePath, push);
    } else {
        checkModule(config, filePath, text, push);
    }
    return diagnostics;
}

function declaredDependencyGroups(config) {
    const groups = [];
    for (const key of ["dependencies", "devDependencies", "dynamicDependencies"]) {
        if (config?.[key] && typeof config[key] === "object" && !Array.isArray(config[key])) {
            groups.push(config[key]);
        }
    }
    return groups;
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

function findLockfile(startDir) {
    let dir = startDir;
    for (let depth = 0; depth < 8; depth += 1) {
        const candidate = join(dir, "oh-package-lock.json5");
        if (existsSync(candidate)) {
            try {
                return { file: candidate, dir, data: parseJson5(readFileSync(candidate, "utf8")) };
            } catch {
                return { file: candidate, dir, data: null };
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

function lockHasPackage(lock, name) {
    if (!lock?.data) {
        return false;
    }
    const specifiers = lock.data.specifiers && typeof lock.data.specifiers === "object" ? lock.data.specifiers : {};
    const packages = lock.data.packages && typeof lock.data.packages === "object" ? lock.data.packages : {};
    for (const key of [...Object.keys(specifiers), ...Object.keys(packages)]) {
        if (key === name || key.startsWith(`${name}@`)) {
            return true;
        }
    }
    for (const entry of Object.values(packages)) {
        if (entry?.name === name) {
            return true;
        }
    }
    return false;
}

function moduleNamesFromProject(filePath) {
    const names = new Set();
    const mapFile = findDependencyMapFile(filePath);
    const map = mapFile ? loadDependencyMap(filePath) : null;
    for (const module of map?.modules ?? []) {
        if (module?.name) {
            names.add(module.name);
        }
    }
    let dir = dirname(filePath);
    for (let depth = 0; depth < 8; depth += 1) {
        const profile = join(dir, "build-profile.json5");
        if (existsSync(profile)) {
            try {
                const data = parseJson5(readFileSync(profile, "utf8"));
                for (const module of data?.modules ?? []) {
                    if (typeof module?.name === "string") {
                        names.add(module.name);
                    }
                }
            } catch {
                // Ignore an unreadable build profile; module.json5 diagnostics cover that file.
            }
            break;
        }
        const parent = dirname(dir);
        if (parent === dir) {
            break;
        }
        dir = parent;
    }
    return names;
}

function checkOhPackage(config, filePath, push) {
    const base = dirname(filePath);
    const lock = findLockfile(base);
    const moduleNames = moduleNamesFromProject(filePath);
    for (const group of declaredDependencyGroups(config)) {
        for (const [name, value] of Object.entries(group)) {
            if (!name || typeof value !== "string") {
                continue;
            }
            const declared = value.trim();
            if (declared.startsWith("file:")) {
                const target = resolve(base, declared.slice("file:".length));
                if (!existsSync(target)) {
                    push(declared, `Local dependency path not found: ${declared}`, DiagnosticSeverity.Error, "oh-package-file-missing");
                }
            } else if (declared.startsWith("@module:")) {
                const moduleName = declared.slice("@module:".length).trim();
                if (moduleName && moduleNames.size > 0 && !moduleNames.has(moduleName)) {
                    push(declared, `Unknown @module dependency '${moduleName}'.`, DiagnosticSeverity.Error, "oh-package-unknown-module");
                }
            } else if (!findOhModulesPackage(base, name)) {
                push(name, `Dependency '${name}' is declared but not installed under oh_modules.`, DiagnosticSeverity.Warning, "oh-package-not-installed");
            }
            if (lock?.data && !lockHasPackage(lock, name)) {
                push(name, `Dependency '${name}' is declared in oh-package.json5 but missing from ${basename(lock.file)}.`, DiagnosticSeverity.Warning, "oh-package-lock-missing");
            }
        }
    }
}

function checkBuildProfile(config, filePath, push) {
    const products = config?.app?.products;
    if (Array.isArray(products)) {
        for (const product of products) {
            const value = product?.compatibleSdkVersion;
            if (value !== undefined && !(typeof value === "number" || /^\d+\.\d+\.\d+\(\d+\)$/u.test(String(value)) || /^\d+$/u.test(String(value)))) {
                push(String(value), `Invalid compatibleSdkVersion '${value}'.`, DiagnosticSeverity.Warning);
            }
        }
    }
    for (const module of config?.modules ?? []) {
        if (typeof module?.srcPath === "string") {
            const candidate = join(dirname(filePath), module.srcPath.replace(/^\.\//u, ""));
            if (!existsSync(candidate)) {
                push(module.srcPath, `Module path not found: ${module.srcPath}`, DiagnosticSeverity.Error);
            }
        }
    }
}

function checkApp(config, filePath, push) {
    const app = config?.app;
    if (!app) {
        return;
    }
    const resources = join(dirname(filePath), "resources");
    const index = resourceIndex(resources);
    const bundleName = app.bundleName;
    if (typeof bundleName === "string" && !/^[A-Za-z][\w]*(\.[A-Za-z][\w]*)+$/u.test(bundleName)) {
        push(bundleName, `Invalid bundleName '${bundleName}'.`, DiagnosticSeverity.Error);
    }
    if (app.versionCode !== undefined && !Number.isInteger(app.versionCode)) {
        push(String(app.versionCode), "versionCode must be an integer.", DiagnosticSeverity.Error);
    }
    for (const key of ["icon", "label"]) {
        const value = app[key];
        if (typeof value !== "string" || !value.startsWith("$")) {
            continue;
        }
        const [type, resourceName] = value.slice(1).split(":");
        if (type === "string" || type === "media" || type === "color" || type === "float") {
            if (!index.has(`${type}:${resourceName}`)) {
                push(value, `Resource not found: ${value}`, DiagnosticSeverity.Warning);
            }
        }
    }
}

function checkModule(config, filePath, text, push) {
    const module = config?.module;
    if (!module) {
        push("module", "Missing 'module' section.", DiagnosticSeverity.Error);
        return;
    }
    const base = dirname(filePath);
    const resources = join(base, "resources");
    const index = resourceIndex(resources);
    const checkEntry = (value, label) => {
        if (typeof value !== "string" || !value.startsWith("$")) {
            return;
        }
        const [type, resourceName] = value.slice(1).split(":");
        if (["string", "media", "color", "float"].includes(type) && !index.has(`${type}:${resourceName}`)) {
            push(value, `${label} resource not found: ${value}`, DiagnosticSeverity.Warning);
        }
    };
    const abilities = Array.isArray(module.abilities) ? module.abilities : [];
    const extensionAbilities = Array.isArray(module.extensionAbilities) ? module.extensionAbilities : [];
    for (const ability of [...abilities, ...extensionAbilities]) {
        if (typeof ability.srcEntry === "string") {
            const relativePath = ability.srcEntry.replace(/^\.\//u, "");
            if (!existsSync(join(base, relativePath))) {
                push(ability.srcEntry, `srcEntry not found: ${ability.srcEntry}`, DiagnosticSeverity.Error);
            }
        }
        for (const key of ["icon", "label", "startWindowIcon", "startWindowBackground", "description"]) {
            checkEntry(ability[key], key);
        }
    }
    for (const key of ["icon", "label", "description"]) {
        checkEntry(module[key], key);
    }
    if (typeof module.type === "string" && !MODULE_TYPES.has(module.type)) {
        push(module.type, `Unknown module type '${module.type}'.`, DiagnosticSeverity.Error);
    }
    if (Array.isArray(module.deviceTypes)) {
        for (const deviceType of module.deviceTypes) {
            if (typeof deviceType === "string" && !DEVICE_TYPES.has(deviceType)) {
                push(deviceType, `Unknown device type '${deviceType}'.`, DiagnosticSeverity.Warning);
            }
        }
    }
    for (const ability of extensionAbilities) {
        if (typeof ability.type === "string" && !EXTENSION_TYPES.has(ability.type)) {
            push(ability.type, `Unknown extensionAbility type '${ability.type}'.`, DiagnosticSeverity.Warning);
        }
    }
    if (Array.isArray(module.requestPermissions)) {
        for (const permission of module.requestPermissions) {
            if (typeof permission?.name === "string" && !/^ohos\.permission\.[A-Za-z0-9_]+$/u.test(permission.name)) {
                push(permission.name, `Invalid permission name '${permission.name}'.`, DiagnosticSeverity.Warning);
            }
        }
    }
    const resourcesByProfile = (value) => {
        if (typeof value === "string" && value.startsWith("$profile:")) {
            const profileName = value.slice("$profile:".length);
            if (!existsSync(join(resources, "base/profile", `${profileName}.json`))) {
                push(value, `Profile not found: ${value}`, DiagnosticSeverity.Warning);
            }
        }
    };
    for (const entry of [...(module.metadata ?? []), ...abilities.flatMap((ability) => ability.metadata ?? [])]) {
        resourcesByProfile(entry?.resource);
    }
    if (typeof module.mainElement === "string" && abilities.length > 0) {
        const names = new Set(abilities.map((item) => item.name).filter(Boolean));
        if (!names.has(module.mainElement)) {
            push(module.mainElement, `mainElement '${module.mainElement}' does not match any ability.`, DiagnosticSeverity.Error);
        }
    }
    const pages = module.pages;
    if (typeof pages === "string" && pages.startsWith("$profile:")) {
        const profileName = pages.slice("$profile:".length);
        if (!existsSync(join(resources, "base/profile", `${profileName}.json`))) {
            push(pages, `Profile not found: ${pages}`, DiagnosticSeverity.Error);
        }
    }
}
