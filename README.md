# arkts-harmony-lsp

源码：https://github.com/git91895/arkts-harmony-lsp · 当前版本 **0.3.2**

鸿蒙 ArkTS 语言服务。在编辑器里给 `.ets` 提供诊断、补全、悬停、跳转、Quick Fix 和格式化。

维护者：[qiqi2026](https://www.npmjs.com/~qiqi2026)。本包在 MIT 许可的 `@fe-essential/arkts-lsp` 0.1.4 上继续开发，直接复用本机的 HarmonyOS SDK、DevEco 编译器和 Code Linter。

[English](./README.en.md)

## 安装与运行

需要 Node.js 22 或更高版本。SDK 根目录用环境变量 `OHOS_SDK_ROOT`，一般是 DevEco Studio 里的 `sdk/default`；也可以指向包含 `default/` 或版本号子目录的 `sdk` 目录。`DEVECO_HOME` 指向 DevEco 安装目录；macOS 上也可以指向 `DevEco-Studio.app`，服务会进入 `Contents/`。

不设置时会按平台自动探测：

- **macOS**：`/Applications/DevEco-Studio.app/Contents/sdk/default`、`~/Library/OpenHarmony/Sdk`
- **Windows**：`%ProgramFiles%\Huawei\DevEco Studio\sdk\default`（以及 `Program Files (x86)`、`%LOCALAPPDATA%`、`D:/Application/Huawei/DevEco Studio`、`%LOCALAPPDATA%\Huawei\DevecoStudio` 等）
- **Linux**：`/opt/DevEco-Studio/sdk/default`、`~/DevEco-Studio/sdk/default`
- 通用：`~/OpenHarmony/Sdk`

找不到 SDK 时，日志会列出已搜索路径，编译器诊断仍回退到随包的 `ohos-typescript`。

```bash
npm install -g arkts-harmony-lsp
arkts-lsp --stdio
```

`arkts-lsp --help` / `--version` 可查看用法和版本，服务端始终使用 stdio。编译器诊断优先使用本机 DevEco Studio 的 HarmonyOS SDK，找不到 SDK 时改用随包的 `ohos-typescript@4.9.5-r11` 运行官方 ArkTS linter；SDK 类型、API 版本/权限检查、SDK 补全仍需要完整 SDK。Code Linter 需要 DevEco 的 `codelinter` 插件，默认探测 macOS、Windows 和 Linux 的 DevEco 安装位置，也可用 `DEVECO_CODELINTER_CLI` 指定 `plugins/codelinter/run/index.js`。

## 功能

### 诊断

- **DevEco 编译器**：加载 SDK 自带的 `ohos-typescript@4.9.5-r4`，运行官方 `ArkTSLinter_1_1` 和语义/语法诊断（`Cannot find name`、类型不匹配、未知关键字等），消息、位置、严重级别与 DevEco 一致。编译参数对齐 `ets-loader/tsconfig.json`，SDK 模块按 `@ohos.*` 解析，ohpm 依赖走项目 resolver。
- **编译器在 worker 线程**：诊断在独立线程里跑，停止输入约 0.7 秒后触发；主线程只做轻量探测、不加载 `ohos-typescript`，保持响应（编译期间 hover 约 20ms）。
- **Code Linter**：调用 DevEco 的 `plugins/codelinter` CLI，跑项目 `code-linter.json5` 里的 `@security/*`、`@performance/*`、`@typescript-eslint/*` 规则；在 `.ets`/`.ts` 打开和保存时运行。
- **API 版本**：对照 `build-profile.json5` 的 `compatibleSdkVersion` 与 SDK 声明的 `@since`，覆盖 import、命名空间成员、`this.getUniqueId()` 这类框架方法调用，以及 `context.startAbility`、`window.Window.show` 这类类/接口成员。本地字段或方法即使与组件属性同名，也不会按该组件 API 检查。
- **弃用提示**：`@deprecated since N` 以 Hint 显示。
- **权限**：SDK 声明的 `@permission`（含类成员）与 `module.json5` 的 `requestPermissions` 对照，缺权限时提示。
- **组件参数**：按 SDK `*Interface` 签名校验实参个数与字面量/对象类型（`Image()` 缺参、`Button(1, 2)` 第二参不是 `ButtonOptions`）。
- **资源**：`$r('app.*')` / `$r('sys.*')` / `$rawfile()` 的存在性（模块 + AppScope、所有 qualifier、嵌套 rawfile；系统资源对照本机 SDK 的 `id_defined.json`）；把 `$r` 传给只接受 `number`/`string` 的属性会报错。
- **路由**：`@Entry` 页面是否注册在 `main_pages.json`；`router.pushUrl` / `replaceUrl`、`loadContent` 目标是否存在。
- **未使用声明**：import、局部变量、参数（Hint 级别；`_` 开头、方法参数、类型签名里的参数不报）。
- **配置校验**：`module.json5` 的 `srcEntry`/`mainElement`/`$profile:`/图标文案资源/`deviceTypes`/`module.type`/`extensionAbility.type`/权限名/metadata；`app.json5` 的 `bundleName`/`versionCode`/资源；`build-profile.json5` 的 `compatibleSdkVersion` 与 `modules[].srcPath`；`oh-package.json5` 的未安装依赖、无效 `file:` 路径，以及与 `oh-package-lock.json5` 的明显不一致。
- **依赖图**：若工程里已有 `.hvigor/dependencyMap/dependencyMap.json5`，只读该文件和 lockfile 来解析 ohpm / HAR / HSP / `file:` 模块；没有或损坏时仍查找 `oh_modules`，包括不带斜杠的本地模块名。不会执行同步或安装。
- **工程级检查**：启动 3 秒后检查未打开的文件。编译器可用时，未打开文件与打开文件使用同一套官方编译器诊断，并继续跑结构、资源、路由、未使用、组件参数和 API 版本检查；编译器不可用时才回退到轻量 ArkTS 规则。SDK 索引、依赖图刷新和工程诊断通过标准 `$/progress` 报告进度。多模块工程会提升到应用根（`AppScope/app.json5` 或带 `app` 的 `build-profile.json5`），跨模块补全、跳转和引用能看到其它模块。
- **无 SDK 时的 ArkTS 规则**：使用随包的 `ohos-typescript@4.9.5-r11` 运行官方 `ArkTSLinter`（规则 ID 集合与 SDK 中的 115 个规则一致），并按 `build-profile.json5` 的 `arkTSVersion` 选择 1.0/1.1。没有 SDK 的组件和模块声明时，依赖类型的部分结果可能不完整。
- **内置轻量规则**：仅在 `compilerDiagnostics:false` 或随包编译器不可用时启用，包含 tree-sitter 规则集和轻量类型模型，以及 ArkUI 结构检查（缺 `build()`、`@Entry` 没有 `@Component`、`build()` 带参数等）；它不是官方规则全集。

### 补全

- 枚举成员：`FontWeight.`、本地 `enum`。
- 作用域：局部变量、参数、结构体/类成员、顶层声明。
- 按声明类型：`this.client.`、`c.`、`context: common.UIAbilityContext` 这类 SDK 类型，含 `extends` 继承成员和 `type X = { ... }` 对象类型。
- 泛型：`Map<string, Client>` 补 `get/set/size`，`Array<Client>` 补 `push/length`；`m.get('k').`、`list[0].` 继续补 `Client` 成员；`Box<Client>` 的 `value`/`get()` 按 `T` 替换为 `Client`。
- 推导：`const made = makeClient(...)`、`window.getLastWindow(...)`、`as`/三元/下标/`new`/`!`、`for (const item of list)`、`map.keys()/values()`、`entries()` 解构、泛型约束 `U extends Base`。
- 链式：`this.getUIContext().`、`getPoint().`、`await load().`。
- 组件属性、签名提示、ohpm 组件构造参数（沿用原有实现）。
- 资源：`$r('app.*')` / `$r('sys.*')` / `$rawfile()` 的字符串参数里补全已有资源名。选中补全项后可看到签名或来源。

### 悬停与跳转

- 悬停：变量声明类型（含 `Map<string, Client>`）、调用返回值推导、成员签名（本地/跨模块/SDK）、循环变量。跨行 import 和 `export { X } from` / `export * from` 再导出也会跟到真实声明。从 HAR / ohpm 导入的 `@Component`、`@Builder` 同样跟到真实声明。没有可用信息时不返回占位文本。
- 跳转：本地变量/参数/字段声明，导入符号和 SDK 符号；`$r('app.media.icon')`、`$r('app.string.*')`、`$r('app.profile.*')`、`$r('sys.*')` 和 `$rawfile()` 跳到资源文件或 SDK 系统资源表（多个限定词时 `base` 优先）。重命名前会先确认光标处的标识符范围。`@ohos/hvigor` 与 `@ohos/hvigor-ohos-plugin` 会解析到本机 DevEco 的 hvigor 目录。HAR 组件和再导出符号会跳到实际声明文件。
- 大纲：`.ets` 列出结构体、类、接口、枚举及其成员；`.json5` 列出对象键和数组项，注释、尾逗号、单引号都可以。

### Quick Fix

| 诊断 | 动作 |
|---|---|
| "Did you mean 'X'?" | `Change to 'X'` |
| `Resource not found` / `Rawfile not found` | `Change to '相近资源名'` |
| `arkts-no-var` | `Change 'var' to 'let'` |
| `@Entry` 缺 `@Component` | `Add @Component` |
| 未使用 import | `Remove unused import` |
| struct 缺 `build()` | `Add build() method` |
| 28040 可能抛异常 | `Wrap in try/catch` |
| `Cannot find name 'X'` | `Import 'X' from '...'`（项目内、ohpm / HAR / HSP、`@kit.*` 或 `@ohos.*`） |
| `oh-package.json5` 依赖未安装、路径无效或 lock 缺失 | `Remove dependency 'X'` |
| `Property 'x' does not exist on type 'Y'` | `Create method 'x'` |
| 客户端请求 `source.organizeImports` | `Organize imports`（排序、去重，支持多段 import 块） |

### 格式化

按 DevEco Studio 的 ArkTS 默认规则：2 空格缩进、120 列、`if`/`for`/`while`/`do` 自动补花括号、长链或多行链式调用每行一个、参数放得下保持一行、不主动补尾逗号、`//` 后补空格、语句间最多两个空行。

## 配置

通过 LSP `initializationOptions` 或 `workspace/didChangeConfiguration` 传：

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

| 配置 | 默认 | 说明 |
|---|---|---|
| `format.width` | 120 | 格式化列宽 |
| `format.forceBraces` | true | 给单行 `if/for/while/do` 补花括号 |
| `compilerDiagnostics` | true | 优先用本机 SDK 编译器，缺失时用随包的 `ohos-typescript`；false 时只用内置规则 |
| `compilerIgnoredCodes` | `[1219, 2307, 2348, 2688, 2693, 2792]` | 忽略的 TypeScript 诊断码；设为 `[]` 可获得完整输出 |
| `compilerReportImplicitAny` | false | 是否报告隐式 `any` 的 `arkts-no-any-unknown`；`true` 与 DevEco 完整输出对齐 |
| `codeLinter` | true | 打开/保存时运行 Code Linter |
| `projectProgram` | true | 编译时把模块内其它 `.ets` 纳入 program |
| `projectDiagnostics` | true | 启动后检查未打开的文件 |
| `projectDiagnosticsLimit` | 400 | 工程级检查的文件上限 |
| `maxNumberOfProblems` | 100 | 单文件诊断上限 |
| `OHOS_SDK_ROOT`（环境变量） | 自动探测 | HarmonyOS SDK 根目录 |
| `DEVECO_HOME`（环境变量） | 自动探测 | DevEco Studio 安装目录；macOS 可为 `.app` |

## 已知限制

- 编译器按单文件建 program（含模块内其它文件）。未打开文件在编译器可用时也会跑官方诊断，大工程仍受 `projectDiagnosticsLimit` 限制。
- API 版本/权限检查只覆盖直接引用；间接依赖（例如通过其他 API 要求的权限）不会追。
- 补 import 覆盖项目内符号、已安装 ohpm / HAR / HSP 包导出，以及 `@kit.*` / `@ohos.*`。包内未从入口再导出的符号仍不会提示。
- 类型推导是启发式的：重载不按实参个数选择，三元分支类型不同时取其一，泛型约束只支持单层 `extends`。
- `compilerDiagnostics:false` 时的内置类型检查是轻量模型，不是 `tsc`：跨文件、严格空值检查不做。
- 格式化不是 DevEco 官方格式化器的逐字复刻，个别换行位置可能不同。
- npm 包内置 darwin-arm64、darwin-x64、linux-arm64、linux-x64、win32-x64 五个平台的 tree-sitter-arkts 预编译二进制，其它平台需要从源码仓库构建。
- `$r('sys.*')` 的补全和校验依赖本机 SDK 的 `toolchains/id_defined.json`；没有 SDK 时仍跳过系统资源。
- 不包含 DevEco Studio 里的官方语言服务。

## 开发与测试

源码直接在 `dist/*.js`，没有构建步骤。测试：

`vendor/tree-sitter-arkts` 基于上游 0.3.0，保留一个导出形状兼容的 shim 和缺失的 `common/`、`queries/` 文件；发布包只包含运行所需的 `dist/` 与预编译二进制。

```bash
npm test                 # 单元/规则检查，不依赖 SDK
npm run test:sdk         # 7 组需要 SDK 的检查；没有 SDK 时明确 SKIP
npm run test:all         # unit + sdk
npm run smoke            # 启动真实 LSP 进程的端到端冒烟，不需要 SDK
npm run smoke:prebuild   # 加载当前平台的 tree-sitter-arkts 预编译
npm run test:lsp         # 配置变更、watcher 重新编译等 LSP 状态路径
npm run test:compiler    # 编译器 worker（本机 SDK 或随包 ohos-typescript）
npm run test:compiler:bundled  # 强制使用随包 ohos-typescript
npm run test:codelinter  # Code Linter（需要 DevEco），自带临时工程
```

`REQUIRE_SDK=1 npm run test:sdk`、`REQUIRE_COMPILER=1 npm run test:compiler`、`REQUIRE_CODELINTER=1 npm run test:codelinter` 会在缺少对应工具时直接失败，适合 CI 强制检查。

## 更新日志

见 [CHANGELOG.md](./CHANGELOG.md)。
