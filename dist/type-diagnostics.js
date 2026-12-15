import { DiagnosticSeverity } from "vscode-languageserver/node.js";
import { parseArkTS } from "./parser.js";
import { isSdkValueName, sdkEnumMembers } from "./sdk-resolver.js";

// A lightweight type model: it reads the declarations in the file (interfaces,
// classes, structs, enums, functions) and checks the places where a literal
// plainly contradicts a declared type. It is not a type checker — anything that
// would need inference or cross-module resolution is skipped.

const ERROR = DiagnosticSeverity.Error;
const PRIMITIVES = new Set(["string", "number", "boolean", "null", "undefined", "object", "array"]);

export function collectTypeDiagnostics(document, maxProblems = 100) {
    if (!/\.ets$/u.test(document.uri)) {
        return [];
    }
    const tree = parseArkTS(document);
    if (!tree) {
        return [];
    }
    const context = {
        document,
        tree,
        diagnostics: [],
        maxProblems,
        types: new Map(),
        functions: new Map(),
        variables: new Map(),
        enums: new Map(),
    };
    collectTypes(context);
    collectFunctions(context);
    collectVariables(context);
    collectEnums(context);
    checkDeclarations(context);
    checkAssignments(context);
    checkArguments(context);
    checkReturns(context);
    checkEnumMembers(context);
    checkCallArity(context);
    checkTypedMembers(context);
    checkUnknownNames(context);
    checkMalformedMembers(context);
    return context.diagnostics;
}

function push(context, node, message, code) {
    if (context.diagnostics.length >= context.maxProblems) {
        return;
    }
    context.diagnostics.push({
        severity: ERROR,
        range: { start: node.startPosition, end: node.endPosition },
        message,
        code,
        source: "arkts-lsp",
    });
}

function walk(node, visit) {
    visit(node);
    for (const child of node.children) {
        walk(child, visit);
    }
}

function each(tree, type, visit) {
    walk(tree.rootNode, (node) => {
        if (node.type === type) {
            visit(node);
        }
    });
}

function typeText(node) {
    if (!node) {
        return null;
    }
    return node.text.replace(/^\s*:\s*/u, "").trim();
}

function childOfType(node, type) {
    return node.children.find((child) => child.type === type) ?? null;
}

function declarationName(node, type) {
    return node.children.find((child) => child.type === type)?.text ?? null;
}

function bodyOf(node) {
    return childOfType(node, "class_body") ?? childOfType(node, "interface_body") ?? null;
}

function memberType(member) {
    if (member.type === "method_definition" || member.type === "method_signature") {
        return "method";
    }
    const annotation = member.children.find((child) => child.type === "type_annotation");
    return typeText(annotation);
}

function collectTypes(context) {
    for (const node of nodesOfTypes(context.tree, ["interface_declaration", "class_declaration", "struct_declaration"])) {
        const name = declarationName(node, "type_identifier");
        const body = bodyOf(node);
        if (!name || !body) {
            continue;
        }
        const members = new Map();
        for (const member of body.children) {
            if (member.type === "comment") {
                continue;
            }
            const named = member.children.find((child) => child.type === "property_identifier" || child.type === "identifier");
            if (!named) {
                continue;
            }
            const type = memberType(member);
            if (type === "method") {
                members.set(named.text, { type: null, method: true, signature: signatureOf(member) });
            } else {
                members.set(named.text, { type, method: false });
            }
        }
        const header = node.text.slice(0, Math.max(0, node.text.indexOf("{")));
        const extendsMatch = /\bextends\s+([^{]+?)(?:\bimplements\b|$)/u.exec(header);
        const bases = extendsMatch
            ? extendsMatch[1].split(",").map((part) => part.trim().split("<")[0].trim()).filter(Boolean)
            : [];
        context.types.set(name, { name, node, members, bases });
    }
}

function nodesOfTypes(tree, types) {
    const matches = [];
    walk(tree.rootNode, (node) => {
        if (types.includes(node.type)) {
            matches.push(node);
        }
    });
    return matches;
}

function signatureOf(fnNode) {
    const parameters = childOfType(fnNode, "formal_parameters");
    const params = [];
    for (const parameter of (parameters?.children ?? []).filter((child) => child.type !== "comment")) {
        const name = parameter.children.find((child) => child.type === "identifier")?.text ?? null;
        const annotation = parameter.children.find((child) => child.type === "type_annotation");
        const text = parameter.text;
        params.push({
            name,
            type: typeText(annotation),
            optional: parameter.type === "optional_parameter" || text.includes("?") || text.includes("=") || text.startsWith("..."),
            rest: text.startsWith("..."),
        });
    }
    const returnAnnotation = fnNode.children.find((child) => child.type === "type_annotation");
    return { params, returnType: typeText(returnAnnotation) };
}

function collectFunctions(context) {
    each(context.tree, "function_declaration", (node) => {
        const name = declarationName(node, "identifier");
        if (!name) {
            return;
        }
        const previous = context.functions.get(name);
        if (!previous) {
            context.functions.set(name, { signature: signatureOf(node), node });
        } else {
            context.functions.set(name, { signature: previous.signature, node: previous.node });
        }
    });
}

function collectVariables(context) {
    // Only module level declarations and class fields: a function local is
    // resolved from its own scope, never from a same-named local elsewhere.
    each(context.tree, "variable_declarator", (node) => {
        const name = node.children[0]?.type === "identifier" ? node.children[0].text : null;
        const owner = node.parent?.parent;
        if (!name || !owner || (owner.type !== "program" && owner.type !== "class_body")) {
            return;
        }
        const declared = declaratorType(node, name);
        if (declared) {
            context.variables.set(name, declared);
        }
    });
}

function collectEnums(context) {
    each(context.tree, "enum_declaration", (node) => {
        const name = declarationName(node, "identifier");
        const body = childOfType(node, "enum_body");
        if (!name || !body) {
            return;
        }
        const members = new Set();
        for (const member of body.children) {
            const named = member.type === "property_identifier" || member.type === "identifier"
                ? member
                : member.children.find((child) => child.type === "property_identifier" || child.type === "identifier");
            if (named) {
                members.add(named.text);
            }
        }
        context.enums.set(name, members);
    });
}

const BUILTIN_GLOBALS = new Set([
    "$r", "$rawfile", "getContext", "getUIContext", "console", "Math", "JSON", "Date", "RegExp",
    "Error", "TypeError", "RangeError", "SyntaxError", "EvalError", "URIError", "AggregateError",
    "Array", "Object", "String", "Number", "Boolean", "Symbol", "BigInt", "Map", "Set", "WeakMap",
    "WeakSet", "Promise", "Proxy", "Reflect", "ArrayBuffer", "SharedArrayBuffer", "DataView",
    "Uint8Array", "Int8Array", "Uint16Array", "Int16Array", "Uint32Array", "Int32Array",
    "Float32Array", "Float64Array", "BigInt64Array", "BigUint64Array", "Uint8ClampedArray",
    "parseInt", "parseFloat", "isNaN", "isFinite", "encodeURI", "decodeURI", "encodeURIComponent",
    "decodeURIComponent", "setTimeout", "clearTimeout", "setInterval", "clearInterval", "print",
    "globalThis", "undefined", "NaN", "Infinity", "arguments", "ESObject", "AppStorage",
    "LocalStorage", "PersistentStorage", "Environment", "TextDecoder", "TextEncoder", "URL",
    "URLSearchParams", "Intl", "Atomics", "performance", "structuredClone", "queueMicrotask",
    "requestAnimationFrame", "cancelAnimationFrame", "alert", "require",
]);

const TYPE_CONTEXTS = new Set([
    "type_annotation", "nested_type_identifier", "type_identifier", "type_arguments", "union_type",
    "intersection_type", "array_type", "generic_type", "literal_type", "parenthesized_type", "type_query",
    "constructor_type", "conditional_type", "mapped_type_clause", "interface_declaration",
    "type_alias_declaration", "type_parameter", "class_heritage", "extends_clause", "implements_clause",
]);

function insideError(node) {
    let current = node.parent;
    while (current) {
        if (current.type === "ERROR") {
            return true;
        }
        current = current.parent;
    }
    return false;
}

function isTypePosition(node) {
    let current = node.parent;
    while (current) {
        if (current.type === "ERROR") {
            return true;
        }
        if (TYPE_CONTEXTS.has(current.type)) {
            return true;
        }
        if (current.type === "statement_block" || current.type === "program") {
            return false;
        }
        current = current.parent;
    }
    return false;
}

function isDeclarationName(node) {
    if (node.synthetic) {
        return true;
    }
    const parent = node.parent;
    if (!parent) {
        return false;
    }
    if (parent.type === "for_in_statement" && parent.children[0] === node) {
        return true;
    }
    if (parent.type === "arrow_function" && parent.children[0] === node) {
        return true;
    }
    if (parent.type === "rest_pattern" || parent.type === "array_pattern" || parent.type === "object_pattern") {
        return true;
    }
    if (parent.type === "shorthand_property_identifier_pattern") {
        return true;
    }
    switch (parent.type) {
        case "variable_declarator":
            return parent.children[0] === node;
        case "function_declaration":
        case "function_signature":
        case "class_declaration":
        case "interface_declaration":
        case "struct_declaration":
        case "enum_declaration":
        case "type_alias_declaration":
        case "internal_module":
        case "public_field_definition":
        case "required_parameter":
        case "optional_parameter":
        case "catch_clause":
            return parent.children[0] === node || !parent.children.some((child) => child !== node && child.type === "identifier");
        case "import_clause":
        case "import_specifier":
        case "namespace_import":
        case "export_specifier":
        case "decorator":
        case "pair":
        case "shorthand_property_identifier_pattern":
        case "labeled_statement":
            return true;
        default:
            return false;
    }
}

function collectDeclaredNames(context) {
    const names = new Set(BUILTIN_GLOBALS);
    const declare = (node) => {
        if (node) {
            names.add(node.text);
        }
    };
    for (const type of ["variable_declarator", "function_declaration", "class_declaration", "interface_declaration", "struct_declaration", "enum_declaration", "type_alias_declaration", "internal_module"]) {
        each(context.tree, type, (node) => {
            declare(node.children.find((child) => child.type === "identifier" || child.type === "type_identifier"));
        });
    }
    for (const type of ["required_parameter", "optional_parameter", "catch_clause", "import_clause", "import_specifier", "namespace_import", "public_field_definition"]) {
        each(context.tree, type, (node) => {
            for (const child of node.children) {
                if (child.type === "identifier") {
                    names.add(child.text);
                }
            }
        });
    }
    for (const type of ["arrow_function", "for_in_statement"]) {
        each(context.tree, type, (node) => {
            if (node.children[0]?.type === "identifier") {
                names.add(node.children[0].text);
            }
        });
    }
    for (const type of ["rest_pattern", "array_pattern", "object_pattern"]) {
        each(context.tree, type, (node) => {
            for (const child of node.children) {
                if (child.type === "identifier") {
                    names.add(child.text);
                }
            }
        });
    }
    context.declared = names;
}

function checkUnknownNames(context) {
    collectDeclaredNames(context);
    each(context.tree, "identifier", (node) => {
        if (node.synthetic || isDeclarationName(node) || isTypePosition(node)) {
            return;
        }
        const name = node.text;
        if (context.declared.has(name) || context.enums.has(name) || context.types.has(name) || isSdkValueName(name)) {
            return;
        }
        push(context, node, `Cannot find name '${name}'.`, "arkts-cannot-find-name");
    });
}

function checkMalformedMembers(context) {
    for (const type of ["class_body", "interface_body"]) {
        each(context.tree, type, (body) => {
            const members = body.children;
            for (let index = 0; index < members.length - 1; index += 1) {
                const member = members[index];
                const next = members[index + 1];
                if (member.type !== "public_field_definition" || next.type !== "public_field_definition") {
                    continue;
                }
                const hasType = member.children.some((child) => child.type === "type_annotation");
                const hasValue = member.children.length > 1 && !hasType;
                if (hasType || hasValue) {
                    continue;
                }
                if (member.endPosition.line === next.startPosition.line) {
                    const named = next.children.find((child) => child.type === "property_identifier");
                    push(context, named ?? next, "';' expected.", "arkts-syntax-expected-semicolon");
                }
            }
        });
    }
}

// ─── type helpers ───────────────────────────────────────────────────────────

function declaredKinds(text) {
    if (!text) {
        return null;
    }
    const parts = text.split("|").map((part) => part.trim());
    const kinds = new Set();
    for (const part of parts) {
        if (part === "string" || part === "number" || part === "boolean" || part === "object") {
            kinds.add(part);
        } else if (part === "null" || part === "undefined") {
            kinds.add(part);
        } else if (part.endsWith("[]") || /^Array\b/u.test(part)) {
            kinds.add("array");
        } else if (part === "any" || part === "unknown" || part === "void") {
            return null;
        } else if (PRIMITIVES.has(part)) {
            kinds.add(part);
        } else {
            return null;
        }
    }
    return kinds.size > 0 ? kinds : null;
}

function literalKind(node) {
    if (!node) {
        return null;
    }
    switch (node.type) {
        case "string":
        case "template_string":
            return "string";
        case "number":
            return "number";
        case "true":
        case "false":
            return "boolean";
        case "null":
            return "null";
        case "array":
            return "array";
        case "object":
            return "object";
        case "unary_expression":
            return literalKind(node.children[0]);
        case "identifier":
            return node.text === "undefined" ? "undefined" : null;
        default:
            return null;
    }
}

function reportMismatch(context, node, valueNode, declared) {
    const kinds = declaredKinds(declared);
    if (!kinds) {
        return;
    }
    const kind = literalKind(valueNode);
    if (!kind || kinds.has(kind)) {
        return;
    }
    push(context, valueNode, `Type '${kind}' is not assignable to type '${declared}'.`, "arkts-type-not-assignable");
}

// ─── checks ─────────────────────────────────────────────────────────────────

function checkDeclarations(context) {
    each(context.tree, "variable_declarator", (node) => {
        const annotation = node.children.find((child) => child.type === "type_annotation");
        const value = node.children[node.children.length - 1];
        if (annotation && value && value !== node.children[0] && value !== annotation) {
            reportMismatch(context, node, value, typeText(annotation));
        }
    });
    each(context.tree, "public_field_definition", (node) => {
        const annotation = node.children.find((child) => child.type === "type_annotation");
        const value = node.children[node.children.length - 1];
        if (annotation && value && value !== annotation) {
            reportMismatch(context, node, value, typeText(annotation));
        }
    });
}

function fieldType(context, typeName, memberName) {
    let current = context.types.get(typeName);
    const visited = new Set();
    while (current && !visited.has(current.name)) {
        visited.add(current.name);
        const member = current.members.get(memberName);
        if (member) {
            return member.type;
        }
        current = current.bases.map((base) => context.types.get(base)).find(Boolean);
    }
    return null;
}

function variableType(context, node, name) {
    const parameter = parameterType(context, node, name);
    if (parameter) {
        return parameter;
    }
    let current = node.parent;
    while (current) {
        if (current.type === "statement_block" || current.type === "program") {
            for (const child of current.children) {
                const declared = declarationType(child, name);
                if (declared) {
                    return declared;
                }
            }
        }
        current = current.parent;
    }
    return context.variables.get(name) ?? null;
}

function declaratorType(declarator, name) {
    if (declarator.type !== "variable_declarator" || declarator.children[0]?.text !== name) {
        return null;
    }
    const annotation = declarator.children.find((item) => item.type === "type_annotation");
    if (annotation) {
        return typeText(annotation);
    }
    const created = /=\s*new\s+([A-Za-z_$][\w$]*)/u.exec(declarator.text);
    return created ? created[1] : null;
}

function declarationType(child, name) {
    if (child.type !== "lexical_declaration" && child.type !== "variable_declaration") {
        return null;
    }
    for (const declarator of child.children) {
        const declared = declaratorType(declarator, name);
        if (declared) {
            return declared;
        }
    }
    return null;
}

function checkAssignments(context) {
    each(context.tree, "assignment_expression", (node) => {
        const target = node.children[0];
        const value = node.children[1];
        if (!target || !value) {
            return;
        }
        let declared = null;
        if (target.type === "identifier") {
            declared = variableType(context, node, target.text);
        } else if (target.type === "member_expression" && target.children[0]?.type === "this") {
            const owner = enclosingType(node);
            const name = owner ? declarationName(owner, "type_identifier") : null;
            const member = target.children[1]?.text;
            if (name && member) {
                declared = fieldType(context, name, member);
            }
        } else if (target.type === "member_expression") {
            const object = target.children[0];
            const member = target.children[1]?.text;
            const objectType = object?.type === "identifier" ? variableType(context, node, object.text) : null;
            if (objectType && member) {
                declared = fieldType(context, objectType, member);
            }
        }
        if (declared) {
            reportMismatch(context, node, value, declared);
        }
    });
}

function checkArguments(context) {
    each(context.tree, "call_expression", (node) => {
        const callee = node.children[0];
        const args = childOfType(node, "arguments");
        if (!args) {
            return;
        }
        let signature = null;
        if (callee?.type === "identifier") {
            signature = context.functions.get(callee.text)?.signature ?? null;
        } else if (callee?.type === "member_expression" && callee.children[0]?.type === "this") {
            const owner = enclosingType(node);
            const typeName = owner ? declarationName(owner, "type_identifier") : null;
            const info = typeName ? context.types.get(typeName) : null;
            signature = info?.members.get(callee.children[1]?.text)?.signature ?? null;
        }
        if (!signature) {
            return;
        }
        const values = args.children.filter((child) => child.type !== "comment");
        for (let index = 0; index < values.length; index += 1) {
            const value = values[index];
            const parameter = signature.params[index];
            if (!parameter || !parameter.type) {
                continue;
            }
            reportMismatch(context, node, value, parameter.type);
        }
    });
}

function checkReturns(context) {
    each(context.tree, "return_statement", (node) => {
        const value = node.children[0];
        if (!value) {
            return;
        }
        const fn = enclosingFunction(node);
        if (!fn) {
            return;
        }
        const annotation = fn.children.find((child) => child.type === "type_annotation");
        if (annotation) {
            reportMismatch(context, node, value, typeText(annotation));
        }
    });
}

function checkEnumMembers(context) {
    each(context.tree, "member_expression", (node) => {
        const object = node.children[0];
        const property = node.children[1];
        if (object?.type !== "identifier" || property?.type !== "property_identifier") {
            return;
        }
        const members = context.enums.get(object.text) ?? sdkEnumMembers(object.text);
        if (!members || members.has(property.text)) {
            return;
        }
        push(context, property, `Property '${property.text}' does not exist on type 'typeof ${object.text}'.`, "arkts-unknown-enum-member");
    });
}

function checkTypedMembers(context) {
    each(context.tree, "member_expression", (node) => {
        const object = node.children[0];
        const property = node.children[1];
        if (object?.type !== "identifier" || property?.type !== "property_identifier") {
            return;
        }
        if (context.types.has(object.text) || context.enums.has(object.text)) {
            return;
        }
        const declared = variableType(context, node, object.text);
        if (!declared || !typeResolvable(context, declared)) {
            return;
        }
        if (typeHasMember(context, declared, property.text)) {
            return;
        }
        push(context, property, `Property '${property.text}' does not exist on type '${declared}'.`, "arkts-unknown-member");
    });
}

function typeResolvable(context, typeName, seen = new Set()) {
    const info = context.types.get(typeName);
    if (!info) {
        return false;
    }
    if (seen.has(typeName)) {
        return true;
    }
    seen.add(typeName);
    return info.bases.every((base) => typeResolvable(context, base, seen));
}

function typeHasMember(context, typeName, memberName) {
    const visited = new Set();
    let current = context.types.get(typeName);
    while (current) {
        if (visited.has(current.name)) {
            return false;
        }
        visited.add(current.name);
        if (current.members.has(memberName)) {
            return true;
        }
        current = current.bases.map((base) => context.types.get(base)).find(Boolean);
    }
    return false;
}

function parameterType(context, node, name) {
    let current = node.parent;
    while (current) {
        if (["function_declaration", "function_expression", "method_definition", "arrow_function", "generator_function_declaration"].includes(current.type)) {
            const parameters = childOfType(current, "formal_parameters");
            for (const parameter of parameters?.children ?? []) {
                const named = parameter.children.find((child) => child.type === "identifier");
                if (named?.text !== name) {
                    continue;
                }
                const annotation = parameter.children.find((child) => child.type === "type_annotation");
                const declared = typeText(annotation);
                if (declared) {
                    return declared;
                }
            }
        }
        current = current.parent;
    }
    return null;
}

function checkCallArity(context) {
    each(context.tree, "call_expression", (node) => {
        const callee = node.children[0];
        const args = childOfType(node, "arguments");
        if (!args) {
            return;
        }
        let signature = null;
        if (callee?.type === "identifier") {
            signature = context.functions.get(callee.text)?.signature ?? null;
        } else if (callee?.type === "member_expression" && callee.children[0]?.type === "this") {
            const owner = enclosingType(node);
            const typeName = owner ? declarationName(owner, "type_identifier") : null;
            const info = typeName ? context.types.get(typeName) : null;
            signature = info?.members.get(callee.children[1]?.text)?.signature ?? null;
        }
        if (!signature || signature.params.some((parameter) => parameter.rest)) {
            return;
        }
        const required = signature.params.filter((parameter) => !parameter.optional).length;
        const maximum = signature.params.length;
        const given = args.children.filter((child) => child.type !== "comment").length;
        if (given < required) {
            push(context, node, `Expected at least ${required} arguments, but got ${given}.`, "arkts-argument-count");
        } else if (given > maximum) {
            push(context, node, `Expected ${maximum} arguments, but got ${given}.`, "arkts-argument-count");
        }
    });
}

function enclosingType(node) {
    let current = node.parent;
    while (current) {
        if (current.type === "struct_declaration" || current.type === "class_declaration") {
            return current;
        }
        current = current.parent;
    }
    return null;
}

function enclosingFunction(node) {
    let current = node.parent;
    while (current) {
        if (current.type === "function_declaration" || current.type === "function_expression"
            || current.type === "method_definition" || current.type === "arrow_function"
            || current.type === "generator_function_declaration") {
            return current;
        }
        if (current.type === "class_declaration" || current.type === "struct_declaration") {
            return null;
        }
        current = current.parent;
    }
    return null;
}
