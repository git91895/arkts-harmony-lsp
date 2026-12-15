import assert from "node:assert/strict";
import { TextDocument } from "vscode-languageserver-textdocument";
import { collectTypeDiagnostics } from "../dist/type-diagnostics.js";
import { listSdkModuleSpecifiers } from "../dist/sdk-resolver.js";

let sequence = 0;
const sdkAvailable = listSdkModuleSpecifiers().length > 0;

function codes(text) {
    sequence += 1;
    const document = TextDocument.create(`file:///tmp/type-${sequence}.ets`, "arkts", 1, text);
    return collectTypeDiagnostics(document).map((diagnostic) => diagnostic.code);
}

function expectCodes(name, text, expected) {
    const actual = [...new Set(codes(text))].sort();
    assert.deepEqual(actual, [...new Set(expected)].sort(), `${name}\n  got: ${actual.join(", ")}`);
}

function expectClean(name, text) {
    assert.deepEqual(codes(text), [], `${name} should not report anything`);
}

expectCodes("variable initializer", "const total: number = 'ten';\n", ["arkts-type-not-assignable"]);
expectCodes("field initializer", "@Component\nstruct S {\n  @State count: number = 'x';\n\n  build() {\n  }\n}\n", ["arkts-type-not-assignable"]);
expectCodes("assignment to a field", "@Component\nstruct S {\n  @State count: number = 0;\n\n  build() {\n    this.count = 'x';\n  }\n}\n", ["arkts-type-not-assignable"]);
expectCodes("assignment to a local", "function f() {\n  let total: number = 0;\n  total = 'x';\n}\n", ["arkts-type-not-assignable"]);
expectCodes("argument type", "function add(a: number, b: number): number {\n  return a + b;\n}\n\nadd(1, 'two');\n", ["arkts-type-not-assignable"]);
expectCodes("return type", "function title(): string {\n  return 42;\n}\n", ["arkts-type-not-assignable"]);
expectCodes("enum member", "enum Mode { A, B }\n\nconst mode = Mode.C;\n", ["arkts-unknown-enum-member"]);
if (sdkAvailable) {
    expectCodes("sdk enum member", "const weight = FontWeight.Mediumm;\n", ["arkts-unknown-enum-member"]);
}
expectCodes("unknown member", "interface Point { x: number; y: number }\n\nfunction draw(point: Point) {\n  point.x;\n  point.z;\n}\n", ["arkts-unknown-member"]);
expectCodes("too few arguments", "function add(a: number, b: number): number {\n  return a + b;\n}\n\nadd(1);\n", ["arkts-argument-count"]);
expectCodes("too many arguments", "function greet(name: string): void {\n}\n\ngreet('a', 'b');\n", ["arkts-argument-count"]);

expectCodes("unknown function", "const value = missingName(1);\n", ["arkts-cannot-find-name"]);
expectCodes("unknown variable", "function f() {\n  return missingValue + 1;\n}\n", ["arkts-cannot-find-name"]);
expectCodes("malformed member", "@Component\nstruct S {\n  private111 value\n\n  build() {\n  }\n}\n", ["arkts-syntax-expected-semicolon"]);

expectClean("names bound by arrows, loops and rest", `function f(items: string[]) {
  items.forEach(item => item.trim());
  for (const item of items) {
    item.trim();
  }
  const handler = (...args: number[]) => args.length;
  handler(1, 2);
}
`);
expectClean("namespace import and globals", `import * as native from 'libn.so';

const label: string = $r('app.string.title');
console.log(label, native, Math.max(1, 2), JSON.stringify({}));
`);

expectClean("matching literals", "const total: number = 1;\nconst label: string = 'a';\nconst flags: boolean = true;\nconst list: string[] = ['a'];\n");
expectClean("union and nullable", "const value: string | number = 'a';\nconst maybe: string | undefined = undefined;\n");
expectClean("any and named types", "const data: any = 'a';\nconst record: Record<string, string> = {};\n");
expectClean("inheritance from an unresolved base", "class Base {\n}\n\nclass Request extends Base {\n  run(): void {\n    this.anything();\n  }\n}\n");
expectClean("calls of sdk functions", "const values = Number.parseInt('1', 10);\n");
expectClean("member access on an sdk typed value", "function f(store: relationalStore.RdbStore) {\n  store.close();\n}\n");
expectClean("comments in parameter and argument lists", "function f(a: number, b: number): void {}\nf(1, /* note */ 2);\nfunction g(/* note */ a: number): void {}\ng(1);\n");
expectCodes("new expression inference", "class Foo { name: string = ''; }\nconst x = new Foo();\nx.age = 1;\n", ["arkts-unknown-member"]);

console.log("type checks passed");
