import assert from "node:assert/strict";
import { existsSync, mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { TextDocument } from "vscode-languageserver-textdocument";
import { buildResourceActions, buildResourceCompletionItems, collectResourceDiagnostics, findResourceDefinition } from "../dist/resource-diagnostics.js";
import { sdkRoot } from "../dist/sdk-resolver.js";

const root = mkdtempSync(join(tmpdir(), "arkts-res-"));
const resources = join(root, "entry/src/main/resources");
mkdirSync(join(resources, "base/media"), { recursive: true });
mkdirSync(join(resources, "base/element"), { recursive: true });
mkdirSync(join(resources, "rawfile"), { recursive: true });
writeFileSync(join(resources, "base/media/icon.png"), "");
writeFileSync(join(resources, "base/element/string.json"), JSON.stringify({ string: [{ name: "app_name", value: "x" }] }));
writeFileSync(join(resources, "base/element/float.json"), JSON.stringify({ float: [{ name: "gap", value: "8vp" }] }));
writeFileSync(join(resources, "rawfile/data.json"), "{}");
const source = join(root, "entry/src/main/ets/pages/Index.ets");
mkdirSync(join(root, "entry/src/main/ets/pages"), { recursive: true });

function messages(text) {
    writeFileSync(source, text);
    const document = TextDocument.create("file://" + source, "arkts", 1, text);
    return collectResourceDiagnostics(document).map((item) => item.message);
}

assert.deepEqual(messages("const a = $r('app.media.icon');\nconst b = $r('app.string.app_name');\nconst c = $r('app.float.gap');\nconst d = $rawfile('data.json');\n"), []);
assert.deepEqual(messages("const a = $r('app.media.missing');\n"), ["Resource not found: app.media.missing"]);
assert.deepEqual(messages("const a = $rawfile('nope.json');\n"), ["Rawfile not found: nope.json"]);
assert.equal(messages("const a = $r('app.media.icn');\n")[0], "Resource not found: app.media.icn. Did you mean 'app.media.icon'?");
assert.equal(messages("const a = $rawfile('dat.json');\n")[0], "Rawfile not found: dat.json. Did you mean 'data.json'?");

const sysCatalog = join(sdkRoot() ?? "", "openharmony/toolchains/id_defined.json");
const hasSysCatalog = Boolean(sdkRoot()) && existsSync(sysCatalog);
if (hasSysCatalog) {
    assert.deepEqual(messages("const a = $r('sys.color.ohos_id_color_text_primary');\n"), []);
    assert.match(
        messages("const a = $r('sys.color.ohos_id_color_text');\n")[0] ?? "",
        /^Resource not found: sys\.color\.ohos_id_color_text\. Did you mean 'sys\.color\.ohos_id_color_text_[^']+'\?$/u,
    );
} else {
    assert.deepEqual(messages("const a = $r('sys.color.ohos_id_color_text');\n"), []);
}

// A newly added string must be picked up without a restart.
assert.deepEqual(messages("const a = $r('app.string.fresh');\n"), ["Resource not found: app.string.fresh"]);
writeFileSync(join(resources, "base/element/string.json"), JSON.stringify({ string: [{ name: "app_name", value: "x" }, { name: "fresh", value: "y" }] }));
assert.deepEqual(messages("const a = $r('app.string.fresh');\n"), []);

function positionOf(text, needle) {
    const index = text.indexOf(needle);
    assert.ok(index >= 0, `missing ${needle}`);
    const before = text.slice(0, index);
    return { line: before.split("\n").length - 1, character: index - (before.lastIndexOf("\n") + 1) };
}

function locations(text, needle) {
    writeFileSync(source, text);
    const document = TextDocument.create("file://" + source, "arkts", 1, text);
    return findResourceDefinition(document, positionOf(text, needle));
}

function uri(file) {
    return pathToFileURL(file).href;
}

const image = `@Component
struct Index {
  build() {
    Image($r('app.media.icon')).width(125).height(125).orientation(ImageRotateOrientation.AUTO)
  }
}
`;
assert.deepEqual(locations(image, "app.media.icon").map((hit) => hit.uri), [uri(join(resources, "base/media/icon.png"))]);
assert.equal(locations(image, "$r(").length, 1);
assert.equal(locations(image, ".width"), null);
assert.equal(locations(image, "Image($r"), null);
assert.deepEqual(locations("Image($r('app.media.missing'))\n", "app.media.missing"), []);
if (hasSysCatalog) {
    assert.equal(locations("$r('sys.color.ohos_id_color_text_primary')\n", "sys.color")[0].uri, pathToFileURL(sysCatalog).href);
} else {
    assert.deepEqual(locations("$r('sys.color.ohos_id_color_text')\n", "sys.color"), []);
}
assert.equal(locations("const icon = 'app.media.icon';\nImage($r(icon))\n", "$r(icon)"), null);
assert.equal(locations("Image($r(\"app.media.icon\"))\n", "app.media.icon")[0].uri, uri(join(resources, "base/media/icon.png")));

mkdirSync(join(resources, "dark/media"), { recursive: true });
writeFileSync(join(resources, "dark/media/icon.png"), "");
assert.deepEqual(locations("Image($r('app.media.icon'))\n", "app.media.icon").map((hit) => hit.uri), [
    uri(join(resources, "base/media/icon.png")),
    uri(join(resources, "dark/media/icon.png")),
]);

writeFileSync(join(resources, "base/media/badge.9.png"), "");
assert.equal(locations("$r('app.media.badge')\n", "app.media.badge")[0].uri, uri(join(resources, "base/media/badge.9.png")));

const stringHits = locations("Text($r('app.string.app_name'))\n", "app.string.app_name");
assert.equal(stringHits.length, 1);
assert.equal(stringHits[0].uri, uri(join(resources, "base/element/string.json")));
const stringText = JSON.stringify({ string: [{ name: "app_name", value: "x" }, { name: "fresh", value: "y" }] });
const nameAt = stringText.indexOf("app_name");
assert.deepEqual(stringHits[0].range, {
    start: { line: 0, character: nameAt },
    end: { line: 0, character: nameAt + "app_name".length },
});

assert.equal(locations("$rawfile('data.json')\n", "data.json")[0].uri, uri(join(resources, "rawfile/data.json")));
assert.deepEqual(locations("$rawfile('../../secret.txt')\n", "../../secret.txt"), []);

mkdirSync(join(resources, "base/profile"), { recursive: true });
writeFileSync(join(resources, "base/profile/main_pages.json"), "{}");
assert.equal(locations("$r('app.profile.main_pages')\n", "app.profile.main_pages")[0].uri, uri(join(resources, "base/profile/main_pages.json")));

const appMedia = join(root, "AppScope/resources/base/media");
mkdirSync(appMedia, { recursive: true });
writeFileSync(join(appMedia, "logo.png"), "");
assert.equal(locations("$r('app.media.logo')\n", "app.media.logo")[0].uri, uri(join(appMedia, "logo.png")));

function completions(text, needle) {
    writeFileSync(source, text);
    const document = TextDocument.create("file://" + source, "arkts", 1, text);
    return (buildResourceCompletionItems(document, positionOf(text, needle)) ?? []).map((item) => item.label);
}

assert.ok(completions("Image($r('app.media.'))\n", "app.media.").includes("app.media.icon"));
assert.ok(completions("Text($r('app.string.'))\n", "app.string.").includes("app.string.app_name"));
assert.ok(completions("const raw = $rawfile('da')\n", "da").includes("data.json"));
assert.equal(buildResourceCompletionItems(TextDocument.create("file://" + source, "arkts", 1, "const value = 1;\n"), { line: 0, character: 5 }), null);
if (hasSysCatalog) {
    assert.ok(completions("Text($r('sys.'))\n", "sys.").includes("sys.color"));
    assert.ok(completions("Text($r('sys.color.ohos_id_color_text_'))\n", "sys.color.ohos_id_color_text_").includes("sys.color.ohos_id_color_text_primary"));
}

const missingIcon = "const a = $r('app.media.icn');\n";
writeFileSync(source, missingIcon);
const missingDocument = TextDocument.create("file://" + source, "arkts", 1, missingIcon);
const missingDiagnostics = collectResourceDiagnostics(missingDocument);
const resourceActions = buildResourceActions(missingDocument, missingDiagnostics);
assert.equal(resourceActions[0]?.title, "Change to 'app.media.icon'");
assert.equal(resourceActions[0].edit.changes[missingDocument.uri][0].newText, "app.media.icon");

console.log("resource checks passed");
