import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";

// Small persistent cache for SDK-derived indexes. Keys include the SDK mtime so
// an SDK upgrade invalidates everything; values may recursively contain Map/Set.

const directory = join(tmpdir(), "arkts-lsp-cache");

function encode(value) {
    if (value instanceof Map) {
        return { __map: [...value.entries()].map(([key, item]) => [key, encode(item)]) };
    }
    if (value instanceof Set) {
        return { __set: [...value] };
    }
    if (Array.isArray(value)) {
        return value.map(encode);
    }
    if (value && typeof value === "object") {
        const result = {};
        for (const [key, item] of Object.entries(value)) {
            result[key] = encode(item);
        }
        return result;
    }
    return value;
}

function decode(value) {
    if (Array.isArray(value)) {
        return value.map(decode);
    }
    if (value && typeof value === "object") {
        if ("__map" in value) {
            return new Map(value.__map.map(([key, item]) => [key, decode(item)]));
        }
        if ("__set" in value) {
            return new Set(value.__set);
        }
        const result = {};
        for (const [key, item] of Object.entries(value)) {
            result[key] = decode(item);
        }
        return result;
    }
    return value;
}

export function diskCache(key, compute) {
    const file = join(directory, `${createHash("sha1").update(key).digest("hex")}.json`);
    try {
        return decode(JSON.parse(readFileSync(file, "utf8")));
    } catch {
        // fall through and compute
    }
    const value = compute();
    try {
        mkdirSync(directory, { recursive: true });
        writeFileSync(file, JSON.stringify(encode(value)));
    } catch {
        // a read-only temp directory only costs the cache, not correctness
    }
    return value;
}

export function sdkStamp(directoryPath) {
    try {
        return String(statSync(directoryPath).mtimeMs);
    } catch {
        return "0";
    }
}
