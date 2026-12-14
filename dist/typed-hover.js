import { parseArkTS } from "./parser.js";
import { baseTypeName, inferredTypes, typeAt, typeConstraints, typeTexts } from "./inferred-types.js";
import { sdkMemberSignature, sdkTypeMembers } from "./sdk-type-members.js";

// Hover for declared-type details: `name: Type`, and `x.member` resolved through
// the receiver's declared type (local interface/class/struct or an SDK type).

function offsetOf(document, position) {
    return document.offsetAt(position);
}

function nodeAt(tree, document, position) {
    const offset = offsetOf(document, position);
    let best = null;
    const visit = (node) => {
        const start = document.offsetAt(node.startPosition);
        const end = document.offsetAt(node.endPosition);
        if (offset < start || offset > end) {
            return;
        }
        if (!best || (end - start) < (document.offsetAt(best.endPosition) - document.offsetAt(best.startPosition))) {
            best = node;
        }
        for (const child of node.children) {
            visit(child);
        }
    };
    visit(tree.rootNode);
    return best;
}

function findTypeDeclaration(tree, typeName) {
    for (const node of walk(tree.rootNode)) {
        if (!["interface_declaration", "class_declaration", "struct_declaration"].includes(node.type)) {
            continue;
        }
        const name = node.children.find((child) => child.type === "identifier" || child.type === "type_identifier");
        if (name?.text === typeName) {
            return node;
        }
    }
    return null;
}

function* walk(node) {
    yield node;
    for (const child of node.children ?? []) {
        yield* walk(child);
    }
}

function memberLine(typeNode, memberName) {
    const body = typeNode.children.find((child) => /_body$/u.test(child.type));
    for (const member of body?.children ?? []) {
        const named = member.children?.find((child) => child.type === "property_identifier");
        if (named?.text === memberName) {
            return member;
        }
    }
    return null;
}

function importedTypeDocument(document, typeName, documents, resolveImportTarget) {
    if (!resolveImportTarget) {
        return null;
    }
    for (const match of document.getText().matchAll(/import\s*\{([^}]+)\}\s*from\s*['"]([^'"]+)['"]/gu)) {
        const names = match[1].split(",").map((item) => item.trim().split(/\s+as\s+/u)[0].trim());
        if (!names.includes(typeName)) {
            continue;
        }
        const target = resolveImportTarget(document.uri, match[2]);
        if (target) {
            return target;
        }
    }
    return null;
}

export function buildDeclaredTypeHover(document, position, documents = [], resolveImportTarget = null) {
    const tree = parseArkTS(document);
    if (!tree) {
        return null;
    }
    const node = nodeAt(tree, document, position);
    if (!node) {
        return null;
    }
    const types = inferredTypes(document, documents, resolveImportTarget);
    if (node.type === "property_identifier" && node.parent?.type === "member_expression") {
        const receiver = node.parent.children[0];
        if (receiver?.type !== "identifier") {
            return null;
        }
        const resolvedType = typeAt(document, receiver.text, position);
        if (!resolvedType) {
            return null;
        }
        const typeName = baseTypeName(resolvedType);
        const constraint = typeConstraints(tree).get(typeName);
        let declaration = findTypeDeclaration(tree, typeName) ?? (constraint ? findTypeDeclaration(tree, constraint) : null);
        let ownerDocument = document;
        if (!declaration) {
            const target = importedTypeDocument(document, typeName, documents, resolveImportTarget);
            const targetTree = target ? parseArkTS(target) : null;
            if (targetTree) {
                declaration = findTypeDeclaration(targetTree, typeName);
                ownerDocument = target;
            }
        }
        const member = declaration ? memberLine(declaration, node.text) : null;
        if (member) {
            const line = ownerDocument.getText({
                start: member.startPosition,
                end: member.endPosition,
            }).split("\n")[0].trim();
            return {
                contents: {
                    kind: "markdown",
                    value: [`### Member of \`${typeName}\` \`${node.text}\``, "", `Declaration: \`${line}\``].join("\n"),
                },
            };
        }
        if (sdkTypeMembers(typeName)?.has(node.text)) {
            const signature = sdkMemberSignature(typeName, node.text);
            return {
                contents: {
                    kind: "markdown",
                    value: [
                        `### Member of \`${typeName}\` \`${node.text}\``,
                        "",
                        signature ? `Declaration: \`${signature}\`` : `Declared in the SDK type \`${typeName}\`.`,
                    ].join("\n"),
                },
            };
        }
        return null;
    }
    if (node.type === "identifier") {
        const typeName = typeAt(document, node.text, position) ?? types.get(node.text);
        if (typeName) {
            const raw = typeTexts(document).get(node.text) ?? typeName;
            return {
                contents: {
                    kind: "markdown",
                    value: [`### \`${node.text}\`: \`${raw}\``, "", `Declared type: \`${raw}\``].join("\n"),
                },
            };
        }
    }
    return null;
}
