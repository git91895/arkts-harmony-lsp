import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TextDocument } from "vscode-languageserver-textdocument";
import { collectPageRouteDiagnostics } from "../dist/page-route-diagnostics.js";

const root = mkdtempSync(join(tmpdir(), "arkts-route-"));
const profile = join(root, "entry/src/main/resources/base/profile");
const pages = join(root, "entry/src/main/ets/pages");
mkdirSync(profile, { recursive: true });
mkdirSync(pages, { recursive: true });
writeFileSync(join(profile, "main_pages.json"), JSON.stringify({ src: ["pages/Index"] }));

function checkFile(name, text) {
    const file = join(pages, `${name}.ets`);
    writeFileSync(file, text);
    const document = TextDocument.create("file://" + file, "arkts", 1, text);
    return collectPageRouteDiagnostics(document).map((item) => item.message);
}

assert.deepEqual(checkFile("Index", `@Entry
@Component
struct Index {
  build() {
    Button('go').onClick(() => {
      router.pushUrl({ url: 'pages/Detail' })
      router.pushUrl('pages/Index')
      router.replaceUrl('pages/Index')
    })
  }
}
`), ["Page 'pages/Detail' is not found in main_pages.json."]);

assert.deepEqual(checkFile("Other", `@Entry
@Component
struct Other {
  build() {
    Text('x')
  }
}
`), ["Page 'pages/Other' is not registered in main_pages.json."]);

assert.deepEqual(checkFile("Index2", `@Entry
@Component
struct Index2 {
  build() {
    Text('x')
  }
}
`), ["Page 'pages/Index2' is not registered in main_pages.json."]);

assert.deepEqual(checkFile("ParamEntry", `@Entry()
@Component
struct ParamEntry {
  build() {
    Text('x')
  }
}
`), ["Page 'pages/Other2' is not registered in main_pages.json.".replace("Other2", "ParamEntry")]);

assert.deepEqual(checkFile("ParamEntry2", `@Entry({ storage: LocalStorage.getShared() })
@Component
struct ParamEntry2 {
  build() {
    Text('x')
  }
}
`), ["Page 'pages/Other3' is not registered in main_pages.json.".replace("Other3", "ParamEntry2")]);

assert.deepEqual(checkFile("RouterSlash", `@Entry
@Component
struct RouterSlash {
  build() {
    Button('go').onClick(() => {
      router.pushUrl({ url: '/pages/Missing?from=home' })
    })
  }
}
`), ["Page 'pages/RouterSlash' is not registered in main_pages.json.", "Page '/pages/Missing?from=home' is not found in main_pages.json."]);

console.log("route checks passed");
