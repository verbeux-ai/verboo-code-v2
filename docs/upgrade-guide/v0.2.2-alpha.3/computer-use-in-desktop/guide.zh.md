---
kind: upgrade-guide
description: "电脑控制在 Verboo Code 桌面版内运行；可选的 macOS 组合包和 Cua Driver 包已移除。"
---
# Verboo Code 桌面版中的电脑控制

[English](guide.md) | 中文

## 变更

Verboo Code 桌面版在 macOS 和 Windows 上自行控制应用。用户通过消息框中的电脑按钮开启，并对每个应用许可一次；许可在该会话中有效，直到关闭电脑控制。此前，列出窗口、获取图片和每次输入都需要批准，并由单独的驱动发送输入。

以下包已不存在：

- `@deepseek-ai/dsh-cua-bundle`、`@deepseek-ai/dsh-cua` 和 `@deepseek-ai/dsh-experimental-cua-macos`；
- `@deepseek-ai/dsh-experimental-computer-use-cua-driver-mcp` 和 `@deepseek-ai/dsh-experimental-computer-use-cua-driver-native`。

Linux 以及 `web`、`headless` 和 SDK 配置档不提供电脑控制。调用 `cua` 的 PTC 程序不再工作。`desktop_computer_use` 的参数已改变；见[工具源码](../../../../packages/computer-use/verboo-computer-use/src/tool.ts)。

## 迁移

1. 加载配置档时会从其组合包列表中移除 `@deepseek-ai/dsh-cua-bundle`。请从自己的 `cordis.yml`、patch 和 overlay 文件中删除引用上述任何包的条目；残留条目会加载失败。
2. 在 Verboo Code 桌面版中，点击消息框中的电脑按钮并开启电脑控制。
3. 在 macOS 上，通过同一面板向 Verboo Code 授予辅助功能和屏幕录制权限。授予 `DSH Computer Use.app` 的权限不适用；如果系统设置中仍列有该项，请将其移除。
4. 请求在一个已打开的应用中完成任务，选择**允许，直到关闭**，并确认会话中为每个步骤显示一行**电脑**。
