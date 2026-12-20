import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { TextDocument } from "vscode-languageserver-textdocument";
import { openCompilerDependents } from "../dist/project.js";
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

assert.equal(findProjectRoot(join(pages, "A.ets")), root);
const files = listProjectSources(root);
assert.ok(files.some((file) => file.endsWith("A.ets")));
assert.ok(!files.some((file) => file.includes("/build/")));

const diagnostics = await collectProjectFileDiagnostics(join(pages, "A.ets"), 100, { compilerDiagnostics: false });
assert.ok(diagnostics.some((diagnostic) => String(diagnostic.message).includes("Unused import 'Unused'")));

assert.deepEqual(await collectProjectFileDiagnostics(join(pages, "B.ets"), 100, { compilerDiagnostics: false }), []);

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
const routerDiagnostics = (await collectProjectFileDiagnostics(join(pages, "C.ets"), 100, { compilerDiagnostics: false })).map((item) => item.message);
assert.ok(routerDiagnostics.some((message) => message.includes("pages/Missing")), `route diagnostics: ${routerDiagnostics.join(" | ")}`);

const graphRoot = mkdtempSync(join(tmpdir(), "arkts-deps-"));
const graphPages = join(graphRoot, "entry/src/main/ets/pages");
mkdirSync(graphPages, { recursive: true });
const packageDir = join(graphRoot, "oh_modules/@bundle/lib");
mkdirSync(packageDir, { recursive: true });
writeFileSync(join(graphPages, "barrel.ets"), "export { Foo } from './Foo';\n");
writeFileSync(join(graphPages, "Foo.ets"), "export const Foo = 1;\n");
writeFileSync(join(graphPages, "Index.ets"), "import { Foo } from './barrel';\n");
writeFileSync(join(packageDir, "oh-package.json5"), JSON.stringify({ name: "@bundle/lib", main: "index.ets" }));
writeFileSync(join(packageDir, "index.ets"), "export { Bar } from './Bar';\n");
writeFileSync(join(packageDir, "Bar.ets"), "export const Bar = 1;\n");
writeFileSync(join(graphPages, "Consumer.ets"), "import { Bar } from '@bundle/lib';\n");
function openDoc(filePath, text) {
    return TextDocument.create(pathToFileURL(filePath).toString(), "arkts", 1, text);
}
const indexDoc = openDoc(join(graphPages, "Index.ets"), "import { Foo } from './barrel';\n");
const fooDoc = openDoc(join(graphPages, "Foo.ets"), "export const Foo = 1;\n");
const consumerDoc = openDoc(join(graphPages, "Consumer.ets"), "import { Bar } from '@bundle/lib';\n");
const barDoc = openDoc(join(packageDir, "Bar.ets"), "export const Bar = 1;\n");
const throughBarrel = openCompilerDependents([indexDoc, fooDoc], [fooDoc.uri]);
assert.ok(throughBarrel.has(indexDoc.uri), "a closed barrel must still connect Index to Foo");
const throughPackage = openCompilerDependents([consumerDoc, barDoc], [barDoc.uri]);
assert.ok(throughPackage.has(consumerDoc.uri), "a package import must connect Consumer to Bar");
const unrelated = openCompilerDependents([indexDoc, consumerDoc], [fooDoc.uri]);
assert.equal(unrelated.has(consumerDoc.uri), false);

console.log("project diagnostics checks passed");
