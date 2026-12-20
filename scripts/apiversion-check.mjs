import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TextDocument } from "vscode-languageserver-textdocument";
import { collectApiVersionDiagnostics } from "../dist/api-version-diagnostics.js";

const root = mkdtempSync(join(tmpdir(), "arkts-apiver-"));
const pages = join(root, "entry/src/main/ets/pages");
mkdirSync(pages, { recursive: true });
const source = `import window from '@ohos.window';

export function pick(): void {
  window.getVisibleWindowInfo().then(() => {
  });
}
`;
writeFileSync(join(pages, "Index.ets"), source);

function messages(compatible) {
    writeFileSync(join(root, "build-profile.json5"), JSON.stringify({ app: { products: [{ name: "default", compatibleSdkVersion: compatible }] } }));
    const file = join(pages, "Index.ets");
    return collectApiVersionDiagnostics(TextDocument.create("file://" + file, "arkts", 1, source)).map((item) => item.message);
}

assert.deepEqual(messages("6.0.2(22)"), []);
assert.deepEqual(messages("3.1.0(9)"), ["'window.getVisibleWindowInfo' requires API 18, but compatibleSdkVersion is 9."]);

// A framework method on `this` (declared on the component base classes).
const structSource = `@Entry
@Component
struct Page {
  build() {
    Column() {
      Text(this.getUniqueId())
    }
  }
}
`;
writeFileSync(join(pages, "Page.ets"), structSource);
function structMessages(compatible) {
    writeFileSync(join(root, "build-profile.json5"), JSON.stringify({ app: { products: [{ name: "default", compatibleSdkVersion: compatible }] } }));
    const file = join(pages, "Page.ets");
    return collectApiVersionDiagnostics(TextDocument.create("file://" + file, "arkts", 1, structSource)).map((item) => item.message);
}
assert.deepEqual(structMessages("6.0.2(22)"), []);
assert.deepEqual(structMessages("3.0.0(8)"), ["'this.getUniqueId' requires API 12, but compatibleSdkVersion is 8."]);

// Local fields and methods must not inherit an SDK attribute `@since`.
const localCountSource = `export class StatInfo {
  private count: number = 0;
  getCount(): number { return this.count; }
  setCount(count: number): void { this.count = count; }
}
`;
const localCountFile = join(pages, "LocalCount.ets");
writeFileSync(localCountFile, localCountSource);
writeFileSync(join(root, "build-profile.json5"), JSON.stringify({ app: { products: [{ name: "default", compatibleSdkVersion: "5.0.0(12)" }] } }));
assert.deepEqual(
    collectApiVersionDiagnostics(TextDocument.create("file://" + localCountFile, "arkts", 1, localCountSource)).map((item) => item.message),
    [],
);

const localMethodSource = `@Component
struct Page {
  count(): void {}
  build() {
    this.count();
  }
}
`;
writeFileSync(join(pages, "LocalMethod.ets"), localMethodSource);
assert.deepEqual(
    collectApiVersionDiagnostics(TextDocument.create("file://" + join(pages, "LocalMethod.ets"), "arkts", 1, localMethodSource)).map((item) => item.message),
    [],
);

// Permissions declared in module.json5.
const mainDir = join(root, "entry/src/main");
writeFileSync(join(mainDir, "module.json5"), JSON.stringify({ module: { name: "entry", requestPermissions: [] } }));
const geoSource = `import geolocation from '@ohos.geolocation';

export function locate(): void {
  geolocation.getCurrentLocation({ priority: 0 }, () => {
  });
}
`;
writeFileSync(join(pages, "Geo.ets"), geoSource);
function geoMessages(permissions) {
    writeFileSync(join(mainDir, "module.json5"), JSON.stringify({ module: { name: "entry", requestPermissions: permissions } }));
    writeFileSync(join(root, "build-profile.json5"), JSON.stringify({ app: { products: [{ name: "default", compatibleSdkVersion: "5.0.0(12)" }] } }));
    const file = join(pages, "Geo.ets");
    return collectApiVersionDiagnostics(TextDocument.create("file://" + file, "arkts", 1, geoSource)).map((item) => item.message);
}
assert.ok(geoMessages([]).some((message) => message.includes("requires permission 'ohos.permission.LOCATION'")));
assert.ok(!geoMessages([{ name: "ohos.permission.LOCATION" }]).some((message) => message.includes("requires permission")));

// Members of SDK classes: `ctx.startAbility` (since 9) and `w.show` (deprecated 9).
const memberSource = `import window from '@ohos.window';
import common from '@ohos.app.ability.common';

export function f(w: window.Window, ctx: common.UIAbilityContext): void {
  w.show();
  ctx.startAbility({});
}
`;
const memberFile = join(pages, "Member.ets");
writeFileSync(memberFile, memberSource);
writeFileSync(join(root, "build-profile.json5"), JSON.stringify({ app: { products: [{ name: "default", compatibleSdkVersion: "3.0.0(8)" }] } }));
const memberMessages = collectApiVersionDiagnostics(TextDocument.create("file://" + memberFile, "arkts", 1, memberSource)).map((item) => item.message);
assert.ok(memberMessages.some((message) => message.includes("'ctx.startAbility' requires API 9")), `member since: ${memberMessages.join(" | ")}`);
assert.ok(memberMessages.some((message) => message.includes("'w.show' is deprecated since API 9")), `member deprecated: ${memberMessages.join(" | ")}`);

// A local type member must not throw inside the SDK member lookup.
const localMemberText = `interface Client { upload(): void }
export function f(c: Client): void {
  c.upload();
}
`;
const localMemberFile = join(pages, "LocalMember.ets");
writeFileSync(localMemberFile, localMemberText);
writeFileSync(join(root, "build-profile.json5"), JSON.stringify({ app: { products: [{ name: "default", compatibleSdkVersion: "5.0.0(12)" }] } }));
assert.deepEqual(
    collectApiVersionDiagnostics(TextDocument.create("file://" + localMemberFile, "arkts", 1, localMemberText)).map((item) => item.message),
    [],
);

console.log("api version checks passed");
