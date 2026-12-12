# AGENTS.md — dsh-better-ask-user

官方 `ask_user_question` 影子注册、超时等待、交互卡片与历史预览行插件。版本与依赖以 `package.json` 为准。

## 常用命令

- `pnpm typecheck` — TypeScript 检查
- `pnpm build` — 构建 `lib/` 与浏览器 closure（`lib/client.js`）
- `pnpm test` — 构建并运行单测（含 `tests/ptc-shadow.test.mjs`）

## 规则

- **PTC 影子 Schema 对账**：`src/official-ask.ts` 内置的官方 schema 必须与当前目标 DSH 宿主逐字段一致；宿主修改官方 schema 时必须同步并跑通 `tests/ptc-shadow.test.mjs`，否则 PTC 根下会静默退回官方工具。
- **测试边界**：客户端测试使用 esbuild + `react-test-renderer`，不用 jsdom 替代真实渲染边界。
- **产物与许可**：不提交 `lib/`；保留 `NOTICE` 与 `LICENSE`。

## 文档目录

- [README.md](README.md) — 安装、功能与配置说明
- 主仓共享规范：`docs/UI-KIT.md`（UI/文案）、`docs/RELEASE.md`（多仓发版）
