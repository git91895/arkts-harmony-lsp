import { readFileSync } from "node:fs";
import { findSdkTypeFile } from "./sdk-type-members.js";
import { diskCache, sdkStamp } from "./disk-cache.js";
import { sdkApiDir } from "./sdk-resolver.js";

// JSDoc tags (`@since`, `@deprecated`, `@permission`) of a member declared on an
// SDK class/interface: `context.startAbility`, `window.Window.show`, ...

const cache = new Map();

function bodyOf(text, typeName) {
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
    return { body: text.slice(start, index - 1), offset: start };
}

export function sdkMemberTags(typeName, memberName) {
    const key = `${typeName}.${memberName}`;
    if (cache.has(key)) {
        return cache.get(key);
    }
    const stamp = sdkStamp(sdkApiDir() ?? "");
    const tags = diskCache(`member-tags:${stamp}:${key}`, () => computeMemberTags(typeName, memberName));
    cache.set(key, tags);
    return tags;
}

function computeMemberTags(typeName, memberName) {
    let file = null;
    try {
        file = findSdkTypeFile(typeName);
    } catch {
        file = null;
    }
    if (!file) {
        return null;
    }
    let text;
    try {
        text = readFileSync(file, "utf8");
    } catch {
        return null;
    }
    const parsed = bodyOf(text, typeName);
    if (!parsed) {
        return null;
    }
    const tags = { since: null, deprecatedSince: null, permissions: [] };
    const member = new RegExp(`(^|\\n)\\s*(?:static\\s+)?(?:get\\s+|set\\s+)?${memberName}\\s*[(:?]`, "gu");
    for (const match of parsed.body.matchAll(member)) {
        const before = parsed.body.slice(0, match.index + match[1].length);
        const doc = before.lastIndexOf("/**");
        if (doc < 0) {
            continue;
        }
        const block = before.slice(doc);
        const sinces = [...block.matchAll(/@since\s+(\d+)/gu)].map((item) => Number(item[1]));
        if (sinces.length > 0) {
            const value = Math.min(...sinces);
            tags.since = tags.since === null ? value : Math.min(tags.since, value);
        }
        const deprecated = /@deprecated(?:\s+since\s+(\d+))?/u.exec(block);
        if (deprecated) {
            tags.deprecatedSince = deprecated[1] ? Number(deprecated[1]) : tags.since;
        }
        for (const permission of block.matchAll(/@permission\s+(ohos\.permission\.[\w.]+)/gu)) {
            if (!tags.permissions.includes(permission[1])) {
                tags.permissions.push(permission[1]);
            }
        }
    }
    if (tags.since === null && tags.permissions.length === 0 && tags.deprecatedSince === null) {
        return null;
    }
    return tags;
}
