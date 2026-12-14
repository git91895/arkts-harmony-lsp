import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { sdkApiDir } from "./sdk-resolver.js";
import { diskCache, sdkStamp } from "./disk-cache.js";

// Maps an SDK symbol name to the module that exports it, so "add import" can
// also fix names that come from `@ohos.*` / `@kit.*`.

function buildIndex() {
    const index = new Map();
    const api = sdkApiDir();
    if (!api) {
        return index;
    }
    let files = [];
    try {
        files = readdirSync(api);
    } catch {
        return index;
    }
    for (const entry of files) {
        if (!entry.endsWith(".d.ts") || !entry.startsWith("@ohos.")) {
            continue;
        }
        const specifier = entry.slice(0, -".d.ts".length);
        let text;
        try {
            text = readFileSync(join(api, entry), "utf8");
        } catch {
            continue;
        }
        for (const match of text.matchAll(/export\s+(?:declare\s+)?(?:class|interface|function|const|enum|namespace|type|let|var)\s+([A-Za-z_$][\w$]*)/gu)) {
            if (!index.has(match[1])) {
                index.set(match[1], { specifier, isDefault: false });
            }
        }
        for (const match of text.matchAll(/export\s+default\s+([A-Za-z_$][\w$]*)\s*;/gu)) {
            if (!index.has(match[1])) {
                index.set(match[1], { specifier, isDefault: true });
            }
        }
    }
    return index;
}

export function sdkImportFor(name) {
    const index = diskCache(`sdk-imports:${sdkStamp(sdkApiDir() ?? "")}`, buildIndex);
    return index.get(name) ?? null;
}
