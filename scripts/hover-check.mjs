import assert from "node:assert/strict";
import { TextDocument } from "vscode-languageserver-textdocument";
import { buildDeclaredTypeHover } from "../dist/typed-hover.js";

function positionOf(text, needle, offset = 0) {
    const index = text.indexOf(needle);
    assert.ok(index >= 0, `missing ${needle}`);
    const target = index + offset;
    const before = text.slice(0, target);
    return { line: before.split("\n").length - 1, character: target - (before.lastIndexOf("\n") + 1) };
}

const localText = `interface Client {
  isPrivate: boolean;
  upload(name: string): Promise<void>;
}

export function f(c: Client): void {
  c.upload('a');
  const flag = c.isPrivate;
}
`;
const localDocument = TextDocument.create("file:///tmp/hover-local.ets", "arkts", 1, localText);
const memberHover = buildDeclaredTypeHover(localDocument, positionOf(localText, "c.upload", 2));
assert.ok(memberHover.contents.value.includes("Member of `Client` `upload`"));
assert.ok(memberHover.contents.value.includes("upload(name: string): Promise<void>"));

const variableHover = buildDeclaredTypeHover(localDocument, positionOf(localText, "c: Client"));
assert.ok(variableHover.contents.value.includes("`c`: `Client`"));

const importedSource = `export interface Remote {
  ping(): void;
}
`;
const importedClient = `import { Remote } from './remote';

export function g(r: Remote): void {
  r.ping();
}
`;
const sourceDocument = TextDocument.create("file:///tmp/remote.ets", "arkts", 1, importedSource);
const clientDocument = TextDocument.create("file:///tmp/client.ets", "arkts", 1, importedClient);
const importedHover = buildDeclaredTypeHover(
    clientDocument,
    positionOf(importedClient, "r.ping", 2),
    [sourceDocument, clientDocument],
    () => sourceDocument,
);
assert.ok(importedHover.contents.value.includes("Member of `Remote` `ping`"));

const sdkText = `import common from '@ohos.app.ability.common';

export function f(context: common.UIAbilityContext): void {
  context.startAbility({});
}
`;
const sdkDocument = TextDocument.create("file:///tmp/hover-sdk.ets", "arkts", 1, sdkText);
const sdkHover = buildDeclaredTypeHover(sdkDocument, positionOf(sdkText, "context.startAbility", 8));
assert.ok(sdkHover.contents.value.includes("Member of `UIAbilityContext` `startAbility`"));

const inferredClient = `import { makeClient, Client } from './remote';

export function h(): void {
  const made = makeClient('x');
  console.log(made.isPrivate);
}
`;
const inferredRemote = `export interface Client { isPrivate: boolean; upload(name: string): Promise<void>; }
export function makeClient(name: string): Client {
  return { isPrivate: false, upload: async () => {} };
}
`;
const inferredRemoteDocument = TextDocument.create("file:///tmp/remote2.ets", "arkts", 1, inferredRemote);
const inferredDocument = TextDocument.create("file:///tmp/client2.ets", "arkts", 1, inferredClient);
const inferredHover = buildDeclaredTypeHover(inferredDocument, positionOf(inferredClient, "made.isPrivate", 1), [inferredRemoteDocument, inferredDocument], () => inferredRemoteDocument);
assert.ok(inferredHover.contents.value.includes("`made`: `Client`"));

const genericText = `interface Client { isPrivate: boolean }
export function f(m: Map<string, Client>): void {
  console.log(m);
}
`;
const genericDocument = TextDocument.create("file:///tmp/hover-generic.ets", "arkts", 1, genericText);
const genericHover = buildDeclaredTypeHover(genericDocument, positionOf(genericText, "console.log(m)", 12));
assert.ok(genericHover?.contents?.value?.includes("`m`: `Map<string, Client>`"), `generic hover: ${JSON.stringify(genericHover)}`);

const loopText = `interface Client { isPrivate: boolean }
export function f(list: Array<Client>): void {
  for (const item of list) {
    console.log(item);
  }
}
`;
const loopDocument = TextDocument.create("file:///tmp/hover-loop.ets", "arkts", 1, loopText);
const loopHover = buildDeclaredTypeHover(loopDocument, positionOf(loopText, "console.log(item)", 12));
assert.ok(loopHover?.contents?.value?.includes("`item`: `Client`"), `loop hover: ${JSON.stringify(loopHover)}`);

console.log("hover checks passed");
