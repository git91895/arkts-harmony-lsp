# arkts-harmony-lsp

Source: https://github.com/git91895/arkts-harmony-lsp · current version **0.3.2**

ArkTS language server for HarmonyOS. It reports diagnostics, completes, hovers, navigates, quick-fixes, and formats `.ets` files.

Maintainer: [qiqi2026](https://www.npmjs.com/~qiqi2026). This package continues the MIT-licensed `@fe-essential/arkts-lsp` 0.1.4 server and reuses the local HarmonyOS SDK, DevEco's compiler, and its Code Linter.

[中文说明](./README.md)

## Install and run

Node.js 22 or newer is required. Set `OHOS_SDK_ROOT` to the HarmonyOS SDK root, usually DevEco Studio's `sdk/default`; it may also point at a `sdk` directory containing `default/` or version-numbered subdirectories. `DEVECO_HOME` may point at the DevEco install root; on macOS it may also point at `DevEco-Studio.app`, and the server resolves `Contents/`.

When it is unset the server probes per platform:

- **macOS**: `/Applications/DevEco-Studio.app/Contents/sdk/default`, `~/Library/OpenHarmony/Sdk`
- **Windows**: `%ProgramFiles%\Huawei\DevEco Studio\sdk\default` (plus `Program Files (x86)`, `%LOCALAPPDATA%`, `D:/Application/Huawei/DevEco Studio`, and `%LOCALAPPDATA%\Huawei\DevecoStudio`)
- **Linux**: `/opt/DevEco-Studio/sdk/default`, `~/DevEco-Studio/sdk/default`
- Any platform: `~/OpenHarmony/Sdk`

If no SDK is found, the log lists the searched paths and compiler diagnostics still fall back to the bundled `ohos-typescript`.

```bash
npm install -g arkts-harmony-lsp
arkts-lsp --stdio
```

`arkts-lsp --help` and `--version` print usage/version; the server always uses stdio. Compiler diagnostics prefer the local DevEco Studio HarmonyOS SDK and fall back to the bundled `ohos-typescript@4.9.5-r11` package when no SDK is found. SDK-backed types, API level/permission checks, and SDK completion still need the full SDK. The Code Linter needs DevEco's `codelinter` plugin. It probes the standard DevEco locations on macOS, Windows, and Linux, and `DEVECO_CODELINTER_CLI` can point at `plugins/codelinter/run/index.js`.

## What it does

### Diagnostics

- **DevEco compiler**: loads the SDK's `ohos-typescript@4.9.5-r4`, runs the official `ArkTSLinter_1_1` and the semantic/syntactic diagnostics (`Cannot find name`, type mismatches, unknown keywords, ...) with DevEco's wording, positions, and severities. Compiler flags mirror `ets-loader/tsconfig.json`, SDK modules resolve through `@ohos.*`, and ohpm packages go through the project resolver.
- **Worker thread**: compiler diagnostics run off the main thread, about 0.7 seconds after typing stops; the server thread only probes availability and does not load `ohos-typescript`, so hover still answers in ~20 ms during a check.
- **Code Linter**: runs DevEco's `plugins/codelinter` CLI with the project's `code-linter.json5` (`@security/*`, `@performance/*`, `@typescript-eslint/*`) for open/saved `.ets`/`.ts` files.
- **API level**: compares `compatibleSdkVersion` from `build-profile.json5` with the `@since` tag of imports, namespace members, framework method calls such as `this.getUniqueId()`, and SDK class/interface members such as `context.startAbility` and `window.Window.show`. Local fields or methods are not checked against a same-named component API.
- **Deprecation hints**: `@deprecated since N` is shown as a hint.
- **Permissions**: `@permission` tags (including class members) are compared with the module's `requestPermissions`.
- **Component arguments**: the SDK `*Interface` signatures verify argument count and literal/object types (`Image()` missing its source, `Button(1, 2)` where the second argument is not `ButtonOptions`).
- **Resources**: `$r('app.*')` / `$r('sys.*')` / `$rawfile()` existence across the module and AppScope, all qualifiers and nested rawfiles; system names come from the local SDK `id_defined.json`. `$r` passed to a `number`/`string`-only attribute is reported.
- **Routes**: every `@Entry` page is registered in `main_pages.json`; `router.pushUrl` / `replaceUrl` and `loadContent` targets exist.
- **Unused declarations**: imports, locals, and parameters as hints (`_`-prefixed names, method parameters, and parameters inside type signatures are skipped).
- **Config**: `module.json5` `srcEntry`/`mainElement`/`$profile:`/icon and label resources/`deviceTypes`/`module.type`/`extensionAbility.type`/permission names/metadata; `app.json5` `bundleName`/`versionCode`/resources; `build-profile.json5` `compatibleSdkVersion` and `modules[].srcPath`; `oh-package.json5` missing installs, invalid `file:` paths, and obvious lockfile mismatches.
- **Dependency map**: when `.hvigor/dependencyMap/dependencyMap.json5` already exists, the server reads it and nearby lockfiles to resolve ohpm / HAR / HSP / `file:` modules. If the map is missing or invalid, resolution still walks `oh_modules`, including unscoped local names such as `location`. The server does not run sync or install.
- **Project diagnostics**: three seconds after startup, files that are not open are checked. When the compiler is available, closed files use the same official compiler diagnostics as open files, plus structure, resource, route, unused, component-argument, and API-level checks. Lightweight ArkTS rules run only when the compiler is unavailable. SDK indexing, dependency-map refresh, and the project pass report progress through standard `$/progress`. Multi-module projects resolve to the app root (`AppScope/app.json5` or a `build-profile.json5` with an `app` key), so completion, definition, and references can see other modules.
- **ArkTS rules without an SDK**: the bundled `ohos-typescript@4.9.5-r11` package runs the official `ArkTSLinter` (its rule-id set matches the 115 rule ids in the SDK), selecting 1.0 or 1.1 from `build-profile.json5`'s `arkTSVersion`. Without SDK component and module declarations, some type-dependent results may be incomplete.
- **Built-in lightweight rules**: used only when `compilerDiagnostics:false` or when the bundled compiler cannot be loaded. They include a tree-sitter rule set, a lightweight type model, and ArkUI structure checks (missing `build()`, `@Entry` without `@Component`, `build()` with parameters, ...); this is not the complete official rule set.

### Completion

- Enum members: `FontWeight.`, local `enum`s.
- Scope-aware: locals, parameters, struct/class members, top-level declarations.
- Declared types: `this.client.`, `c.`, SDK types such as `context: common.UIAbilityContext`, including `extends` base members and `type X = { ... }` object types.
- Generics: `Map<string, Client>` offers `get/set/size`, `Array<Client>` offers `push/length`; `m.get('k').` and `list[0].` offer `Client` members; `Box<Client>`'s `value`/`get()` resolve `T` to `Client`.
- Inference: `const made = makeClient(...)`, `window.getLastWindow(...)`, `as`/ternary/index/`new`/`!`, `for (const item of list)`, `map.keys()/values()`, `entries()` destructuring, generic constraints `U extends Base`.
- Chains: `this.getUIContext().`, `getPoint().`, `await load().`.
- Component attributes, signature help, and ohpm component constructor fields (unchanged from the base server).
- Resources: `$r('app.*')` / `$r('sys.*')` / `$rawfile()` complete existing resource names inside the string argument. Resolving a completion item shows its signature or source.

### Hover and definition

- Hover: declared types (including generics), inferred call return types, member signatures (local, cross-module, SDK), loop variables. Multiline imports and `export { X } from` / `export * from` re-exports follow through to the real declaration. `@Component` and `@Builder` imports from HAR / ohpm packages do the same. Empty hover results stay empty instead of showing placeholder text.
- Definition: local variables/parameters/fields, imported symbols, and SDK symbols. `$r('app.media.icon')`, `$r('app.string.*')`, `$r('app.profile.*')`, `$r('sys.*')`, and `$rawfile()` open the resource file or the SDK system resource table (`base` first when several qualifiers match). Rename first confirms the identifier range under the cursor. `@ohos/hvigor` and `@ohos/hvigor-ohos-plugin` resolve to the local DevEco hvigor directories. HAR components and re-exported symbols jump to the real declaration file.
- Outline: `.ets` lists structs, classes, interfaces, enums, and their members; `.json5` lists object keys and array items, including files with comments, trailing commas, and single quotes.

### Quick Fix

| Diagnostic | Action |
|---|---|
| "Did you mean 'X'?" | `Change to 'X'` |
| `Resource not found` / `Rawfile not found` | `Change to` a nearby resource name |
| `arkts-no-var` | `Change 'var' to 'let'` |
| `@Entry` without `@Component` | `Add @Component` |
| Unused import | `Remove unused import` |
| Struct without `build()` | `Add build() method` |
| 28040 "may throw" | `Wrap in try/catch` |
| `Cannot find name 'X'` | `Import 'X' from '...'` (project, ohpm / HAR / HSP, `@kit.*`, or `@ohos.*`) |
| `oh-package.json5` missing install, invalid path, or lock mismatch | `Remove dependency 'X'` |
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
    "projectDiagnosticsLimit": 400,
    "compilerIgnoredCodes": [1219, 2307, 2348, 2688, 2693, 2792],
    "compilerReportImplicitAny": false
  }
}
```

| Setting | Default | Meaning |
|---|---|---|
| `format.width` | 120 | Formatting column width |
| `format.forceBraces` | true | Add braces to single-line `if/for/while/do` |
| `compilerDiagnostics` | true | Prefer the local SDK compiler, else the bundled `ohos-typescript`; false keeps only built-in rules |
| `compilerIgnoredCodes` | `[1219, 2307, 2348, 2688, 2693, 2792]` | TypeScript diagnostic codes to ignore; set to `[]` for the full output |
| `compilerReportImplicitAny` | false | Report implicit-`any` `arkts-no-any-unknown` findings; `true` matches DevEco's full output |
| `codeLinter` | true | Run the Code Linter on open/save |
| `projectProgram` | true | Include the module's other `.ets` files in the compiler program |
| `projectDiagnostics` | true | Check files that are not open after startup |
| `projectDiagnosticsLimit` | 400 | File cap for the project pass |
| `maxNumberOfProblems` | 100 | Diagnostics per file |
| `OHOS_SDK_ROOT` (env) | auto-detect | HarmonyOS SDK root |
| `DEVECO_HOME` (env) | auto-detect | DevEco Studio install root; on macOS this may be the `.app` |

## Known limitations

- The compiler builds a per-file program (including the module's other files). Closed files also get official compiler diagnostics when the compiler is available; large projects are still capped by `projectDiagnosticsLimit`.
- API level and permission checks cover direct references only; indirect requirements are not followed.
- Add-import covers project symbols, exports of installed ohpm / HAR / HSP packages, and `@kit.*` / `@ohos.*`. Symbols that a package does not re-export from its entry are still omitted.
- Type inference is heuristic: overloads are not selected by argument count, ternary branches with different types pick one, and generic constraints only follow a single `extends`.
- With `compilerDiagnostics:false`, the built-in type checks are a lightweight model, not `tsc`: no cross-file resolution or strict null checks.
- Formatting is not a byte-for-byte copy of DevEco Studio's formatter; individual line breaks can differ.
- The npm package ships prebuilt tree-sitter-arkts binaries for darwin-arm64, darwin-x64, linux-arm64, linux-x64, and win32-x64; other platforms need to build from the source repository.
- `$r('sys.*')` completion and checks need the local SDK `toolchains/id_defined.json`; without an SDK, system resources are still skipped.
- The official language service inside DevEco Studio is not included.

## Development and testing

Sources live directly in `dist/*.js`; there is no build step. Tests:

`vendor/tree-sitter-arkts` is upstream 0.3.0 with a small export-shape shim plus the missing `common/` and `queries/` files; the published package only contains `dist/` and the prebuilt binaries needed at runtime.

```bash
npm test                 # unit/rule checks, no SDK required
npm run test:sdk         # 7 SDK checks; prints SKIP when no SDK is found
npm run test:all         # unit + sdk
npm run smoke            # real LSP process end-to-end smoke test, no SDK required
npm run smoke:prebuild   # loads the tree-sitter-arkts prebuild for this platform
npm run test:lsp         # LSP state paths: settings changes and watcher recompilation
npm run test:compiler    # compiler worker (local SDK or bundled ohos-typescript)
npm run test:compiler:bundled  # force the bundled ohos-typescript
npm run test:codelinter  # Code Linter (needs DevEco), builds its own fixture
```

`REQUIRE_SDK=1 npm run test:sdk`, `REQUIRE_COMPILER=1 npm run test:compiler`, and `REQUIRE_CODELINTER=1 npm run test:codelinter` turn a missing tool into a failure, which is useful in CI.

## Changelog

See [CHANGELOG.md](./CHANGELOG.md).
