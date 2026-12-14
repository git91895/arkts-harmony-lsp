// Small helpers for the generic type syntax that shows up in annotations:
// `Array<T>`, `T[]`, `Map<K, V>`, `Set<T>`, `Promise<T>`, `Record<K, V>`.

export function splitTopLevelArguments(text) {
    const parts = [];
    let depth = 0;
    let current = "";
    for (const character of text) {
        if (character === "<" || character === "(" || character === "[") {
            depth += 1;
        } else if (character === ">" || character === ")" || character === "]") {
            depth -= 1;
        }
        if (character === "," && depth === 0) {
            parts.push(current.trim());
            current = "";
            continue;
        }
        current += character;
    }
    if (current.trim()) {
        parts.push(current.trim());
    }
    return parts;
}

export function containerInfo(typeText) {
    if (typeof typeText !== "string") {
        return null;
    }
    const text = typeText.trim();
    const arraySuffix = /^(.*)\[\]$/u.exec(text);
    if (arraySuffix) {
        return { kind: "array", element: arraySuffix[1].trim(), args: [arraySuffix[1].trim()] };
    }
    const generic = /^([A-Za-z_$][\w$.]*)\s*<([\s\S]*)>$/u.exec(text);
    if (!generic) {
        return null;
    }
    const name = generic[1].split(".").pop();
    const args = splitTopLevelArguments(generic[2]);
    switch (name) {
        case "Array":
            return { kind: "array", element: args[0], args };
        case "Map":
            return { kind: "map", element: args[1], args };
        case "Set":
            return { kind: "set", element: args[0], args };
        case "Promise":
            return { kind: "promise", element: args[0], args };
        case "Record":
            return { kind: "record", element: args[1], args };
        default:
            return { kind: "generic", element: args[0], args, name };
    }
}

export function elementType(typeText) {
    return containerInfo(typeText)?.element ?? null;
}

export const ARRAY_METHODS = ["length", "at", "concat", "copyWithin", "entries", "every", "fill", "filter", "find", "findIndex", "findLast", "findLastIndex", "flat", "flatMap", "forEach", "includes", "indexOf", "join", "keys", "lastIndexOf", "map", "pop", "push", "reduce", "reduceRight", "reverse", "shift", "slice", "some", "sort", "splice", "toLocaleString", "toString", "unshift", "values"];
export const MAP_METHODS = ["size", "clear", "delete", "entries", "forEach", "get", "has", "keys", "set", "values"];
export const SET_METHODS = ["size", "add", "clear", "delete", "entries", "forEach", "has", "keys", "values"];

export function containerMethods(typeText) {
    const info = containerInfo(typeText);
    if (!info) {
        return null;
    }
    if (info.kind === "array") {
        return new Map(ARRAY_METHODS.map((name) => [name, name === "length" ? 10 : 2]));
    }
    if (info.kind === "map") {
        return new Map(MAP_METHODS.map((name) => [name, name === "size" ? 10 : 2]));
    }
    if (info.kind === "set") {
        return new Map(SET_METHODS.map((name) => [name, name === "size" ? 10 : 2]));
    }
    return null;
}
