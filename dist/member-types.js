import { readFileSync, readdirSync } from "node:fs";
import { parseArkTS } from "./parser.js";
import { sdkApiDir, sdkComponentDir } from "./sdk-resolver.js";
import { containerInfo } from "./type-text.js";

// Type of a member (`box.value`, `box.get()`), with generic parameter
// substitution: for `Box<Client>` a `value: T` member becomes `Client`.

function* walk(node) {
    yield node;
    for (const child of node.children ?? []) {
        yield* walk(child);
    }
}

function splitType(text) {
    const trimmed = text.trim();
    const generic = /^([A-Za-z_$][\w$.]*)\s*<([\s\S]*)>$/u.exec(trimmed);
    if (!generic) {
        return { base: trimmed, args: [] };
    }
    const args = [];
    let depth = 0;
    let current = "";
    for (const character of generic[2]) {
        if (character === "<" || character === "(" || character === "[") {
            depth += 1;
        } else if (character === ">" || character === ")" || character === "]") {
            depth -= 1;
        }
        if (character === "," && depth === 0) {
            args.push(current.trim());
            current = "";
            continue;
        }
        current += character;
    }
    if (current.trim()) {
        args.push(current.trim());
    }
    return { base: generic[1].split(".").pop(), args };
}

function substitute(text, parameters, args) {
    let result = text;
    parameters.forEach((parameter, index) => {
        if (args[index]) {
            result = result.replace(new RegExp(`\\b${parameter}\\b`, "gu"), args[index]);
        }
    });
    return result;
}

function typeParametersOf(node) {
    const parameters = node.children.find((child) => child.type === "type_parameters");
    const names = [];
    for (const parameter of parameters?.children ?? []) {
        const name = parameter.type === "type_identifier"
            ? parameter
            : parameter.children?.find((child) => child.type === "type_identifier");
        if (name) {
            names.push(name.text);
        }
    }
    return names;
}

function memberTypeInLocal(document, base, member, args) {
    const tree = parseArkTS(document);
    if (!tree) {
        return null;
    }
    for (const node of walk(tree.rootNode)) {
        if (!["class_declaration", "interface_declaration", "struct_declaration"].includes(node.type)) {
            continue;
        }
        const name = node.children.find((child) => child.type === "identifier" || child.type === "type_identifier");
        if (name?.text !== base) {
            continue;
        }
        const parameters = typeParametersOf(node);
        const body = node.children.find((child) => /_body$/u.test(child.type));
        for (const candidate of body?.children ?? []) {
            const named = candidate.children?.find((child) => child.type === "property_identifier");
            if (named?.text !== member) {
                continue;
            }
            const annotation = candidate.children.find((child) => child.type === "type_annotation");
            if (!annotation) {
                return null;
            }
            const text = document.getText({ start: annotation.startPosition, end: annotation.endPosition }).replace(/^\s*:\s*/u, "").trim();
            return substitute(text, parameters, args);
        }
        return null;
    }
    return null;
}

const sdkFileCache = new Map();

function sdkFiles() {
    if (sdkFileCache.has("files")) {
        return sdkFileCache.get("files");
    }
    const files = [];
    for (const dir of [sdkApiDir(), sdkComponentDir()]) {
        if (!dir) {
            continue;
        }
        try {
            for (const name of readdirSync(dir)) {
                if (name.endsWith(".d.ts")) {
                    files.push(`${dir}/${name}`);
                }
            }
        } catch {
            continue;
        }
    }
    sdkFileCache.set("files", files);
    return files;
}

function memberTypeInSdk(base, member, args) {
    for (const file of sdkFiles()) {
        let text;
        try {
            text = readFileSync(file, "utf8");
        } catch {
            continue;
        }
        const declaration = new RegExp(`(?:declare\\s+)?(?:abstract\\s+)?(?:class|interface)\\s+${base}\\b\\s*(?:<([^>]*)>)?[^{]*\\{`, "u").exec(text);
        if (!declaration) {
            continue;
        }
        const parameters = declaration[1] ? declaration[1].split(",").map((item) => item.trim().split(/\s+/u)[0]).filter(Boolean) : [];
        const start = declaration.index + declaration[0].length;
        let depth = 1;
        let index = start;
        while (index < text.length && depth > 0) {
            if (text[index] === "{") {
                depth += 1;
            } else if (text[index] === "}") {
                depth -= 1;
            }
            index += 1;
        }
        const body = text.slice(start, index - 1);
        const property = new RegExp(`^\\s+(?:readonly\\s+)?${member}\\s*\\??\\s*:\\s*([^;]+);`, "mu").exec(body);
        if (property) {
            return substitute(property[1].trim(), parameters, args);
        }
        const method = new RegExp(`^\\s+(?:static\\s+)?${member}\\s*\\([^)]*\\)\\s*:\\s*([^;]+);`, "mu").exec(body);
        if (method) {
            return substitute(method[1].trim(), parameters, args);
        }
        return null;
    }
    return null;
}

export function memberTypeText(documents, rawType, member) {
    if (!rawType) {
        return null;
    }
    const { base, args } = splitType(rawType);
    if (!base) {
        return null;
    }
    for (const document of documents) {
        const local = memberTypeInLocal(document, base, member, args);
        if (local) {
            return local;
        }
    }
    return memberTypeInSdk(base, member, args);
}

export function resolveMemberChain(documents, rawType, members) {
    let current = rawType;
    for (const member of members) {
        const next = memberTypeText(documents, current, member);
        if (!next) {
            return null;
        }
        current = next;
    }
    return current;
}

export function elementTypeOfIterator(rawType, method) {
    const info = containerInfo(rawType);
    if (!info) {
        return null;
    }
    if (info.kind === "map") {
        if (method === "keys") {
            return info.args[0];
        }
        if (method === "values") {
            return info.args[1];
        }
        return null;
    }
    if (method === "values" || method === "keys" || method === "entries") {
        return info.element;
    }
    return null;
}
