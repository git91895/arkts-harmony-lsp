# 更新日志

本文件记录 `arkts-harmony-lsp` 的主要变更，格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，版本号遵循语义化版本。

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

- DevEco ArkTS 默认风格：2 空格缩进、120 列、`if/for/while/do` 强制花括号、链式调用每行一个、尾逗号保持；`lineWidth` / `forceBraces` 可配。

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
