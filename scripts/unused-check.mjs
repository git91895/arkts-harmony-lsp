import assert from "node:assert/strict";
import { TextDocument } from "vscode-languageserver-textdocument";
import { collectUnusedImportDiagnostics } from "../dist/unused-diagnostics.js";

let sequence = 0;
function messages(text) {
    sequence += 1;
    const document = TextDocument.create(`file:///tmp/unused-${sequence}.ets`, "arkts", 1, text);
    return collectUnusedImportDiagnostics(document).map((item) => item.message);
}

assert.deepEqual(messages(`import { FlutterPage } from '@ohos/flutter_ohos';
import common from '@ohos.app.ability.common';
import { Text as T } from './x';

export function f(ctx: common.UIAbilityContext): T {
  return null as unknown as T;
}
`).sort(), ["Unused import 'FlutterPage'.", "'ctx' is declared but never used."].sort());

assert.deepEqual(messages(`import { Text as T } from './x';

export const value: T = null as unknown as T;
`), []);

assert.deepEqual(messages(`import * as ns from './y';

export function g(): string {
  return ns.name;
}
`), []);

assert.deepEqual(messages(`export function f(a: number, b: number): number {
  const unusedLocal = 1;
  const used = a;
  return used;
}
`), ["'b' is declared but never used.", "'unusedLocal' is declared but its value is never read."].sort());

assert.deepEqual(messages(`export const exported = 1;

export function g(cb: (x: number) => void): void {
}
`), ["'cb' is declared but never used."]);

// The same name in another function must not hide an unused declaration, and
// callback parameters mirror the framework signature.
assert.deepEqual(messages(`export function used(value: number): number {
  return value;
}

export function unused(value: number): number {
  return 0;
}

export function callback(): void {
  Button('x').onClick((event) => {
  });
}
`), ["'value' is declared but never used."]);

// File-level names are resolved separately from function-local shadows.
assert.deepEqual(messages(`const name = 1;
function b(): void {
  const name = 2;
  console.log(name);
}
`), ["'name' is declared but its value is never read."]);

assert.deepEqual(messages(`import { name } from './x';
function b(): void {
  const name = 2;
  console.log(name);
}
`), ["Unused import 'name'."]);

assert.deepEqual(messages(`import { name } from './x';
function b(): void {
  console.log(name);
}
`), []);

assert.deepEqual(messages(`const name = 1;
function b(): void {
  console.log(name);
}
`), []);

// Block-level shadowing: the inner declaration is used inside the block, the
// outer one is not used anywhere.
assert.deepEqual(messages(`const name = 1;
function b(): void {
  {
    const name = 2;
    console.log(name);
  }
}
`), ["'name' is declared but its value is never read."]);

assert.deepEqual(messages(`const name = 1;
function b(): void {
  {
    const name = 2;
  }
  console.log(name);
}
`), ["'name' is declared but its value is never read."]);

// Object literal values, parameter defaults, and field initializers are uses,
// not declarations.
assert.deepEqual(messages(`const token = 1;
export const options = { token: token };
`), []);

assert.deepEqual(messages(`const fallback = 1;
export function f(value = fallback): void {
  console.log(value);
}
`), []);

assert.deepEqual(messages(`const initial = 1;
export class Box {
  value = initial;
}
`), []);

assert.deepEqual(messages(`const token = 1;
export const options = { token: 2 };
`), ["'token' is declared but its value is never read."]);

// Loop bindings are declarations too: an empty loop leaves its item unused, and
// a second loop with the same name does not count as a use of the first.
assert.deepEqual(messages(`export function f(list: Array<number>): void {
  for (const item of list) {
  }
}
`), ["'item' is declared but its value is never read."]);

assert.deepEqual(messages(`export function f(a: Array<number>, b: Array<number>): void {
  for (const item of a) {
  }
  for (const item of b) {
    console.log(item);
  }
}
`), ["'item' is declared but its value is never read."]);

// A switch body is one block scope: a case-local declaration shadows outside
// names, and the two do not count as uses of each other.
assert.deepEqual(messages(`const name = 1;
export function f(x: number): void {
  switch (x) {
    case 1: {
      const name = 2;
      console.log(name);
      break;
    }
  }
}
`), ["'name' is declared but its value is never read."]);

assert.deepEqual(messages(`const name = 1;
export function f(x: number): void {
  switch (x) {
    case 1: {
      const name = 2;
      break;
    }
  }
  console.log(name);
}
`), ["'name' is declared but its value is never read."]);

console.log("unused import checks passed");
