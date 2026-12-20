import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { TextDocument } from "vscode-languageserver-textdocument";
import { resolveOhpmFile, listOhpmSpecifiers } from "../dist/harmony-project.js";
import { clearDependencyMapCache, findDependencyMapFile, loadDependencyMap } from "../dist/dependency-map.js";
import { collectProjectConfigDiagnostics } from "../dist/project-config-diagnostics.js";
import { listProjectSourceFiles } from "../dist/project.js";

function writeJson(file, value) {
    writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}

const root = mkdtempSync(join(tmpdir(), "arkts-depmap-"));
const entry = join(root, "entry");
const library = join(root, "library");
mkdirSync(join(entry, "src/main/ets"), { recursive: true });
mkdirSync(join(library, "src/main/ets"), { recursive: true });
mkdirSync(join(root, ".hvigor/dependencyMap/entry"), { recursive: true });
mkdirSync(join(root, ".hvigor/dependencyMap/library"), { recursive: true });
writeJson(join(root, "oh-package.json5"), { name: "demo", version: "1.0.0", dependencies: {} });
writeJson(join(root, "build-profile.json5"), {
    app: { products: [{ name: "default" }] },
    modules: [{ name: "entry", srcPath: "./entry" }, { name: "library", srcPath: "./library" }],
});
writeJson(join(entry, "oh-package.json5"), {
    name: "entry",
    version: "1.0.0",
    dependencies: {
        library: "file:../library",
        missing_pkg: "1.0.0",
        broken_local: "file:../does-not-exist",
    },
});
writeJson(join(library, "oh-package.json5"), {
    name: "library",
    version: "1.0.0",
    main: "Index.ets",
});
writeFileSync(join(library, "Index.ets"), "export const Library = 1;\n");
writeFileSync(join(entry, "src/main/ets/Index.ets"), "import { Library } from 'library';\n");
writeJson(join(root, ".hvigor/dependencyMap/dependencyMap.json5"), {
    basePath: join(root, ".hvigor/dependencyMap/dependencyMap.json5"),
    rootDependency: "./oh-package.json5",
    dependencyMap: {
        entry: "./entry/oh-package.json5",
        library: "./library/oh-package.json5",
    },
    modules: [
        { name: "entry", srcPath: "../../../entry" },
        { name: "library", srcPath: "../../../library" },
    ],
});
writeJson(join(root, ".hvigor/dependencyMap/entry/oh-package.json5"), {
    name: "entry",
    version: "1.0.0",
    dependencies: { library: "file:../library" },
});
writeJson(join(root, ".hvigor/dependencyMap/library/oh-package.json5"), {
    name: "library",
    version: "1.0.0",
    main: "Index.ets",
});
writeJson(join(entry, "oh-package-lock.json5"), {
    lockfileVersion: 3,
    specifiers: { "library@../library": "library@../library" },
    packages: {
        "library@../library": {
            name: "library",
            version: "1.0.0",
            resolved: "../library",
            registryType: "local",
        },
    },
});

const fromFile = join(entry, "src/main/ets/Index.ets");
assert.equal(findDependencyMapFile(fromFile)?.root, root);
assert.ok(loadDependencyMap(fromFile)?.modules.some((module) => module.name === "library"));

const resolved = resolveOhpmFile(fromFile, "library");
assert.equal(resolved, join(library, "Index.ets"));
assert.ok(listOhpmSpecifiers(fromFile).includes("library"));

const listed = listProjectSourceFiles(root);
assert.ok(listed.some((file) => file.endsWith("Index.ets")));
assert.ok(!listed.some((file) => file.includes(`${join(".hvigor", "dependencyMap")}`)));

const before = readFileSync(join(root, ".hvigor/dependencyMap/dependencyMap.json5"), "utf8");
clearDependencyMapCache();
assert.equal(resolveOhpmFile(fromFile, "library"), join(library, "Index.ets"));
assert.equal(readFileSync(join(root, ".hvigor/dependencyMap/dependencyMap.json5"), "utf8"), before);

const fallbackRoot = mkdtempSync(join(tmpdir(), "arkts-depmap-fallback-"));
mkdirSync(join(fallbackRoot, "oh_modules/@bundle/lib"), { recursive: true });
writeJson(join(fallbackRoot, "oh_modules/@bundle/lib/oh-package.json5"), { name: "@bundle/lib", main: "index.ets" });
writeFileSync(join(fallbackRoot, "oh_modules/@bundle/lib/index.ets"), "export const value = 1;\n");
writeFileSync(join(fallbackRoot, "Index.ets"), "import { value } from '@bundle/lib';\n");
mkdirSync(join(fallbackRoot, ".hvigor/dependencyMap"), { recursive: true });
writeFileSync(join(fallbackRoot, ".hvigor/dependencyMap/dependencyMap.json5"), "{ this is not json");
assert.equal(resolveOhpmFile(join(fallbackRoot, "Index.ets"), "@bundle/lib"), join(fallbackRoot, "oh_modules/@bundle/lib/index.ets"));

const harRoot = mkdtempSync(join(tmpdir(), "arkts-depmap-har-"));
mkdirSync(join(harRoot, "oh_modules/@scope/har"), { recursive: true });
writeJson(join(harRoot, "oh-package.json5"), { name: "har-demo", dependencies: { "@scope/har": "1.0.0" } });
writeJson(join(harRoot, "oh_modules/@scope/har/oh-package.json5"), { name: "@scope/har", types: "Index.d.ets" });
writeFileSync(join(harRoot, "oh_modules/@scope/har/Index.d.ets"), "export declare const Har: number;\n");
writeFileSync(join(harRoot, "Index.ets"), "import { Har } from '@scope/har';\n");
assert.equal(resolveOhpmFile(join(harRoot, "Index.ets"), "@scope/har"), join(harRoot, "oh_modules/@scope/har/Index.d.ets"));

const ohPackage = join(entry, "oh-package.json5");
const diagnostics = collectProjectConfigDiagnostics(
    TextDocument.create(pathToFileURL(ohPackage).toString(), "json5", 1, readFileSync(ohPackage, "utf8")),
).map((item) => item.message);
assert.ok(diagnostics.some((message) => message.includes("missing_pkg") && message.includes("oh_modules")), diagnostics.join(" | "));
assert.ok(diagnostics.some((message) => message.includes("file:../does-not-exist")), diagnostics.join(" | "));
assert.ok(diagnostics.some((message) => message.includes("missing_pkg") && message.includes("oh-package-lock.json5")), diagnostics.join(" | "));
assert.ok(!diagnostics.some((message) => message.includes("'library'")), diagnostics.join(" | "));

writeFileSync(join(library, "src/main/ets/Helper.ets"), "export const Helper = 1;\n");
assert.equal(resolveOhpmFile(fromFile, "library/src/main/ets/Helper"), join(library, "src/main/ets/Helper.ets"));

const urlRoot = mkdtempSync(join(tmpdir(), "arkts-depmap-url-"));
mkdirSync(join(urlRoot, "entry/src"), { recursive: true });
mkdirSync(join(urlRoot, "oh_modules/foo"), { recursive: true });
mkdirSync(join(urlRoot, ".hvigor/dependencyMap"), { recursive: true });
writeJson(join(urlRoot, "oh-package.json5"), { name: "url-demo" });
writeFileSync(join(urlRoot, "entry/oh-package.json5"), `{
  "name": "entry",
  "homepage": "https://example.com",
  "dependencies": { "foo": "1.0.0" }
}
`);
writeJson(join(urlRoot, "oh_modules/foo/oh-package.json5"), { name: "foo", main: "index.ets" });
writeFileSync(join(urlRoot, "oh_modules/foo/index.ets"), "export const foo = 1;\n");
writeFileSync(join(urlRoot, "entry/src/Index.ets"), "import { foo } from 'foo';\n");
writeJson(join(urlRoot, ".hvigor/dependencyMap/dependencyMap.json5"), {
    basePath: join(urlRoot, ".hvigor/dependencyMap/dependencyMap.json5"),
    dependencyMap: { entry: "./entry/oh-package.json5" },
    modules: [{ name: "entry", srcPath: "../../../entry" }],
});
assert.equal(loadDependencyMap(join(urlRoot, "entry/src/Index.ets"))?.modules[0]?.manifest?.data?.dependencies?.foo, "1.0.0");
assert.equal(resolveOhpmFile(join(urlRoot, "entry/src/Index.ets"), "foo"), join(urlRoot, "oh_modules/foo/index.ets"));

const cacheRoot = mkdtempSync(join(tmpdir(), "arkts-depmap-cache-"));
mkdirSync(join(cacheRoot, "entry/src"), { recursive: true });
mkdirSync(join(cacheRoot, "oh_modules/bar"), { recursive: true });
mkdirSync(join(cacheRoot, ".hvigor/dependencyMap"), { recursive: true });
writeJson(join(cacheRoot, "oh-package.json5"), { name: "cache-demo" });
writeJson(join(cacheRoot, "entry/oh-package.json5"), { name: "entry", dependencies: {} });
writeJson(join(cacheRoot, "oh_modules/bar/oh-package.json5"), { name: "bar", main: "index.ets" });
writeFileSync(join(cacheRoot, "oh_modules/bar/index.ets"), "export const bar = 1;\n");
writeFileSync(join(cacheRoot, "entry/src/Index.ets"), "import { bar } from 'bar';\n");
writeJson(join(cacheRoot, ".hvigor/dependencyMap/dependencyMap.json5"), {
    basePath: join(cacheRoot, ".hvigor/dependencyMap/dependencyMap.json5"),
    dependencyMap: { entry: "./entry/oh-package.json5" },
    modules: [{ name: "entry", srcPath: "../../../entry" }],
});
const cacheFrom = join(cacheRoot, "entry/src/Index.ets");
assert.equal(resolveOhpmFile(cacheFrom, "bar"), join(cacheRoot, "oh_modules/bar/index.ets"));
writeJson(join(cacheRoot, "entry/oh-package.json5"), { name: "entry", dependencies: { bar: "1.0.0" } });
assert.equal(loadDependencyMap(cacheFrom)?.modules[0]?.manifest?.data?.dependencies?.bar, "1.0.0");

const subpathRoot = mkdtempSync(join(tmpdir(), "arkts-depmap-subpath-"));
mkdirSync(join(subpathRoot, "oh_modules/@ohos/flutter_ohos/src/main/ets/plugin/common"), { recursive: true });
writeJson(join(subpathRoot, "oh-package.json5"), { name: "subpath-demo" });
writeJson(join(subpathRoot, "oh_modules/@ohos/flutter_ohos/oh-package.json5"), { name: "@ohos/flutter_ohos", main: "index.ets" });
writeFileSync(join(subpathRoot, "oh_modules/@ohos/flutter_ohos/index.ets"), "export const Flutter = 1;\n");
writeFileSync(join(subpathRoot, "oh_modules/@ohos/flutter_ohos/src/main/ets/plugin/common/EventChannel.ets"), "export class EventChannel {}\n");
writeFileSync(join(subpathRoot, "Index.ets"), "import { EventChannel } from '@ohos/flutter_ohos/src/main/ets/plugin/common/EventChannel';\n");
assert.equal(
    resolveOhpmFile(join(subpathRoot, "Index.ets"), "@ohos/flutter_ohos/src/main/ets/plugin/common/EventChannel"),
    join(subpathRoot, "oh_modules/@ohos/flutter_ohos/src/main/ets/plugin/common/EventChannel.ets"),
);

const unscopedRoot = mkdtempSync(join(tmpdir(), "arkts-depmap-unscoped-"));
mkdirSync(join(unscopedRoot, "entry/src"), { recursive: true });
mkdirSync(join(unscopedRoot, "oh_modules/location"), { recursive: true });
writeJson(join(unscopedRoot, "oh-package.json5"), { name: "unscoped-demo" });
writeJson(join(unscopedRoot, "oh_modules/location/oh-package.json5"), { name: "location", main: "Index.ets" });
writeFileSync(join(unscopedRoot, "oh_modules/location/Index.ets"), "export class JDLocation {}\n");
writeFileSync(join(unscopedRoot, "entry/src/Index.ets"), "import { JDLocation } from 'location';\n");
assert.equal(
    resolveOhpmFile(join(unscopedRoot, "entry/src/Index.ets"), "location"),
    join(unscopedRoot, "oh_modules/location/Index.ets"),
);
assert.equal(resolveOhpmFile(join(unscopedRoot, "entry/src/Index.ets"), "@ohos.app.ability"), null);

console.log("dependency map checks passed");
