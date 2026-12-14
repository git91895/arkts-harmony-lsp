import { readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { componentAttributeCompletions, componentSignatureHelp, listSdkModuleSpecifiers, sdkDefinitionForDocument, sdkHoverForDocument } from "../dist/sdk-resolver.js";
import { listExportNames, listOhpmSpecifiers, unresolvedImportDiagnostics } from "../dist/harmony-project.js";
import { qualifiedCompletions, qualifiedDefinition, refineSdkLocation, sdkCallSignature } from "../dist/sdk-symbols.js";

const indexPath = "/Users/ext.liliuqi1/untitled1/ohos/entry/src/main/ets/pages/Index.ets";
const text = readFileSync(indexPath, "utf8");
const uri = pathToFileURL(indexPath).toString();

function at(source, needle) {
    const offset = source.indexOf(needle);
    if (offset < 0) {
        throw new Error(`missing ${needle}`);
    }
    const line = source.slice(0, offset).split(/\n/u).length - 1;
    const character = offset - source.lastIndexOf("\n", offset - 1) - 1;
    return { line, character: character + Math.floor(needle.length / 2) };
}

const flutter = sdkDefinitionForDocument(text, at(text, "FlutterPage"), uri);
if (!flutter?.uri?.includes("FlutterPage.ets")) {
    throw new Error(`FlutterPage did not resolve: ${JSON.stringify(flutter)}`);
}
const common = sdkDefinitionForDocument(text, at(text, "@ohos.app.ability.common"), uri);
if (!common?.uri?.includes("@ohos.app.ability.common")) {
    throw new Error(`SDK import did not resolve: ${JSON.stringify(common)}`);
}
const hover = sdkHoverForDocument(text, at(text, "FlutterPage"), uri);
if (!hover?.contents?.value?.includes("struct FlutterPage")) {
    throw new Error(`hover missing struct: ${JSON.stringify(hover)}`);
}
const chain = 'Text("111").font';
const attributes = componentAttributeCompletions(chain, { line: 0, character: chain.length });
if (!attributes?.some((item) => item.label === "fontSize")) {
    throw new Error("fontSize missing from Text() completion");
}
const signature = componentSignatureHelp('Text("111").fontSize(', { line: 0, character: 'Text("111").fontSize('.length });
if (!signature?.signatures?.[0]?.label?.includes("fontSize")) {
    throw new Error(`signature missing: ${JSON.stringify(signature)}`);
}
const modules = listSdkModuleSpecifiers();
if (!modules.includes("@ohos.app.ability.common") || !modules.includes("@kit.ArkUI")) {
    throw new Error("SDK module list is incomplete");
}
const packages = listOhpmSpecifiers(indexPath);
if (!packages.includes("@ohos/flutter_ohos")) {
    throw new Error(`ohpm packages missing flutter: ${packages.join(",")}`);
}
const exports = listExportNames(fileURLToPath(flutter.uri));
if (!exports.includes("FlutterPage")) {
    throw new Error("FlutterPage export list failed");
}
const diagnostics = unresolvedImportDiagnostics("import missing from '@ohos.not_a_real_module_zzz';\n", () => false);
if (diagnostics.length !== 1) {
    throw new Error("unresolved import diagnostic missing");
}
const resolved = unresolvedImportDiagnostics(text, (specifier) => specifier.startsWith("@ohos"));
if (resolved.length !== 0) {
    throw new Error(`real imports were flagged: ${JSON.stringify(resolved)}`);
}
const ability = refineSdkLocation(sdkDefinitionForDocument(text, at(text, "UIAbilityContext"), uri));
if (!ability?.uri?.endsWith("/application/UIAbilityContext.d.ts")) {
    throw new Error(`UIAbilityContext alias was not followed: ${JSON.stringify(ability)}`);
}
const hub = qualifiedDefinition(text, at(text, "eventHub"), indexPath);
if (!hub?.uri?.endsWith("/application/Context.d.ts")) {
    throw new Error(`eventHub did not resolve: ${JSON.stringify(hub)}`);
}
function labels(source, needle) {
    const offset = source.lastIndexOf(needle);
    const line = source.slice(0, offset).split(/\n/u).length - 1;
    const character = offset - source.lastIndexOf("\n", offset - 1) - 1 + needle.length;
    return qualifiedCompletions(source, { line, character }, indexPath)?.map((item) => item.label) ?? [];
}
const contextMembers = labels(text, "this.context.");
if (!contextMembers.includes("eventHub") || !contextMembers.includes("abilityInfo")) {
    throw new Error(`context members missing: ${contextMembers.slice(0, 12).join(",")}`);
}
const commonMembers = labels("import common from '@ohos.app.ability.common'\ncommon.", "common.");
if (!commonMembers.includes("UIAbilityContext")) {
    throw new Error("common. completion missing UIAbilityContext");
}
const returned = labels("getContext(this).", "getContext(this).");
if (!returned.includes("eventHub")) {
    throw new Error(`getContext return members missing: ${returned.slice(0, 8).join(",")}`);
}
const ctorSource = "import { FlutterPage } from '@ohos/flutter_ohos'\nFlutterPage({ vi";
const ctor = componentAttributeCompletions(ctorSource, { line: 1, character: "FlutterPage({ vi".length }, uri);
if (!ctor?.some((item) => item.label === "viewId")) {
    throw new Error(`FlutterPage fields missing: ${JSON.stringify(ctor)}`);
}
const callSignature = sdkCallSignature("getContext(", { line: 0, character: "getContext(".length }, indexPath);
if (!callSignature?.signatures?.[0]?.label?.includes("getContext")) {
    throw new Error(`getContext signature missing: ${JSON.stringify(callSignature)}`);
}
console.log("smoke ok", {
    flutter: flutter.uri,
    sdkModules: modules.length,
    ohpm: packages,
    fontSize: attributes.length,
});
