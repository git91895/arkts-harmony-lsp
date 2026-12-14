import assert from "node:assert/strict";
import { TextDocument } from "vscode-languageserver-textdocument";
import { collectArkTSDiagnostics } from "../dist/arkts-diagnostics.js";

let sequence = 0;

function codes(text) {
    sequence += 1;
    const document = TextDocument.create(`file:///tmp/case-${sequence}.ets`, "arkts", 1, text);
    return collectArkTSDiagnostics(document).map((diagnostic) => diagnostic.code);
}

function expectCodes(name, text, expected) {
    const actual = [...new Set(codes(text))].sort();
    const want = [...new Set(expected)].sort();
    assert.deepEqual(actual, want, `${name}\n  got: ${actual.join(", ")}\n  want: ${want.join(", ")}`);
}

function expectClean(name, text) {
    assert.deepEqual(codes(text), [], `${name} should not report anything`);
}

expectClean("a plain page", `@Entry
@Component
struct Index {
  @State message: string = 'Hello World'

  build() {
    Column() {
      Text(this.message)
        .fontSize(16)
        .onClick(() => {
          this.message = 'Hi'
        })
    }
    .width('100%')
  }
}
`);

expectCodes("var", "var count = 1\n", ["arkts-no-var"]);
expectCodes("any and unknown", "let a: any = 1\nlet b: unknown = 2\n", ["arkts-no-any-unknown"]);
expectCodes("delete", "const o: Shape = { a: 1 };\ndelete o.a\n", ["arkts-no-delete"]);
expectCodes("in", "const hit = 'a' in o\n", ["arkts-no-in"]);
expectCodes("for in", "for (const key in o) {\n  go(key)\n}\n", ["arkts-no-for-in"]);
expectCodes("with", "with (o) {\n  go()\n}\n", ["arkts-no-with"]);
expectCodes("generator", "function* gen() {\n}\n", ["arkts-no-generators"]);
expectCodes("nested function", "function outer() {\n  function inner() {\n  }\n}\n", ["arkts-no-nested-funcs"]);
expectCodes("function expression", "const f = function () {\n}\n", ["arkts-no-func-expressions"]);
expectCodes("generic lambda", "const id = <T>(value: T): T => value;\n", ["arkts-no-generic-lambdas"]);
expectCodes("object spread", "const copy: Shape = { ...source };\n", ["arkts-no-spread"]);
expectCodes("definite assignment", "let value!: number;\n", ["arkts-no-definite-assignment"]);
expectCodes("constructor parameter property", "class A {\n  constructor(private name: string) {\n  }\n}\n", ["arkts-no-ctor-prop-decls"]);
expectCodes("typed catch", "try {\n  go()\n} catch (error: Error) {\n  fail(error)\n}\n", ["arkts-no-types-in-catch"]);
expectCodes("array destructuring", "const [first, second] = pair\n", ["arkts-no-destruct-decls"]);
expectCodes("destructured parameter", "function f({ a }: Shape) {\n  return a\n}\n", ["arkts-no-destruct-params"]);
expectCodes("as const", "const mode = 'fast' as const;\n", ["arkts-no-as-const"]);
expectCodes("angle cast", "const value = <number>input;\n", ["arkts-as-casts"]);
expectCodes("utility type", "let partial: Partial<Shape> = {}\n", ["arkts-no-utility-types", "arkts-no-untyped-obj-literals"].filter((code) => code !== "arkts-no-untyped-obj-literals"));
expectCodes("static blocks", "class A {\n  static {\n    init()\n  }\n  static {\n    again()\n  }\n}\n", ["arkts-no-multiple-static-blocks"]);
expectCodes("index signature", "interface Bag {\n  [key: string]: number\n}\n", ["arkts-no-indexed-signatures"]);
expectCodes("intersection type", "type Both = A & B;\n", ["arkts-no-intersection-types"]);
expectCodes("conditional type", "type Pick2<T> = T extends string ? 1 : 2;\n", ["arkts-no-conditional-types"]);
expectCodes("this type", "class A {\n  clone(): this {\n    return this\n  }\n}\n", ["arkts-no-typing-with-this"]);
expectCodes("mapped type", "type Flags = {\n  [K in 'a' | 'b']: boolean\n}\n", ["arkts-no-mapped-types", "arkts-no-indexed-signatures"]);
expectCodes("property by index", "const value = record['name']\n", ["arkts-no-props-by-index"]);
expectCodes("indexed access type", "type Name = Shape['name'];\n", ["arkts-no-aliases-by-index"]);
expectCodes("type predicate", "function isText(value: unknown): value is string {\n  return typeof value === 'string'\n}\n", ["arkts-no-is", "arkts-no-any-unknown"]);
expectCodes("type query", "type ShapeType = typeof shape;\n", ["arkts-no-type-query"]);
expectCodes("mixed enum", "enum Mode {\n  A = 1,\n  B = 'b'\n}\n", ["arkts-no-enum-mixed-types"]);
expectCodes("enum merging", "enum Mode {\n  A = 1\n}\nenum Mode {\n  B = 2\n}\n", ["arkts-no-enum-merging"]);
expectCodes("namespace statement", "namespace N {\n  log('x')\n}\n", ["arkts-no-ns-statements"]);
expectCodes("side effect import", "import './styles.ets'\n", ["arkts-no-side-effects-imports"]);
expectCodes("default as import", "import { default as Foo } from './foo'\n", ["arkts-no-import-default-as"]);
expectCodes("require", "const foo = require('./foo')\n", ["arkts-no-require"]);
expectCodes("export assignment", "export = foo\n", ["arkts-no-export-assignment"]);
expectCodes("ambient module", "declare module 'legacy' {\n  export const value: number\n}\n", ["arkts-no-ambient-decls"]);
expectCodes("module wildcard", "declare module '*.json' {\n}\n", ["arkts-no-ambient-decls", "arkts-no-module-wildcards"]);
expectCodes("prototype assignment", "Foo.prototype.bar = { value: 1 };\n", ["arkts-no-prototype-assignment"]);
expectCodes("globalThis", "const root = globalThis\n", ["arkts-no-globalthis"]);
expectCodes("apply call", "const value = fn.call(null, 1)\n", ["arkts-no-func-apply-bind-call"]);
expectCodes("symbol", "const key = Symbol('key')\n", ["arkts-no-symbol"]);
expectCodes("comma operator", "const value = (a, b)\n", ["arkts-no-comma-outside-loops"]);
expectCodes("unknown decorator", "@Custom\nclass A {\n}\n", ["arkts-no-decorators-except-arkui"]);
expectCodes("misplaced import", "const ready = true\nimport { helper } from './helper'\n", ["arkts-no-misplaced-imports"]);
expectCodes("const without initializer", "const value: number\n", ["const-without-initializer"]);
expectCodes("struct without build", "struct Card {\n  @State title: string = ''\n}\n", ["struct-missing-build"]);
expectCodes("build with parameters", "struct Card {\n  build(count: number) {\n  }\n}\n", ["struct-build-parameters"]);
expectCodes("build with return type", "struct Card {\n  build(): void {\n  }\n}\n", ["struct-build-return-type"]);
expectCodes("entry without component flag", "@Entry\nstruct Page {\n  build() {\n  }\n}\n", ["entry-without-component"]);
expectCodes("component on class", "@Component\nclass Panel {\n}\n", ["component-must-be-struct"]);
expectCodes("two entries", "@Entry\n@Component\nstruct A {\n  build() {\n  }\n}\n\n@Entry\n@Component\nstruct B {\n  build() {\n  }\n}\n", ["single-entry-per-file"]);
expectCodes("struct extends", "struct Child extends Parent {\n  build() {\n  }\n}\n", ["struct-no-extends"]);
expectCodes("state outside struct", "class Store {\n  @State count: number = 0\n}\n", ["state-decorator-outside-struct"]);

expectCodes("unknown member on this", `@Component
struct Index {
  @LocalStorageLink('viewId') viewId: string = "";

  build() {
    Column() {
      Text(this.title)
    }
  }
}
`, ["arkts-unknown-member"]);

expectClean("declared members on this", `@Component
struct Index {
  @State title: string = "";
  private context = getContext(this) as common.UIAbilityContext;

  build() {
    Column() {
      Text(this.title)
        .onClick(() => {
          this.context.eventHub.emit('x')
          this.getUIContext().getRouter().back()
        })
    }
  }
}
`);

expectClean("inherited members are not reported", `class Base {
  protected base(): void {
  }
}

class Child extends Base {
  run(): void {
    this.base()
  }
}
`);

expectCodes("class literal", "const A = class {};\n", ["arkts-no-class-literals"]);
expectCodes("declaration merging", "class A {\n}\nclass A {\n}\n", ["arkts-no-decl-merging"]);
expectCodes("type name reused", "class Foo {\n}\ntype Foo = number;\n", ["arkts-unique-names"]);
expectCodes("call signature", "interface Callable {\n  (): void;\n}\n", ["arkts-no-call-signatures"]);
expectCodes("constructor signature type", "type Factory = new () => Shape;\n", ["arkts-no-ctor-signatures-type"]);
expectCodes("constructor signature interface", "interface Factory {\n  new (): Shape;\n}\n", ["arkts-no-ctor-signatures-iface"]);
expectCodes("import assertion", "import data from './x.json' assert { type: 'json' };\n", ["arkts-no-import-assertions"]);
expectCodes("new target", "function f() {\n  return new.target;\n}\n", ["arkts-no-new-target"]);
expectCodes("throw a literal", "throw 'boom';\n", ["arkts-limited-throw"]);
expectCodes("untyped object literal", "const point = { x: 1, y: 2 };\n", ["arkts-no-untyped-obj-literals"]);
expectCodes("styles inside a struct", "struct S {\n  @Styles\n  styleA() {\n  }\n\n  build() {\n  }\n}\n", ["styles-must-be-global"]);
expectCodes("builder inside a class", "class K {\n  @Builder\n  content() {\n  }\n}\n", ["builder-must-be-struct-or-global"]);

expectClean("a valid service class", `export class Store {
  private count: number = 0;

  add(value: number): void {
    this.count += value;
  }
}
`);

expectClean("an annotated object literal", `interface Point {
  x: number;
  y: number;
}

const point: Point = { x: 1, y: 2 };
`);

console.log("diagnostics checks passed");
