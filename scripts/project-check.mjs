import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { collectProjectFileDiagnostics, findProjectRoot, listProjectSources } from "../dist/project-diagnostics.js";

const root = mkdtempSync(join(tmpdir(), "arkts-project-"));
const pages = join(root, "entry/src/main/ets/pages");
mkdirSync(join(root, "entry/src/main/resources/base/profile"), { recursive: true });
mkdirSync(pages, { recursive: true });
writeFileSync(join(root, "entry/oh-package.json5"), JSON.stringify({ name: "entry" }));
writeFileSync(join(root, "build-profile.json5"), JSON.stringify({ app: { products: [{ name: "default", compatibleSdkVersion: "5.0.0(12)" }] } }));
writeFileSync(join(root, "entry/src/main/resources/base/profile/main_pages.json"), JSON.stringify({ src: ["pages/A"] }));

const unopened = `import { Unused } from './B';

@Entry
@Component
struct A {
  build() {
    Column() {
      Text('a')
    }
  }
}
`;
writeFileSync(join(pages, "A.ets"), unopened);
writeFileSync(join(pages, "B.ets"), "export const value = 1;\n");
mkdirSync(join(root, "entry/build"), { recursive: true });
writeFileSync(join(root, "entry/build/generated.ets"), "export const generated = 1;\n");

assert.equal(findProjectRoot(join(pages, "A.ets")), join(root, "entry"));
const files = listProjectSources(root);
assert.ok(files.some((file) => file.endsWith("A.ets")));
assert.ok(!files.some((file) => file.includes("/build/")));

const diagnostics = collectProjectFileDiagnostics(join(pages, "A.ets"));
assert.ok(diagnostics.some((diagnostic) => String(diagnostic.message).includes("Unused import 'Unused'")));

assert.deepEqual(collectProjectFileDiagnostics(join(pages, "B.ets")), []);

const routerPage = `@Entry
@Component
struct C {
  build() {
    Button('go').onClick(() => {
      router.pushUrl({ url: '/pages/Missing?from=home' })
    })
  }
}
`;
writeFileSync(join(pages, "C.ets"), routerPage);
const routerDiagnostics = collectProjectFileDiagnostics(join(pages, "C.ets")).map((item) => item.message);
assert.ok(routerDiagnostics.some((message) => message.includes("pages/Missing")), `route diagnostics: ${routerDiagnostics.join(" | ")}`);

console.log("project diagnostics checks passed");
