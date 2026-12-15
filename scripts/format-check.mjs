import assert from "node:assert/strict";
import { formatArkTS, formatArkTSRange } from "../dist/format.js";

function check(name, source, expected) {
    const actual = formatArkTS(source);
    assert.equal(actual, expected, name);
    assert.equal(formatArkTS(actual), actual, `${name} (idempotent)`);
}

const index = `@Entry
@Component
struct Index {
  @State message: string = 'Hello World';

  build() {
    RelativeContainer() {
      Text(this.message)
        .id('HelloWorld')
        .fontSize($r('app.float.page_text_font_size'))
        .fontWeight(FontWeight.Bold)
        .alignRules({
          center: { anchor: '__container__', align: VerticalAlign.Center },
          middle: { anchor: '__container__', align: HorizontalAlign.Center }
        })
        .onClick(() => {
          this.message = 'Welcome';
        })
    }
    .height('100%')
    .width('100%')
  }
}
`;

check("keeps a DevEco formatted page as is", index, index);

check("indents a struct and keeps a short chain", `struct Index {
build() {
Column() {
Text("hi")
.fontSize(50)
}
}
}
`, `struct Index {
  build() {
    Column() {
      Text("hi").fontSize(50)
    }
  }
}
`);

check("keeps a short chain on one line", `function f() {
this.context.getApplicationContext().setColorMode(mode)
}
`, `function f() {
  this.context.getApplicationContext().setColorMode(mode)
}
`);

check("keeps a chain behind a block at the block indent", `function f() {
Column() {
Text('a')
}
.height('100%')
.width('100%')
}
`, `function f() {
  Column() {
    Text('a')
  }
  .height('100%')
  .width('100%')
}
`);

check("keeps a callback argument on the call line", `function f() {
windowStage.loadContent('pages/Index', (err) => {
if (err.code) {
return
}
done()
})
}
`, `function f() {
  windowStage.loadContent('pages/Index', (err) => {
    if (err.code) {
      return
    }
    done()
  })
}
`);

check("adds braces to a braceless if and else if", `function f(x: number) {
if (x > 0) return 1
else if (x < 0) return -1
else return 0
}
`, `function f(x: number) {
  if (x > 0) {
    return 1
  } else if (x < 0) {
    return -1
  } else {
    return 0
  }
}
`);

check("adds braces to nested and loop bodies", `function f(a: boolean, n: number) {
if (a) if (a) return 1
for (let i = 0; i < n; i++) total += i
while (n > 0) n--
do n--
while (n > 0)
}
`, `function f(a: boolean, n: number) {
  if (a) {
    if (a) {
      return 1
    }
  }
  for (let i = 0; i < n; i++) {
    total += i
  }
  while (n > 0) {
    n--
  }
  do {
    n--
  } while (n > 0)
}
`);

check("keeps trailing commas and breaks that list", `const value = foo(a, b,)
`, `const value = foo(
  a,
  b,
)
`);

check("does not add a trailing comma when wrapping by width", `const value = someVeryLongFunctionName(firstArgumentValue, secondArgumentValue, thirdArgumentValue, fourthArgumentValue, fifth)
`, `const value = someVeryLongFunctionName(
  firstArgumentValue,
  secondArgumentValue,
  thirdArgumentValue,
  fourthArgumentValue,
  fifth
)
`);

check("spaces arrow functions, unary operators and type arguments", `const a: Array<string> = []
const b = x - -1
const c = !ok
const d = (item) => item.value
const e: Foo<Bar> | null = null
`, `const a: Array<string> = []
const b = x - -1
const c = !ok
const d = (item) => item.value
const e: Foo<Bar> | null = null
`);

check("compares with < and > instead of type arguments", `const t = a < b
const u = a > b
`, `const t = a < b
const u = a > b
`);

check("indents comments and adds the missing space", `//note
function f() {
//inner
return 1
}
`, `// note
function f() {
  // inner
  return 1
}
`);

check("keeps a regex literal", `const re = /detach\\s+(?:database\\s+)?([^\\s;]+)/i
const hit = re.test(sql)
`, `const re = /detach\\s+(?:database\\s+)?([^\\s;]+)/i
const hit = re.test(sql)
`);

check("spaces a ternary colon", `const label = size > 10 ? 'big' : 'small'
`, `const label = size > 10 ? 'big' : 'small'
`);

check("keeps a JSDoc comment on its own line", `class A {
/**
 * Width estimate.
 */
static width(x: number): number {
return x
}
}
`, `class A {
  /**
   * Width estimate.
   */
  static width(x: number): number {
    return x
  }
}
`);

check("continues a condition after a line comment", `function f(code: number) {
if ((code >= 0x1100 && code <= 0x11FF) || // hangul
(code >= 0x4E00 && code <= 0x9FFF)) {
return 1
}
}
`, `function f(code: number) {
  if ((code >= 0x1100 && code <= 0x11FF) || // hangul
    (code >= 0x4E00 && code <= 0x9FFF)) {
    return 1
  }
}
`);

check("keeps declaration modifiers on one line", `import { AbilityConstant, Want } from '@kit.AbilityKit'
export default class EntryAbility extends UIAbility {
onCreate(): void {
}
}
`, `import { AbilityConstant, Want } from '@kit.AbilityKit'
export default class EntryAbility extends UIAbility {
  onCreate(): void {
  }
}
`);

check("keeps at most two blank lines", `function f() {
emit()



return
}
`, `function f() {
  emit()

  return
}
`);

check("ignores braces inside strings", `const value = "a { b"
const next = 1
`, `const value = "a { b"
const next = 1
`);

check("preserves a multiline string", "const poem = `line one\n  line two`\nconst next = 1\n", "const poem = `line one\n  line two`\nconst next = 1\n");

check("keeps a switch body and case indent", `function pick(x: number) {
switch (x) {
case 1:
return 1
default:
return 0
}
}
`, `function pick(x: number): number {
  switch (x) {
    case 1:
      return 1
    default:
      return 0
  }
}
`.replace("function pick(x: number): number {", "function pick(x: number) {"));

assert.equal(formatArkTS("function f() {\nreturn 1\n}\n", { tabSize: 4, insertSpaces: true }), "function f() {\n    return 1\n}\n");
assert.equal(formatArkTS("function f() {\nreturn 1\n}\n", { insertSpaces: false }), "function f() {\n\treturn 1\n}\n");

const longCall = "const value = foo(firstArgumentValue, secondArgumentValue, thirdArgumentValue)\n";
assert.equal(formatArkTS(longCall, { lineWidth: 60 }), "const value = foo(\n  firstArgumentValue,\n  secondArgumentValue,\n  thirdArgumentValue\n)\n");
assert.equal(formatArkTS(longCall), longCall);

assert.equal(formatArkTS("function f(ok: boolean) {\nif (ok) return 1\n}\n", { forceBraces: false }), "function f(ok: boolean) {\n  if (ok)\n    return 1\n}\n");

assert.equal(formatArkTS("function f() {\r\nreturn 1\r\n}\r\n"), "function f() {\r\n  return 1\r\n}\r\n");

const range = formatArkTSRange("function f() {\nreturn 1\nreturn 2\n}\n", { tabSize: 2, insertSpaces: true }, {
    start: { line: 1, character: 0 },
    end: { line: 2, character: 0 },
});
assert.deepEqual(range, {
    range: { start: { line: 1, character: 0 }, end: { line: 1, character: 8 } },
    newText: "  return 1",
});

check("keeps numeric exponents and separators", "const tiny = 1e-5;\nconst huge = 1E+5;\nconst grouped = 1_000;\nconst big = 123n;\n",
    "const tiny = 1e-5;\nconst huge = 1E+5;\nconst grouped = 1_000;\nconst big = 123n;\n");
check("keeps leading-dot numbers", "const half = .5;\n", "const half = .5;\n");
check("keeps the space before an integer member access dot",
    "const a = 1 .toString();\nconst b = 1_000 .toString();\n",
    "const a = 1 .toString();\nconst b = 1_000 .toString();\n");
check("keeps member access after non-ambiguous numeric literals",
    "const a = 1..toString();\nconst b = 0xFF.toString();\nconst c = 1.0.toString();\nconst d = 1e2.toString();\nconst e = 1n.toString();\n",
    "const a = 1..toString();\nconst b = 0xFF.toString();\nconst c = 1.0.toString();\nconst d = 1e2.toString();\nconst e = 1n.toString();\n");
check("does not join an invalid integer member access into the number",
    "const a = 1.toString();\n",
    "const a = 1 .toString();\n");

console.log("format checks passed");
