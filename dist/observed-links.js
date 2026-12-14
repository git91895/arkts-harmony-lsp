import { findNodesByType, getDecoratorNames, parseArkTS } from "./parser.js";
import { collectAllTypeMemberSymbols, collectDocumentSymbols } from "./symbols.js";
import { isPositionWithinRange } from "./text.js";
export function findObservedTypeDefinitions(documents, declarationText) {
    const observedTypeName = extractAnnotatedTypeName(declarationText);
    return observedTypeName ? findObservedTypeDeclarationLocations(documents, observedTypeName) : [];
}
export function findObservedTypeDeclarationLocations(documents, typeName) {
    return documents.flatMap((document) => {
        if (!hasObservedDeclaration(document, typeName)) {
            return [];
        }
        return collectDocumentSymbols(document)
            .filter((symbol) => symbol.name === typeName)
            .map((symbol) => symbol.location);
    });
}
export function findObservedTypeNameAtPosition(document, position) {
    const tree = parseArkTS(document);
    if (!tree) {
        return null;
    }
    for (const type of ["class_declaration", "struct_declaration"]) {
        for (const node of findNodesByType(tree, type)) {
            if (!getDecoratorNames(node).includes("Observed")) {
                continue;
            }
            const identifier = node.children.find((child) => child.type === "type_identifier" || child.type === "identifier");
            if (identifier
                && isPositionWithinRange(position, {
                    start: identifier.startPosition,
                    end: identifier.endPosition,
                })) {
                return identifier.text;
            }
        }
    }
    return null;
}
export function findObjectLinkMembersByObservedType(documents, typeName) {
    return documents
        .flatMap((document) => collectAllTypeMemberSymbols(document))
        .filter((member) => member.decorator === "ObjectLink" && extractAnnotatedTypeName(member.declarationText) === typeName);
}
function extractAnnotatedTypeName(declarationText) {
    const match = declarationText.match(/:\s*([A-Za-z_]\w*)/u);
    return match?.[1] ?? null;
}
function hasObservedDeclaration(document, typeName) {
    const tree = parseArkTS(document);
    if (!tree) {
        return false;
    }
    for (const type of ["class_declaration", "struct_declaration"]) {
        const match = findNodesByType(tree, type).find((node) => {
            const identifier = node.children.find((child) => child.type === "type_identifier" || child.type === "identifier");
            return identifier?.text === typeName;
        });
        if (match && getDecoratorNames(match).includes("Observed")) {
            return true;
        }
    }
    return false;
}
//# sourceMappingURL=observed-links.js.map