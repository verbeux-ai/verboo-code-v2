---
description: "Verboo Code 桌面工具：让会话查看并控制用户允许的应用。"
kind: "package-reference"
---

# @deepseek-ai/dsh-verboo-computer-use

[English](README.md) | 中文

## 概述

注册 `desktop_computer_use`，用于列出窗口、打开应用，并每次在一个窗口中点击、输入、滚动或拖动。每个应用需要用户许可一次；许可在该会话中有效，直到用户关闭电脑控制。开关和原生输入由 Verboo Code 桌面应用拥有，因此工具在其他环境中拒绝运行。所选模型必须接受图像输入。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与后续工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

桌面应用将提供方与共享注册服务一起挂载：

```yaml
- name: '@deepseek-ai/dsh-computer-use'
- name: '@deepseek-ai/dsh-verboo-computer-use'
```

本包没有配置项。桌面 Host 在加载配置档之后才提供 `ctx.desktopComputer` 传输，因此工具在每次调用时读取它。没有该传输时，工具报告电脑控制仅在桌面应用中可用。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节 — 点击展开</summary>

| 源码 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | 提供方注册、工具注册和卸载 |
| [`src/tool.ts`](src/tool.ts) | 参数、每个应用的许可和结果 |
| [`src/desktop.ts`](src/desktop.ts) | 向桌面应用发送请求、校验回复，并解释其拒绝原因 |

每次调用先读取开关及其 `epoch`。关闭或开启电脑控制会改变 epoch，并丢弃本工具记住的许可和图片。桌面应用在每个操作上再次比较 epoch，因此记住的许可不会在关闭开关后继续有效。

操作作用于最近一张图片所示的窗口。桌面应用将该窗口置于前台；如果窗口移动、改变大小或目标位置被遮挡，则拒绝操作。每次只执行一个操作。取消和卸载会停止操作，并松开按下的按键和按钮。

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [计算机操作](../../../docs/subsystems/computer-use.zh.md) — 归属和平台支持。
- [Verboo Code 桌面版](../../../apps/desktop/tauri/README.zh.md#computer-use) — 开关、macOS 权限、小条和原生输入。
- [共享注册](../computer-use/README.zh.md) — 独占的提供方位置。

-----

<a id="model-experience"></a>
## 模型体验

### 桌面工具

#### 模型看到的内容

一个工具 `desktop_computer_use`，其操作见 [`src/tool.ts`](src/tool.ts)。窗口标题仅在应用获得许可后出现。每个操作都返回窗口标识和一张图片，并用红色标记指出指针操作的位置。拒绝信息说明输入是否已发送以及下一步该做什么。

#### Token 影响

工具定义加入会话的每个请求。每个操作增加一张图片和一行简短的 JSON。

#### KV 缓存影响

提供方加载期间，定义保持不变。结果追加到会话中。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- **已许可应用内的步骤** — 许可覆盖整个应用。工具描述要求模型在发送、付款或删除前询问；没有代码识别这些步骤。
- **共用指针和键盘** — 输入使用用户自己的指针和键盘，目标窗口会置于前台。
- **禁止控制的应用** — 终端、系统设置、密码管理器和其他助手始终不受控制。
- **Linux** — 桌面应用在 Linux 上没有原生输入，也不提供开关。

<a id="dev-note"></a>
### 开发备注

无。
