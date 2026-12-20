import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DiagnosticSeverity } from "vscode-languageserver/node.js";
import { parseArkTS } from "./parser.js";
import { resolveSdkFile } from "./sdk-resolver.js";
import { compatibleSdkVersion, declaredPermissions } from "./project-config.js";
import { inferredTypes, typeTexts } from "./inferred-types.js";
import { sdkMemberTags } from "./sdk-member-tags.js";
import { sdkComponentDir } from "./sdk-resolver.js";

// DevEco warns when a symbol is used with a lower compatibleSdkVersion than the
// API level that introduced it. The `@since` tag sits in the SDK declaration, so
// the check resolves the import target and reads it.

const sinceCache = new Map();

function declarationTags(file, name) {
    const key = `${file}:${name}`;
    try {
        const cacheKey = `${key}:${statSync(file).mtimeMs}`;
        if (sinceCache.has(cacheKey)) {
            return sinceCache.get(cacheKey);
        }
        const text = readFileSync(file, "utf8");
        const declaration = new RegExp(`(?:declare\\s+)?(?:abstract\\s+)?(?:class|interface|function|const|enum|namespace|type|struct)\\s+${name}\\b`, "u");
        const match = declaration.exec(text);
        const tags = { since: null, deprecatedSince: null, permissions: [] };
        if (match) {
            const head = text.slice(Math.max(0, match.index - 4000), match.index);
            const doc = head.lastIndexOf("/**");
            if (doc >= 0) {
                const block = head.slice(doc);
                const sinces = [...block.matchAll(/@since\s+(\d+)/gu)].map((item) => Number(item[1]));
                if (sinces.length > 0) {
                    // The first tag is the level that introduced the symbol; later
                    // ones annotate later changes of the same declaration.
                    tags.since = Math.min(...sinces);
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
        }
        sinceCache.set(cacheKey, tags);
        return tags;
    } catch {
        return { since: null, deprecatedSince: null, permissions: [] };
    }
}


let componentIndex = null;

// `this.getUIContext()` and friends are declared on the component base classes,
// not in an imported module, so their tags are indexed from ets/component/*.d.ts.
function componentTags(name) {
    if (!componentIndex) {
        componentIndex = new Map();
        const dir = sdkComponentDir();
        if (dir) {
            for (const file of readdirSync(dir)) {
                if (!file.endsWith(".d.ts")) {
                    continue;
                }
                let text;
                try {
                    text = readFileSync(join(dir, file), "utf8");
                } catch {
                    continue;
                }
                for (const match of text.matchAll(/\/\*\*([\s\S]*?)\*\/\s*\n?\s*([A-Za-z_]\w*)\s*\(/gu)) {
                    const block = match[1];
                    const symbol = match[2];
                    const sinces = [...block.matchAll(/@since\s+(\d+)/gu)].map((item) => Number(item[1]));
                    const permissions = [...block.matchAll(/@permission\s+(ohos\.permission\.[\w.]+)/gu)].map((item) => item[1]);
                    if (sinces.length === 0 && permissions.length === 0) {
                        continue;
                    }
                    const existing = componentIndex.get(symbol);
                    const since = sinces.length > 0 ? Math.min(...sinces) : null;
                    if (!existing || (since && (!existing.since || since < existing.since))) {
                        componentIndex.set(symbol, { since, permissions });
                    }
                }
            }
        }
    }
    return componentIndex.get(name) ?? null;
}

function isCallee(node) {
    const parent = node.parent;
    return parent?.type === "call_expression" && parent.children[0] === node;
}

function enclosingMemberNames(node) {
    let current = node.parent;
    while (current && current.type !== "struct_declaration" && current.type !== "class_declaration") {
        current = current.parent;
    }
    const names = new Set();
    const body = current?.children.find((child) => child.type === "class_body");
    if (!body) {
        return names;
    }
    for (const child of body.children) {
        if (child.type !== "method_definition" && child.type !== "public_field_definition") {
            continue;
        }
        const nameNode = child.children.find((item) => item.type === "property_identifier");
        if (nameNode) {
            names.add(nameNode.text);
        }
    }
    return names;
}

function moduleFile(specifier) {
    try {
        return resolveSdkFile(specifier);
    } catch {
        return null;
    }
}

export function collectApiVersionDiagnostics(document, maxProblems = 20) {
    if (!document.uri.startsWith("file://") || !document.uri.endsWith(".ets")) {
        return [];
    }
    const filePath = fileURLToPath(document.uri);
    const compatible = compatibleSdkVersion(filePath);
    if (!compatible) {
        return [];
    }
    const permissions = declaredPermissions(filePath);
    const texts = typeTexts(document);
    const inferred = inferredTypes(document);
    const typeNameOf = (name) => {
        const raw = texts.get(name) ?? inferred.get(name) ?? null;
        return raw ? raw.split("<")[0].split(".").pop() : null;
    };
    const reportMember = (node, label, typeName, memberName) => {
        if (!typeName) {
            return;
        }
        const tags = sdkMemberTags(typeName, memberName);
        if (!tags) {
            return;
        }
        if (tags.since && tags.since > compatible) {
            push(node, `${label} requires API ${tags.since}, but compatibleSdkVersion is ${compatible}.`, DiagnosticSeverity.Warning);
        }
        if (tags.deprecatedSince) {
            push(node, `${label} is deprecated since API ${tags.deprecatedSince}.`, DiagnosticSeverity.Hint);
        }
        if (permissions) {
            const missing = tags.permissions.filter((permission) => !permissions.has(permission));
            if (missing.length > 0) {
                push(node, `${label} requires permission '${missing[0]}', which is not declared in module.json5.`, DiagnosticSeverity.Warning);
            }
        }
    };
    const tree = parseArkTS(document);
    if (!tree) {
        return [];
    }
    const diagnostics = [];
    const push = (node, message, severity = DiagnosticSeverity.Warning) => {
        if (diagnostics.length >= maxProblems) {
            return;
        }
        diagnostics.push({
            severity,
            range: { start: node.startPosition, end: node.endPosition },
            message,
            code: "api-version",
            source: "arkts-lsp",
        });
    };
    const namespaces = new Map();
    const check = (node, name, file, label, checkPermissions = false) => {
        const tags = declarationTags(file, name);
        if (tags.since && tags.since > compatible) {
            push(node, `${label} requires API ${tags.since}, but compatibleSdkVersion is ${compatible}.`, DiagnosticSeverity.Warning);
        }
        if (tags.deprecatedSince) {
            push(node, `${label} is deprecated since API ${tags.deprecatedSince}.`, DiagnosticSeverity.Hint);
        }
        if (checkPermissions && permissions) {
            const missing = tags.permissions.filter((permission) => !permissions.has(permission));
            if (missing.length > 0) {
                push(node, `${label} requires permission '${missing[0]}', which is not declared in module.json5.`, DiagnosticSeverity.Warning);
            }
        }
    };
    const visit = (node) => {
        if (node.type === "import_statement") {
            const source = node.children.find((child) => child.type === "string")?.text?.replace(/^['"`]|['"`]$/gu, "");
            if (source && (source.startsWith("@ohos") || source.startsWith("@kit.") || source.startsWith("@hms"))) {
                const file = moduleFile(source);
                if (file) {
                    for (const child of node.children) {
                        if (child.type !== "import_clause") {
                            continue;
                        }
                        for (const part of child.children) {
                            if (part.type === "identifier") {
                                // `import window from '@ohos.window'` binds the
                                // module namespace; its own JSDoc is too coarse to
                                // check, but member accesses below are.
                                namespaces.set(part.text, file);
                            } else if (part.type === "namespace_import") {
                                const name = part.children.find((item) => item.type === "identifier");
                                if (name) {
                                    namespaces.set(name.text, file);
                                }
                            } else if (part.type === "named_imports") {
                                for (const specifier of part.children) {
                                    const identifiers = specifier.children.filter((item) => item.type === "identifier");
                                    const imported = identifiers[0];
                                    const local = identifiers[identifiers.length - 1];
                                    if (imported && local) {
                                        check(local, imported.text, file, `'${local.text}'`);
                                    }
                                }
                            }
                        }
                    }
                }
            }
        } else if (node.type === "member_expression") {
            const object = node.children[0];
            const property = node.children[1];
            if (object?.type === "identifier" && namespaces.has(object.text) && property?.type === "property_identifier") {
                check(property, property.text, namespaces.get(object.text), `'${object.text}.${property.text}'`, true);
            } else if (object?.type === "identifier" && property?.type === "property_identifier") {
                reportMember(property, `'${object.text}.${property.text}'`, typeNameOf(object.text), property.text);
            } else if (object?.type === "member_expression" && object.children[0]?.type === "this"
                && object.children[1]?.type === "property_identifier" && property?.type === "property_identifier") {
                const field = object.children[1].text;
                reportMember(property, `'this.${field}.${property.text}'`, typeNameOf(field), property.text);
            } else if (object?.type === "this" && property?.type === "property_identifier") {
                // Framework APIs such as `this.getUniqueId()` are calls on the
                // component. A field or local method with the same name as an
                // SDK attribute (`this.count`) must not inherit that `@since`.
                if (isCallee(node) && !enclosingMemberNames(node).has(property.text)) {
                    const tags = componentTags(property.text);
                    if (tags) {
                        if (tags.since && tags.since > compatible) {
                            push(property, `'this.${property.text}' requires API ${tags.since}, but compatibleSdkVersion is ${compatible}.`, DiagnosticSeverity.Warning);
                        }
                        if (permissions) {
                            const missing = tags.permissions.filter((permission) => !permissions.has(permission));
                            if (missing.length > 0) {
                                push(property, `'this.${property.text}' requires permission '${missing[0]}', which is not declared in module.json5.`, DiagnosticSeverity.Warning);
                            }
                        }
                    }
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
