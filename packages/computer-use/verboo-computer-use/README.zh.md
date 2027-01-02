---
description: "Verboo Code 桌面工具：在用户保持开关开启期间，让会话查看并控制电脑。"
kind: "package-reference"
---

# @deepseek-ai/dsh-verboo-computer-use

[English](README.md) | 中文

## 概述

注册 `desktop_computer_use`，用于列出窗口和屏幕、打开应用，每次在一个窗口或屏幕中点击、输入、滚动或拖动，并在用户完成某个步骤时等待。桌面应用的开关是整台电脑的许可；工具不再询问其他许可。开关和原生输入由 Verboo Code 桌面应用拥有，因此工具在其他环境中拒绝运行。所选模型必须接受图像输入。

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
| [`src/tool.ts`](src/tool.ts) | 参数、记住的图片和结果 |
| [`src/desktop.ts`](src/desktop.ts) | 向桌面应用发送请求、校验回复，并解释其拒绝原因 |

每次调用先读取开关及其 `epoch`。关闭或开启电脑控制会改变 epoch，并丢弃本工具记住的图片。桌面应用在每个操作上再次比较 epoch，因此改变之前的请求不会执行。

操作作用于最近一张图片所示的窗口或屏幕。桌面应用将窗口置于前台；如果窗口移动、改变大小或目标位置被遮挡，则拒绝操作。在系统说明某个位置属于哪个程序的情况下，屏幕会拒绝属于 Verboo Code 以及密码或权限对话框的位置。每次只执行一个操作。取消和卸载会停止操作，并松开按下的按键和按钮。

`wait_for_user` 必须提供 `say`，即说明用户需要做什么的一句短句。工具将其截断为 120 个字符，由桌面应用显示在智能体的指针旁。其他操作不显示文字，随其提供的短句会被工具忽略。等待最多十分钟后以 `changed`、`message` 或 `nothing` 结束，并始终附带一张新图片，由模型据此判断步骤是否完成。

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [计算机操作](../../../docs/subsystems/computer-use.zh.md) — 归属和平台支持。
- [Verboo Code 桌面版](../../../apps/desktop/tauri/README.zh.md#computer-use) — 开关、系统权限、小条、气泡和原生输入。
- [共享注册](../computer-use/README.zh.md) — 独占的提供方位置。

-----

<a id="model-experience"></a>
## 模型体验

### 桌面工具

#### 模型看到的内容

一个工具 `desktop_computer_use`，其操作见 [`src/tool.ts`](src/tool.ts)。列表包含每个可见窗口的标题和每个屏幕。每个操作都返回窗口或屏幕的标识和一张图片，并用红色标记指出指针操作的位置。拒绝信息说明输入是否已发送以及下一步该做什么。描述将应用程序、用户自己的浏览器及其屏幕上的内容交给此工具，将其他网页交给浏览器工具。描述还要求操作之间不写文字、结束时给出一句短句，在只有用户能操作时使用 `wait_for_user`，并在影响重大的步骤之前取得明确回答。

#### Token 影响

工具定义加入会话的每个请求。每个操作增加一张图片和一行简短的 JSON。

#### KV 缓存影响

提供方加载期间，定义保持不变。结果追加到会话中。

### 小条的消息

#### 模型看到的内容

用户在应用程序上方的小条中写的消息以 `surface: 'computer-bar'` 记录。每条这样的消息之后都有 [`src/guidance.ts`](src/guidance.ts) 中的文本，作为类型为 `verboo-computer-bar` 的上下文消息：在屏幕上工作，优先于浏览器工具和网页搜索；先查看最前面的窗口；用一句短句回答。消息本身保持用户所写的内容。

#### Token 影响

小条的每条消息都会增加该指引，约 300 个 token。来自应用窗口的消息不增加任何内容。

#### KV 缓存影响

指引追加在消息之后且不会重写，因此其前面的前缀保持不变。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- **影响重大的步骤** — 开关覆盖每个步骤。工具描述要求模型在发送、付款或删除前询问；没有代码识别这些步骤。
- **等待用户** — 等待结束表示屏幕发生了变化，不表示步骤成功。视频或其他程序可能使其提前结束；模型随后查看图片并再次等待。
- **共用键盘和焦点** — 打字使用电脑的键盘，目标窗口会置于前台。指针是独立的；[Verboo Code 桌面版](../../../apps/desktop/tauri/README.zh.md#computer-use)列出了会短暂借用用户指针的输入。
- **终端** — 在终端窗口中输入的命令在命令沙箱之外运行。
- **Wayland** — 桌面共享整个屏幕且不报告窗口，因此工具只列出屏幕，并且无法识别屏幕上系统的密码和权限对话框。ASCII 以外的文本通过剪贴板传递，并替换其内容；不使用 Ctrl+V 粘贴的终端无法接收这些文本。

<a id="dev-note"></a>
### 开发备注

无。
