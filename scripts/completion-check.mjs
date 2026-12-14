import assert from "node:assert/strict";
import { TextDocument } from "vscode-languageserver-textdocument";
import { buildChainedCallCompletionItems, buildCompletionItems, buildEnumMemberCompletionItems, buildLocalCompletionItems, buildTypedMemberCompletionItems } from "../dist/completion.js";

let sequence = 0;
function positionAfter(text, needle) {
    const offset = text.lastIndexOf(needle) + needle.length;
    const before = text.slice(0, offset);
    return { line: before.split("\n").length - 1, character: offset - (before.lastIndexOf("\n") + 1) };
}
function documentFor(text) {
    sequence += 1;
    return TextDocument.create(`file:///tmp/comp-${sequence}.ets`, "arkts", 1, text);
}

const enumText = `enum Mode { Fast, Slow }

const value = Mode.
`;
const enumDocument = documentFor(enumText);
const enumPosition = positionAfter(enumText, "Mode.");
assert.deepEqual(buildEnumMemberCompletionItems(enumDocument, enumPosition).map((item) => item.label), ["Fast", "Slow"]);

const sdkText = `const weight = FontWeight.
`;
const sdkDocument = documentFor(sdkText);
const sdkPosition = positionAfter(sdkText, "FontWeight.");
const sdkItems = buildEnumMemberCompletionItems(sdkDocument, sdkPosition).map((item) => item.label);
assert.ok(sdkItems.includes("Medium"), `expected FontWeight.Medium, got ${sdkItems.join(", ")}`);

const localText = `@Component
struct Page {
  @State title: string = '';

  helper(input: number): void {
    const localValue = 1;
    loc
  }
}
`;
const localDocument = documentFor(localText);
const localPosition = positionAfter(localText, "    loc");
assert.deepEqual(buildLocalCompletionItems(localDocument, localPosition, "loc").map((item) => item.label), ["localValue"]);
assert.ok(buildLocalCompletionItems(localDocument, localPosition, "inp").some((item) => item.label === "input"));

const merged = buildCompletionItems([localDocument], localDocument, localPosition);
assert.ok(merged.some((item) => item.label === "localValue"));

const typedText = `interface Client { isPrivate: boolean; upload(): void; name: string }

@Component
struct Page {
  client: Client | undefined = undefined;

  helper(): void {
    const c: Client = this.client!;
    c.
    this.client.
  }
}
`;
const typedDocument = documentFor(typedText);
for (const needle of ["    c.", "    this.client."]) {
    const typedPosition = positionAfter(typedText, needle);
    const labels = (buildTypedMemberCompletionItems(typedDocument, typedPosition) ?? []).map((item) => item.label);
    assert.deepEqual(labels, ["isPrivate", "upload", "name"], `${needle.trim()} -> ${labels.join(", ")}`);
}
assert.equal(buildTypedMemberCompletionItems(typedDocument, { line: 0, character: 0 }), null);

const sdkTypeText = `import common from '@ohos.app.ability.common';

export function f(context: common.UIAbilityContext): void {
  context.
}
`;
const sdkTypeDocument = documentFor(sdkTypeText);
const sdkTypePosition = positionAfter(sdkTypeText, "  context.");
const sdkMembers = (buildTypedMemberCompletionItems(sdkTypeDocument, sdkTypePosition) ?? []).map((item) => item.label);
assert.ok(sdkMembers.includes("startAbility"), `expected UIAbilityContext.startAbility, got ${sdkMembers.slice(0, 8).join(", ")}`);
assert.ok(sdkMembers.includes("filesDir"), "expected inherited Context.filesDir");

const inheritedText = `interface Base { id: number; touch(): void }
interface Client extends Base { name: string }

export function f(c: Client): void {
  c.
}
`;
const inheritedDocument = documentFor(inheritedText);
const inheritedMembers = (buildTypedMemberCompletionItems(inheritedDocument, positionAfter(inheritedText, "  c.")) ?? []).map((item) => item.label);
assert.deepEqual(inheritedMembers, ["id", "touch", "name"]);

const chainText = `@Component
struct P {
  build() {
    Column() {
      Text(String(this.getUIContext().))
    }
  }
}
`;
const chainDocument = documentFor(chainText);
const chainPosition = positionAfter(chainText, "this.getUIContext().");
const chainLabels = (buildChainedCallCompletionItems(chainDocument, chainPosition) ?? []).map((item) => item.label);
assert.ok(chainLabels.includes("getHostContext"), `expected UIContext.getHostContext, got ${chainLabels.slice(0, 8).join(", ")}`);

const localChainText = `interface Point { x: number; y: number }

export function getPoint(): Point {
  return { x: 0, y: 0 };
}

export function f(): void {
  getPoint().
}
`;
const localChainDocument = documentFor(localChainText);
const localChainLabels = (buildChainedCallCompletionItems(localChainDocument, positionAfter(localChainText, "  getPoint().")) ?? []).map((item) => item.label);
assert.deepEqual(localChainLabels, ["x", "y"]);

const inferredClient = `import { makeClient, Client } from './remote';

export function h(): void {
  const made = makeClient('x');
  made.
}
`;
const inferredRemote = `export interface Client { isPrivate: boolean; upload(name: string): Promise<void>; }
export function makeClient(name: string): Client {
  return { isPrivate: false, upload: async () => {} };
}
`;
const inferredDocument = TextDocument.create("file:///tmp/comp-client.ets", "arkts", 1, inferredClient);
const inferredRemoteDocument = TextDocument.create("file:///tmp/remote.ets", "arkts", 1, inferredRemote);
const inferredLabels = (buildTypedMemberCompletionItems(inferredDocument, positionAfter(inferredClient, "  made."), [inferredRemoteDocument, inferredDocument]) ?? []).map((item) => item.label);
assert.deepEqual(inferredLabels, ["isPrivate", "upload"]);

const containerText = `interface Client { isPrivate: boolean; upload(): void }
export function f(m: Map<string, Client>, list: Array<Client>): void {
  m.
  list.
  m.get('k').
  list[0].
}
`;
const containerDocument = documentFor(containerText);
const mapLabels = (buildTypedMemberCompletionItems(containerDocument, positionAfter(containerText, "  m.")) ?? []).map((item) => item.label);
assert.ok(mapLabels.includes("get") && mapLabels.includes("size"), `Map members: ${mapLabels.join(", ")}`);
const arrayLabels = (buildTypedMemberCompletionItems(containerDocument, positionAfter(containerText, "  list.")) ?? []).map((item) => item.label);
assert.ok(arrayLabels.includes("push") && arrayLabels.includes("length"), `Array members: ${arrayLabels.join(", ")}`);
const getLabels = (buildChainedCallCompletionItems(containerDocument, positionAfter(containerText, "  m.get('k')."), [containerDocument]) ?? []).map((item) => item.label);
assert.deepEqual(getLabels, ["isPrivate", "upload"]);
const indexLabels = (buildChainedCallCompletionItems(containerDocument, positionAfter(containerText, "  list[0]."), [containerDocument]) ?? []).map((item) => item.label);
assert.deepEqual(indexLabels, ["isPrivate", "upload"]);

const boxText = `interface Client { isPrivate: boolean; upload(): void }
class Box<T> {
  value: T;
  get(): T { return this.value; }
}
export function f(b: Box<Client>): void {
  b.value.
}
`;
const boxDocument = documentFor(boxText);
const valueLabels = (buildTypedMemberCompletionItems(boxDocument, positionAfter(boxText, "  b.value.")) ?? []).map((item) => item.label);
assert.deepEqual(valueLabels, ["isPrivate", "upload"]);

const boxGetText = `interface Client { isPrivate: boolean; upload(): void }
class Box<T> {
  value: T;
  get(): T { return this.value; }
}
export function f(b: Box<Client>): void {
  b.get().
}
`;
const boxGetDocument = documentFor(boxGetText);
const genericGetLabels = (buildChainedCallCompletionItems(boxGetDocument, positionAfter(boxGetText, "  b.get()."), [boxGetDocument]) ?? []).map((item) => item.label);
assert.deepEqual(genericGetLabels, ["isPrivate", "upload"]);

const loopText = `interface Client { isPrivate: boolean }
export function f(list: Array<Client>): void {
  for (const item of list) {
    item.
  }
}
`;
const loopDocument = documentFor(loopText);
const loopLabels = (buildTypedMemberCompletionItems(loopDocument, positionAfter(loopText, "    item.")) ?? []).map((item) => item.label);
assert.deepEqual(loopLabels, ["isPrivate"]);

const constraintText = `interface Base { id: number }
function f<U extends Base>(u: U): void {
  u.
}
`;
const constraintDocument = documentFor(constraintText);
const constraintLabels = (buildTypedMemberCompletionItems(constraintDocument, positionAfter(constraintText, "  u."), [constraintDocument]) ?? []).map((item) => item.label);
assert.deepEqual(constraintLabels, ["id"]);

const awaitText = `interface Client { isPrivate: boolean; upload(): void }
export function load(): Promise<Client> { return null as unknown as Promise<Client>; }
export async function f(): Promise<void> {
  await load().
}
`;
const awaitDocument = documentFor(awaitText);
const awaitLabels = (buildChainedCallCompletionItems(awaitDocument, positionAfter(awaitText, "  await load()."), [awaitDocument]) ?? []).map((item) => item.label);
assert.deepEqual(awaitLabels, ["isPrivate", "upload"]);

const destructureText = `interface Client { isPrivate: boolean }
export function f(m: Map<string, Client>): void {
  for (const [key, value] of m.entries()) {
    value.
  }
}
`;
const destructureDocument = documentFor(destructureText);
const destructureLabels = (buildTypedMemberCompletionItems(destructureDocument, positionAfter(destructureText, "    value."), [destructureDocument]) ?? []).map((item) => item.label);
assert.deepEqual(destructureLabels, ["isPrivate"]);

const shadowText = `interface ClientA { a: number }
interface ClientB { b: number }
export function f(c: ClientA): void {
  c.
}
export function g(c: ClientB): void {
  c.
}
`;
const shadowDocument = documentFor(shadowText);
const firstLabels = (buildTypedMemberCompletionItems(shadowDocument, { line: 3, character: 4 }, [shadowDocument]) ?? []).map((item) => item.label);
const secondLabels = (buildTypedMemberCompletionItems(shadowDocument, { line: 6, character: 4 }, [shadowDocument]) ?? []).map((item) => item.label);
assert.deepEqual(firstLabels, ["a"]);
assert.deepEqual(secondLabels, ["b"]);

const argsChainText = `interface Point { x: number; y: number }
export function getPoint(n: number): Point { return null as unknown as Point; }
export function f(): void {
  getPoint(1).
}
`;
const argsChainDocument = documentFor(argsChainText);
const argsChainLabels = (buildChainedCallCompletionItems(argsChainDocument, positionAfter(argsChainText, "  getPoint(1)."), [argsChainDocument]) ?? []).map((item) => item.label);
assert.deepEqual(argsChainLabels, ["x", "y"]);

const aliasText = `type Point = { x: number; y: number };
export function f(p: Point): void {
  p.
}
`;
const aliasDocument = documentFor(aliasText);
const aliasLabels = (buildTypedMemberCompletionItems(aliasDocument, positionAfter(aliasText, "  p."), [aliasDocument]) ?? []).map((item) => item.label);
assert.deepEqual(aliasLabels, ["x", "y"]);

const shadowContainerText = `interface ClientA { a: number }
interface ClientB { b: number }
const list: Array<ClientA> = [];
export function f(): void {
  const list: Array<ClientB> = [];
  for (const item of list) {
    item.
  }
}
`;
const shadowContainerDocument = documentFor(shadowContainerText);
const shadowLoopLabels = (buildTypedMemberCompletionItems(shadowContainerDocument, positionAfter(shadowContainerText, "    item."), [shadowContainerDocument]) ?? []).map((item) => item.label);
assert.deepEqual(shadowLoopLabels, ["b"]);

const blockShadowText = `interface ClientA { a: number }
interface ClientB { b: number }
const c: ClientA = null as unknown as ClientA;
export function f(): void {
  {
    const c: ClientB = null as unknown as ClientB;
    c.
  }
  c.
}
`;
const blockShadowDocument = documentFor(blockShadowText);
const innerLabels = (buildTypedMemberCompletionItems(blockShadowDocument, positionAfter(blockShadowText, "    c."), [blockShadowDocument]) ?? []).map((item) => item.label);
assert.deepEqual(innerLabels, ["b"]);

const twoLoopsText = `interface ClientA { a: number }
interface ClientB { b: number }
export function f(listA: Array<ClientA>, listB: Array<ClientB>): void {
  for (const item of listA) {
    item.
  }
  for (const item of listB) {
    item.
  }
}
`;
const twoLoopsDocument = documentFor(twoLoopsText);
const loopLines = twoLoopsText.split("\n");
const itemLines = loopLines.map((line, index) => line === "    item." ? index : -1).filter((index) => index >= 0);
assert.equal(itemLines.length, 2);
assert.deepEqual(
    (buildTypedMemberCompletionItems(twoLoopsDocument, { line: itemLines[0], character: 9 }, [twoLoopsDocument]) ?? []).map((item) => item.label),
    ["a"],
);
assert.deepEqual(
    (buildTypedMemberCompletionItems(twoLoopsDocument, { line: itemLines[1], character: 9 }, [twoLoopsDocument]) ?? []).map((item) => item.label),
    ["b"],
);

const switchText = `interface ClientA { a: number }
interface ClientB { b: number }
const c: ClientA = null as unknown as ClientA;
export function f(x: number): void {
  switch (x) {
    case 1: {
      const c: ClientB = null as unknown as ClientB;
      c.
    }
  }
  c.
}
`;
const switchDocument = documentFor(switchText);
const switchLines = switchText.split("\n");
const switchItemLines = switchLines.map((line, index) => line === "      c." || line === "  c." ? index : -1).filter((index) => index >= 0);
assert.deepEqual(
    (buildTypedMemberCompletionItems(switchDocument, { line: switchItemLines[0], character: switchLines[switchItemLines[0]].length }, [switchDocument]) ?? []).map((item) => item.label),
    ["b"],
);
assert.deepEqual(
    (buildTypedMemberCompletionItems(switchDocument, { line: switchItemLines[1], character: switchLines[switchItemLines[1]].length }, [switchDocument]) ?? []).map((item) => item.label),
    ["a"],
);

console.log("completion checks passed");
