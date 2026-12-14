import assert from "node:assert/strict";
import { TextDocument } from "vscode-languageserver-textdocument";
import { collectComponentArgumentDiagnostics } from "../dist/component-args-diagnostics.js";

let sequence = 0;
function messages(text) {
    sequence += 1;
    const document = TextDocument.create(`file:///tmp/args-${sequence}.ets`, "arkts", 1, text);
    return collectComponentArgumentDiagnostics(document).map((item) => item.message);
}

const page = (body) => `@Entry
@Component
struct Page {
  build() {
    Column() {
${body}
    }
  }
}
`;

assert.deepEqual(messages(page("      Image()")), ["Image() requires at least 1 argument, but got 0."]);
assert.deepEqual(messages(page("      Button(1)")), ["Argument of type 'number' is not assignable to parameter of type 'ButtonOptions | ResourceStr'."]);
assert.deepEqual(messages(page("      Button(1, 2)")), [
    "Argument of type 'number' is not assignable to parameter of type 'ButtonOptions | ResourceStr'.",
    "Argument of type 'number' is not assignable to parameter of type 'ButtonOptions'.",
]);
assert.deepEqual(messages(page("      Text('hello')\n      Image($r('app.media.icon'))\n      Button({ type: ButtonType.Capsule })")), []);
assert.deepEqual(messages(page("      Text('a', { controller: undefined })")), []);

console.log("component argument checks passed");
