# arkts-harmony-lsp

Source: https://github.com/git91895/arkts-harmony-lsp

ArkTS language server for HarmonyOS. It completes, navigates, hovers, and reports diagnostics in `.ets` files.

Maintainer: [qiqi2026](https://www.npmjs.com/~qiqi2026). This package continues the MIT-licensed `@fe-essential/arkts-lsp` 0.1.4 server and resolves a local HarmonyOS SDK plus ohpm dependencies.

[中文说明](./README.md)

Node.js 20 or newer is required. Set `OHOS_SDK_ROOT` to the HarmonyOS SDK root, usually DevEco Studio's `sdk/default`. When it is unset, the server also checks the standard DevEco location on macOS, then `~/OpenHarmony/Sdk` and `~/Library/OpenHarmony/Sdk`.

```bash
npm install -g arkts-harmony-lsp
arkts-lsp --stdio
```

Point the editor language server at the global `arkts-lsp` command and pass `OHOS_SDK_ROOT`. Fully quit and reopen the editor after changing the server or its configuration.

## What it does

- Go to definition for `@ohos.*`, `@kit.*`, and `@hms.*` in the SDK declaration files
- Go to definition for ohpm packages such as `FlutterPage` from `@ohos/flutter_ohos`
- Completion, signature help, and go to definition for component attributes such as `.fontSize` and `.margin`
- Go to definition for enum members such as `FontWeight.Medium`
- Completion for SDK module names, ohpm package names, and their exports inside `import`
- Member completion for `common.`, `this.context.`, and `getContext(this).`
- Constructor field completion for ohpm components such as `FlutterPage({ viewId })`
- Hover snippets for SDK declarations
- Diagnostics for `@` imports found in neither the SDK nor `oh_modules`
- Page diagnostics for syntax errors, loose tokens inside a component, unknown components, and unknown attributes
- Attribute argument checks for undeclared names, literals that do not match the declared type, and unknown object fields. Examples: `.margin({ left: qqw })`, `.maxLines("1")`
- File watching for `.ets`, `.ts`, and `oh-package.json5`

## What it does not do

- It does not format ArkTS
- It does not replace the ArkTS compiler type checker. A name that is already declared is not checked against that variable's type
- It does not include the official language service shipped inside DevEco Studio
