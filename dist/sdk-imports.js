import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { sdkApiDir } from "./sdk-resolver.js";
import { diskCache, sdkStamp } from "./disk-cache.js";

// Maps an SDK symbol name to the module that exports it, so "add import" can
// also fix names that come from `@ohos.*` / `@kit.*`.

function kitsDirs() {
    const api = sdkApiDir();
    if (!api) {
        return [];
    }
    const sdk = dirname(dirname(dirname(api)));
    return [join(sdk, "openharmony/ets/kits"), join(sdk, "hms/ets/kits")].filter((dir) => existsSync(dir));
}

function addExport(index, name, specifier, isDefault) {
    if (!name || index.has(name)) {
        return;
    }
    index.set(name, { specifier, isDefault });
}

function indexDeclarationFile(index, file, specifier) {
    let text;
    try {
        text = readFileSync(file, "utf8");
    } catch {
        return;
    }
    for (const match of text.matchAll(/export\s+(?:declare\s+)?(?:class|interface|function|const|enum|namespace|type|let|var)\s+([A-Za-z_$][\w$]*)/gu)) {
        addExport(index, match[1], specifier, false);
    }
    for (const match of text.matchAll(/export\s+default\s+([A-Za-z_$][\w$]*)\s*;/gu)) {
        addExport(index, match[1], specifier, true);
    }
    for (const match of text.matchAll(/export\s+(?:type\s+)?\{([^}]+)\}/gu)) {
        for (const entry of match[1].split(",")) {
            const part = entry.trim().replace(/^type\s+/u, "");
            if (!part) {
                continue;
            }
            const alias = /^(?:default|[A-Za-z_$][\w$]*)\s+as\s+([A-Za-z_$][\w$]*)$/u.exec(part);
            const local = alias ? alias[1] : /^([A-Za-z_$][\w$]*)$/u.exec(part)?.[1];
            addExport(index, local, specifier, false);
        }
    }
}

function indexDirectory(index, dir, prefix) {
    if (!dir || !existsSync(dir)) {
        return;
    }
    let files = [];
    try {
        files = readdirSync(dir);
    } catch {
        return;
    }
    for (const entry of files) {
        if (!entry.endsWith(".d.ts") || !entry.startsWith(prefix)) {
            continue;
        }
        indexDeclarationFile(index, join(dir, entry), entry.slice(0, -".d.ts".length));
    }
}

function buildIndex() {
    const index = new Map();
    // Kits are the current public import path, so they win when a name is also
    // exported from the older `@ohos.*` declarations.
    for (const dir of kitsDirs()) {
        indexDirectory(index, dir, "@kit.");
    }
    indexDirectory(index, sdkApiDir(), "@ohos.");
    return index;
}

function importCacheKey() {
    const api = sdkApiDir() ?? "";
    return `sdk-imports:${sdkStamp(api)}:${kitsDirs().map((dir) => sdkStamp(dir)).join(":")}`;
}

export function sdkImportsFor(name) {
    const index = diskCache(importCacheKey(), buildIndex);
    const hit = index.get(name);
    return hit ? [hit] : [];
}

export function sdkImportFor(name) {
    return sdkImportsFor(name)[0] ?? null;
}
