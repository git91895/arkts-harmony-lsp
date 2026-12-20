// JSON5 reader for Harmony config files. It keeps `//` and `/*` inside strings
// so URLs stay intact, and it accepts comments, trailing commas, unquoted keys,
// and single-quoted strings.

export function parseJson5(text) {
    const parser = new Json5Parser(String(text ?? ""));
    const value = parser.parseValue();
    parser.skip();
    if (!parser.eof()) {
        throw new SyntaxError(`Unexpected trailing content in JSON5 at position ${parser.index}`);
    }
    return value;
}

export function parseJson5Tree(text) {
    const parser = new Json5Parser(String(text ?? ""));
    const node = parser.parseNode();
    parser.skip();
    if (!parser.eof()) {
        throw new SyntaxError(`Unexpected trailing content in JSON5 at position ${parser.index}`);
    }
    return node;
}

class Json5Parser {
    constructor(text) {
        this.text = text;
        this.index = 0;
    }

    eof() {
        return this.index >= this.text.length;
    }

    peek() {
        return this.text[this.index];
    }

    skip() {
        while (!this.eof()) {
            const current = this.peek();
            if (current === " " || current === "\t" || current === "\n" || current === "\r"
                || current === "\f" || current === "\v" || current === "\u00a0" || current === "\ufeff") {
                this.index += 1;
                continue;
            }
            if (current === "/" && this.text[this.index + 1] === "/") {
                this.index += 2;
                while (!this.eof() && this.peek() !== "\n") {
                    this.index += 1;
                }
                continue;
            }
            if (current === "/" && this.text[this.index + 1] === "*") {
                this.index += 2;
                while (!this.eof() && !(this.peek() === "*" && this.text[this.index + 1] === "/")) {
                    this.index += 1;
                }
                if (this.eof()) {
                    throw new SyntaxError("Unterminated block comment in JSON5");
                }
                this.index += 2;
                continue;
            }
            break;
        }
    }

    parseValue() {
        this.skip();
        if (this.eof()) {
            throw new SyntaxError("Unexpected end of JSON5 input");
        }
        const current = this.peek();
        if (current === "{") {
            return this.parseObject();
        }
        if (current === "[") {
            return this.parseArray();
        }
        if (current === "\"" || current === "'") {
            return this.parseString();
        }
        if (current === "-" || current === "+" || current === "." || (current >= "0" && current <= "9")) {
            return this.parseNumber();
        }
        const ident = this.parseIdentifier();
        if (ident === "true") {
            return true;
        }
        if (ident === "false") {
            return false;
        }
        if (ident === "null") {
            return null;
        }
        if (ident === "Infinity") {
            return Infinity;
        }
        if (ident === "NaN") {
            return NaN;
        }
        throw new SyntaxError(`Unexpected token '${ident}' in JSON5 at position ${this.index}`);
    }

    parseNode() {
        this.skip();
        if (this.eof()) {
            throw new SyntaxError("Unexpected end of JSON5 input");
        }
        const start = this.index;
        const current = this.peek();
        if (current === "{") {
            return this.parseObjectNode(start);
        }
        if (current === "[") {
            return this.parseArrayNode(start);
        }
        const value = this.parseValue();
        return { type: json5LeafType(value), start, end: this.index, value };
    }

    parseObjectNode(start) {
        this.index += 1;
        const properties = [];
        this.skip();
        if (this.peek() === "}") {
            this.index += 1;
            return { type: "object", start, end: this.index, properties };
        }
        while (!this.eof()) {
            this.skip();
            const keyStart = this.index;
            const key = this.peek() === "\"" || this.peek() === "'"
                ? this.parseString()
                : this.parseIdentifier();
            if (!key) {
                throw new SyntaxError(`Expected object key in JSON5 at position ${this.index}`);
            }
            const keyEnd = this.index;
            this.skip();
            if (this.peek() !== ":") {
                throw new SyntaxError(`Expected ':' in JSON5 at position ${this.index}`);
            }
            this.index += 1;
            properties.push({ key, keyStart, keyEnd, value: this.parseNode() });
            this.skip();
            if (this.peek() === ",") {
                this.index += 1;
                this.skip();
                if (this.peek() === "}") {
                    this.index += 1;
                    return { type: "object", start, end: this.index, properties };
                }
                continue;
            }
            if (this.peek() === "}") {
                this.index += 1;
                return { type: "object", start, end: this.index, properties };
            }
            throw new SyntaxError(`Expected ',' or '}' in JSON5 at position ${this.index}`);
        }
        throw new SyntaxError("Unterminated object in JSON5");
    }

    parseArrayNode(start) {
        this.index += 1;
        const items = [];
        this.skip();
        if (this.peek() === "]") {
            this.index += 1;
            return { type: "array", start, end: this.index, items };
        }
        while (!this.eof()) {
            items.push(this.parseNode());
            this.skip();
            if (this.peek() === ",") {
                this.index += 1;
                this.skip();
                if (this.peek() === "]") {
                    this.index += 1;
                    return { type: "array", start, end: this.index, items };
                }
                continue;
            }
            if (this.peek() === "]") {
                this.index += 1;
                return { type: "array", start, end: this.index, items };
            }
            throw new SyntaxError(`Expected ',' or ']' in JSON5 at position ${this.index}`);
        }
        throw new SyntaxError("Unterminated array in JSON5");
    }

    parseObject() {
        this.index += 1;
        const result = {};
        this.skip();
        if (this.peek() === "}") {
            this.index += 1;
            return result;
        }
        while (!this.eof()) {
            this.skip();
            const key = this.peek() === "\"" || this.peek() === "'"
                ? this.parseString()
                : this.parseIdentifier();
            if (!key) {
                throw new SyntaxError(`Expected object key in JSON5 at position ${this.index}`);
            }
            this.skip();
            if (this.peek() !== ":") {
                throw new SyntaxError(`Expected ':' in JSON5 at position ${this.index}`);
            }
            this.index += 1;
            result[key] = this.parseValue();
            this.skip();
            if (this.peek() === ",") {
                this.index += 1;
                this.skip();
                if (this.peek() === "}") {
                    this.index += 1;
                    return result;
                }
                continue;
            }
            if (this.peek() === "}") {
                this.index += 1;
                return result;
            }
            throw new SyntaxError(`Expected ',' or '}' in JSON5 at position ${this.index}`);
        }
        throw new SyntaxError("Unterminated object in JSON5");
    }

    parseArray() {
        this.index += 1;
        const result = [];
        this.skip();
        if (this.peek() === "]") {
            this.index += 1;
            return result;
        }
        while (!this.eof()) {
            result.push(this.parseValue());
            this.skip();
            if (this.peek() === ",") {
                this.index += 1;
                this.skip();
                if (this.peek() === "]") {
                    this.index += 1;
                    return result;
                }
                continue;
            }
            if (this.peek() === "]") {
                this.index += 1;
                return result;
            }
            throw new SyntaxError(`Expected ',' or ']' in JSON5 at position ${this.index}`);
        }
        throw new SyntaxError("Unterminated array in JSON5");
    }

    parseString() {
        const quote = this.peek();
        this.index += 1;
        let value = "";
        while (!this.eof()) {
            const current = this.peek();
            if (current === quote) {
                this.index += 1;
                return value;
            }
            if (current === "\n" || current === "\r") {
                throw new SyntaxError("Bad control character in string literal in JSON5");
            }
            if (current === "\\") {
                value += this.parseEscape();
                continue;
            }
            value += current;
            this.index += 1;
        }
        throw new SyntaxError("Unterminated string in JSON5");
    }

    parseEscape() {
        this.index += 1;
        if (this.eof()) {
            throw new SyntaxError("Unterminated escape in JSON5 string");
        }
        const current = this.peek();
        this.index += 1;
        if (current === "\n") {
            return "";
        }
        if (current === "\r") {
            if (this.peek() === "\n") {
                this.index += 1;
            }
            return "";
        }
        const simple = {
            "\"": "\"",
            "'": "'",
            "\\": "\\",
            "/": "/",
            b: "\b",
            f: "\f",
            n: "\n",
            r: "\r",
            t: "\t",
            v: "\v",
            0: "\0",
        };
        if (Object.prototype.hasOwnProperty.call(simple, current)) {
            return simple[current];
        }
        if (current === "u") {
            const hex = this.text.slice(this.index, this.index + 4);
            if (!/^[0-9a-fA-F]{4}$/u.test(hex)) {
                throw new SyntaxError("Invalid Unicode escape in JSON5 string");
            }
            this.index += 4;
            return String.fromCharCode(Number.parseInt(hex, 16));
        }
        if (current === "x") {
            const hex = this.text.slice(this.index, this.index + 2);
            if (!/^[0-9a-fA-F]{2}$/u.test(hex)) {
                throw new SyntaxError("Invalid hex escape in JSON5 string");
            }
            this.index += 2;
            return String.fromCharCode(Number.parseInt(hex, 16));
        }
        return current;
    }

    parseNumber() {
        const start = this.index;
        if (this.peek() === "+" || this.peek() === "-") {
            this.index += 1;
        }
        if (this.text.slice(this.index, this.index + 8) === "Infinity") {
            this.index += 8;
            return this.text[start] === "-" ? -Infinity : Infinity;
        }
        if (this.text.slice(this.index, this.index + 3) === "NaN") {
            this.index += 3;
            return NaN;
        }
        if (this.peek() === "0" && (this.text[this.index + 1] === "x" || this.text[this.index + 1] === "X")) {
            this.index += 2;
            const hexStart = this.index;
            while (/[0-9a-fA-F]/u.test(this.peek() ?? "")) {
                this.index += 1;
            }
            if (this.index === hexStart) {
                throw new SyntaxError(`Invalid hex number in JSON5 at position ${start}`);
            }
            const value = Number.parseInt(this.text.slice(hexStart, this.index), 16);
            return this.text[start] === "-" ? -value : value;
        }
        while (this.peek() >= "0" && this.peek() <= "9") {
            this.index += 1;
        }
        if (this.peek() === ".") {
            this.index += 1;
            while (this.peek() >= "0" && this.peek() <= "9") {
                this.index += 1;
            }
        }
        if (this.peek() === "e" || this.peek() === "E") {
            this.index += 1;
            if (this.peek() === "+" || this.peek() === "-") {
                this.index += 1;
            }
            const expStart = this.index;
            while (this.peek() >= "0" && this.peek() <= "9") {
                this.index += 1;
            }
            if (this.index === expStart) {
                throw new SyntaxError(`Invalid exponent in JSON5 at position ${start}`);
            }
        }
        const raw = this.text.slice(start, this.index);
        if (raw === "+" || raw === "-" || raw === "." || raw === "+." || raw === "-.") {
            throw new SyntaxError(`Invalid number in JSON5 at position ${start}`);
        }
        return Number(raw);
    }

    parseIdentifier() {
        const start = this.index;
        if (!/[A-Za-z_$]/u.test(this.peek() ?? "")) {
            throw new SyntaxError(`Expected identifier in JSON5 at position ${this.index}`);
        }
        this.index += 1;
        while (/[A-Za-z0-9_$]/u.test(this.peek() ?? "")) {
            this.index += 1;
        }
        return this.text.slice(start, this.index);
    }
}

function json5LeafType(value) {
    if (value === null) {
        return "null";
    }
    if (typeof value === "string") {
        return "string";
    }
    if (typeof value === "number") {
        return "number";
    }
    if (typeof value === "boolean") {
        return "boolean";
    }
    return "value";
}
