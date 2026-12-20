# 更新日志

本文件记录 `arkts-harmony-lsp` 的主要变更，格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，版本号遵循语义化版本。

## [0.3.2] - 2026-12-20

补齐多模块、ohpm / HAR 解析和未打开文件诊断，并加上 Intel Mac 与 ARM Linux 预编译。

### 新增

- 多模块工程的根目录提升到应用根，跨模块补全、跳转和引用能看到其它模块的源码。
- 跨行 `import { A, B }` 会完整解析，导入符号的跳转和补全不再漏掉第二行及之后的名字。
- `.ets` 大纲现在包含 class、interface、enum 及其成员。
- `@ohos/hvigor` 与 `@ohos/hvigor-ohos-plugin` 解析到本机 DevEco 的 `tools/hvigor` 目录。
- SDK / DevEco 探测集中到一处：编译器、SDK 解析和 Code Linter 共用 `DEVECO_HOME`、`OHOS_SDK_ROOT` 与平台默认路径。macOS 上 `DEVECO_HOME` 可指向 `.app`，会自动进入 `Contents/`。Linux 增加 `/opt/DevEco-Studio` 与 `~/DevEco-Studio`；Windows 增加 `D:/Application/Huawei/DevEco Studio`、`D:/Program Files/...` 和 `%LOCALAPPDATA%\Huawei\DevecoStudio`。找不到 SDK 时会在日志里列出已搜索路径，并继续回退到随包编译器。
- 只读接入已有的 `.hvigor/dependencyMap/dependencyMap.json5` 与 `oh-package-lock.json5`，用来解析 ohpm / HAR / HSP / `file:` / `@module:` 依赖。图不存在或无法解析时，仍按 `oh_modules` 向上查找，包括 `location` 这种不带斜杠的本地模块名。语言服务不会写入 `.hvigor`，也不会执行 `hvigor --sync` 或 `ohpm install`。
- 打开或变更 `oh-package.json5` 时检查未安装依赖、无效的本地 `file:` 路径，以及 lock / 声明不一致。
- 监听 `module.json5`、`app.json5`、`oh-package-lock.json5` 和 `.hvigor/dependencyMap/**`，变化后刷新诊断和依赖缓存。
- 工程诊断、SDK 索引和依赖图刷新使用标准 LSP `$/progress`（workDoneProgress）。
- `Cannot find name` 的补 import 现在覆盖 `@kit.*` 和已安装 ohpm / HAR / HSP 包的导出。同名符号优先建议 `@kit.*`。
- `$r('app.*')` / `$rawfile()` 在字符串参数里补全资源名。
- `oh-package.json5` 的未安装依赖、无效 `file:` 路径、未知 `@module:` 和 lock 缺失提供 `Remove dependency 'X'`。不会自动执行 `ohpm install`。
- `$r('sys.*')` 按本机 SDK `toolchains/id_defined.json` 补全和校验；没有 SDK 时仍跳过系统资源。
- `Resource not found` / `Rawfile not found` 会提示相近资源名，并提供 `Change to '...'`。
- 重命名前通过 `prepareRename` 确认光标处标识符；补全项 resolve 后显示签名或来源。

### 修复

- 未打开文件在编译器可用时改用与打开文件相同的官方编译器诊断，不再单独跑会误报 `Record` 的轻量规则。
- 没有 dependencyMap 时，`location` 这类不带斜杠的本地模块名也会从 `oh_modules` 解析。`@ohos.*` / `@kit.*` / `@system.*` 仍走 SDK。
- 从 HAR / ohpm 导入的 `@Component` 和 `@Builder` 会跟随 barrel 再导出，悬停和跳转能落到真实声明，包括 `.d.ets` 里的组件。
- 悬停会跟随 barrel 再导出找到真实声明；没有可用信息时不再返回 MVP 占位文本。
- `this.count` 这类本地字段或方法不再按 SDK 组件同名方法做 API 版本/权限检查。只有 `this.getUniqueId()` 这种框架方法调用才会对照组件声明。
- `.json5` 的文档符号现在按对象键和数组项给出大纲，注释、尾逗号和单引号不影响结构面板。
- 补上 `darwin-x64` 与 `linux-arm64` 的 `tree-sitter-arkts` 预编译二进制。npm 包现在覆盖 darwin-arm64、darwin-x64、linux-arm64、linux-x64、win32-x64；Intel Mac 与 ARM Linux（含官方 Command Line Tools）安装后可以直接加载解析器。
- JSON5 配置解析改为保留字符串内容，URL、单引号和无引号键可以正常读取。`oh-package.json5` 诊断会跳过 `oh_modules` 和 `.hvigor` 里的副本。打开 `.json5` 时只跑配置诊断，不再按 ArkTS 源码检查。`hvigor-config.json5`、`oh-package-lock.json5` 这类文件也会做 JSON5 语法检查。
- 依赖图缓存同时跟踪模块 `oh-package.json5` 和 lockfile 的修改时间。ohpm 子路径导入在省略 `.ets` 扩展名时也能解析。
- `npm test` 现在包含 JSON5、DevEco 路径、依赖图、进度和大纲检查；`npm run test:sdk` 增加未打开文件的编译器诊断检查。
- CI 在 `macos-15-intel` 和 `ubuntu-24.04-arm` 上实际加载 darwin-x64 与 linux-arm64 预编译并跑冒烟。

## [0.3.1] - 2026-12-15

修复 0.3.0 发布后的安装、可复现性和长会话稳定性问题。

### 规则对齐

- 编译器按项目的 `build-profile.json5` 中 `app.products[0].arkTSVersion` 选择官方 `ArkTSLinter_1_0` / `ArkTSLinter_1_1`（默认 1.1），并把 `compatibleSdkVersion` / `compatibleSdkVersionStage` 传入编译器，和 DevEco 的版本选择一致。
- 找不到本机 SDK 时不再只依赖手写的 58 条规则，而是回退到随包的官方 `ohos-typescript@4.9.5-r11` 运行同一套 ArkTSLinter；该包的规则 ID 集合与 SDK 中的 115 个 ID 一致，同时内置了 ETS 解析所需的 ArkUI 组件/装饰器配置。没有 SDK 声明时只保留语法诊断和官方 linter，不发布依赖 SDK 类型解析的 TS 语义诊断，轻量本地类型检查继续运行。
- 编译器过滤改为可配置：新增 `compilerIgnoredCodes` 与 `compilerReportImplicitAny`；修正显式 `any` 被误过滤的问题。
- Code Linter 测试覆盖 `@security/no-commented-code`、`@security/no-unsafe-hash`、`@performance/foreach-args-check` 以及 `@typescript-eslint/no-explicit-any`、`@typescript-eslint/explicit-function-return-type`。
- `npm run test:compiler` 不再要求本机 DevEco SDK；没有 SDK 时使用随包编译器验证。npm 依赖增加 `ohos-typescript`（约 40 MB 解压大小）。

### 修复

- **发布包无法安装**：vendored `tree-sitter-arkts` 会随包带上 `binding.gyp`，导致 npm 对 `file:` 依赖执行 `node-gyp rebuild`，而源码又缺少 `common/scanner.h`。npm 包现在只包含该依赖的 `dist/`、`prebuilds/`、`package.json`、`LICENSE` 和 `README.md`，并使用仓库内的预编译二进制；同时补齐了上游的 `common/`、`queries/` 供源码仓库重新生成语法使用。
- **`npm ci` 失败**：重新生成 `package-lock.json`，移除 vendored 包的开发依赖和未使用的 `tree-sitter-javascript` 依赖，`tree-sitter` peer 范围扩展到 `^0.21.0 || ^0.25.0`。
- **npm pack 污染**：`files` 改为精确白名单，避免把 `vendor/tree-sitter-arkts/node_modules` 打进包；CI 检查 tarball 不包含 `node_modules` 和 `binding.gyp`。
- **测试不可移植**：移除 `scripts/smoke.mjs` 和 `scripts/codelinter-check.mjs` 中的个人绝对路径；`smoke` 改为启动真实 LSP 进程的端到端测试；Code Linter 测试创建带 DevEco 工程文件的临时项目。
- **测试分组**：`npm test` 运行不依赖 SDK 的 15 组检查，`npm run test:sdk` 运行 6 组 SDK 检查并在无 SDK 时明确 SKIP；新增 `REQUIRE_SDK`、`REQUIRE_COMPILER`、`REQUIRE_CODELINTER` 强制失败开关。类型模型检查保留在 unit 组，只有 SDK enum 断言在无 SDK 时跳过。
- **格式化破坏数字字面量**：`1e-5`、`1E+5`、`.5`、`1_000`、`123n` 不再被拆开或丢空格；补充回归测试。
- **编译器 worker 内存增长**：不再在默认构建路径缓存 TypeScript program；超时会重建 worker，而非留下一个被卡住的队列；旧 worker 的 error/exit 事件不会再清空新 worker 的请求。
- **工程级请求性能**：遍历工程时忽略 `oh_modules`、`.preview`；项目文档集合做短时缓存并在文件变更/关闭时失效；不可读文件不会让整个请求失败。
- **解析缓存无限增长**：限制缓存条目并在文档关闭时清理。
- **Code Linter 并发与缓存**：每次调用使用唯一临时报告文件；缓存键包含 CLI 和配置文件 mtime；并发结果只接受当前文档版本，旧结果不会覆盖新结果。
- **工程配置资源缓存失效**：资源索引键包含目录和文件 mtime，新增资源无需重启语言服务。
- **回退类型检查**：注释不再被算作参数/实参；修复 `new` 表达式类型推导的正则拼写错误。
- **路径穿越**：ohpm import resolver 拒绝包含 `..`、绝对路径、空段或空字节的模块说明符。
- **SDK 路径**：编译诊断、SDK 补全和 Code Linter 共用经过规范化的 SDK 根目录探测，支持 `OHOS_SDK_ROOT` 指向含 `default/` 或版本目录的 `sdk` 根，并在 Windows 上探测 DevEco 路径。
- **安全加固**：临时目录中的 SDK 索引缓存使用按用户隔离的目录并检查权限；缓存反序列化过滤危险键。
- **清理**：删除指向不存在 `src/*.ts` 的 source map 和 `sourceMappingURL` 注释；CLI 增加 `--help`/`--version`；补全 package 的 `author`/`bugs` 元数据。
- **文档**：修正 README 的测试数量、SDK 依赖说明、Windows/macOS 限制和链式格式化描述；新增 CI 工作流。
- **Node.js 要求**：最低版本提高到 22。tree-sitter 0.25 的预编译二进制在 Node 20 下加载会崩溃，Node 22/24 已验证可用。

### 复查后修复

- **编译器超时**：worker 现在在真正开始编译时才计时；单个请求超时会终止卡住的 worker，并把其它排队请求重新提交给新 worker。主线程不再把超时结果当空诊断缓存，已有诊断不会被清空。`compiler-check` 增加并发超时回归测试。
- **ArkTS 1.0 隐式 any**：按消息中的 `arkts-no-any-unknown` 识别规则，修复 1.0 linter code 为 `-1` 导致 `compilerReportImplicitAny:false` 失效的问题；1.0/1.1 都有回归测试。
- **配置变更**：只在相关设置变化时重算编译器/Code Linter；关闭功能时会取消已排队任务；启用 Code Linter 会立即重排；`codeLinter` 现在也处理打开的 `.ts` 文件。
- **文件监听**：增加 `build-profile.json5`、`code-linter.json5` 监听；`build-profile.json5`、`oh-package.json5` 变化会清理并重新安排全部编译，普通源文件保存只重排变更文件及其打开的相对依赖文件，Code Linter 只处理受影响的文件。
- **测试**：`type-check` 移回 unit 组（无 SDK 时只跳过 SDK enum 断言）；新增 LSP 事件测试，覆盖设置变更重编译和 `buildProfile` 版本切换。
- **小修复**：签名帮助忽略正则字面量内的逗号；Code Linter 临时报告改放在权限为 0700 的私有临时目录并整体清理。
- **格式化数字成员访问**：数字 token 不再把 `1.` 后的成员访问点吞掉；`1 .toString()` 会保留空格而不是变成非法的 `1.toString()`，并补充 `1..toString()`、`0xFF.toString()`、`1.0.toString()` 等回归测试。
- **签名帮助**：`a++ / b`、`a-- / b` 的 `/` 不再被当作正则开头；模板字符串支持 `${...}` 插值，光标位于插值表达式内的调用时能识别正确的 callee 和参数下标。
- **ohpm 包入口**：`oh-package.json5` 的 `main` 现在限制在包目录内，绝对路径和 `../../..` 逃逸都会被拒绝；`security-check` 增加相对/绝对路径测试。
- **编译失败**：编译 worker 失败、异常或退出时不再被当成“无诊断”缓存，主线程保留上一份结果；无法读取的项目子目录被跳过，不会拖垮整次编译。
- **Code Linter 缓存**：只要报告成功解析就缓存，即使 CLI 因发现告警以非零退出码结束；新增 fake CLI 回归测试。
- **重导出路径边界**：包入口之后 `export * from`、`export { x } from`、`export { default } from` 的解析也限制在包目录内；路径检查改为按路径分隔边界判断（`..cache.ets` 这类合法文件名不再被拒绝），并用 `realpath` 拒绝指向包外的符号链接。
- **监听与加载开销**：普通源文件保存不再清空所有编译诊断或重排所有打开文件，只重算变更文件及打开的相对依赖链；`compilerAvailable()` 改为在语言服务主线程只做路径/`require.resolve` 探测，不再加载约 40 MB 的 `ohos-typescript`，实际编译仍由 worker 加载。
- **资源跳转**：`$r('app.media.icon')`、`$r('app.string.*')`、`$r('app.profile.*')` 和 `$rawfile()` 可以跳到资源文件。模块资源优先于 AppScope，同一资源有多个限定词时 `base` 排在前面；`.9.png` 按去掉后缀的名字匹配。找不到资源时不再误跳到同名符号。

## [0.3.0] - 2026-12-14

相对 0.2.5 的一次大版本更新：语法/类型检查改为直接复用 DevEco Studio 自带的编译器与工具链，补全、悬停、跳转和 Quick Fix 也大幅补齐。

### 新增

**诊断**

- 接入 DevEco 内置的 `ohos-typescript@4.9.5-r4`：跑 ArkTS Linter 与语义/语法诊断，编译参数对齐 `ets-loader/tsconfig.json`（`noImplicitAny: false`、`target: es2021`），SDK 模块按 `@ohos.*` 路径解析，ohpm 依赖走项目 resolver。
- 编译器在独立 worker 线程运行，语言服务主线程不再被阻塞；支持把模块内其它 `.ets` 一并纳入 program（`projectProgram`）。
- 接入 DevEco Code Linter（`codelinter` CLI）：`@security`、`@performance`、`@typescript-eslint` 等规则，仅在打开/保存时运行，结果按文件内容哈希复用。
- 资源检查：`$r('app.*')` / `$rawfile()` 的存在性（模块 + AppScope、所有 qualifier、嵌套 rawfile）。
- 路由检查：`@Entry` 页面是否注册在 `main_pages.json`；`router.pushUrl` / `replaceUrl`、`loadContent` 目标是否存在。
- 未使用声明：import、局部变量、参数（Hint 级别；`_` 开头、方法参数、类型签名中的参数不报）。
- 配置校验：`module.json5` / `app.json5` 的 `srcEntry`、`mainElement`、`$profile:`、图标与文案资源、`deviceTypes`、`module.type`、`extensionAbility.type`、权限名、metadata profile；`build-profile.json5` 的 `compatibleSdkVersion` 格式与 `modules[].srcPath`。
- API 版本检查：读 `build-profile.json5` 的 `compatibleSdkVersion`，与 SDK 声明里的 `@since` 对照，覆盖 import、命名空间成员、`this.xxx()` 框架方法，以及 `context.startAbility`、`window.Window.show` 这类 SDK 类/接口成员。
- 弃用提示：SDK 声明的 `@deprecated since N` 以 Hint 级别提示。
- 权限检查：SDK 声明里的 `@permission`（含类成员）与模块 `requestPermissions` 对照。
- 组件构造参数检查：按 SDK `*Interface` 签名校验实参个数和字面量/对象类型（如 `Image()` 缺参、`Button(1, 2)` 第二参类型不符）。
- 资源类型检查：把 `$r(...)` / `$rawfile(...)` 传给只接受 `number` / `string` 的属性时报错。
- 工程级检查：启动 3 秒后对未打开的工程文件跑一遍轻量规则（结构、资源、路由、未使用、组件参数、API 版本），通过 `publishDiagnostics` 发布；`projectDiagnostics` / `projectDiagnosticsLimit` 可配。

**补全**

- 枚举成员：`FontWeight.`、本地 `enum`。
- 作用域补全：局部变量、参数、结构体/类成员、顶层声明。
- 按声明类型补全成员：`this.client.`、`c.`、SDK 类型（`context: common.UIAbilityContext`），含 `extends` 继承成员和 `type X = { ... }` 对象类型。
- 泛型容器：`Map<string, Client>` 补 `get/set/size`，`Array<Client>` 补 `push/length`，`m.get('k').`、`list[0].` 继续补 `Client` 成员。
- 泛型类成员：`Box<Client>` 的 `value` / `get()` 按 `T` 替换为 `Client`。
- 链式调用返回值：`this.getUIContext().`、`getPoint().`、`await load().`。
- 类型推导：`const made = makeClient(...)`、`window.getLastWindow(...)`、`as`、三元、下标、`new`、`!`；`for (const item of list)`、`map.keys()/values()`、`entries()` 解构。
- 泛型约束：`function f<U extends Base>(u: U)` 按 `Base` 补全。

**悬停 / 跳转**

- 悬停：变量声明类型（含泛型）、调用返回值推导、成员签名（本地/跨模块/SDK）、循环变量类型。
- 跳转：本地变量/参数/字段声明（作为兜底），导入符号和 SDK 符号沿用原有路径。

**Quick Fix**

- `Change to 'X'`（"Did you mean"）、`Change 'var' to 'let'`、`Add @Component`。
- `Remove unused import`（命名导入只删该 specifier，只剩一个时删整条语句）。
- `Add build()`（按结构体缩进插入）。
- `Wrap in try/catch`（28040 可能抛异常的调用）。
- `Import 'X' from '...'`（项目内文件或 `@ohos.*` 符号）。
- `Create method 'X'`（按 `Property 'x' does not exist` 的调用补方法）。
- `Organize imports`（按模块路径排序去重，支持被代码隔开的多段 import 块，注释跟随 import）。

**格式化**

- DevEco ArkTS 默认风格：2 空格缩进、120 列、`if/for/while/do` 强制花括号、长链或多行链式调用每行一个、尾逗号保持；`lineWidth` / `forceBraces` 可配。

### 变更

- 解析器切换到 vendored `tree-sitter-arkts@0.3.0`（含 darwin-arm64 / linux-x64 / win32-x64 prebuilds），AST 适配回原有节点命名。
- 编译器 SDK 路径从 `@ohos/*` 修正为 `@ohos.*`——此前 SDK import 从未真正解析，导致大量虚假的 `arkts-no-any-unknown`。
- 只保留显式 `any` / `unknown` 的 linter 命中，隐式 any（多由未解析模块造成）不再报。
- Code Linter 从"输入暂停 2.5 秒"改为仅打开/保存时运行。
- 默认导入的命名空间不再在 import 处误报 `@since`。

### 修复

- `sdkMemberTags` 在成员属于本地类型时引用了未定义的 `key`，抛出 `ReferenceError`，导致整份诊断（资源、路由、未使用等）都发不出去；同时把各检查项单独隔离，单项失败不再影响其它结果。
- `@Entry()`、`@Entry(storage)` 这类带参数的装饰器解析不到名字，导致缺 `@Component`、一个文件多个 `@Entry`、页面未注册 `main_pages.json` 都不报。
- `router.pushUrl({ url: '/pages/Missing' })` 和带 `?` 的地址被直接跳过；现在会规范化后再查 `main_pages.json`。
- 工程级检查没有调用路由检查，未打开文件的页面/路由问题不会被发现。
- 组件重载判断在混合类型（如 `ButtonOptions | ResourceStr`）时直接跳过，`Button(1)` 不报；现在会按所有重载的可接受类型判断。
- 作用域解析补上块级作用域和 `switch_body`（整个 switch 体是一个块，case 之间共享）；`for (const item of list)` 的循环绑定现在按 for 作用域登记，空循环会报未使用，两个同名循环的类型不再互相覆盖。
- 未使用检查把对象字面量的 `key: value` 里的 value 当成声明，`{ token: token }` 这类引用被忽略，导致大量误报；参数默认值和字段初始值同样受影响，已修正。
- 未使用检查按文件名全局计数，同名变量会互相掩盖；现在按块、函数、文件这三层作用域把每个引用解析到具体声明，文件顶层的 `const` 和 `import` 不会被函数内的同名局部变量算作已使用；同时跳过作为回调传入的箭头函数参数（`.onClick((event) => {})`）。
- 循环变量/容器方法的类型推导会受同名全局变量影响，已改为优先取光标所在函数内的声明。
- 类型表按名字全局覆盖，后面的 `function g(c: ClientB)` 会盖住前面的 `c: ClientA`；补全和悬停改为优先使用光标所在函数内的声明。
- 链式补全只认空参数调用（`getPoint()`），`getPoint(1).` 不补；本地 `type Point = { ... }` 不补成员；本地跳转不区分作用域；SDK 成员悬停只有类型名没有签名。
- `findNodesByType` 只接受一个节点类型，多个类型参数时只匹配第一个，导致类/结构体/枚举成员解析被静默跳过。
- 资源索引按目录永久缓存，新增 `string.json` 或图片后仍报找不到；缓存键现在包含目录与文件 mtime。
- 编译器语义/语法诊断一律按 Error 发布，编译器给出的 Warning 也变成了错误。
- `Column() {` 被当成语法错误：`createSourceFile` 缺少 options 参数，未启用 ETS 解析。
- 编译器 program 复用 `oldProgram` 时内容未变会返回空诊断，已禁用复用并注明原因。
- 补全在未传 documents 时退化为空，默认使用当前文档。
- 适配树形解析出的 `for_in_statement` 节点形态（`[identifier, identifier, block]`）。

### 性能

- 解析缓存：按 `uri + version + 内容哈希` 复用 tree-sitter 树。
- 补全用的类型表按文档实例缓存（WeakMap）。
- SDK 类型成员、成员标签、组件返回类型索引落盘缓存（`$TMPDIR/arkts-lsp-cache`，SDK mtime 变化自动失效）。
- Code Linter 结果按文件内容哈希复用。

### 测试

- `npm test` 扩展到 18 组检查脚本（格式化、诊断、类型、资源、路由、未使用、配置、API 版本、组件参数、属性类型、补全、code action、悬停、跳转、工程诊断、性能、SDK 路径、页面诊断）。
- 另有 `npm run smoke`、`npm run test:compiler`、`npm run test:codelinter`。

## [0.2.5]

- 发布包与公开仓库建立关联。
