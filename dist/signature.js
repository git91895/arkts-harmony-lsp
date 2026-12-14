import { collectImportBindings, escapeRegExp, getCallContextAtPosition } from "./text.js";
export function buildSignatureHelp(documents, document, position, resolveImportTarget) {
    const context = getCallContextAtPosition(document, position);
    if (!context) {
        return null;
    }
    // Resolve callee — handle `this.field.method()` by looking up field type
    let callee = context.callee;
    if (callee.startsWith("this.")) {
        const parts = callee.split(".");
        if (parts.length >= 3) {
            // `this.todoModel.addItem` → resolve todoModel's type, then use `TodoModel.addItem`
            const fieldName = parts[1];
            const methodName = parts.slice(2).join(".");
            const resolvedType = resolveThisFieldType(document, position, fieldName, documents);
            if (resolvedType) {
                callee = `${resolvedType}.${methodName}`;
            }
        }
        else if (parts.length === 2) {
            // `this.methodName` → look for method in enclosing struct/class
            const fieldName = parts[1];
            const resolvedType = resolveThisFieldType(document, position, fieldName, documents);
            if (resolvedType) {
                callee = `${resolvedType}.${fieldName}`;
            }
        }
    }
    const signature = resolveCallableSignature(documents, document, callee, resolveImportTarget);
    if (!signature) {
        return null;
    }
    return {
        signatures: [
            {
                label: signature.label,
                documentation: signature.documentation,
                parameters: signature.parameters.map((parameter) => ({ label: parameter })),
            },
        ],
        activeSignature: 0,
        activeParameter: Math.min(context.argumentIndex, Math.max(signature.parameters.length - 1, 0)),
    };
}
export function resolveCallableSignature(documents, document, callee, resolveImportTarget) {
    if (callee.includes(".")) {
        const [receiver, memberName] = callee.split(".", 2);
        const importBinding = collectImportBindings(document).find((binding) => binding.localName === receiver);
        if (importBinding) {
            const targetDocument = resolveImportTarget(document.uri, importBinding.specifier);
            const importedMethod = targetDocument
                ? collectClassMethodSignatures(targetDocument, importBinding.importedName).find((signature) => signature.name === memberName)
                : null;
            if (importedMethod) {
                return importedMethod;
            }
        }
        return collectClassMethodSignatures(document, receiver).find((signature) => signature.name === memberName) ?? null;
    }
    const importBinding = collectImportBindings(document).find((binding) => binding.localName === callee);
    if (importBinding) {
        const targetDocument = resolveImportTarget(document.uri, importBinding.specifier);
        const importedFunction = targetDocument
            ? collectTopLevelFunctionSignatures(targetDocument).find((signature) => signature.name === importBinding.importedName)
            : null;
        if (importedFunction) {
            return {
                ...importedFunction,
                label: importBinding.localName === importBinding.importedName
                    ? importedFunction.label
                    : importedFunction.label.replace(importBinding.importedName, importBinding.localName),
            };
        }
    }
    return (collectTopLevelFunctionSignatures(document).find((signature) => signature.name === callee) ??
        documents.flatMap((candidate) => collectTopLevelFunctionSignatures(candidate)).find((signature) => signature.name === callee) ??
        null);
}
function collectClassMethodSignatures(document, className) {
    const lines = document.getText().split(/\r?\n/u);
    const classIndex = lines.findIndex((line) => new RegExp(`^\\s*(?:export\\s+)?(?:abstract\\s+)?class\\s+${escapeRegExp(className)}\\b`, "u").test(line.trim()));
    if (classIndex < 0) {
        return [];
    }
    const signatures = [];
    let braceDepth = 0;
    let inClassBody = false;
    for (let lineIndex = classIndex; lineIndex < lines.length; lineIndex += 1) {
        const line = lines[lineIndex];
        for (const char of line) {
            if (char === "{") {
                braceDepth += 1;
                inClassBody = true;
            }
            else if (char === "}") {
                braceDepth -= 1;
                if (inClassBody && braceDepth <= 0) {
                    return signatures;
                }
            }
        }
        if (!inClassBody) {
            continue;
        }
        const match = line.match(/^\s*(?:public\s+|private\s+|protected\s+)?(?:static\s+)?([A-Za-z_]\w*)\s*\(([^)]*)\)\s*(?::\s*([^ {]+))?/u);
        if (!match) {
            continue;
        }
        const parameters = parseParameterList(match[2]);
        signatures.push({
            name: match[1],
            parameters,
            label: `${className}.${match[1]}(${parameters.join(", ")})${match[3] ? `: ${match[3]}` : ""}`,
        });
    }
    return signatures;
}
function collectTopLevelFunctionSignatures(document) {
    return document
        .getText()
        .split(/\r?\n/u)
        .flatMap((line) => {
        const match = line.match(/^\s*(?:export\s+)?(?:async\s+)?function\s+([A-Za-z_]\w*)\s*\(([^)]*)\)\s*(?::\s*([^ {]+))?/u);
        if (!match) {
            return [];
        }
        const parameters = parseParameterList(match[2]);
        return [
            {
                name: match[1],
                parameters,
                label: `${match[1]}(${parameters.join(", ")})${match[3] ? `: ${match[3]}` : ""}`,
            },
        ];
    });
}
function parseParameterList(source) {
    return source.split(",").map((parameter) => parameter.trim()).filter(Boolean);
}
/**
 * When the callee is `this.fieldName.method()`, resolve the type of `fieldName`
 * by looking at the enclosing struct's field declarations.
 */
function resolveThisFieldType(document, position, fieldName, _documents) {
    const lines = document.getText().split(/\r?\n/u);
    // Find enclosing struct/class by searching backward for struct/class declaration
    let foundLine = -1;
    for (let i = position.line; i >= 0; i--) {
        const trimmed = lines[i].trim();
        if (/^(?:export\s+)?(?:struct|class)\s+(\w+)/.test(trimmed)) {
            foundLine = i;
            break;
        }
    }
    if (foundLine < 0)
        return null;
    // Search for the field declaration and its type annotation
    for (let i = foundLine + 1; i < lines.length; i++) {
        const line = lines[i];
        // Match: @Decorator fieldName: TypeName = ...
        const fieldMatch = line.match(new RegExp(`\\b${escapeRegExp(fieldName)}\\s*:\\s*([A-Za-z_]\\w*)`));
        if (fieldMatch) {
            return fieldMatch[1];
        }
        // Stop if we hit another struct/class or closing brace
        if (/^(?:export\s+)?(?:struct|class)\s+/.test(line.trim()))
            break;
        if (line.trim() === "}")
            break;
    }
    return null;
}
//# sourceMappingURL=signature.js.map