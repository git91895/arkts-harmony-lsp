# arkts-harmony-lsp

源码：https://github.com/git91895/arkts-harmony-lsp

鸿蒙 ArkTS 语言服务。在编辑器里给 `.ets` 提供补全、跳转、悬停和诊断。

维护者：[qiqi2026](https://www.npmjs.com/~qiqi2026)。本包在 MIT 许可的 `@fe-essential/arkts-lsp` 0.1.4 上继续开发，并接上本机的 HarmonyOS SDK 和 ohpm 依赖。

需要 Node.js 20 或更高版本。SDK 根目录用环境变量 `OHOS_SDK_ROOT`，一般是 DevEco Studio 里的 `sdk/default`。没设置时，会再看 macOS 上 DevEco 的默认安装路径，以及 `~/OpenHarmony/Sdk`、`~/Library/OpenHarmony/Sdk`。

```bash
npm install -g arkts-harmony-lsp
arkts-lsp --stdio
```

OpenIDEA 里把语言服务命令指到全局的 `arkts-lsp`，并带上 `OHOS_SDK_ROOT`。改完语言服务或配置后，需要完全退出再打开编辑器。

## 能做什么

- `@ohos.*`、`@kit.*`、`@hms.*` 跳到 SDK 声明文件
- ohpm 依赖跳转，例如 `@ohos/flutter_ohos` 里的 `FlutterPage`
- 组件属性补全、签名提示，以及 `.fontSize`、`.margin` 这类属性跳进声明
- `FontWeight.Medium` 这类枚举成员跳进声明
- `import` 里补全 SDK 模块名、ohpm 包名，以及它们导出的名字
- `common.`、`this.context.`、`getContext(this).` 的成员补全
- ohpm 组件构造参数补全，例如 `FlutterPage({ viewId })`
- 悬停时显示 SDK 声明片段
- `@` 开头、SDK 和 `oh_modules` 都找不到的导入会报错
- 页面诊断：语法错误、组件块里的多余内容、找不到的组件、找不到的属性
- 属性实参检查：没声明的名字、和声明对不上的字面量、对象里不存在的字段。例如 `.margin({ left: qqw })`、`.maxLines("1")`
- 监听 `.ets`、`.ts` 和 `oh-package.json5` 的变化并刷新索引

## 不做的事

- 不格式化 ArkTS
- 不替代鸿蒙编译器的类型检查。已经声明的变量不会再推断它的类型
- 不包含 DevEco Studio 里的官方语言服务
