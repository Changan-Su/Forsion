---
title: Forsion 文档中心
description: Forsion Second Brain 使用文档——知识与记忆、Muse 主动跟进、多 Agent 协作、插件扩展与整个产品家族。
---

# Forsion 文档中心

[English](README.en.md)

Forsion（扶桑）是一个**本地优先的 AI 第二大脑**：把材料、想法和成果沉淀在知识库，让 Agent 带着长期记忆与你协作，让 Muse 主动跟进，再通过插件扩展工具与工作方式。新的行动产出回到知识库，成为下一次工作的背景。

**Amadeus** 在本地 Markdown 上提供 Notion 风格的块编辑，连接双链、多维表、白板与研究材料；**Tangu** 提供可编辑记忆、不同人格的 Agent 与并行 TEAM，长期团队用 `TEAM.md` 保存共同约定，Team Desk 展示成员工作；**Muse、自动化与收件箱**把持续工作接起来；**插件、Skills、MCP 与 Space**让这套环境按需扩展。你可以选用云端模型或自己的模型连接，本地笔记和 Agent 记忆可以直接查看、编辑与备份。

> 📌 本文档随 Forsion Desktop 源码维护；已安装版本的变化请看应用内的 设置 → 关于 → 更新日志，或 [GitHub Releases](https://github.com/Changan-Su/Forsion/releases)。

## 从哪儿开始

| 你想做的事 | 从这里看起 |
|---|---|
| 第一次用,先跑通 | [安装与更新](getting-started/installation.md) → [快速上手](getting-started/quickstart.md) |
| 搞清楚界面怎么用 | [工作区与界面](getting-started/workspace.md) |
| 接自己的模型 / API Key | [模型与接入方式](chat/models-and-providers.md) |
| 建立能持续使用的知识与背景 | [Amadeus](amadeus/overview.md) → [Agent 记忆](agents/memory.md) |
| 让 AI 主动跟进交代过的事 | [Muse](agents/muse.md) → [自动化](spaces/automation.md) → [收件箱](spaces/inbox.md) |
| 让多个 Agent 讨论或分工 | [Agent 总览](agents/overview.md) → [TEAM 与 Team Desk](chat/group-chat.md) |
| 给 AI 接入工具并配置行动权限 | [工具与审批](chat/tools-and-approvals.md) |
| 从 Obsidian 迁过来 | [Amadeus 总览](amadeus/overview.md) → [编辑器](amadeus/editor.md) |
| 在手机 / 浏览器上用 | [浏览器版与移动端](reference/web-and-mobile.md) |
| 把工作台改造成自己的样子 | [插件](customization/plugins.md) → [商店](customization/market.md) |
| 给 Forsion 写插件 | [插件开发](customization/plugin-development.md) → [插件任务 SDK](customization/plugin-tasks.md) |
| 出问题了 | [常见问题](reference/faq.md) |

## 入门

- [Forsion 是什么](getting-started/introduction.md) — 产品家族与设计理念（[English](getting-started/introduction.en.md)）
- [安装与更新](getting-started/installation.md) — macOS / Windows / Linux、更新通道、运行环境
- [快速上手](getting-started/quickstart.md) — 从项目笔记到记忆、多 Agent、主动跟进与插件（[English](getting-started/quickstart.en.md)）
- [核心概念](getting-started/concepts.md) — Agent、会话、Space、审批档位这些词各指什么
- [工作区与界面](getting-started/workspace.md) — Ribbon、标签页、状态栏、通知、内置浏览器与终端

## 对话

- [对话基础](chat/basics.md) — 流式输出、分支与编辑、斜杠命令、插话与打断
- [模型与接入方式](chat/models-and-providers.md) — 官方云端、自带 Key、订阅登录、思考档位、辅助模型
- [工具与审批](chat/tools-and-approvals.md) — 审批四档、计划模式、工作范围、MCP、项目指令文件
- [附件与图片](chat/attachments-and-vision.md) — 发图识图、文件预览、AI 生成的文件
- [Agent Desk 与任务概览](chat/agent-desk.md) — 让成果摆在聊天旁边,而不是埋进消息流
- [TEAM 与 Team Desk](chat/group-chat.md) — 长期团队、成员职责、并行子会话与项目派遣（[English](chat/group-chat.en.md)）
- [通道](chat/channels.md) — 从微信 / Telegram / QQ 直接使唤你的 Agent

## Agent

- [Agent 总览](agents/overview.md) — 创建、人格(SOUL)、资料库、子任务与自我脑暴
- [记忆系统](agents/memory.md) — 每个 Agent 独立记忆,本地优先、跨端一致
- [Muse 主动助理](agents/muse.md) — 盯任务、活动感知、主动找你
- [技能(Skills)](agents/skills.md) — 给 AI 装"做事说明书"
- [外部引擎](agents/external-engines.md) — 接入 Claude Code 等第三方智能体

## Amadeus 笔记

- [Amadeus 总览](amadeus/overview.md) — 本地 Markdown 库,与 Obsidian 兼容
- [编辑器](amadeus/editor.md) — 块编辑、斜杠菜单、折叠、标注、源码开关
- [双链与属性](amadeus/links-and-properties.md) — `[[双链]]`、子笔记、页面属性、改名自动跟随
- [多维表](amadeus/databases.md) — 列类型、多视图、筛选排序统计
- [白板](amadeus/whiteboard.md) — Excalidraw 兼容的无限画布、纸张与多页
- [笔记本](amadeus/notebook.md) — 一页一页手写的本子，五种纸，左右翻页
- [仪表盘](amadeus/dashboard.md) — 网格里摆卡片,把任何东西摆成一个面板
- [PDF 阅读](amadeus/pdf-annotation.md) — 内置阅读器只读,批注交给插件
- [日历](amadeus/calendar.md) — 把表格与待办装进日历,订阅外部日历
- [在线同步与共享](amadeus/cloud-and-sharing.md) — 云端库、第三方网盘、页面分享

## 空间(Spaces)

- [Space 总览](spaces/overview.md) — 功能空间的概念与管理（[English](spaces/overview.en.md)）
- [Mini Panel](spaces/mini-panel.md) — Space 紧凑适配、Computer Use 自动会话面板（[English](spaces/mini-panel.en.md)）
- [自动化](spaces/automation.md) — 触发 × 动作链,让 Agent 自己干活（[English](spaces/automation.en.md)）
- [收件箱](spaces/inbox.md) — Agent 主动发给你的消息
- [编码空间与发布](spaces/coding.md) — 写网页立即预览,一键发布成网页应用

## 个性化

- [外观与主题](customization/themes.md) — 设计语言、配色、玻璃、字体三档（[English](customization/themes.en.md)）
- [插件](customization/plugins.md) — 桌面插件与引擎插件、捆绑包、安装渠道、安全模型（[English](customization/plugins.en.md)）
- [商店](customization/market.md) — 技能 / 插件(含代理与空间)/ 主题 / 网站应用
- [成就系统](customization/achievements.md) — 边探索边解锁

## 开发者

- [插件开发](customization/plugin-development.md) — 起步、布局与面板、列表源、审批、宿主零件、卡片与各类扩展点（[English](customization/plugin-development.en.md)）
- [插件拓展指南](customization/addon-ecosystem.md) — 稳定位置、命令接管、深改确认与换版体检（[English](customization/addon-ecosystem.en.md)）
- [插件任务 SDK](customization/plugin-tasks.md) — 本地任务、只读外部引擎、隔离 Git 工作区、定时与 Desktop MCP（[English](customization/plugin-tasks.en.md)）
- [可复用界面组件](customization/ui-components.md) — Chat Box 与 Markdown 编辑器在 View / 插件中的挂载契约（[English](customization/ui-components.en.md)）
- [Mini Panel 开发](customization/mini-panel-development.md) — 插件适配、实体参数交接与自动前台面板契约（[English](customization/mini-panel-development.en.md)）
- [Floating Panel 开发](customization/floating-panel-development.md) — 原生悬浮窗口、Web 浮层与插件开放接口（[English](customization/floating-panel-development.en.md)）
- [桌面小窗开发](customization/desktop-window-development.md) — 桌宠这类透明、无卡头、浮在其他应用上面的小窗（[English](customization/desktop-window-development.en.md)）
- [插件模型来源](customization/plugin-model-providers.md) — 引擎插件把模型接进原生模型目录，历史、工具执行和审批仍由宿主负责（[English](customization/plugin-model-providers.en.md)）
- [给 Chat 加模式](customization/chat-modes.md) — 插件加的 Chat 模式：声明、能做 / 不能做、卡片、记忆规矩（测试性，默认开启）（[English](customization/chat-modes.en.md)）
- [插件技能来源](customization/plugin-skill-providers.md) — 引擎插件注册实时、只读的技能来源，接入技能列表与 `use_skill`（[English](customization/plugin-skill-providers.en.md)）
- [笔记阅读渲染器](customization/note-renderers.md) — 替换 Amadeus 的阅读表面，编辑器与写盘仍由宿主持有（[English](customization/note-renderers.en.md)）
- [向 Agent 开放插件设置](customization/plugin-agent-settings.md) — 用显式的只读字段契约，让 Agent 读到插件设置（[English](customization/plugin-agent-settings.en.md)）

## 参考

- [账号、额度与积分](reference/account-and-quota.md) — 周额度、重置卡、积分、邀请与兑换
- [命令行(Tangu CLI)](reference/cli.md) — 在终端里使用 Tangu
- [浏览器版与移动端](reference/web-and-mobile.md) — Forsion Web 与 Android 版
- [数据与隐私](reference/data-and-privacy.md) — 数据存在哪、什么会上云
- [常见问题](reference/faq.md) — 排障速查
- [桌面端与引擎的版本号（英文）](reference/release-versions.md)
- [依赖、发行与性能验证](security-build-contracts.md)
- [Forsion 宣传主线](showcase/messaging.md)（[English](showcase/messaging.en.md)）
- [研究笔记示例（英文）](showcase/note-sample.md)
- [Coding Studio 升级调研](research/coding-studio-upgrade.md) — 能力对照、工作流设计与实际验证范围
- [Agent 与技能管理方案](research/agent-capabilities-management-ux.md) — 全局技能库、Agent 专属技能与入口安排

## 产品调研与技术记录

- [ChatGPT Space、Notion 与 Forsion 的文档能力对比](research/chatgpt-space-notion-forsion-2026-10-02.md)
- [Intelligent UI 与 MCP Apps、A2UI 和 AG-UI 的互操作](research/intelligent-ui-mcp-apps-a2ui-2026-12-11.md)
- [Agent 流式输出期间的界面响应](research/agent-stream-responsiveness-2026-11-08.md)
- [移动笔记时的末尾输入丢失问题](research/note-move-handoff-2026-10-20.md)

## Windows 验证记录

- [进程执行与清理](research/windows-process-validation-2026-10-04.md)
- [Space 窗口与 Ribbon](research/windows-space-validation-2026-10-05.md)
- [树影开屏](research/windows-startup-validation-2026-10-05.md)
- [电脑历史与 App Dock](research/windows-computer-history-validation-2026-10-06.md)
- [系统设置与原生交互](research/windows-native-validation-2026-10-06.md)
- [拖拽与开屏性能](research/windows-pointer-performance-2026-10-06.md)
- [Windows 问题验证与修复](research/windows-issues-validation-2026-10-20.md)
- [文件关联与系统打开](research/windows-installed-files-2026-10-21.md)
- [Mini 窗口拖边复验](research/windows-mini-validation-2026-10-23.md)
- [三屏环境下的补充验证](research/windows-remaining-validation-2026-10-24.md)
- [125% 缩放下的双屏验收（英文）](research/windows-acceptance-2026-10-31.md)

## 还是没找到答案

- 界面里的说法与文档不一致时,**以应用内为准**——文档按版本推进,细节可能滞后一两个版本。
- 功能类问题先翻 [常见问题](reference/faq.md);版本相关的变化看 设置 → 关于 → 更新日志。
- 官网:[forsion.net](https://forsion.net) ｜ 反馈与提问:[GitHub Issues](https://github.com/Changan-Su/Forsion/issues)
