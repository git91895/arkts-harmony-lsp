import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { DiagnosticSeverity } from "vscode-languageserver/node.js";
import { parseArkTS } from "./parser.js";
import { sdkComponentDir } from "./sdk-resolver.js";
import { findSdkTypeFile } from "./sdk-type-members.js";

// DevEco type-checks the arguments of an ArkUI component call (Text, Image, ...)
// through the generated *Interface declarations. The compiler misses some of
// them, so the signatures are parsed here: argument count plus literal kinds
// against the declared parameter types.

const cache = new Map();
let signatureCache = null;

function stripComments(text) {
    return text.replace(/\/\*[\s\S]*?\*\//gu, " ").replace(/\/\/[^\n]*/gu, " ");
}

function splitTopLevel(text, separator = ",") {
    const parts = [];
    let depth = 0;
    let current = "";
    for (const character of text) {
        if (character === "(" || character === "[" || character === "{" || character === "<") {
            depth += 1;
        } else if (character === ")" || character === "]" || character === "}" || character === ">") {
            depth -= 1;
        }
        if (character === separator && depth === 0) {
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

export function loadSignatures() {
    if (signatureCache) {
        return signatureCache;
    }
    const dir = sdkComponentDir();
    const signatures = new Map();
    const aliases = new Map();
    const objectTypes = new Set();
    if (!dir || !existsSync(dir)) {
        signatureCache = { signatures, aliases, objectTypes };
        return signatureCache;
    }
    for (const name of readdirSync(dir)) {
        if (!name.endsWith(".d.ts")) {
            continue;
        }
        let text;
        try {
            text = stripComments(readFileSync(join(dir, name), "utf8"));
        } catch {
            continue;
        }
        for (const match of text.matchAll(/type\s+([A-Za-z_]\w*)\s*=\s*([^;]+);/gu)) {
            aliases.set(match[1], match[2].trim());
        }
        for (const match of text.matchAll(/(?:interface|class)\s+([A-Za-z_]\w*)\s*(?:extends[^{]*)?\{/gu)) {
            objectTypes.add(match[1]);
        }
        for (const match of text.matchAll(/interface\s+([A-Za-z_]\w*)\s*\{/gu)) {
            const start = match.index + match[0].length;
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
            const overloads = [];
            for (const call of body.matchAll(/\(([^()]*)\)\s*:\s*[A-Za-z_][\w.]*\s*;/gu)) {
                const parameters = splitTopLevel(call[1]).filter(Boolean).map((parameter) => {
                    const optional = parameter.includes("?") || parameter.includes("=") || parameter.startsWith("...");
                    const type = parameter.replace(/^\.\.\./u, "").replace(/^[A-Za-z_$][\w$]*\s*\??\s*:\s*/u, "").replace(/\s*=\s*[\s\S]*$/u, "").trim();
                    return { type, optional, rest: parameter.startsWith("...") };
                });
                overloads.push(parameters);
            }
            if (overloads.length > 0) {
                signatures.set(match[1], overloads);
            }
        }
    }
    signatureCache = { signatures, aliases, objectTypes };
    return signatureCache;
}

const objectTypeCache = new Map();

function sdkObjectType(name, objectTypes) {
    if (objectTypes?.has(name)) {
        return true;
    }
    if (objectTypeCache.has(name)) {
        return objectTypeCache.get(name);
    }
    let found = false;
    try {
        found = Boolean(findSdkTypeFile(name));
    } catch {
        found = false;
    }
    objectTypeCache.set(name, found);
    return found;
}

function primitiveKinds(typeText, aliases, objectTypes, depth = 0) {
    if (depth > 4) {
        return null;
    }
    const text = typeText.trim();
    const parts = splitTopLevel(text, "|").map((part) => part.trim());
    const kinds = new Set();
    for (const part of parts) {
        if (part === "string") {
            kinds.add("string");
        } else if (part === "number") {
            kinds.add("number");
        } else if (part === "boolean") {
            kinds.add("boolean");
        } else if (part === "Resource" || part === "ResourceStr") {
            kinds.add("resource");
            if (part === "ResourceStr") {
                kinds.add("string");
            }
        } else if (part.endsWith("[]") || part.startsWith("Array<")) {
            kinds.add("array");
        } else if (aliases.has(part)) {
            const resolved = primitiveKinds(aliases.get(part), aliases, objectTypes, depth + 1);
            if (!resolved) {
                return null;
            }
            for (const kind of resolved) {
                kinds.add(kind);
            }
        } else if (sdkObjectType(part, objectTypes)) {
            kinds.add("object");
        } else {
            return null;
        }
    }
    return kinds.size > 0 ? kinds : null;
}

function literalKind(node) {
    if (node?.type === "call_expression" && node.children[0]?.type === "identifier" && (node.children[0].text === "$r" || node.children[0].text === "$rawfile")) {
        return "resource";
    }
    switch (node?.type) {
        case "string":
        case "template_string":
            return "string";
        case "number":
            return "number";
        case "true":
        case "false":
            return "boolean";
        case "array":
            return "array";
        default:
            return null;
    }
}

export function collectComponentArgumentDiagnostics(document, maxProblems = 30) {
    if (!document.uri.startsWith("file://") || !document.uri.endsWith(".ets")) {
        return [];
    }
    const { signatures, aliases, objectTypes } = loadSignatures();
    if (signatures.size === 0) {
        return [];
    }
    const tree = parseArkTS(document);
    if (!tree) {
        return [];
    }
    const diagnostics = [];
    const push = (node, message) => {
        if (diagnostics.length < maxProblems) {
            diagnostics.push({
                severity: DiagnosticSeverity.Error,
                range: { start: node.startPosition, end: node.endPosition },
                message,
                code: "component-arguments",
                source: "arkts-lsp",
            });
        }
    };
    const visit = (node) => {
        if (node.type === "component_statement") {
            const callee = node.children[0];
            const args = node.children.find((child) => child.type === "arguments");
            if (callee?.type === "identifier" && args) {
                const overloads = signatures.get(`${callee.text}Interface`);
                if (overloads) {
                    checkCall(node, callee.text, args, overloads, aliases, objectTypes, push);
                }
            }
        }
        for (const child of node.children) {
            visit(child);
        }
    };
    visit(tree.rootNode);
    return diagnostics;
}

function checkCall(node, name, args, overloads, aliases, objectTypes, push) {
    const given = args.children.length;
    const minimum = Math.min(...overloads.map((parameters) => parameters.filter((parameter) => !parameter.optional).length));
    const maximum = Math.max(...overloads.map((parameters) => parameters.filter((parameter) => !parameter.rest).length));
    if (given < minimum) {
        push(node, `${name}() requires at least ${minimum} argument${minimum === 1 ? "" : "s"}, but got ${given}.`);
        return;
    }
    if (given > maximum) {
        push(node, `${name}() accepts at most ${maximum} argument${maximum === 1 ? "" : "s"}, but got ${given}.`);
        return;
    }
    if (process.env.ARKTS_CA_DEBUG) {
        console.error("[ca]", name, "given", given, "min", minimum, "max", maximum);
    }
    for (let index = 0; index < given; index += 1) {
        const value = args.children[index];
        const kind = literalKind(value);
        if (!kind) {
            continue;
        }
        // Only the overloads that actually declare this position take part.
        const declared = overloads.map((parameters) => parameters[index]).filter(Boolean);
        if (declared.length === 0) {
            continue;
        }
        const allowed = declared.map((parameter) => primitiveKinds(parameter.type, aliases, objectTypes));
        if (allowed.every((item) => item !== null)) {
            if (!allowed.some((item) => item.has(kind))) {
                const expected = declared.map((item) => item.type).join(" | ");
                push(value, `Argument of type '${kind}' is not assignable to parameter of type '${expected}'.`);
            }
            continue;
        }
        // A primitive literal can never satisfy an object type declared by the
        // component library (ButtonOptions, ImageAIOptions, ...).
        const objectTyped = declared.every((parameter) => {
            const stripped = parameter.type.replace(/<[\s\S]*$/u, "").trim();
            return objectTypes.has(stripped);
        });
        if (objectTyped) {
            push(value, `Argument of type '${kind}' is not assignable to parameter of type '${declared[0].type}'.`);
        }
    }
}
