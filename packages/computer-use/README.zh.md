---
description: "用于选择并注册一个桌面提供方的计算机操作能力包。"
kind: "package-group"
---

# packages/computer-use

[English](README.md) | 中文

## 概述

计算机操作提供方让模型观察并操作桌面。本组包含共享注册器，防止同一组合同时启用多个提供方。本组还包含 Verboo Code 桌面版在 macOS、Windows 和 Linux 上自带的提供方。

## 目录

- [包](#packages)
- [相关文档](#related-documentation)
- [开发备注](#dev-note)

-----

<a id="packages"></a>
## 包

选择一个提供方并挂载共享注册服务。

| 包 | 职责 | ctx 键 |
|---|---|---|
| [`computer-use`](computer-use/README.zh.md) | 按名称独占注册提供方 | `ctx.computerUse` |
| [`verboo-computer-use`](verboo-computer-use/README.zh.md) | Verboo Code 的桌面工具 | — |

<a id="related-documentation"></a>
## 相关文档

- [计算机操作](../../docs/subsystems/computer-use.zh.md) — 能力归属和提供方选择。
- [Verboo Code 桌面版](../../apps/desktop/tauri/README.zh.md#computer-use) — 开关、权限和原生输入。

<a id="dev-note"></a>
## 开发备注

无。
