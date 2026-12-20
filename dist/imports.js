// Shared import scanning. Harmony sources often wrap named imports across
// lines, so every consumer has to read the whole statement instead of one line.

export function positionAt(text, offset) {
    const safe = Math.max(0, Math.min(offset, text.length));
    const before = text.slice(0, safe);
    const line = before.split(/\r?\n/u).length - 1;
    const character = safe - (Math.max(before.lastIndexOf("\n"), before.lastIndexOf("\r")) + 1);
    return { line, character };
}

function skipQuoted(text, index) {
    const quote = text[index];
    if (quote !== "'" && quote !== "\"") {
        return index;
    }
    let cursor = index + 1;
    while (cursor < text.length) {
        if (text[cursor] === "\\") {
            cursor += 2;
            continue;
        }
        if (text[cursor] === quote) {
            return cursor + 1;
        }
        cursor += 1;
    }
    return text.length;
}

function skipComment(text, index) {
    if (text[index] === "/" && text[index + 1] === "/") {
        const end = text.indexOf("\n", index + 2);
        return end < 0 ? text.length : end;
    }
    if (text[index] === "/" && text[index + 1] === "*") {
        const end = text.indexOf("*/", index + 2);
        return end < 0 ? text.length : end + 2;
    }
    return index;
}

function skipTrivia(text, index) {
    let cursor = index;
    while (cursor < text.length) {
        const skipped = skipComment(text, cursor);
        if (skipped !== cursor) {
            cursor = skipped;
            continue;
        }
        if (/\s/u.test(text[cursor])) {
            cursor += 1;
            continue;
        }
        break;
    }
    return cursor;
}

function readIdentifier(text, index) {
    const match = /^[A-Za-z_]\w*/u.exec(text.slice(index));
    return match ? { name: match[0], end: index + match[0].length } : null;
}

function readSpecifier(text, index) {
    const quote = text[index];
    if (quote !== "'" && quote !== "\"") {
        return null;
    }
    const end = skipQuoted(text, index);
    if (end <= index + 1 || text[end - 1] !== quote) {
        return null;
    }
    return { specifier: text.slice(index + 1, end - 1), start: index + 1, end: end - 1 };
}

function parseNamedClause(text, openBrace, specifier) {
    const bindings = [];
    let cursor = openBrace + 1;
    while (cursor < text.length) {
        cursor = skipTrivia(text, cursor);
        if (text[cursor] === "}") {
            return { bindings, end: cursor + 1 };
        }
        if (text.startsWith("type", cursor) && !/[A-Za-z0-9_]/u.test(text[cursor + 4] ?? "")) {
            cursor = skipTrivia(text, cursor + 4);
        }
        const imported = readIdentifier(text, cursor);
        if (!imported) {
            return null;
        }
        let local = imported;
        cursor = skipTrivia(text, imported.end);
        if (text.startsWith("as", cursor) && !/[A-Za-z0-9_]/u.test(text[cursor + 2] ?? "")) {
            cursor = skipTrivia(text, cursor + 2);
            const alias = readIdentifier(text, cursor);
            if (!alias) {
                return null;
            }
            local = alias;
            cursor = alias.end;
        } else {
            cursor = imported.end;
        }
        bindings.push({
            importedName: imported.name,
            localName: local.name,
            specifier,
            start: local.end - local.name.length,
            end: local.end,
        });
        cursor = skipTrivia(text, cursor);
        if (text[cursor] === ",") {
            cursor += 1;
            continue;
        }
        if (text[cursor] === "}") {
            return { bindings, end: cursor + 1 };
        }
        return null;
    }
    return null;
}

export function scanImports(text) {
    const statements = [];
    let cursor = 0;
    while (cursor < text.length) {
        const skipped = skipComment(text, cursor);
        if (skipped !== cursor) {
            cursor = skipped;
            continue;
        }
        if (text[cursor] === "'" || text[cursor] === "\"") {
            cursor = skipQuoted(text, cursor);
            continue;
        }
        if (!text.startsWith("import", cursor) || /[A-Za-z0-9_]/u.test(text[cursor - 1] ?? "") || /[A-Za-z0-9_]/u.test(text[cursor + 6] ?? "")) {
            cursor += 1;
            continue;
        }
        const start = cursor;
        cursor = skipTrivia(text, cursor + 6);
        if (text.startsWith("type", cursor) && !/[A-Za-z0-9_]/u.test(text[cursor + 4] ?? "")) {
            cursor = skipTrivia(text, cursor + 4);
        }
        if (text[cursor] === "'" || text[cursor] === "\"") {
            const specifier = readSpecifier(text, cursor);
            if (specifier) {
                statements.push({
                    specifier: specifier.specifier,
                    specifierStart: specifier.start,
                    specifierEnd: specifier.end,
                    start,
                    bindings: [],
                });
                cursor = specifier.end + 1;
                continue;
            }
        }
        const bindings = [];
        if (text[cursor] === "*") {
            cursor = skipTrivia(text, cursor + 1);
            if (text.startsWith("as", cursor) && !/[A-Za-z0-9_]/u.test(text[cursor + 2] ?? "")) {
                cursor = skipTrivia(text, cursor + 2);
                const local = readIdentifier(text, cursor);
                if (local) {
                    bindings.push({
                        importedName: "*",
                        localName: local.name,
                        start: local.end - local.name.length,
                        end: local.end,
                    });
                    cursor = local.end;
                }
            }
        } else if (text[cursor] === "{") {
            const parsed = parseNamedClause(text, cursor, "");
            if (!parsed) {
                cursor = start + 6;
                continue;
            }
            bindings.push(...parsed.bindings);
            cursor = parsed.end;
        } else {
            const local = readIdentifier(text, cursor);
            if (local) {
                bindings.push({
                    importedName: "default",
                    localName: local.name,
                    start: local.end - local.name.length,
                    end: local.end,
                });
                cursor = local.end;
                cursor = skipTrivia(text, cursor);
                if (text[cursor] === ",") {
                    cursor = skipTrivia(text, cursor + 1);
                    if (text[cursor] === "{") {
                        const parsed = parseNamedClause(text, cursor, "");
                        if (parsed) {
                            bindings.push(...parsed.bindings);
                            cursor = parsed.end;
                        }
                    }
                }
            }
        }
        cursor = skipTrivia(text, cursor);
        if (!text.startsWith("from", cursor) || /[A-Za-z0-9_]/u.test(text[cursor + 4] ?? "")) {
            cursor = start + 6;
            continue;
        }
        cursor = skipTrivia(text, cursor + 4);
        const specifier = readSpecifier(text, cursor);
        if (!specifier) {
            cursor = start + 6;
            continue;
        }
        statements.push({
            specifier: specifier.specifier,
            specifierStart: specifier.start,
            specifierEnd: specifier.end,
            start,
            bindings: bindings.map((binding) => ({ ...binding, specifier: specifier.specifier })),
        });
        cursor = specifier.end + 1;
    }
    return statements;
}

export function collectImportBindingsFromText(text) {
    return scanImports(text).flatMap((statement) => statement.bindings
        .filter((binding) => binding.importedName !== "*" && binding.importedName !== "default")
        .map((binding) => ({
            importedName: binding.importedName,
            localName: binding.localName,
            specifier: binding.specifier,
            range: {
                start: positionAt(text, binding.start),
                end: positionAt(text, binding.end),
            },
        })));
}

export function collectImportContextsFromText(text) {
    return scanImports(text).map((statement) => ({
        specifier: statement.specifier,
        range: {
            start: positionAt(text, statement.specifierStart),
            end: positionAt(text, statement.specifierEnd),
        },
    }));
}

export function namedImportContextAt(text, position) {
    for (const statement of scanImports(text)) {
        if (statement.bindings.length === 0) {
            continue;
        }
        const first = statement.bindings[0];
        const last = statement.bindings[statement.bindings.length - 1];
        const start = positionAt(text, first.start);
        const end = positionAt(text, last.end);
        if (position.line < start.line || position.line > end.line) {
            continue;
        }
        if (position.line === start.line && position.character <= start.character - 1) {
            continue;
        }
        const offset = offsetAt(text, position);
        if (offset < first.start || offset > last.end + 1) {
            continue;
        }
        const before = text.slice(first.start, offset);
        const prefixMatch = before.match(/([A-Za-z_]\w*)$/u);
        return {
            specifier: statement.specifier,
            importedPrefix: prefixMatch ? prefixMatch[1] : "",
            range: { start, end },
        };
    }
    return null;
}

function offsetAt(text, position) {
    const lines = text.split(/\r?\n/u);
    let offset = 0;
    for (let line = 0; line < position.line && line < lines.length; line += 1) {
        offset += lines[line].length + 1;
    }
    return offset + position.character;
}
