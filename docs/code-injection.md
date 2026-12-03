# 代码注入与包体积约定

本文件是仓库级约定，给人和各类 Agent 共同遵守。不要把同一套规则只写在 `.cursor/` 里。

## 依据

- [按需注入和用时注入](https://developers.weixin.qq.com/miniprogram/dev/framework/ability/lazyload.html)（微信官方文档）
- [占位组件](https://developers.weixin.qq.com/miniprogram/dev/framework/custom-component/placeholder.html)（微信官方文档）
- [小程序性能优化指南](https://developers.weixin.qq.com/community/develop/doc/00040e5a0846706e893dcc24256009)（官方社区置顶，对应开发者工具「代码质量」扫描）

项目使用原生小程序。标准版与两版共用的业务控制器在主包，大字版页面在普通分包 `senior`。

## 当前状态

| 项 | 状态 |
|---|---|
| 自定义组件 | 加载、阻断、送货单、确认、记一笔和多行进货由两版按页声明。大字版的记账核对组件 `book-review` 随分包加载 |
| 分包 | `app.json` 的 `subPackages` 注册 `senior`，含 20 个对应业务页面和「界面模式」设置页 |
| `lazyCodeLoading` | 已写入 `app.json`，之后不得删除 |
| JS / WXSS / WXML 压缩 | 已开（`project.config.json`） |
| 上传过滤无依赖文件 | **关闭**。分析器仍可能漏掉 `require` 的 JS；共用 WXML/WXSS 已改成自定义组件，让扫描能看见 `usingComponents` |
| 必须打进包的文件 | `utils/slip-actions.js`、`utils/slip-image.js` 等 JS 仍写在 `packOptions.include`。加载态和送货单弹层走组件，不再 include 那三个 WXML/WXSS |
| 不进代码包 | `.git/`、`tests/`、`node_modules`、`docs/`、`cloudfunctions/`、`scripts/`、`.cursor/`、`.env`、仓库说明与 npm 清单已在 `packOptions.ignore` |
| 基础库 | `3.8.0`（高于按需注入 2.11.1、用时注入 2.11.2） |
| 相册权限 | 不要写 `permission["scope.writePhotosAlbum"]`。`permission` 只认地理位置；`requiredPrivateInfos` 也只认地理位置接口。用途说明放后台「用户隐私保护指引」，运行时弹窗在 `utils/slip-image.js` |

用时注入目前没有对象。不要为了「看起来用了占位组件」去硬拆页面。`page-loading` 是首屏，不要配 `componentPlaceholder`。`slip-overlay` 虽是弹层，但体量很小、以前随页注入；也不配占位，避免第一次弹出先闪一层 `view`。

## 1. 按需注入（必须长期开启）

`app.json` 必须包含：

```json
{
  "lazyCodeLoading": "requiredComponents"
}
```

开启后，运行时只注入**当前访问页**声明过的页面代码和自定义组件。未访问页、未声明组件的 JS 不会执行。

连带约束（官方说明，不是可选项）：

- 页面 JSON 里的 `usingComponents`、以及 `app.json` 里的全局 `usingComponents`，**全部视为该页依赖并会注入**。
- 不要把低频组件写进 `app.json` 的全局 `usingComponents`。
- 页面 JSON 只声明本页 WXML **真正用到**的组件；复制页面时删掉无用声明。
- 插件包和扩展库**不支持**按需注入。以后若接插件，放到分包，用分包异步化引入。

改完配置后，至少走一遍：看板、商品（含预警筛选）、进货、销售、客户、流水。确认没有依赖「所有页面 JS 启动时都会执行」这种隐式行为。客户是 tab 页，必须留在主包。

## 2. 用时注入（有非首屏重组件时才配）

前提：第 1 节的 `lazyCodeLoading` 已开启。给组件配置 `componentPlaceholder` 后，该组件自动变成用时注入：

1. 本页第一次渲染它之前，不注入。
2. 第一次渲染时先画占位，当前渲染流程结束后再注入。
3. 注入完成后替换回真实组件。

**要配占位：** 筛选器、图表、编辑器、扫码结果区等默认不在首屏、用 `wx-if` 才出现的**重组件**。轻量弹层（现在的 `slip-overlay`）不配，避免第一次弹出先闪占位。

**不要配占位：** 首屏立刻要出现的块。配了会先闪一层占位再替换。

页面 JSON 示例：

```json
{
  "usingComponents": {
    "sku-editor": "/components/sku-editor/index"
  },
  "componentPlaceholder": {
    "sku-editor": "view"
  }
}
```

占位优先用内置 `view`。只有需要骨架屏时，再做一个很轻的占位组件。官方限制：

- 被当作占位的组件，自己不能再配占位。
- 组件未加载且没有可用占位时，渲染会中断并报错。
- 占位期间不要调用该组件的方法；把它当成普通 `view`。

`project.config.json` / `project.private.config.json` 里的 `lazyloadPlaceholderEnable` 只用于**调试占位态**（打开后组件停在占位、不再注入）。日常开发保持 `false`，不要当正式开关。

## 3. 两版页面与分包

主包的四个原生 tab 是看板、商品、流水、客户。大字版沿用同一账本，在 `senior/` 下维护独立 WXML、WXSS 和导航。两版入口加载 `pages/<业务>/controller.js` 共享取数、校验和记账行为。大字版通过常规分包导航到对应页面。切换版本由 `utils/ui-navigation.js` 处理。

后续新增分包时考虑以下情况：

- 主包（不含插件）接近 1.5MB（指南建议阈值；单包上限 2MB）
- 某功能只被少数非 tab 页使用（报表、打印模板、批量导入等）
- 要接体积较大的第三方组件或插件

拆的时候：

- **四个原生 tabBar 页面留在主包**。
- 仅被分包使用的 JS / 组件，不要留在主包。
- 跨分包引用组件必须配 `componentPlaceholder`，否则分包未下载完会中断渲染。
- 插件不要写进主包 `plugins`；放入分包并用分包异步化。

标准版日常页面直接在主包运行。点首次提示的「切换」或打开店铺设置中的「界面模式」时加载分包。

## 4. 与代码质量扫描对齐

上传 / 提审前，用微信开发者工具跑一遍 **代码质量**。和本约定相关的项：

| 扫描项 | 本仓库怎么守 |
|---|---|
| 必须：开启组件懒注入 | `app.json` 保留 `lazyCodeLoading` |
| 必须：去掉无用插件 | 不在 `app.json` 留死插件 |
| 必须：去掉无依赖文件 | 无用文件删掉或用 `packOptions.ignore` 排除。共用 WXML/WXSS 不要用 `<include>` / `@import`（分析器看不见，代码质量会判无依赖）；改成页面 JSON 声明的自定义组件。**不要**开 `ignoreUploadUnusedFiles` / `ignoreDevUnusedFiles`，分析器仍可能漏掉送货单 JS |
| 压缩 JS / WXSS / WXML | 保持 `minified`、`minifyWXSS`、`minifyWXML` 为 true |
| 建议：图片/音频 >200KB | tab 图标可留包内；超过 200KB 的静态资源走 CDN |
| 建议：主包仅被分包依赖的 JS/组件 | 大字版独用的核对组件和交易页装饰器放在 `senior/`，两版共同依赖的控制器与账本接口放在主包 |

## 5. 不要做

- 为了「用上用时注入」把现有页面硬拆成自定义组件。
- 用 `<include>` / `@import` 放共用 WXML/WXSS。开发者工具的无依赖扫描看不见它们，代码质量过不了；若再打开上传过滤，销售页会白屏。
- 把 WeUI / Vant 等整包挂到 `app.json` 全局组件（按需注入会形同虚设）。
- 给首屏关键块配 `componentPlaceholder`。`page-loading` 也不要配。
- 把 tab 页塞进分包。
- 把 `lazyCodeLoading` 删掉，或把 `lazyloadPlaceholderEnable` 长期设为 true。
- 打开 `ignoreDevUnusedFiles` 或 `ignoreUploadUnusedFiles`。分析器仍可能漏掉送货单的 `require`，销售页加载失败后整个主包白屏。
- 在用时注入组件的 `attached` 里做页面占位阶段就必须完成的逻辑。

## 6. 改代码时的检查清单

改 `app.json`、页面 JSON、新增组件、引入插件或考虑分包时：

- [ ] `lazyCodeLoading` 仍在 `app.json`
- [ ] 没有把低频组件写进全局 `usingComponents`
- [ ] 页面 JSON 没有未使用的组件声明
- [ ] `page-loading` 没有 `componentPlaceholder`；非首屏重组件才配占位
- [ ] 没有用 `<include>` / `@import` 放共用 WXML/WXSS
- [ ] 没有新增无用插件或无依赖文件
- [ ] `ignoreDevUnusedFiles`、`ignoreUploadUnusedFiles` 为 false
- [ ] 送货单 JS 仍在 `packOptions.include`；弹层由 `usingComponents` 引入
- [ ] tab 页仍在主包
- [ ] 把页面里的块抽成组件后，检查过 `tests/ui.test.js` 里该块的 `js-` 钩子并跑过 `npm run test:ui`（页面级选择器查不到组件内部，详见 [ui-test.md](ui-test.md)）
- [ ] 准备上传时跑过代码质量扫描
