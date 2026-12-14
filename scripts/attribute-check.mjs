import assert from "node:assert/strict";
import { TextDocument } from "vscode-languageserver-textdocument";
import { collectPageDiagnostics } from "../dist/page-diagnostics.js";

let sequence = 0;
function messages(text) {
    sequence += 1;
    return collectPageDiagnostics(TextDocument.create(`file:///tmp/attr-${sequence}.ets`, "arkts", 1, text)).map((item) => item.message);
}

const page = (body) => `@Entry
@Component
struct P {
  build() {
    Column() {
${body}
    }
  }
}
`;

assert.deepEqual(messages(page("      Text('a').maxLines($r('app.media.icon'))")), ["maxLines 需要 number，不能写 Resource。"]);
assert.deepEqual(messages(page("      Text('a').fontColor($r('app.color.red'))")), []);
assert.deepEqual(messages(page("      Text('a').fontSize($r('app.float.size'))")), []);

console.log("attribute checks passed");
