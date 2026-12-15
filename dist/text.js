import { findNodesByType, parseArkTS } from "./parser.js";
export function collectImportBindings(document) {
    const bindings = [];
    const lines = document.getText().split(/\r?\n/u);
    for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
        const line = lines[lineIndex];
        const match = line.match(/^\s*import\s*\{([^}]*)\}\s*from\s*["']([^"']+)["']/u);
        if (!match || match.index === undefined) {
            continue;
        }
        const specifier = match[2];
        const clause = match[1];
        const clauseOffset = line.indexOf(clause);
        if (clauseOffset < 0) {
            continue;
        }
        for (const entry of clause.split(",")) {
            const rawPart = entry.trim();
            if (!rawPart) {
                continue;
            }
            const aliasMatch = rawPart.match(/^([A-Za-z_]\w*)\s+as\s+([A-Za-z_]\w*)$/u);
            const importedName = aliasMatch ? aliasMatch[1] : rawPart;
            const localName = aliasMatch ? aliasMatch[2] : rawPart;
            const localNameOffset = line.indexOf(localName, clauseOffset);
            if (localNameOffset < 0) {
                continue;
            }
            bindings.push({
                importedName,
                localName,
                specifier,
                range: {
                    start: { line: lineIndex, character: localNameOffset },
                    end: { line: lineIndex, character: localNameOffset + localName.length },
                },
            });
        }
    }
    return bindings;
}
export function getWordAtPosition(document, position) {
    const line = document.getText({
        start: { line: position.line, character: 0 },
        end: { line: position.line + 1, character: 0 },
    });
    const safeCharacter = Math.min(position.character, line.length);
    const isWord = (value) => /[A-Za-z0-9_]/u.test(value);
    let start = safeCharacter;
    while (start > 0 && isWord(line[start - 1] ?? "")) {
        start -= 1;
    }
    let end = safeCharacter;
    while (end < line.length && isWord(line[end] ?? "")) {
        end += 1;
    }
    return start === end ? null : line.slice(start, end);
}
export function getImportBindingAtPosition(document, position) {
    const word = getWordAtPosition(document, position);
    if (!word) {
        return null;
    }
    const exactBinding = collectImportBindings(document).find((binding) => {
        return (binding.localName === word &&
            binding.range.start.line === position.line &&
            position.character >= binding.range.start.character &&
            position.character <= binding.range.end.character);
    });
    return exactBinding ?? collectImportBindings(document).find((binding) => binding.localName === word) ?? null;
}
export function getImportContextAtPosition(document, position) {
    return collectImportContexts(document).find((context) => isPositionWithinRange(position, context.range)) ?? null;
}
export function collectImportContexts(document) {
    const contexts = [];
    const lines = document.getText().split(/\r?\n/u);
    for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
        const line = lines[lineIndex];
        const importMatch = line.match(/^\s*import\s+.*?from\s+["']([^"']*)["']/u) ?? line.match(/^\s*import\s+["']([^"']*)["']/u);
        if (!importMatch || importMatch.index === undefined) {
            continue;
        }
        const specifier = importMatch[1];
        const relativeStart = importMatch[0].lastIndexOf(specifier);
        if (relativeStart < 0) {
            continue;
        }
        const absoluteStart = importMatch.index + relativeStart;
        contexts.push({
            specifier,
            range: {
                start: { line: lineIndex, character: absoluteStart },
                end: { line: lineIndex, character: absoluteStart + specifier.length },
            },
        });
    }
    return contexts;
}
export function getNamedImportContextAtPosition(document, position) {
    const lines = document.getText().split(/\r?\n/u);
    for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
        const line = lines[lineIndex];
        const match = line.match(/^\s*import\s*\{([^}]*)\}\s*from\s*["']([^"']+)["']/u);
        if (!match || match.index === undefined || position.line !== lineIndex) {
            continue;
        }
        const clauseStart = line.indexOf("{");
        const clauseEnd = line.indexOf("}", clauseStart + 1);
        if (clauseStart < 0 || clauseEnd < 0) {
            continue;
        }
        if (position.character <= clauseStart || position.character > clauseEnd) {
            continue;
        }
        return {
            specifier: match[2],
            importedPrefix: deriveNamedImportPrefix(match[1], position.character - clauseStart - 1),
            range: {
                start: { line: lineIndex, character: clauseStart + 1 },
                end: { line: lineIndex, character: clauseEnd },
            },
        };
    }
    return null;
}
export function getMemberAccessContextAtPosition(document, position) {
    const line = document.getText({
        start: { line: position.line, character: 0 },
        end: { line: position.line + 1, character: 0 },
    });
    const safeCharacter = Math.min(position.character, line.length);
    const match = line.slice(0, safeCharacter).match(/([A-Za-z_]\w*)\.([A-Za-z_]\w*)?$/u);
    if (!match) {
        return null;
    }
    const receiverStart = safeCharacter - match[0].length;
    return {
        receiver: match[1],
        prefix: match[2] ?? "",
        range: {
            start: { line: position.line, character: receiverStart },
            end: { line: position.line, character: safeCharacter },
        },
    };
}
export function getEnclosingTypeContextAtPosition(document, position) {
    // Parser-first: find the innermost struct/class whose class_body contains the position
    const parserResult = getEnclosingTypeFromParser(document, position);
    if (parserResult) {
        return parserResult;
    }
    // Fallback: text-based brace counting
    return getEnclosingTypeFromText(document, position);
}
export function matchArktsTypeDeclaration(line) {
    const declaration = line.trim().replace(/^(?:@[A-Za-z_]\w*(?:\([^)]*\))?\s+)*/u, "");
    const declarationMatch = declaration.match(/^(?:export\s+)?(?:default\s+)?(?:abstract\s+)?(class|struct)\s+([A-Za-z_]\w*)\b/u);
    if (!declarationMatch) {
        return null;
    }
    return {
        kind: declarationMatch[1],
        name: declarationMatch[2],
    };
}
function getEnclosingTypeFromParser(document, position) {
    const tree = parseArkTS(document);
    if (!tree) {
        return null;
    }
    const candidates = [];
    for (const nodeType of ["struct_declaration", "class_declaration"]) {
        for (const node of findNodesByType(tree, nodeType)) {
            const classBody = node.children.find((child) => child.type === "class_body");
            if (!classBody) {
                continue;
            }
            const name = node.children.find((child) => child.type === "type_identifier")?.text;
            if (!name) {
                continue;
            }
            const kind = nodeType === "struct_declaration" ? "struct" : "class";
            candidates.push({
                name,
                kind,
                startLine: classBody.startPosition.line,
                endLine: classBody.endPosition.line,
            });
        }
    }
    // Find the innermost (smallest) type whose class_body contains the position
    const matching = candidates
        .filter((candidate) => position.line >= candidate.startLine && position.line <= candidate.endLine)
        .sort((left, right) => (right.endLine - right.startLine) - (left.endLine - left.startLine));
    return matching[0] ? { name: matching[0].name, kind: matching[0].kind } : null;
}
function getEnclosingTypeFromText(document, position) {
    const lines = document.getText().split(/\r?\n/u);
    let braceDepth = 0;
    let pendingType = null;
    const typeStack = [];
    for (let lineIndex = 0; lineIndex <= position.line && lineIndex < lines.length; lineIndex += 1) {
        const line = lines[lineIndex];
        const limit = lineIndex === position.line ? Math.min(position.character, line.length) : line.length;
        if (!pendingType) {
            const declaration = matchArktsTypeDeclaration(line);
            if (declaration) {
                pendingType = declaration;
            }
        }
        for (let index = 0; index < limit; index += 1) {
            const char = line[index];
            if (char === "{") {
                braceDepth += 1;
                if (pendingType) {
                    typeStack.push({ ...pendingType, bodyDepth: braceDepth });
                    pendingType = null;
                }
            }
            else if (char === "}") {
                while (typeStack.length > 0 && braceDepth === typeStack[typeStack.length - 1].bodyDepth) {
                    typeStack.pop();
                }
                braceDepth = Math.max(0, braceDepth - 1);
            }
        }
    }
    const enclosingType = typeStack.at(-1);
    return enclosingType ? { name: enclosingType.name, kind: enclosingType.kind } : null;
}
export function getCallContextAtPosition(document, position) {
    const line = document.getText({
        start: { line: position.line, character: 0 },
        end: { line: position.line + 1, character: 0 },
    });
    const beforeCursor = line.slice(0, Math.min(position.character, line.length));
    const stack = [];
    scanCode(beforeCursor, 0, stack, null);
    let call = null;
    for (let index = stack.length - 1; index >= 0; index -= 1) {
        if (stack[index].type === "(") {
            call = stack[index];
            break;
        }
    }
    if (!call) {
        return null;
    }
    const calleeMatch = beforeCursor.slice(0, call.index).match(/([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*)\s*$/u);
    return calleeMatch ? { callee: calleeMatch[1], argumentIndex: call.commas } : null;
}
function scanCode(text, start, stack, stopSentinel) {
    let index = start;
    while (index < text.length) {
        const char = text[index];
        if (char === "'" || char === '"') {
            index = skipStringLiteral(text, index) + 1;
            continue;
        }
        if (char === "`") {
            index = scanTemplate(text, index, stack);
            continue;
        }
        if (char === "/" && text[index + 1] === "/") {
            return text.length;
        }
        if (char === "/" && text[index + 1] === "*") {
            const end = text.indexOf("*/", index + 2);
            index = end < 0 ? text.length : end + 2;
            continue;
        }
        if (char === "/" && canStartRegex(text, index)) {
            index = skipRegexLiteral(text, index) + 1;
            continue;
        }
        if (char === "(" || char === "{" || char === "[") {
            stack.push({ type: char, index, commas: 0 });
            index += 1;
            continue;
        }
        if (char === ")" || char === "}" || char === "]") {
            const expected = char === ")" ? "(" : char === "}" ? "{" : "[";
            for (let depth = stack.length - 1; depth >= 0; depth -= 1) {
                if (stack[depth].type === expected) {
                    stack.length = depth;
                    break;
                }
            }
            if (stopSentinel && !stack.includes(stopSentinel)) {
                return index + 1;
            }
            index += 1;
            continue;
        }
        if (char === "," && stack.length > 0 && stack[stack.length - 1].type === "(") {
            stack[stack.length - 1].commas += 1;
        }
        index += 1;
    }
    return index;
}
function scanTemplate(text, start, stack) {
    let index = start + 1;
    while (index < text.length) {
        const char = text[index];
        if (char === "\\") {
            index += 2;
            continue;
        }
        if (char === "`") {
            return index + 1;
        }
        if (char === "$" && text[index + 1] === "{") {
            const sentinel = { type: "{", index: index + 1, commas: 0 };
            stack.push(sentinel);
            index = scanCode(text, index + 2, stack, sentinel);
            continue;
        }
        index += 1;
    }
    return index;
}
function skipStringLiteral(text, start) {
    const quote = text[start];
    let index = start + 1;
    while (index < text.length) {
        if (text[index] === "\\") {
            index += 2;
            continue;
        }
        if (text[index] === quote) {
            return index;
        }
        index += 1;
    }
    return text.length;
}
function canStartRegex(text, index) {
    let previous = index - 1;
    while (previous >= 0 && /\s/u.test(text[previous])) {
        previous -= 1;
    }
    if (previous < 0) {
        return true;
    }
    const char = text[previous];
    if ((char === "+" || char === "-") && previous > 0 && text[previous - 1] === char) {
        return false;
    }
    if ("([{,;:=!&|?~+-*%^<>".includes(char)) {
        return true;
    }
    if (/[\w$]/u.test(char) || char === ")" || char === "]" || char === "}") {
        const word = /([A-Za-z_$][\w$]*)$/u.exec(text.slice(0, previous + 1));
        return Boolean(word && ["return", "case", "throw", "typeof", "void", "delete", "in", "of", "new", "yield", "await", "do", "else"].includes(word[1]));
    }
    return false;
}
function skipRegexLiteral(text, start) {
    let index = start + 1;
    let inCharacterClass = false;
    while (index < text.length) {
        const char = text[index];
        if (char === "\\") {
            index += 2;
            continue;
        }
        if (char === "[") {
            inCharacterClass = true;
            index += 1;
            continue;
        }
        if (char === "]") {
            inCharacterClass = false;
            index += 1;
            continue;
        }
        if (char === "/" && !inCharacterClass) {
            index += 1;
            while (index < text.length && /[a-z]/iu.test(text[index])) {
                index += 1;
            }
            return index - 1;
        }
        index += 1;
    }
    return text.length;
}
export function collectWordLocations(document, word) {
    const pattern = new RegExp(`\\b${escapeRegExp(word)}\\b`, "gu");
    const lines = document.getText().split(/\r?\n/u);
    const locations = [];
    for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
        const line = lines[lineIndex];
        for (const match of line.matchAll(pattern)) {
            const startCharacter = match.index ?? 0;
            if (isInsideQuotedString(line, startCharacter)) {
                continue;
            }
            locations.push({
                uri: document.uri,
                range: {
                    start: { line: lineIndex, character: startCharacter },
                    end: { line: lineIndex, character: startCharacter + word.length },
                },
            });
        }
    }
    return locations;
}
export function locationKey(location) {
    return `${location.uri}:${location.range.start.line}:${location.range.start.character}:${location.range.end.line}:${location.range.end.character}`;
}
export function isPositionWithinRange(position, range) {
    if (position.line < range.start.line || position.line > range.end.line) {
        return false;
    }
    if (position.line === range.start.line && position.character < range.start.character) {
        return false;
    }
    if (position.line === range.end.line && position.character > range.end.character) {
        return false;
    }
    return true;
}
export function escapeRegExp(value) {
    return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}
export function escapeMarkdown(value) {
    return value.replace(/[`\\]/gu, "\\$&");
}
function deriveNamedImportPrefix(clause, offset) {
    const safeOffset = Math.max(0, Math.min(offset, clause.length));
    const segment = (clause.slice(0, safeOffset).split(",").at(-1) ?? "").trim();
    return (segment.split(/\s+as\s+/u).at(-1) ?? "").trim();
}
function isInsideQuotedString(line, index) {
    const before = line.slice(0, index);
    return (countUnescaped(before, "'") % 2 === 1 ||
        countUnescaped(before, '"') % 2 === 1 ||
        countUnescaped(before, "`") % 2 === 1);
}
function countUnescaped(text, quote) {
    let count = 0;
    for (let index = 0; index < text.length; index += 1) {
        if (text[index] === quote && text[index - 1] !== "\\") {
            count += 1;
        }
    }
    return count;
}
