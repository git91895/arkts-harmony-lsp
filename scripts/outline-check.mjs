import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { TextDocument } from "vscode-languageserver-textdocument";
import { collectHierarchicalDocumentSymbols } from "../dist/symbols.js";
import { buildLinkedHover } from "../dist/hover.js";
import { resolveImportedDocument } from "../dist/project.js";
import { resolveImportedComponents } from "../dist/component-resolver.js";
import { findDefinitions } from "../dist/navigation.js";

const outlineText = `export class Client {
  name: string = '';
  ping(): void {}
}
export interface Remote {
  id: number;
}
export enum Status {
  Ready,
  Done = 1,
}
`;
const outline = collectHierarchicalDocumentSymbols(
    TextDocument.create("file:///tmp/outline.ets", "arkts", 1, outlineText),
);
assert.deepEqual(outline.map((item) => item.name), ["Client", "Remote", "Status"]);
assert.deepEqual(outline[0].children.map((item) => item.name), ["name", "ping"]);
assert.deepEqual(outline[1].children.map((item) => item.name), ["id"]);
assert.ok(outline[2].children.some((item) => item.name === "Ready"));
assert.ok(outline[2].children.some((item) => item.name === "Done"));

const root = mkdtempSync(join(tmpdir(), "arkts-barrel-hover-"));
mkdirSync(join(root, "src"), { recursive: true });
writeFileSync(join(root, "src/Client.ets"), "export class Client {\n  ping(): void {}\n}\n");
writeFileSync(join(root, "Index.ets"), "export { Client } from './src/Client';\n");
writeFileSync(join(root, "oh-package.json5"), JSON.stringify({ name: "barrel", main: "Index.ets" }));
const consumerPath = join(root, "Consumer.ets");
const consumerText = "import { Client } from './Index';\nconst client = new Client();\n";
writeFileSync(consumerPath, consumerText);
const consumer = TextDocument.create(pathToFileURL(consumerPath).toString(), "arkts", 1, consumerText);
const hover = buildLinkedHover(
    [consumer],
    consumer,
    { line: 0, character: consumerText.indexOf("Client") + 1 },
    (uri, specifier) => resolveImportedDocument(uri, specifier, [consumer]),
);
assert.ok(hover?.contents?.value?.includes("Client"), `barrel hover: ${JSON.stringify(hover)}`);
assert.ok(hover.contents.value.includes("Client.ets"), `barrel hover file: ${hover.contents.value}`);
assert.equal(buildLinkedHover([consumer], consumer, { line: 1, character: 0 }, () => null), null);

const harRoot = mkdtempSync(join(tmpdir(), "arkts-har-component-"));
mkdirSync(join(harRoot, "entry/src"), { recursive: true });
mkdirSync(join(harRoot, "oh_modules/uilib"), { recursive: true });
writeFileSync(join(harRoot, "oh-package.json5"), JSON.stringify({ name: "har-app" }));
writeFileSync(join(harRoot, "oh_modules/uilib/oh-package.json5"), JSON.stringify({ name: "uilib", main: "Index.ets" }));
writeFileSync(join(harRoot, "oh_modules/uilib/Card.ets"), "@Component\nexport struct Card {\n  build() {}\n}\n");
writeFileSync(join(harRoot, "oh_modules/uilib/Index.ets"), "export { Card } from './Card';\n");
const pagePath = join(harRoot, "entry/src/Index.ets");
const pageText = "import { Card } from 'uilib';\n@Entry\n@Component\nstruct Index {\n  build() {\n    Card()\n  }\n}\n";
writeFileSync(pagePath, pageText);
const page = TextDocument.create(pathToFileURL(pagePath).toString(), "arkts", 1, pageText);
const imported = resolveImportedComponents(page, [page]);
assert.equal(imported[0]?.structName, "Card", `HAR component: ${JSON.stringify(imported)}`);
assert.ok(imported[0]?.targetUri.endsWith("/Card.ets"), `HAR component file: ${imported[0]?.targetUri}`);
const cardHover = buildLinkedHover(
    [page],
    page,
    { line: 5, character: pageText.split("\n")[5].indexOf("Card") + 1 },
    (uri, specifier) => resolveImportedDocument(uri, specifier, [page]),
);
assert.ok(cardHover?.contents?.value?.includes("Card"), `HAR component hover: ${JSON.stringify(cardHover)}`);
assert.ok((cardHover?.contents?.value?.length ?? 0) < 800, `HAR component hover should stay short: ${cardHover?.contents?.value}`);
const cardDefinition = findDefinitions({ document: page, documents: [page], symbols: [] }, { line: 5, character: pageText.split("\n")[5].indexOf("Card") + 1 });
assert.ok(cardDefinition[0]?.uri.endsWith("/Card.ets"), `HAR component definition: ${JSON.stringify(cardDefinition)}`);

console.log("outline checks passed");
