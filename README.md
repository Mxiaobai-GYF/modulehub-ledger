# ModuleHub · 记账模块

本地记账、多套记账、备份导出/导入、CSV 导出、本地受控 AI 工具（7 个 `runTool` 工具）。

以壳模块方式接入：`mount(ctx)` 返回 `{ api }`，存储走 `ctx.storage`，日志走 `ctx.log`。
旧版键 `ledger.records.v3` 等形状保持不变。

## 目录

- `index.jsx`：模块入口（`mount`）
- `LedgerView.jsx`：记账界面
- `module.json`：清单（id `one-ledger`、权限、存储键前缀）
- `src/`：核心逻辑、备份、模型、AI 受控工具、演示接口、样式
- `package.json`：模块元数据（version 1.0.0）

## 接入

在主仓 `modulehub` 中该模块位于 `modules/one_ledger/`，由壳的 `src/main.jsx` 静态登记 manifest，经 `ctx` 访问权限、存储、日志与事件总线，不直连 `localStorage`。
