// Quick fixes that need to rewrite text around a diagnostic: removing an unused
// import, generating a missing build(), organizing imports, adding an import for
// an unknown name, and creating a method that the code already calls.

import { readFileSync } from "node:fs";
import { dirname, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { TextDocument } from "vscode-languageserver-textdocument";
import { collectExportedSymbolLocations } from "./symbols.js";
import { listProjectSources } from "./project-diagnostics.js";
import { sdkImportsFor } from "./sdk-imports.js";
import { listExportNames, listOhpmSpecifiers, resolveOhpmPackage } from "./harmony-project.js";

function importStatementAt(document, position) {
    const lines = document.getText().split("\n");
    let start = position.line;
    while (start >= 0 && !/^\s*import\b/u.test(lines[start])) {
        start -= 1;
    }
    if (start < 0) {
        return null;
    }
    let end = start;
    while (end < lines.length && !/from\s+['"][^'"]+['"]\s*;?\s*$/u.test(lines[end]) && !/^\s*import\s+['"][^'"]+['"]\s*;?\s*$/u.test(lines[end])) {
        end += 1;
    }
    if (end >= lines.length) {
        return null;
    }
    return { start, end, lines };
}

function removeUnusedImport(document, diagnostic) {
    const info = importStatementAt(document, diagnostic.range.start);
    if (!info) {
        return null;
    }
    const { start, end, lines } = info;
    const statementText = lines.slice(start, end + 1).join("\n");
    // Only a named import can be removed without dropping the whole statement.
    if (/\{/u.test(statementText)) {
        const name = document.getText(diagnostic.range);
        const line = lines[diagnostic.range.start.line];
        const index = line.indexOf(name, Math.max(0, diagnostic.range.start.character - name.length));
        if (index < 0) {
            return null;
        }
        let from = index;
        let to = index + name.length;
        // Take the following comma when present, otherwise the preceding one.
        const after = line.slice(to);
        const before = line.slice(0, from);
        const afterComma = /^\s*,\s*/u.exec(after);
        const beforeComma = /,\s*$/u.exec(before);
        if (afterComma) {
            to += afterComma[0].length;
        } else if (beforeComma) {
            from -= beforeComma[0].length;
        }
        // Removing the last specifier leaves `import {} from`; drop the statement.
        const remaining = (statementText.slice(0, statementText.indexOf(name)) + statementText.slice(statementText.indexOf(name) + name.length));
        if (!/[A-Za-z_$][\w$]*/u.test(remaining.replace(/^\s*import\s*\{/u, "").replace(/\}\s*from[\s\S]*$/u, ""))) {
            return {
                range: {
                    start: { line: start, character: 0 },
                    end: { line: end, character: lines[end].length },
                },
                newText: "",
            };
        }
        return {
            range: {
                start: { line: diagnostic.range.start.line, character: from },
                end: { line: diagnostic.range.start.line, character: to },
            },
            newText: "",
        };
    }
    return {
        range: {
            start: { line: start, character: 0 },
            end: { line: end, character: lines[end].length },
        },
        newText: "",
    };
}

function generateBuildMethod(document, diagnostic) {
    const text = document.getText();
    const lines = text.split("\n");
    const startLine = diagnostic.range.start.line;
    let index = document.offsetAt({ line: startLine, character: 0 });
    let open = text.indexOf("{", index);
    if (open < 0) {
        return null;
    }
    let depth = 0;
    let close = -1;
    for (let cursor = open; cursor < text.length; cursor += 1) {
        if (text[cursor] === "{") {
            depth += 1;
        } else if (text[cursor] === "}") {
            depth -= 1;
            if (depth === 0) {
                close = cursor;
                break;
            }
        }
    }
    if (close < 0) {
        return null;
    }
    const closePosition = document.positionAt(close);
    const structLine = lines[startLine] ?? "";
    const indent = `${" ".repeat(Math.max(0, structLine.length - structLine.trimStart().length))}  `;
    return {
        range: { start: { line: closePosition.line, character: 0 }, end: { line: closePosition.line, character: 0 } },
        newText: `${indent}build() {\n${indent}}\n`,
    };
}

export function buildSuggestionActions(document, diagnostics) {
    const actions = [];
    const edit = (range, newText) => ({ changes: { [document.uri]: [{ range, newText }] } });
    for (const diagnostic of diagnostics ?? []) {
        if (diagnostic.code === "resource-not-found") {
            continue;
        }
        const suggestion = /Did you mean '([^']+)'\?/u.exec(diagnostic.message);
        if (suggestion) {
            actions.push({
                title: `Change to '${suggestion[1]}'`,
                kind: "quickfix",
                diagnostics: [diagnostic],
                edit: edit(diagnostic.range, suggestion[1]),
            });
            continue;
        }
        const isVarRule = diagnostic.code === "arkts-no-var" || diagnostic.code === "5"
            || /\(arkts-no-var\)/u.test(String(diagnostic.message));
        if (isVarRule) {
            const line = document.getText({
                start: { line: diagnostic.range.start.line, character: 0 },
                end: { line: diagnostic.range.start.line, character: Number.MAX_SAFE_INTEGER },
            });
            const column = line.indexOf("var");
            if (column >= 0) {
                actions.push({
                    title: "Change 'var' to 'let'",
                    kind: "quickfix",
                    diagnostics: [diagnostic],
                    edit: edit({
                        start: { line: diagnostic.range.start.line, character: column },
                        end: { line: diagnostic.range.start.line, character: column + 3 },
                    }, "let"),
                });
            }
            continue;
        }
        if (diagnostic.code === "entry-without-component") {
            actions.push({
                title: "Add @Component",
                kind: "quickfix",
                diagnostics: [diagnostic],
                edit: edit({
                    start: { line: diagnostic.range.end.line, character: 0 },
                    end: { line: diagnostic.range.end.line, character: 0 },
                }, "@Component\n"),
            });
        }
    }
    return actions;
}

// Wraps the statement that contains a "may throw exceptions" diagnostic.
export function wrapInTryCatch(document, diagnostic) {
    const text = document.getText();
    const lines = text.split("\n");
    const startLine = diagnostic.range.start.line;
    const startLineText = lines[startLine] ?? "";
    const indent = `${" ".repeat(Math.max(0, startLineText.length - startLineText.trimStart().length))}`;
    const previous = lines.slice(0, startLine).reverse().find((line) => line.trim().length > 0) ?? "";
    if (/try\s*\{\s*$/u.test(previous.trim())) {
        return null;
    }
    const startOffset = document.offsetAt({ line: startLine, character: 0 });
    let offset = startOffset;
    let depth = 0;
    let inString = null;
    let endOffset = offset;
    for (let index = offset; index < text.length; index += 1) {
        const character = text[index];
        if (inString) {
            if (character === "\\") {
                index += 1;
            } else if (character === inString) {
                inString = null;
            }
            continue;
        }
        if (character === '"' || character === "'" || character === "`") {
            inString = character;
            continue;
        }
        if (character === "(" || character === "[" || character === "{") {
            depth += 1;
        } else if (character === ")" || character === "]" || character === "}") {
            depth -= 1;
            if (depth < 0) {
                break;
            }
        } else if (character === ";" && depth === 0) {
            endOffset = index + 1;
            break;
        } else if (character === "\n" && depth === 0 && index > startOffset) {
            endOffset = index;
            break;
        }
        endOffset = index + 1;
    }
    const endPosition = document.positionAt(endOffset);
    const bodyLines = text
        .slice(document.offsetAt({ line: startLine, character: 0 }), endOffset)
        .split("\n")
        .map((line) => line.trim().length > 0 ? `${indent}  ${line.replace(new RegExp(`^${indent}`, "u"), "")}` : line);
    return {
        range: {
            start: { line: startLine, character: 0 },
            end: { line: endPosition.line, character: endPosition.character },
        },
        newText: [
            `${indent}try {`,
            ...bodyLines,
            `${indent}} catch (error) {`,
            `${indent}  console.error(error);`,
            `${indent}}`,
        ].join("\n"),
    };
}

// "Cannot find name 'X'" -> import X from another project file.
function findExportCandidates(name, document, documents, projectRoot) {
    const currentFile = fileURLToPath(document.uri);
    const candidates = [];
    const seen = new Set();
    const consider = (candidate) => {
        if (candidate.uri === document.uri || seen.has(candidate.uri)) {
            return;
        }
        seen.add(candidate.uri);
        let file;
        try {
            file = fileURLToPath(candidate.uri);
        } catch {
            return;
        }
        const exported = collectExportedSymbolLocations(candidate);
        if (exported.has(name)) {
            candidates.push({ uri: candidate.uri, file });
        }
    };
    for (const candidate of documents) {
        consider(candidate);
    }
    if (projectRoot) {
        for (const filePath of listProjectSources(projectRoot, 200)) {
            if (seen.has(pathToFileURL(filePath).toString())) {
                continue;
            }
            try {
                consider(TextDocument.create(pathToFileURL(filePath).toString(), "arkts", 0, readFileSync(filePath, "utf8")));
            } catch {
                continue;
            }
        }
    }
    const result = candidates.map((candidate) => {
        let specifier = relative(dirname(currentFile), candidate.file).replace(/\.(ets|ts)$/u, "");
        if (!specifier.startsWith(".")) {
            specifier = `./${specifier}`;
        }
        return { specifier, isDefault: false };
    });
    if (result.length === 0) {
        try {
            const fromFile = fileURLToPath(document.uri);
            for (const specifier of listOhpmSpecifiers(fromFile)) {
                const target = resolveOhpmPackage(fromFile, specifier);
                if (target && listExportNames(target).includes(name)) {
                    result.push({ specifier, isDefault: false });
                }
            }
        } catch {
            // Non-file documents cannot resolve ohpm packages.
        }
    }
    if (result.length === 0) {
        result.push(...sdkImportsFor(name));
    }
    return result;
}

const OH_PACKAGE_CODES = new Set([
    "oh-package-not-installed",
    "oh-package-file-missing",
    "oh-package-lock-missing",
    "oh-package-unknown-module",
]);

function removeOhPackageDependency(document, diagnostic) {
    const lines = document.getText().split("\n");
    const lineIndex = diagnostic.range?.start?.line ?? -1;
    const line = lines[lineIndex];
    if (line === undefined) {
        return null;
    }
    const match = /^\s*(['"]?)([^'":]+)\1\s*:/u.exec(line);
    if (!match) {
        return null;
    }
    return {
        name: match[2],
        edit: {
            range: {
                start: { line: lineIndex, character: 0 },
                end: { line: lineIndex, character: line.length },
            },
            newText: "",
        },
    };
}

export function buildOhPackageActions(document, diagnostics) {
    const actions = [];
    for (const diagnostic of diagnostics ?? []) {
        if (!OH_PACKAGE_CODES.has(String(diagnostic.code))) {
            continue;
        }
        const removed = removeOhPackageDependency(document, diagnostic);
        if (!removed) {
            continue;
        }
        actions.push({
            title: `Remove dependency '${removed.name}'`,
            kind: "quickfix",
            diagnostics: [diagnostic],
            edit: { changes: { [document.uri]: [removed.edit] } },
        });
    }
    return actions;
}

export function buildMissingImportActions(document, diagnostics, options = {}) {
    const actions = [];
    for (const diagnostic of diagnostics ?? []) {
        if (!["2307", "2304", "2552", "2454"].includes(String(diagnostic.code)) && !/Cannot find name '([^']+)'/u.test(diagnostic.message)) {
            continue;
        }
        const match = /Cannot find name '([^']+)'/u.exec(diagnostic.message);
        if (!match) {
            continue;
        }
        const name = match[1].startsWith("@") ? match[1] : match[1];
        const specifiers = findExportCandidates(name, document, options.documents ?? [document], options.projectRoot ?? null);
        for (const candidate of specifiers.slice(0, 3)) {
            const statement = candidate.isDefault
                ? `import ${name} from '${candidate.specifier}';`
                : `import { ${name} } from '${candidate.specifier}';`;
            const line = insertImportLine(document, statement);
            actions.push({
                title: `Import '${name}' from '${candidate.specifier}'`,
                kind: "quickfix",
                diagnostics: [diagnostic],
                edit: { changes: { [document.uri]: [line] } },
            });
        }
    }
    return actions;
}

function insertImportLine(document, text) {
    const lines = document.getText().split("\n");
    let insertAt = 0;
    for (let index = 0; index < lines.length; index += 1) {
        if (/^\s*import\b/u.test(lines[index])) {
            let end = index;
            while (end + 1 < lines.length && !/from\s+['"][^'"]+['"]\s*;?\s*$/u.test(lines[end]) && !/^\s*import\s+['"][^'"]+['"]\s*;?\s*$/u.test(lines[end])) {
                end += 1;
            }
            insertAt = end + 1;
            index = end;
            continue;
        }
        if (insertAt > 0 && lines[index].trim().length > 0 && !/^\s*import\b/u.test(lines[index])) {
            break;
        }
    }
    return {
        range: { start: { line: insertAt, character: 0 }, end: { line: insertAt, character: 0 } },
        newText: `${text}\n`,
    };
}

// "Property 'x' does not exist on type 'X'" -> create the method in X.
export function buildCreateMethodActions(document, diagnostics) {
    const actions = [];
    for (const diagnostic of diagnostics ?? []) {
        const match = /Property '([^']+)' does not exist on type '([^']+)'/u.exec(String(diagnostic.message));
        if (!match) {
            continue;
        }
        const [, member, typeName] = match;
        const body = findTypeBody(document, typeName);
        if (!body) {
            continue;
        }
        actions.push({
            title: `Create method '${member}'`,
            kind: "quickfix",
            diagnostics: [diagnostic],
            edit: {
                changes: {
                    [document.uri]: [{
                        range: { start: { line: body.line, character: 0 }, end: { line: body.line, character: 0 } },
                        newText: `${body.indent}${member}(): void {\n${body.indent}}\n`,
                    }],
                },
            },
        });
    }
    return actions;
}

function findTypeBody(document, typeName) {
    const text = document.getText();
    const lines = text.split("\n");
    for (let line = 0; line < lines.length; line += 1) {
        if (!new RegExp(`(?:class|struct|interface)\\s+${typeName}\\b`, "u").test(lines[line])) {
            continue;
        }
        let index = document.offsetAt({ line, character: 0 });
        let open = text.indexOf("{", index);
        if (open < 0) {
            return null;
        }
        let depth = 0;
        let close = -1;
        for (let cursor = open; cursor < text.length; cursor += 1) {
            if (text[cursor] === "{") {
                depth += 1;
            } else if (text[cursor] === "}") {
                depth -= 1;
                if (depth === 0) {
                    close = cursor;
                    break;
                }
            }
        }
        if (close < 0) {
            return null;
        }
        const closePosition = document.positionAt(close);
        const indent = `${" ".repeat(Math.max(0, lines[line].length - lines[line].trimStart().length))}  `;
        return { line: closePosition.line, indent };
    }
    return null;
}

export function buildOrganizeImportsAction(document) {
    const text = document.getText();
    const lines = text.split("\n");
    const blocks = [];
    for (let index = 0; index < lines.length; index += 1) {
        if (!/^\s*import\b/u.test(lines[index])) {
            continue;
        }
        let start = index;
        while (start > 0 && /^\s*(\/\/|\/\*|\*)/u.test(lines[start - 1]) && lines[start - 1].trim().length > 0) {
            start -= 1;
        }
        let end = index;
        while (end + 1 < lines.length && !/from\s+['"][^'"]+['"]\s*;?\s*$/u.test(lines[end]) && !/^\s*import\s+['"][^'"]+['"]\s*;?\s*$/u.test(lines[end])) {
            end += 1;
        }
        const blockText = lines.slice(start, end + 1).join("\n");
        const specifier = /from\s+['"]([^'"]+)['"]/u.exec(blockText)?.[1] ?? /import\s+['"]([^'"]+)['"]/u.exec(blockText)?.[1] ?? blockText;
        blocks.push({ start, end, specifier, text: blockText });
        index = end;
    }
    if (blocks.length < 2) {
        return null;
    }
    // Only blank lines may separate imports of the same sortable group.
    const groups = [];
    let current = [blocks[0]];
    for (let index = 1; index < blocks.length; index += 1) {
        const previous = blocks[index - 1];
        const gap = lines.slice(previous.end + 1, blocks[index].start);
        if (gap.every((line) => line.trim().length === 0)) {
            current.push(blocks[index]);
        } else {
            groups.push(current);
            current = [blocks[index]];
        }
    }
    groups.push(current);
    const edits = [];
    for (const group of groups) {
        if (group.length < 2) {
            continue;
        }
        const sorted = [...group].sort((left, right) => left.specifier.localeCompare(right.specifier));
        const seen = new Set();
        const kept = sorted.filter((block) => {
            if (seen.has(block.text)) {
                return false;
            }
            seen.add(block.text);
            return true;
        });
        if (kept.length === group.length && group.every((block, index) => block === sorted[index])) {
            continue;
        }
        const first = group[0];
        const last = group[group.length - 1];
        edits.push({
            range: { start: { line: first.start, character: 0 }, end: { line: last.end, character: lines[last.end].length } },
            newText: kept.map((block) => block.text).join("\n"),
        });
    }
    if (edits.length === 0) {
        return null;
    }
    return {
        title: "Organize imports",
        kind: "source.organizeImports",
        edit: { changes: { [document.uri]: edits } },
    };
}

export function buildQuickFixActions(document, diagnostics) {
    const actions = [];
    for (const diagnostic of diagnostics ?? []) {
        if (diagnostic.code === "unused-import") {
            const edit = removeUnusedImport(document, diagnostic);
            if (edit) {
                actions.push({
                    title: `Remove unused import`,
                    kind: "quickfix",
                    diagnostics: [diagnostic],
                    edit: { changes: { [document.uri]: [edit] } },
                });
            }
            continue;
        }
        if (diagnostic.code === "28040" || diagnostic.code === 28040) {
            const edit = wrapInTryCatch(document, diagnostic);
            if (edit) {
                actions.push({
                    title: "Wrap in try/catch",
                    kind: "quickfix",
                    diagnostics: [diagnostic],
                    edit: { changes: { [document.uri]: [edit] } },
                });
            }
            continue;
        }
        if (diagnostic.code === "struct-missing-build") {
            const edit = generateBuildMethod(document, diagnostic);
            if (edit) {
                actions.push({
                    title: "Add build() method",
                    kind: "quickfix",
                    diagnostics: [diagnostic],
                    edit: { changes: { [document.uri]: [edit] } },
                });
            }
        }
    }
    return actions;
}
