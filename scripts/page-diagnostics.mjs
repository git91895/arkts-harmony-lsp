import { TextDocument } from "vscode-languageserver-textdocument";
import { collectPageDiagnostics } from "../dist/page-diagnostics.js";

function check(source) {
    const document = TextDocument.create("file:///tmp/Page.ets", "ets", 1, source);
    return collectPageDiagnostics(document).map((item) => item.message);
}

const clean = `
import { FlutterPage } from '@ohos/flutter_ohos'
@Entry
@Component
struct Index {
  build() {
    Column() {
      FlutterPage({ viewId: "a" })
      Row(){}.alignItems()
      Text("a").width(1)
    }
  }
  onBackPress(): boolean {
    return true
  }
}
`;
const cleanMessages = check(clean);
if (cleanMessages.length !== 0) {
    throw new Error(`clean page reported ${cleanMessages.join(" | ")}`);
}

const loose = clean.replace('Text("a").width(1)', "Text()1111111");
const looseMessages = check(loose);
if (!looseMessages.some((message) => message.includes("1111111"))) {
    throw new Error(`loose token not reported: ${looseMessages.join(" | ")}`);
}

const unknown = clean.replace('Text("a").width(1)', "NoSuchWidget()");
const unknownMessages = check(unknown);
if (!unknownMessages.some((message) => message.includes("NoSuchWidget"))) {
    throw new Error(`unknown component not reported: ${unknownMessages.join(" | ")}`);
}

const badAttr = clean.replace('Text("a").width(1)', 'Text("a").notARealThing()');
const badAttrMessages = check(badAttr);
if (!badAttrMessages.some((message) => message.includes("notARealThing"))) {
    throw new Error(`bad attribute not reported: ${badAttrMessages.join(" | ")}`);
}

const broken = `
@Entry
@Component
struct Index {
  build() {
    Column() {
      Text()
    }}
  }
  onBackPress(): boolean {
    return true
  }
}
`;
const brokenMessages = check(broken);
if (brokenMessages.length === 0) {
    throw new Error("extra brace produced no diagnostic");
}

const margin = clean.replace('Text("a").width(1)', "Text('a').margin({ left: qqw }).fontSize(18).fontWeight(FontWeight.Medium).fontColor('#1A1A1A').maxLines(1)");
const marginMessages = check(margin);
if (!marginMessages.some((message) => message.includes("qqw"))) {
    throw new Error(`margin qqw not reported: ${marginMessages.join(" | ")}`);
}
if (marginMessages.some((message) => message.includes("fontSize") || message.includes("fontColor") || message.includes("maxLines") || message.includes("fontWeight"))) {
    throw new Error(`valid chain was flagged: ${marginMessages.join(" | ")}`);
}

const badLeft = clean.replace('Text("a").width(1)', "Text('a').margin({ left: true })");
const badLeftMessages = check(badLeft);
if (!badLeftMessages.some((message) => message.includes("left") && message.includes("布尔"))) {
    throw new Error(`margin boolean not reported: ${badLeftMessages.join(" | ")}`);
}

const goodMargin = clean.replace('Text("a").width(1)', "Text('a').margin({ left: 8 }).margin({ left: '8vp' })");
const goodMarginMessages = check(goodMargin);
if (goodMarginMessages.length !== 0) {
    throw new Error(`valid margin was flagged: ${goodMarginMessages.join(" | ")}`);
}

const named = `
let qqw = 8
${clean.replace('Text("a").width(1)', "Text('a').margin({ left: qqw })")}
`;
const namedMessages = check(named);
if (namedMessages.some((message) => message.includes("qqw"))) {
    throw new Error(`declared qqw was flagged: ${namedMessages.join(" | ")}`);
}

const stringLines = clean.replace('Text("a").width(1)', 'Text("a").maxLines("1")');
const stringLineMessages = check(stringLines);
if (!stringLineMessages.some((message) => message.includes("maxLines") && message.includes("字符串"))) {
    throw new Error(`maxLines string not reported: ${stringLineMessages.join(" | ")}`);
}
console.log("page diagnostics ok", { looseMessages, unknownMessages, badAttrMessages, brokenMessages, marginMessages, badLeftMessages, stringLineMessages });
