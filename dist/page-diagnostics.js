import { findNodesByType, getStructDeclarations, parseArkTS } from "./parser.js";
import { attributeObjectFields, attributeParameterType, isKnownComponentAttribute, isSdkComponentName, isSdkValueName } from "./sdk-resolver.js";

const MAX_PAGE_DIAGNOSTICS = 40;

export function collectPageDiagnostics(document) {
    const tree = parseArkTS(document);
    if (!tree) {
        return [];
    }
    const diagnostics = [];
    const text = document.getText();
    const knownComponents = componentNames(tree, text);
    const scope = localNames(text);
    for (const name of parameterNames(tree)) {
        scope.add(name);
    }
    for (const node of findNodesByType(tree, "ERROR")) {
        if (insideError(node)) {
            continue;
        }
        pushSyntax(diagnostics, node);
        if (diagnostics.length >= MAX_PAGE_DIAGNOSTICS) {
            return diagnostics;
        }
    }
    for (const node of findNodesByType(tree, "expression_statement")) {
        if (!insideUiBlock(node)) {
            continue;
        }
        push(diagnostics, node, `组件里面不能写 \`${clip(node.text)}\`。`);
    }
    for (const node of findNodesByType(tree, "component_statement")) {
        const nameNode = node.children.find((child) => child.type === "identifier" || child.type === "type_identifier");
        if (!nameNode || !/^[A-Z]/u.test(nameNode.text) || knownComponents.has(nameNode.text) || isSdkComponentName(nameNode.text)) {
            continue;
        }
        push(diagnostics, nameNode, `找不到组件 ${nameNode.text}。`);
    }
    for (const node of findNodesByType(tree, "style_statement")) {
        const component = node.parent?.children.find((child) => child.type === "identifier")?.text;
        const nameNode = node.children.find((child) => child.type === "identifier");
        if (!component || !nameNode) {
            continue;
        }
        if (!isGestureComponent(component) && !isKnownComponentAttribute(component, nameNode.text)) {
            push(diagnostics, nameNode, `${component} 没有属性 ${nameNode.text}。`);
            continue;
        }
        checkAttributeValue(diagnostics, component, nameNode.text, node.children.find((child) => child.type === "arguments"), scope);
    }
    for (const node of findNodesByType(tree, "property_identifier")) {
        const component = componentNameOfChain(node);
        if (!component) {
            continue;
        }
        if (!isGestureComponent(component) && !isKnownComponentAttribute(component, node.text)) {
            push(diagnostics, node, `${component} 没有属性 ${node.text}。`);
            continue;
        }
        checkAttributeValue(diagnostics, component, node.text, argumentsOfAttribute(node), scope);
    }
    return diagnostics.slice(0, MAX_PAGE_DIAGNOSTICS);
}

function componentNames(tree, text) {
    const names = new Set(["If", "Else"]);
    for (const struct of getStructDeclarations(tree)) {
        if (struct.name) {
            names.add(struct.name);
        }
    }
    for (const name of importedNames(text)) {
        names.add(name);
    }
    return names;
}

function importedNames(text) {
    const names = [];
    for (const line of text.split(/\r?\n/u)) {
        const named = line.match(/^\s*import\s+(?:type\s+)?\{([^}]+)\}/u);
        if (named) {
            for (const entry of named[1].split(",")) {
                const part = entry.trim();
                const alias = part.match(/^([A-Za-z_]\w*)\s+as\s+([A-Za-z_]\w*)$/u);
                const local = alias ? alias[2] : part.match(/^([A-Za-z_]\w*)/u)?.[1];
                if (local) {
                    names.push(local);
                }
            }
        }
        const def = line.match(/^\s*import\s+([A-Za-z_]\w*)\s+from\s*["']/u);
        if (def) {
            names.push(def[1]);
        }
    }
    return names;
}

function insideUiBlock(node) {
    const block = node.parent;
    if (block?.type !== "statement_block") {
        return false;
    }
    if (block.parent?.type === "component_statement") {
        return true;
    }
    if (block.parent?.type === "method_definition") {
        const name = block.parent.children.find((child) => child.type === "property_identifier")?.text;
        return name === "build";
    }
    return false;
}

function componentNameOfChain(node) {
    let current = node.parent?.type === "member_expression" ? node.parent : null;
    while (current) {
        const nameNode = current.children.find((child) => child.type === "identifier" || child.type === "type_identifier");
        if (nameNode && /^[A-Z]/u.test(nameNode.text) && isSdkComponentName(nameNode.text)) {
            return nameNode.text;
        }
        current = current.children.find((child) => child.type === "call_expression" || child.type === "member_expression") ?? null;
    }
    return null;
}

function localNames(text) {
    const names = new Set(importedNames(text));
    for (const match of text.matchAll(/\b(?:let|const|var|function)\s+([A-Za-z_]\w*)/gu)) {
        names.add(match[1]);
    }
    for (const match of text.matchAll(/^\s*(?:@\w+(?:\([^)]*\))?\s+)*(?:private|public|protected|readonly\s+)*([A-Za-z_]\w*)\s*(?:[?]?\s*:|\s*=)/gmu)) {
        names.add(match[1]);
    }
    return names;
}

function argumentsOfAttribute(node) {
    const member = node.parent;
    if (member?.type !== "member_expression") {
        return null;
    }
    const owner = member.parent;
    if (owner?.type !== "call_expression" && owner?.type !== "component_statement") {
        return null;
    }
    return owner.children.find((child) => child.type === "arguments") ?? null;
}

function parameterNames(tree) {
    const names = new Set();
    for (const node of findNodesByType(tree, "required_parameter")) {
        const name = node.children.find((child) => child.type === "identifier");
        if (name) {
            names.add(name.text);
        }
    }
    for (const node of findNodesByType(tree, "optional_parameter")) {
        const name = node.children.find((child) => child.type === "identifier");
        if (name) {
            names.add(name.text);
        }
    }
    return names;
}

function isGestureComponent(name) {
    return /Gesture$/u.test(name);
}

function shortType(typeText) {
    return typeText.replace(/import\([^)]*\)\./gu, "").replace(/\s+/gu, " ").trim();
}

function checkAttributeValue(diagnostics, component, method, argumentsNode, scope) {
    if (!isSdkComponentName(component) || !argumentsNode) {
        return;
    }
    const value = argumentsNode.children.find((child) => child.type !== "(" && child.type !== ")" && child.type !== ",");
    const typeText = attributeParameterType(component, method);
    if (!value || !typeText) {
        return;
    }
    const shownType = shortType(typeText);
    if (value.type === "object") {
        const fields = new Map(attributeObjectFields(component, method).map((field) => [field.name, shortType(field.type)]));
        if (fields.size === 0) {
            push(diagnostics, value, `${method} 需要 ${shownType}，不能写对象。`);
            return;
        }
        for (const pair of value.children) {
            if (pair.type !== "pair") {
                continue;
            }
            const key = pair.children.find((child) => child.type === "property_identifier");
            const fieldValue = pair.children.find((child) => child !== key && child.type !== ":");
            if (!key || !fieldValue) {
                continue;
            }
            const fieldType = fields.get(key.text);
            if (!fieldType) {
                push(diagnostics, key, `${method} 没有字段 ${key.text}。`);
                continue;
            }
            checkLiteral(diagnostics, key.text, fieldType, fieldValue, scope);
        }
        return;
    }
    checkLiteral(diagnostics, method, shownType, value, scope);
}

function checkLiteral(diagnostics, label, typeText, node, scope) {
    if (!node) {
        return;
    }
    if (node.type === "parenthesized_expression") {
        const inner = node.children.find((child) => child.type !== "(" && child.type !== ")");
        checkLiteral(diagnostics, label, typeText, inner, scope);
        return;
    }
    if (node.type === "call_expression" && node.children[0]?.type === "identifier"
        && (node.children[0].text === "$r" || node.children[0].text === "$rawfile")) {
        const allowed = typeText.split("|").map((part) => part.trim());
        if (!allowed.includes("Resource") && !allowed.includes("ResourceStr")) {
            push(diagnostics, node, `${label} 需要 ${shortType(typeText)}，不能写 Resource。`);
        }
        return;
    }
    if (node.type === "member_expression" || node.type === "call_expression" || node.type === "subscript_expression") {
        return;
    }
    if (node.type === "identifier") {
        if (!scope.has(node.text) && !isSdkValueName(node.text)) {
            push(diagnostics, node, `找不到名称 ${node.text}，${label} 需要 ${shortType(typeText)}。`);
            return;
        }
        if (!scope.has(node.text) && isSdkValueName(node.text) && !typeText.split("|").some((part) => part.trim() === node.text)) {
            push(diagnostics, node, `${node.text} 对不上 ${label}，需要 ${shortType(typeText)}。`);
        }
        return;
    }
    const kind = literalKind(node);
    if (!kind) {
        return;
    }
    if (!typeText.split("|").some((part) => part.trim().replace(/\[\]$/u, "") === kind)) {
        const written = kind === "number" ? "数字" : kind === "string" ? "字符串" : "布尔值";
        push(diagnostics, node, `${label} 需要 ${shortType(typeText)}，不能写${written}。`);
    }
}

function literalKind(node) {
    if (node.type === "number" || node.type === "unary_expression") {
        return "number";
    }
    if (node.type === "string" || node.type === "template_string") {
        return "string";
    }
    if (node.type === "true" || node.type === "false") {
        return "boolean";
    }
    return null;
}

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

function pushSyntax(diagnostics, node) {
    const excerpt = clip(node.text);
    if (!excerpt || excerpt === ";" || excerpt === ",") {
        return;
    }
    push(diagnostics, node, `语法错误：\`${excerpt}\``);
}

function push(diagnostics, node, message) {
    const key = `${node.startPosition.line}:${node.startPosition.character}:${message}`;
    if (diagnostics.some((item) => item.key === key)) {
        return;
    }
    diagnostics.push({
        key,
        severity: 1,
        source: "arkts-lsp",
        message,
        range: {
            start: node.startPosition,
            end: node.endPosition,
        },
    });
}

function clip(text) {
    return text.replace(/\s+/gu, " ").trim().slice(0, 80);
}
