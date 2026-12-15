// Layout follows DevEco Studio's ArkTS defaults: 2-space indent, a 120 column
// right margin, one call per line for a method chain, braces forced on if/for/
// while/do, no alignment of wrapped parameters, blank lines kept up to two.
// Groups break only when they pass the right margin or already carry a trailing
// comma, and a trailing comma is never added to code that had none, matching
// DevEco's `Trailing comma: Keep`.
const DEFAULT_WIDTH = 120;
const MAX_BLANK_LINES = 2;
const SPACED_OPERATORS = new Set([
    "=", "+=", "-=", "*=", "/=", "==", "===", "!=", "!==", "=>", "?", "+", "-", "*", "/", "%",
    "&&", "||", "??", "<=", ">=", "&=", "|=", "^=", "**", "|", "&",
]);
const REGEX_AFTER_WORDS = new Set([
    "return", "typeof", "case", "in", "of", "new", "delete", "void", "throw", "do", "else", "yield", "await",
]);
const CONTINUATION_WORDS = new Set([
    "extends", "implements", "declare", "satisfies", "keyof", "override", "readonly", "abstract", "async",
]);
const DECLARATION_PREFIX = new Set([
    "export", "default", "declare", "abstract", "public", "private", "protected", "static", "readonly", "async", "override", "get", "set",
]);
const EXPRESSION_KEYWORDS = new Set([
    "return", "throw", "typeof", "void", "delete", "new", "await", "yield", "case", "in", "of", "keyof",
]);
const UNARY_KEYWORDS = new Set([
    "return", "typeof", "void", "delete", "new", "await", "yield", "throw", "case", "in", "of",
]);
const BLOCK_WORDS = new Set(["else", "try", "do", "finally", "struct", "class", "interface", "enum", "extension", "namespace"]);
const OBJECT_WORDS = new Set(["return", "of", "in", "throw", "typeof", "await", "yield", "new", "extends", "implements", "case", "default", "import", "export"]);
const STATEMENT_START = new Set([
    "import", "export", "let", "const", "var", "function", "class", "struct", "interface", "enum",
    "return", "if", "for", "while", "do", "switch", "break", "continue", "throw", "try", "async",
    "yield", "type", "declare", "namespace", "module", "public", "private", "protected", "static",
    "readonly", "get", "set", "abstract", "override", "case", "default",
]);
const SPACE_BEFORE_PAREN = new Set(["if", "for", "while", "switch", "catch", "with"]);
const CONTINUES = new Set([
    ".", "?.", ",", "(", "{", "[", "=", "==", "===", "!=", "!==", "=>", "?", ":", "?:",
    "+", "-", "*", "/", "%", "<", ">", "<=", ">=", "&&", "||", "??", "as", "is", "!",
    "+=", "-=", "*=", "/=", "&=", "|=", "...", "?.",
]);
const WORD = /^[A-Za-z_$][\w$]*$/u;
const NUMBER_SOURCE = String.raw`(?:0[xX][\da-fA-F_]+|0[bB][01_]+|0[oO][0-7_]+|(?:\d[\d_]*(?:\.(?:(?![A-Za-z_$])[\d_]*|(?=[eE][+-]?[\d_]+)))?|\.[\d_]+)(?:[eE][+-]?[\d_]+)?)n?`;
const NUMBER = new RegExp(`^${NUMBER_SOURCE}$`, "u");
const NUMBER_PATTERN = new RegExp(NUMBER_SOURCE, "uy");
const TOKEN_SOURCE = String.raw`${NUMBER_SOURCE}|[A-Za-z_$][\w$]*|===|!==|\.\.\.|\?\.|=>|==|!=|<=|>=|&&|\|\||\?\?|\?:|\+\+|--|[^\s]`;
const FIRST_TOKEN = new RegExp(String.raw`^(?:${TOKEN_SOURCE})`, "u");
const LAST_TOKEN = new RegExp(String.raw`(?:${TOKEN_SOURCE})$`, "u");

export function formatArkTS(source, options = {}) {
    if (!source) {
        return source;
    }
    const newline = source.includes("\r\n") ? "\r\n" : "\n";
    const endsWithNewline = source.endsWith("\n");
    const unit = options.insertSpaces === false ? "\t" : " ".repeat(tabSize(options));
    let text = printStatements(parseFile(tokenize(source)), unit, configFor(options));
    if (!text.endsWith("\n")) {
        text += "\n";
    }
    if (!endsWithNewline) {
        text = text.replace(/\n$/u, "");
    }
    return newline === "\n" ? text : text.replace(/\n/gu, newline);
}

export function formatArkTSRange(source, options, range) {
    const formatted = formatArkTS(source, options);
    const newline = source.includes("\r\n") ? "\r\n" : "\n";
    const sourceLines = source.replace(/\r\n/g, "\n").split("\n");
    const formattedLines = formatted.replace(/\r\n/g, "\n").split("\n");
    if (sourceLines.length !== formattedLines.length) {
        if (formatted === source) {
            return null;
        }
        const last = sourceLines.length - 1;
        return {
            range: {
                start: { line: 0, character: 0 },
                end: { line: last, character: sourceLines[last].length },
            },
            newText: formatted.replace(/\r\n/g, "\n").replace(/\n$/u, ""),
        };
    }
    const start = range.start.line;
    let end = range.end.line;
    if (range.end.character === 0 && end > start) {
        end -= 1;
    }
    end = Math.min(end, sourceLines.length - 1);
    if (start > end || start >= sourceLines.length) {
        return null;
    }
    const before = sourceLines.slice(start, end + 1).join("\n");
    const after = formattedLines.slice(start, end + 1).join("\n");
    if (before === after) {
        return null;
    }
    return {
        range: {
            start: { line: start, character: 0 },
            end: { line: end, character: sourceLines[end].length },
        },
        newText: after.split("\n").join(newline),
    };
}

function tabSize(options) {
    return Number.isInteger(options.tabSize) && options.tabSize > 0 ? options.tabSize : 2;
}

function tokenize(source) {
    const tokens = [];
    let index = 0;
    while (index < source.length) {
        const character = source[index];
        if (character === " " || character === "\t" || character === "\r") {
            index += 1;
            continue;
        }
        if (character === "\n") {
            let count = 0;
            while (index < source.length && (source[index] === "\n" || source[index] === "\r")) {
                if (source[index] === "\n") {
                    count += 1;
                }
                index += 1;
            }
            if (count >= 2) {
                tokens.push({ t: "blank" });
            }
            continue;
        }
        if (character === "/" && source[index + 1] === "/") {
            const end = source.indexOf("\n", index);
            const value = source.slice(index, end < 0 ? source.length : end).replace(/\s+$/u, "");
            tokens.push({ t: "comment", v: value, line: true });
            index = end < 0 ? source.length : end;
            continue;
        }
        if (character === "/" && source[index + 1] === "*") {
            const end = source.indexOf("*/", index + 2);
            const value = source.slice(index, end < 0 ? source.length : end + 2);
            tokens.push({ t: "comment", v: value, line: false, ownLine: atLineStart(source, index) });
            index = end < 0 ? source.length : end + 2;
            continue;
        }
        if (character === "/" && startsRegex(tokens)) {
            const regex = readRegex(source, index);
            tokens.push({ t: "tok", v: regex.value });
            index = regex.end;
            continue;
        }
        if (character === "'" || character === '"' || character === "`") {
            const text = readString(source, index);
            tokens.push({ t: "tok", v: text.value });
            index = text.end;
            continue;
        }
        if ((character >= "0" && character <= "9") || (character === "." && source[index + 1] >= "0" && source[index + 1] <= "9")) {
            const number = readNumber(source, index);
            if (number) {
                tokens.push({ t: "tok", v: number.value });
                index = number.end;
                continue;
            }
        }
        const operator = readOperator(source, index);
        if (operator) {
            tokens.push({ t: "tok", v: operator });
            index += operator.length;
            continue;
        }
        if (WORD.test(character)) {
            let end = index + 1;
            while (end < source.length && /[\w$]/u.test(source[end])) {
                end += 1;
            }
            tokens.push({ t: "tok", v: source.slice(index, end) });
            index = end;
            continue;
        }
        tokens.push({ t: "tok", v: character });
        index += 1;
    }
    return tokens;
}

function readNumber(source, start) {
    NUMBER_PATTERN.lastIndex = start;
    const result = NUMBER_PATTERN.exec(source);
    return result ? { value: result[0], end: start + result[0].length } : null;
}

function readString(source, start) {
    const quote = source[start];
    let index = start + 1;
    while (index < source.length) {
        if (source[index] === "\\") {
            index += 2;
            continue;
        }
        if (quote === "`" && source[index] === "$" && source[index + 1] === "{") {
            const nested = readBalanced(source, index + 1);
            index = nested;
            continue;
        }
        if (source[index] === quote) {
            return { value: source.slice(start, index + 1), end: index + 1 };
        }
        index += 1;
    }
    return { value: source.slice(start), end: source.length };
}

function readBalanced(source, start) {
    let depth = 0;
    let index = start;
    while (index < source.length) {
        const character = source[index];
        if (character === "'" || character === '"' || character === "`") {
            index = readString(source, index).end;
            continue;
        }
        if (character === "{") {
            depth += 1;
        }
        if (character === "}") {
            depth -= 1;
            if (depth === 0) {
                return index + 1;
            }
        }
        index += 1;
    }
    return source.length;
}

function atLineStart(source, index) {
    let cursor = index - 1;
    while (cursor >= 0 && (source[cursor] === " " || source[cursor] === "\t" || source[cursor] === "\r")) {
        cursor -= 1;
    }
    return cursor < 0 || source[cursor] === "\n";
}

function startsRegex(tokens) {
    const previous = tokens[tokens.length - 1];
    if (!previous) {
        return true;
    }
    if (previous.t !== "tok") {
        return true;
    }
    const value = previous.v;
    if (value === ")" || value === "]" || value === "}" || value === "++" || value === "--") {
        return false;
    }
    if (NUMBER.test(value) || value.startsWith("'") || value.startsWith('"') || value.startsWith("`")) {
        return false;
    }
    if (WORD.test(value)) {
        return REGEX_AFTER_WORDS.has(value);
    }
    return true;
}

function readRegex(source, start) {
    let index = start + 1;
    let inClass = false;
    while (index < source.length) {
        const character = source[index];
        if (character === "\\") {
            index += 2;
            continue;
        }
        if (character === "[") {
            inClass = true;
        } else if (character === "]") {
            inClass = false;
        } else if (character === "/" && !inClass) {
            index += 1;
            break;
        } else if (character === "\n") {
            break;
        }
        index += 1;
    }
    while (index < source.length && /[a-z]/iu.test(source[index])) {
        index += 1;
    }
    return { value: source.slice(start, index), end: index };
}

function readOperator(source, index) {
    const three = source.slice(index, index + 3);
    if (three === "===" || three === "!==" || three === "..." || three === "?.") {
        return three;
    }
    const two = source.slice(index, index + 2);
    if (["=>", "==", "!=", "<=", ">=", "&&", "||", "??", "+=", "-=", "*=", "/=", "?:", "++", "--", "?.", ".."].includes(two)) {
        return two;
    }
    return "";
}

function parseFile(tokens) {
    const parsed = parseNodes(tokens, 0, null, false);
    return splitStatements(parsed.items[0] ?? []);
}

function parseNodes(tokens, index, closer, splitCommas) {
    const items = [[]];
    const push = (node) => items[items.length - 1].push(node);
    while (index < tokens.length) {
        const token = tokens[index];
        if (closer && token.t === "tok" && token.v === closer) {
            let trailingComma = false;
            if (splitCommas && items[items.length - 1].length === 0 && items.length > 1) {
                items.pop();
                trailingComma = true;
            }
            return { items, trailingComma, index };
        }
        if (splitCommas && token.t === "tok" && token.v === ",") {
            items.push([]);
            index += 1;
            continue;
        }
        if (token.t === "blank" || token.t === "comment") {
            push(token);
            index += 1;
            continue;
        }
        if (token.v === "(" || token.v === "{" || token.v === "[") {
            const open = token.v;
            const close = open === "(" ? ")" : open === "{" ? "}" : "]";
            if (open === "{" && isBlockOpen(lastSignificant(items[items.length - 1]))) {
                const inner = parseNodes(tokens, index + 1, "}", false);
                push({ t: "block", body: splitStatements(inner.items[0] ?? []) });
                index = inner.index + 1;
                continue;
            }
            const inner = parseNodes(tokens, index + 1, close, true);
            push({
                t: "group",
                open,
                close,
                items: inner.items,
                trailingComma: inner.trailingComma,
            });
            index = inner.index + 1;
            continue;
        }
        push({ t: "tok", v: token.v });
        index += 1;
    }
    return { items, trailingComma: false, index };
}

function isBlockOpen(previous) {
    if (!previous) {
        return false;
    }
    if (previous.t === "group" && previous.close === ")") {
        return true;
    }
    if (previous.t !== "tok") {
        return false;
    }
    if (previous.v === ")" || previous.v === "=>" || BLOCK_WORDS.has(previous.v)) {
        return true;
    }
    if (OBJECT_WORDS.has(previous.v)) {
        return false;
    }
    return WORD.test(previous.v);
}

function splitStatements(nodes) {
    const statements = [];
    let current = [];
    const flush = () => {
        if (current.length > 0) {
            statements.push(current);
            current = [];
        }
    };
    for (let index = 0; index < nodes.length; index += 1) {
        const node = nodes[index];
        if (node.t === "blank") {
            const next = nodes.slice(index + 1).find((item) => item.t !== "blank");
            if (next?.t === "tok" && (next.v === "." || next.v === "?.")) {
                continue;
            }
            flush();
            statements.push([node]);
            continue;
        }
        if (node.t === "comment" && (node.line || node.ownLine)) {
            const next = nextSignificant(nodes, index + 1);
            if (next && next.t === "tok" && (next.v === "." || next.v === "?.")) {
                current.push(node);
                continue;
            }
            flush();
            statements.push([node]);
            continue;
        }
        if (current.length > 0 && startsStatement(node, current)) {
            flush();
        }
        current.push(node);
        if (node.t === "tok" && node.v === ";") {
            flush();
        }
    }
    flush();
    return statements;
}

function startsStatement(node, current) {
    if (node.t === "tok" && node.v === "@") {
        return true;
    }
    if (node.t !== "tok") {
        return false;
    }
    if (node.v === "else" || node.v === "catch" || node.v === "finally") {
        return !current.some((item) => item.t === "block");
    }
    if (node.v === "while" && current[0]?.v === "do") {
        return false;
    }
    if (node.v === "from" || node.v === "as" || node.v === "is") {
        return false;
    }
    const previous = lastSignificant(current);
    if (decoratorPreamble(current) && isDecoratorContinuation(current, previous, node)) {
        return false;
    }
    if (previous?.t === "tok" && previous.v === "do" && current.length === 1) {
        return true;
    }
    if (previous?.t === "tok" && previous.v === ":" && hasCaseLabel(current) && (STATEMENT_START.has(node.v) || WORD.test(node.v))) {
        return true;
    }
    if (!previous || previous.t === "tok" && CONTINUES.has(previous.v)) {
        return false;
    }
    if (previous.t === "tok" && previous.v === "@") {
        return false;
    }
    if (CONTINUATION_WORDS.has(node.v)) {
        return false;
    }
    if (previous.t === "tok" && DECLARATION_PREFIX.has(previous.v)) {
        return false;
    }
    if (previous.t === "tok" && previous.v === "else") {
        return node.v !== "if";
    }
    if (previous.t === "tok" && previous.v === "do") {
        return true;
    }
    if (STATEMENT_START.has(node.v)) {
        return true;
    }
    if (WORD.test(node.v) && expressionEnded(previous)) {
        return true;
    }
    return false;
}

function decoratorPreamble(current) {
    return current.length === 2 && current[0]?.t === "tok" && current[0].v === "@"
        && current[1]?.t === "tok" && WORD.test(current[1].v);
}

function isDecoratorContinuation(current, previous, node) {
    if (!current.some((item) => item.t === "tok" && item.v === "@") || STATEMENT_START.has(node.v)) {
        return false;
    }
    if (decoratorPreamble(current)) {
        return true;
    }
    if (current.some((item) => item.t === "tok" && item.v === "=")) {
        return false;
    }
    const colon = current.findLastIndex((item) => item.t === "tok" && item.v === ":");
    if (colon < 0) {
        return false;
    }
    return current[colon + 1] === previous;
}

function nextSignificant(nodes, start) {
    for (let index = start; index < nodes.length; index += 1) {
        const node = nodes[index];
        if (node.t === "blank" || node.t === "comment") {
            continue;
        }
        return node;
    }
    return null;
}

function hasCaseLabel(nodes) {
    const first = nodes.find((node) => node.t === "tok");
    return first?.v === "case" || first?.v === "default";
}

function expressionEnded(node) {
    if (node.t === "group" || node.t === "block") {
        return true;
    }
    if (node.t !== "tok") {
        return false;
    }
    if (node.v === ")" || node.v === "]" || node.v === "}" || NUMBER.test(node.v)) {
        return true;
    }
    if (node.v.startsWith("'") || node.v.startsWith('"') || node.v.startsWith("`")) {
        return true;
    }
    if (WORD.test(node.v) && !STATEMENT_START.has(node.v) && !BLOCK_WORDS.has(node.v) && !OBJECT_WORDS.has(node.v)) {
        return node.v !== "as" && node.v !== "from" && node.v !== "is";
    }
    return false;
}

function lastSignificant(nodes) {
    for (let index = nodes.length - 1; index >= 0; index -= 1) {
        const node = nodes[index];
        if (node.t === "blank" || node.t === "comment") {
            continue;
        }
        return node;
    }
    return null;
}

function printStatements(statements, unit, config) {
    let text = "";
    let pendingBlankLines = 0;
    for (let index = 0; index < statements.length; index += 1) {
        const statement = statements[index];
        if (isBlank(statement)) {
            pendingBlankLines = Math.min(pendingBlankLines + 1, MAX_BLANK_LINES);
            continue;
        }
        if (text && pendingBlankLines > 0) {
            text += "\n".repeat(pendingBlankLines);
        }
        pendingBlankLines = 0;
        const following = statements[index + 1];
        if (isHeaderOnly(statement) && following && !isBlank(following)) {
            if (config.forceBraces) {
                const printed = printConditional(statements, index, 0, unit, config);
                text += `${printed.text}\n`;
                index = printed.index - 1;
            } else {
                text += `${renderStatement(statement, 0, unit, config)}\n`;
                text += `${renderStatement(following, 1, unit, config)}\n`;
                index += 1;
            }
            continue;
        }
        text += `${renderStatement(statement, 0, unit, config)}\n`;
    }
    return text;
}

function isBlank(statement) {
    return statement.length === 1 && statement[0].t === "blank";
}

function configFor(options) {
    return {
        width: positiveInt(options.lineWidth) ?? positiveInt(options.printWidth) ?? DEFAULT_WIDTH,
        forceBraces: options.forceBraces !== false,
    };
}

function positiveInt(value) {
    return Number.isInteger(value) && value > 0 ? value : null;
}

function reindentBlockComment(text, indent) {
    const lines = text.split("\n");
    if (lines.length === 1) {
        return text;
    }
    const rest = lines.slice(1).map((line) => {
        const trimmed = line.trim();
        if (!trimmed) {
            return "";
        }
        return trimmed.startsWith("*") ? `${indent} ${trimmed}` : `${indent}${trimmed}`;
    });
    return [lines[0], ...rest].join("\n");
}

function commentText(node) {
    if (!node.line) {
        return node.v;
    }
    const body = node.v.slice(2);
    if (!body || /^\s|^\/|^!/u.test(body)) {
        return node.v;
    }
    return `// ${body}`;
}

function renderStatement(nodes, level, unit, config) {
    const ctx = {
        out: unit.repeat(level),
        col: unit.length * level,
        level,
        lineLevel: level,
        unit,
        config,
        lastClosed: null,
        lastLevel: level,
        chainLevel: null,
        brokenChain: false,
        ternary: false,
        continuationLevel: null,
    };
    printNodes(nodes, ctx);
    return ctx.out.replace(/[ \t]+$/gmu, "");
}

function printNodes(nodes, ctx) {
    for (let index = 0; index < nodes.length; index += 1) {
        const node = nodes[index];
        if (node.t === "blank") {
            continue;
        }
        if (node.t === "comment") {
            const text = node.line ? commentText(node) : reindentBlockComment(node.v, ctx.unit.repeat(ctx.lineLevel));
            appendText(ctx, text, tokenValue(nodes[index + 1]));
            if (node.line && index < nodes.length - 1) {
                if (ctx.continuationLevel === null) {
                    ctx.continuationLevel = ctx.col > ctx.unit.length * ctx.lineLevel ? ctx.lineLevel + 1 : ctx.lineLevel;
                }
                newline(ctx, ctx.continuationLevel);
            }
            continue;
        }
        if (node.t === "block") {
            const level = ctx.lineLevel;
            appendText(ctx, printBlock(node, level, ctx));
            ctx.lineLevel = level;
            ctx.lastClosed = "block";
            ctx.lastLevel = level;
            continue;
        }
        if (node.t === "tok" && (node.v === "." || node.v === "?.") && isDotCall(nodes, index)
            && (ctx.lastClosed === "call" || ctx.lastClosed === "block")) {
            const multiline = ctx.out.includes("\n");
            const room = ctx.col + flatTailLength(nodes.slice(index)) > ctx.config.width;
            if (ctx.brokenChain || multiline || room) {
                if (ctx.chainLevel === null) {
                    ctx.chainLevel = ctx.lastClosed === "block" ? ctx.lastLevel : ctx.lastLevel + 1;
                }
                if (isFreshLine(ctx)) {
                    ctx.out = ctx.out.replace(/[ \t]*$/u, ctx.unit.repeat(ctx.chainLevel));
                    ctx.col = ctx.unit.length * ctx.chainLevel;
                    ctx.lineLevel = ctx.chainLevel;
                } else {
                    newline(ctx, ctx.chainLevel);
                }
                ctx.brokenChain = true;
            }
            ctx.lastClosed = null;
            appendText(ctx, node.v, tokenValue(nodes[index + 1]));
            continue;
        }
        if (node.t === "group") {
            const level = ctx.lineLevel;
            appendText(ctx, printGroup(node, ctx, level), tokenValue(nodes[index + 1]));
            ctx.lineLevel = level;
            ctx.lastClosed = node.close === ")" ? "call" : null;
            ctx.lastLevel = level;
            continue;
        }
        if (node.v === ":" && ctx.ternary) {
            ctx.ternary = false;
            write(ctx, " :");
            continue;
        }
        appendText(ctx, node.v, tokenValue(nodes[index + 1]));
        if (node.v === "?") {
            ctx.ternary = true;
        }
        if (node.v === "." || node.v === "?.") {
            ctx.lastClosed = null;
        }
    }
}

function isDotCall(nodes, index) {
    const member = nodes[index + 1];
    const args = nodes[index + 2];
    return member?.t === "tok" && WORD.test(member.v) && args?.t === "group" && args.open === "(";
}

function printBlock(block, level, ctx) {
    const { unit, config } = ctx;
    let text = " {";
    let caseExtra = 0;
    let pendingBlankLines = 0;
    for (let index = 0; index < block.body.length; index += 1) {
        const statement = block.body[index];
        if (isBlank(statement)) {
            pendingBlankLines = Math.min(pendingBlankLines + 1, MAX_BLANK_LINES);
            continue;
        }
        const caseLine = startsCase(statement);
        const extra = caseLine ? 0 : caseExtra;
        if (caseLine) {
            caseExtra = 1;
        }
        const bodyLevel = level + 1 + extra;
        if (pendingBlankLines > 0) {
            text += "\n".repeat(pendingBlankLines);
        }
        pendingBlankLines = 0;
        const following = block.body[index + 1];
        if (following && firstWord(statement) === "else" && text.endsWith("}")) {
            if (startsWithIf(following) && isHeaderOnly(following)) {
                text += ` else ${renderStatement(following, bodyLevel, unit, config).trimStart()}`;
                const braced = bracedBody(block.body, index + 2, bodyLevel, unit, config);
                text += braced.text;
                index = braced.index - 1;
                continue;
            }
            text += " else";
            const braced = bracedBody(block.body, index + 1, bodyLevel, unit, config);
            text += braced.text;
            index = braced.index - 1;
            continue;
        }
        if (!config.forceBraces && isHeaderOnly(statement) && following && !isBlank(following)) {
            text += `\n${renderStatement(statement, bodyLevel, unit, config)}`;
            text += `\n${renderStatement(following, bodyLevel + 1, unit, config)}`;
            index += 1;
            continue;
        }
        if (config.forceBraces && isHeaderOnly(statement) && following && !isBlank(following)) {
            const printed = printConditional(block.body, index, bodyLevel, unit, config);
            text += `\n${printed.text}`;
            index = printed.index - 1;
            continue;
        }
        text += `\n${renderStatement(statement, bodyLevel, unit, config)}`;
    }
    return `${text}\n${unit.repeat(level)}}`;
}


function printConditional(statements, index, level, unit, config) {
    const head = firstWord(statements[index]);
    let text = renderStatement(statements[index], level, unit, config);
    let body = bracedBody(statements, index + 1, level, unit, config);
    text += body.text;
    let next = body.index;
    if (head === "do") {
        const tail = statements[next];
        if (tail && !isBlank(tail) && firstWord(tail) === "while") {
            text += ` ${renderStatement(tail, level, unit, config).trimStart()}`;
            next += 1;
        }
        return { text, index: next };
    }
    while (next < statements.length) {
        const link = statements[next];
        if (!link || isBlank(link) || firstWord(link) !== "else") {
            break;
        }
        if (link.length === 1) {
            text += " else";
        } else {
            text += ` ${renderStatement(link, level, unit, config).trimStart()}`;
        }
        body = bracedBody(statements, next + 1, level, unit, config);
        text += body.text;
        next = body.index;
    }
    return { text, index: next };
}

function bracedBody(statements, index, level, unit, config) {
    const statement = statements[index];
    if (!statement || isBlank(statement)) {
        return { text: " {}", index: index + 1 };
    }
    if (statement.length === 1 && statement[0].t === "block") {
        return { text: renderStatement(statement, level, unit, config), index: index + 1 };
    }
    if (config.forceBraces && isHeaderOnly(statement)) {
        const inner = printConditional(statements, index, level + 1, unit, config);
        return { text: ` {\n${inner.text}\n${unit.repeat(level)}}`, index: inner.index };
    }
    return { text: ` {\n${renderStatement(statement, level + 1, unit, config)}\n${unit.repeat(level)}}`, index: index + 1 };
}

function firstWord(statement) {
    const node = statement.find((item) => item.t === "tok");
    return node?.v ?? "";
}

function startsCase(statement) {
    const head = firstWord(statement);
    return head === "case" || head === "default";
}

function startsElseIf(statement) {
    return firstWord(statement) === "else";
}

function startsWithIf(statement) {
    return firstWord(statement) === "if";
}

function isHeaderOnly(statement) {
    const head = firstWord(statement);
    if (!["if", "for", "while", "else", "do"].includes(head)) {
        return false;
    }
    return !statement.some((node) => node.t === "block");
}

function printGroup(group, ctx, level) {
    const flat = flatGroup(group);
    if (flat !== null && !group.trailingComma && ctx.col + flat.length <= ctx.config.width) {
        return flat;
    }
    if (group.items.length === 0) {
        return group.open + group.close;
    }
    const closing = groupEndsWithLineComment(group) ? `\n${ctx.unit.repeat(level)}` : "";
    if (group.items.length === 1 && !group.trailingComma) {
        const inner = renderStatement(group.items[0], level, ctx.unit, ctx.config).trimStart();
        return `${group.open}${inner}${closing}${group.close}`;
    }
    if (!group.trailingComma && group.items.some(containsBlock)) {
        const inline = inlineGroupText(group, level, ctx);
        if (ctx.col + inline.prefix <= ctx.config.width) {
            return inline.text;
        }
    }
    const itemLevel = level + 1;
    let text = group.open;
    for (let index = 0; index < group.items.length; index += 1) {
        const item = renderStatement(group.items[index], itemLevel, ctx.unit, ctx.config).trimStart();
        const comma = index < group.items.length - 1 || group.trailingComma ? "," : "";
        text += `\n${ctx.unit.repeat(itemLevel)}${item}${comma}`;
    }
    text += `${closing}\n${ctx.unit.repeat(level)}${group.close}`;
    return text;
}

function flatGroup(group) {
    if (group.items.some((item) => containsBlock(item) || hasComment(item))) {
        return null;
    }
    const parts = group.items.map((item) => flatNodes(item)).filter((part) => part !== null);
    if (parts.length !== group.items.length) {
        return null;
    }
    const inner = parts.join(", ");
    if (!inner) {
        return group.open + group.close;
    }
    if (group.open === "{") {
        return `{ ${inner} }`;
    }
    return group.open + inner + group.close;
}

function inlineGroupText(group, level, ctx) {
    const parts = group.items.map((item) => renderStatement(item, level, ctx.unit, ctx.config).trimStart());
    const body = parts.join(", ");
    const text = group.open === "{" ? `{ ${body} }` : `${group.open}${body}${group.close}`;
    const newline = text.indexOf("\n");
    const prefix = newline < 0 ? text.length : newline;
    return { text, prefix };
}

function isFreshLine(ctx) {
    const lastBreak = ctx.out.lastIndexOf("\n");
    return ctx.out.slice(lastBreak + 1).trim() === "";
}

function groupEndsWithLineComment(group) {
    const item = group.items[group.items.length - 1];
    const last = item?.[item.length - 1];
    return Boolean(last && last.t === "comment" && last.line);
}

function flatTailLength(nodes) {
    let text = "";
    for (let index = 0; index < nodes.length; index += 1) {
        const node = nodes[index];
        if (node.t === "blank") {
            continue;
        }
        if (node.t === "comment" || node.t === "block") {
            return text.length + 2;
        }
        if (node.t === "group") {
            const flat = flatGroup(node);
            if (flat === null) {
                return Number.POSITIVE_INFINITY;
            }
            text = joinText(text, flat, tokenValue(nodes[index + 1]));
            continue;
        }
        text = joinText(text, node.v, tokenValue(nodes[index + 1]));
    }
    return text.length;
}

function flatNodes(nodes) {
    let text = "";
    for (let index = 0; index < nodes.length; index += 1) {
        const node = nodes[index];
        if (node.t === "blank") {
            continue;
        }
        if (node.t === "comment" || node.t === "block") {
            return null;
        }
        const following = tokenValue(nodes[index + 1]);
        if (node.t === "group") {
            const flat = flatGroup(node);
            if (flat === null) {
                return null;
            }
            text = joinText(text, flat, following);
            continue;
        }
        text = joinText(text, node.v, following);
    }
    return text;
}

function containsBlock(nodes) {
    return nodes.some((node) => node.t === "block" || node.t === "group" && node.items.some(containsBlock));
}

function hasComment(nodes) {
    return nodes.some((node) => node.t === "comment" || node.t === "group" && node.items.some(hasComment));
}

function tokenValue(node) {
    if (!node) {
        return "";
    }
    if (node.t === "tok") {
        return node.v;
    }
    if (node.t === "group") {
        return node.open;
    }
    if (node.t === "block") {
        return "{";
    }
    return "";
}

function joinText(left, right, following) {
    if (!left) {
        return right;
    }
    if (!right) {
        return left;
    }
    if (/\s$/u.test(left) || /^\s/u.test(right)) {
        return left + right;
    }
    return left + (spaceBetween(lastToken(left), firstToken(right), following) ? " " : "") + right;
}

function lastToken(text) {
    const match = text.match(LAST_TOKEN);
    return match ? match[0] : "";
}

function spaceBetween(previous, next, following, beforePrevious = "") {
    if (!previous || !next) {
        return false;
    }
    if (previous === "=>" || next === "=>") {
        return true;
    }
    if (next === "(" && SPACE_BEFORE_PAREN.has(previous)) {
        return true;
    }
    if (previous === "@") {
        return false;
    }
    if (next === "*" && (previous === "function" || previous === "yield")) {
        return false;
    }
    if (next === "!") {
        return !(WORD.test(previous) || previous === ")" || previous === "]" || previous === "}");
    }
    if (previous === ";") {
        return true;
    }
    if (next === ":" || next === "?:") {
        return false;
    }
    if (previous === ":" || previous === "?:") {
        return true;
    }
    if (SPACED_OPERATORS.has(next) && next !== "*" && next !== "|" && next !== "&") {
        return true;
    }
    if (next === "." && /^\d[\d_]*$/u.test(previous)) {
        // A decimal integer followed by "." would be read as a decimal point
        // (for example, "1 .toString()" would become the invalid "1.toString()").
        return true;
    }
    if (next === "." || next === "?." || previous === "." || previous === "?.") {
        return false;
    }
    if (next === ")" || next === "]" || previous === "(" || previous === "[") {
        return false;
    }
    if (next === "(") {
        return SPACED_OPERATORS.has(previous) || EXPRESSION_KEYWORDS.has(previous);
    }
    if (next === "[") {
        return SPACED_OPERATORS.has(previous) || EXPRESSION_KEYWORDS.has(previous) || previous === ",";
    }
    if (next === "{") {
        return WORD.test(previous) || previous === ")" || previous === "]" || previous === "=>" || previous === ","
            || SPACED_OPERATORS.has(previous) || EXPRESSION_KEYWORDS.has(previous) || previous === ":";
    }
    if (previous === "}") {
        return WORD.test(next) || NUMBER.test(next) || next.startsWith("'") || next.startsWith('"') || next.startsWith("`");
    }
    if (previous === ")" || previous === "]") {
        return WORD.test(next) || NUMBER.test(next) || next.startsWith("'") || next.startsWith('"') || next.startsWith("`");
    }
    if (next === "}") {
        return true;
    }
    if (previous === "{") {
        return true;
    }
    if ((previous === "-" || previous === "+") && isUnaryPosition(beforePrevious)) {
        return false;
    }
    if (next === "<" || next === ">" || next === "<=" || next === ">=") {
        return angleBefore(previous, next, following);
    }
    if (previous === "<" || previous === ">" || previous === "<=" || previous === ">=") {
        return angleAfter(previous, next, beforePrevious);
    }
    if (SPACED_OPERATORS.has(previous) || SPACED_OPERATORS.has(next)) {
        return true;
    }
    if (previous === ",") {
        return true;
    }
    if (WORD.test(previous) && (WORD.test(next) || NUMBER.test(next) || next.startsWith("'") || next.startsWith('"') || next.startsWith("`"))) {
        return true;
    }
    return false;
}

function angleBefore(previous, operator, following) {
    if (NUMBER.test(previous) || NUMBER.test(following)) {
        return true;
    }
    if (operator === "<") {
        return !looksGeneric(previous, following);
    }
    if (["(", "[", "{", ",", ">", ")", "]", "}", ";", ".", ":", "=", "|", "&"].includes(following)) {
        return false;
    }
    return true;
}

function angleAfter(operator, next, beforePrevious) {
    if (operator === "<") {
        return !looksGeneric(beforePrevious, next);
    }
    if (["(", "[", "{", ",", ">", ")", "]", "}", ";", ".", ":", "="].includes(next)) {
        return false;
    }
    return true;
}

function looksGeneric(previous, following) {
    if (!WORD.test(following)) {
        return false;
    }
    if (previous && !WORD.test(previous)) {
        return false;
    }
    return /^[A-Z]/u.test(following) || Boolean(previous) && /^[A-Z]/u.test(previous);
}

function appendText(ctx, text, following = "") {
    if (!text) {
        return;
    }
    if (text.startsWith("\n") || text.startsWith(" ")) {
        write(ctx, text);
        return;
    }
    const previous = lastToken(ctx.out);
    const beforePrevious = previous ? lastToken(ctx.out.slice(0, ctx.out.length - previous.length).trimEnd()) : "";
    const separator = spaceBetween(previous, firstToken(text), following, beforePrevious) ? " " : "";
    write(ctx, separator + text);
}

function isUnaryPosition(before) {
    if (!before) {
        return true;
    }
    if (UNARY_KEYWORDS.has(before)) {
        return true;
    }
    return !WORD.test(before) && !NUMBER.test(before) && !/["'`\])}]$/u.test(before);
}

function firstToken(text) {
    const match = text.match(FIRST_TOKEN);
    return match ? match[0] : "";
}

function write(ctx, text) {
    ctx.out += text;
    const breakAt = text.lastIndexOf("\n");
    ctx.col = breakAt >= 0 ? text.length - breakAt - 1 : ctx.col + text.length;
}

function newline(ctx, level) {
    ctx.out += `\n${ctx.unit.repeat(level)}`;
    ctx.col = ctx.unit.length * level;
    ctx.lineLevel = level;
}
