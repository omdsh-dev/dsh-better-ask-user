<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/omdsh-dev/dsh-better-ask-user/main/docs/assets/hero-dark.svg">
    <img src="https://raw.githubusercontent.com/omdsh-dev/dsh-better-ask-user/main/docs/assets/hero-light.svg" width="100%" alt="dsh-better-ask-user — 可视化 HTML 原型工作台与清晰可控的交互式提问体验">
  </picture>
</p>

<h1 align="center">dsh-better-ask-user</h1>

<p align="center">
  <strong>让 Agent 提问清晰、可控、不催命，内置 HTML 原型可视化工作台并死守人工审批底线。</strong>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/dsh-better-ask-user"><img src="https://img.shields.io/npm/v/dsh-better-ask-user.svg" alt="npm 版本"></a>
  <a href="LICENSE"><img alt="Apache-2.0" src="https://img.shields.io/github/license/omdsh-dev/dsh-better-ask-user?color=blue"></a>
  <a href="package.json"><img alt="DSH 0.3.x" src="https://img.shields.io/badge/DSH-0.3.x-246FA3"></a>
  <a href="https://github.com/omdsh-dev/dsh-better-dsh"><img alt="Part of Better DSH" src="https://img.shields.io/badge/part%20of-dsh--better--dsh-246FA3"></a>
</p>

<p align="center">
  <a href="#快速开始">快速开始</a> · <a href="#可视化原型工作台">可视化工作台</a> · <a href="#工作机制">工作机制</a> · <a href="#关键配置">关键配置</a> · <a href="#许可">许可</a>
</p>

> [!TIP]
> 本插件是 **[Better DSH](https://github.com/omdsh-dev/dsh-better-dsh)（`dsh-better-dsh`）** 套件的一部分。支持单独安装（自动带入共享依赖 `dsh-better-ptc`），**推荐安装完整 Better DSH 套件**（请勿同时显式安装本插件与 `dsh-better-dsh`）。

## 快速开始

```sh
# 推荐：安装 Better DSH 全家桶（已包含本插件）
dsh plugin --profile <profile> add dsh-better-dsh
# 或单独安装本插件
dsh plugin --profile <profile> add dsh-better-ask-user
```

安装或升级后请**完整重启对应 profile / Desktop 桌面端**以重建客户端模块图。

## 可视化原型工作台

支持通过 `visualPath` 在提问卡片内直接渲染本地交互式 HTML 原型，让界面选型与方案评审所见即所得。

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/omdsh-dev/dsh-better-ask-user/main/docs/assets/visual-dark.svg">
    <img src="https://raw.githubusercontent.com/omdsh-dev/dsh-better-ask-user/main/docs/assets/visual-light.svg" width="100%" alt="dsh-better-ask-user HTML 可视化原型工作台：沙盒预览、并排对比与全屏确认">
  </picture>
</p>

| 视觉能力 | 说明 |
| --- | --- |
| **安全沙盒渲染** | 仅放行本地 `.html`/`.htm`（Host `realpath` 防路径逃逸 + `≤256 KiB` 校验），隔离 `<iframe>` 渲染 |
| **全屏工作台与并排对比** | 支持 **1:1 / 适配** 缩放、多方案并排对比与 Top-Layer 100% 全屏工作台；`< 560px` 窄屏自动降级紧凑摘要卡 |
| **强制视觉模式与内联复用** | 子入口 `dsh-better-ask-user/visual-mode` 按预设强制 HTML 原型；`betterAskUserEmbed` 支持外部面板内联复用 |

## 工作机制

区分「可配置超时的普通提问」与「永不自动通过的计划审批」，兼顾无人值守推进与人工审批底线。

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/omdsh-dev/dsh-better-ask-user/main/docs/assets/flow-dark.svg">
    <img src="https://raw.githubusercontent.com/omdsh-dev/dsh-better-ask-user/main/docs/assets/flow-light.svg" width="100%" alt="dsh-better-ask-user 普通提问与计划审批的安全边界">
  </picture>
</p>

| 能力 | 机制与体验 |
| --- | --- |
| **交互式提问卡片** | Markdown 排版、键盘快捷键、移动端大触控重排；实时倒计时，输入或切换选项时自动续期 |
| **计划审批底线** | `plan-review` / `exit_plan_mode` 始终无限期等待人工决策，**绝不自动批准**，不受普通超时设置影响 |
| **PTC 嵌套豁免** | 联动 [dsh-better-ptc](https://github.com/omdsh-dev/dsh-better-ptc)，在 `run_code` 内发起提问时自动冻结脚本计时器 |

## 关键配置

在 Plugins → `dsh-better-ask-user`（或 Better DSH 集成设置 → Questions）调整，**保存即生效，无需重载 profile**：

| 设置项 | 默认值 | 可选值与效果 |
| --- | --- | --- |
| `questionTimeoutSeconds` | `120` 秒 | 限时等待（`1`～`2,147,483` 秒，含 `30s/2m/5m/10m` 快捷档）或无期限等待（`-1`） |
| `timeoutBehavior` | `native` | `native`（转挂起态，随时补答）或 `default`（超时后采用推荐默认项继续） |
| `goalTimeoutBehavior` | `native` | 独立控制 Goal 长期目标下的超时策略，便于无人值守跑通长任务 |

<details>
<summary><strong>排查与开发测试</strong></summary>

- **卡片未出现**：完整重启 Desktop / profile，确认 `globalThis.__DSH_BOOT__.entries` 包含 `dsh-better-ask-user`；PTC 嵌套提问断连转 pending 后由 `userQuestions` 投影自动恢复。
- **开发测试**：`npm install && npm run typecheck && npm test`（`pretest` 自动构建宿主 ESM 与浏览器 closure）。
</details>

## 许可

[Apache License 2.0](LICENSE) · 第三方声明见 [NOTICE](NOTICE)。
