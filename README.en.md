# arkts-harmony-lsp

Source: https://github.com/git91895/arkts-harmony-lsp · current version **0.3.0**

ArkTS language server for HarmonyOS. It reports diagnostics, completes, hovers, navigates, quick-fixes, and formats `.ets` files.

Maintainer: [qiqi2026](https://www.npmjs.com/~qiqi2026). This package continues the MIT-licensed `@fe-essential/arkts-lsp` 0.1.4 server and reuses the local HarmonyOS SDK, DevEco's compiler, and its Code Linter.

[中文说明](./README.md)

## Install and run

Node.js 20 or newer is required. Set `OHOS_SDK_ROOT` to the HarmonyOS SDK root, usually DevEco Studio's `sdk/default`; it may also point at a `sdk` directory containing `default/` or version-numbered subdirectories.

When it is unset the server probes per platform:

- **macOS**: `/Applications/DevEco-Studio.app/Contents/sdk/default`, `~/Library/OpenHarmony/Sdk`
- **Windows**: `%ProgramFiles%\Huawei\DevEco Studio\sdk\default` (plus the same path under `Program Files (x86)` and `%LOCALAPPDATA%`)
- Any platform: `~/OpenHarmony/Sdk`

```bash
npm install -g arkts-harmony-lsp
arkts-lsp --stdio
```

## What it does

### Diagnostics

- **DevEco compiler**: loads the SDK's `ohos-typescript@4.9.5-r4`, runs the official `ArkTSLinter_1_1` and the semantic/syntactic diagnostics (`Cannot find name`, type mismatches, unknown keywords, ...) with DevEco's wording, positions, and severities. Compiler flags mirror `ets-loader/tsconfig.json`, SDK modules resolve through `@ohos.*`, and ohpm packages go through the project resolver.
- **Worker thread**: compiler diagnostics run off the main thread, about 0.7 seconds after typing stops; hover during a check answers in ~20 ms.
- **Code Linter**: runs DevEco's `plugins/codelinter` CLI with the project's `code-linter.json5` (`@security/*`, `@performance/*`, `@typescript-eslint/*`), on open and save only.
- **API level**: compares `compatibleSdkVersion` from `build-profile.json5` with the `@since` tag of imports, namespace members, framework methods such as `this.getUniqueId()`, and SDK class/interface members such as `context.startAbility` and `window.Window.show`.
- **Deprecation hints**: `@deprecated since N` is shown as a hint.
- **Permissions**: `@permission` tags (including class members) are compared with the module's `requestPermissions`.
- **Component arguments**: the SDK `*Interface` signatures verify argument count and literal/object types (`Image()` missing its source, `Button(1, 2)` where the second argument is not `ButtonOptions`).
- **Resources**: `$r('app.*')` / `$rawfile()` existence across the module and AppScope, all qualifiers and nested rawfiles; `$r` passed to a `number`/`string`-only attribute is reported.
- **Routes**: every `@Entry` page is registered in `main_pages.json`; `router.pushUrl` / `replaceUrl` and `loadContent` targets exist.
- **Unused declarations**: imports, locals, and parameters as hints (`_`-prefixed names, method parameters, and parameters inside type signatures are skipped).
- **Config**: `module.json5` `srcEntry`/`mainElement`/`$profile:`/icon and label resources/`deviceTypes`/`module.type`/`extensionAbility.type`/permission names/metadata; `app.json5` `bundleName`/`versionCode`/resources; `build-profile.json5` `compatibleSdkVersion` and `modules[].srcPath`.
- **Project diagnostics**: three seconds after startup, files that are not open get a lightweight pass (structure rules, resources, routes, unused declarations, component arguments, API level) published through `publishDiagnostics`.
- **Fallback rules**: without an SDK, a built-in ArkTS rule set and a lightweight type model cover `var`, `any`, `delete`, destructuring, decorators, and ArkUI structure checks (missing `build()`, `@Entry` without `@Component`, `build()` with parameters, ...).

### Completion

- Enum members: `FontWeight.`, local `enum`s.
- Scope-aware: locals, parameters, struct/class members, top-level declarations.
- Declared types: `this.client.`, `c.`, SDK types such as `context: common.UIAbilityContext`, including `extends` base members and `type X = { ... }` object types.
- Generics: `Map<string, Client>` offers `get/set/size`, `Array<Client>` offers `push/length`; `m.get('k').` and `list[0].` offer `Client` members; `Box<Client>`'s `value`/`get()` resolve `T` to `Client`.
- Inference: `const made = makeClient(...)`, `window.getLastWindow(...)`, `as`/ternary/index/`new`/`!`, `for (const item of list)`, `map.keys()/values()`, `entries()` destructuring, generic constraints `U extends Base`.
- Chains: `this.getUIContext().`, `getPoint().`, `await load().`.
- Component attributes, signature help, and ohpm component constructor fields (unchanged from the base server).

### Hover and definition

- Hover: declared types (including generics), inferred call return types, member signatures (local, cross-module, SDK), loop variables.
- Definition: local variables/parameters/fields, imported symbols, and SDK symbols.

### Quick Fix

| Diagnostic | Action |
|---|---|
| "Did you mean 'X'?" | `Change to 'X'` |
| `arkts-no-var` | `Change 'var' to 'let'` |
| `@Entry` without `@Component` | `Add @Component` |
| Unused import | `Remove unused import` |
| Struct without `build()` | `Add build() method` |
| 28040 "may throw" | `Wrap in try/catch` |
| `Cannot find name 'X'` | `Import 'X' from '...'` (project or `@ohos.*`) |
| `Property 'x' does not exist on type 'Y'` | `Create method 'x'` |
| Client requests `source.organizeImports` | `Organize imports` (sort, dedupe, multiple groups) |

### Formatting

DevEco Studio's ArkTS defaults: two-space indent, 120 columns, braces added to `if`/`for`/`while`/`do`, one call per line for long or already-multiline chains, argument lists kept on one line when they fit, no trailing comma is added, a space after `//`, and at most two blank lines between statements.

## Configuration

Passed through LSP `initializationOptions` or `workspace/didChangeConfiguration`:

```json
{
  "arkts": {
    "format": { "width": 120, "forceBraces": true },
    "compilerDiagnostics": true,
    "codeLinter": true,
    "projectProgram": true,
    "projectDiagnostics": true,
    "projectDiagnosticsLimit": 400
  }
}
```

| Setting | Default | Meaning |
|---|---|---|
| `format.width` | 120 | Formatting column width |
| `format.forceBraces` | true | Add braces to single-line `if/for/while/do` |
| `compilerDiagnostics` | true | Use the DevEco compiler; false keeps only built-in rules |
| `codeLinter` | true | Run the Code Linter on open/save |
| `projectProgram` | true | Include the module's other `.ets` files in the compiler program |
| `projectDiagnostics` | true | Check files that are not open after startup |
| `projectDiagnosticsLimit` | 400 | File cap for the project pass |
| `maxNumberOfProblems` | 100 | Diagnostics per file |
| `OHOS_SDK_ROOT` (env) | auto-detect | HarmonyOS SDK root |

## Known limitations

- The compiler builds a per-file program (including the module's other files); heavyweight diagnostics are not published for closed files, which only get the lightweight pass.
- API level and permission checks cover direct references only; indirect requirements are not followed.
- Add-import covers project symbols and top-level exports of `api/@ohos.*.d.ts`; `@kit.*` and HAR/HSP internals are not looked up yet.
- Type inference is heuristic: overloads are not selected by argument count, ternary branches with different types pick one, and generic constraints only follow a single `extends`.
- The fallback type checks are a lightweight model, not `tsc`: no cross-file resolution or strict null checks.
- Formatting is not a byte-for-byte copy of DevEco Studio's formatter; individual line breaks can differ.
- The default SDK location only covers macOS DevEco installations; set `OHOS_SDK_ROOT` elsewhere.
- The official language service inside DevEco Studio is not included.

## Development and testing

Sources live directly in `dist/*.js`; there is no build step. Tests:

```bash
npm test                 # 17 check scripts
npm run smoke            # end-to-end LSP smoke test
npm run test:compiler    # compiler worker (needs the SDK)
npm run test:codelinter  # Code Linter (needs DevEco)
```

## Changelog

See [CHANGELOG.md](./CHANGELOG.md).
