# Agent Note: Computer-use provider registration

Status: implemented

[English](2026-09-12-computer-use-provider-registration.md) | 中文

## Problem

桌面提供方暴露不同的操作、观测格式和平台设施。DSH 需要防止在一个组合中意外启用两个提供方，同时让各提供方的集成正常工作，而不承诺通用操作 API。

## Decision

DSH 能力称为 **computer use（计算机操作）**。[`dsh-computer-use`](../../../../packages/computer-use/computer-use/README.zh.md) 拥有 `ctx.computerUse`，注册一个提供方自定的名称并返回其 effect 清理函数。第二次注册无论名称为何都会失败。服务不包含提供方对象、共享操作类型、分派方法、Session 锁或运行时选择器。

[Verboo Code 桌面提供方](../../../../packages/computer-use/verboo-computer-use/README.zh.md)是随产品发布的提供方。其决策由[桌面控制笔记](2027-01-01-desktop-computer-control.zh.md)负责。

提供方卸载时保留注册，直到停止接收工具调用且自有工作和资源关闭。并发 Session 由调用方协调，因为提供方注册不拥有观察、操作和验证流程。

## Alternatives considered

**统一操作 API。** 通用截图、输入和窗口术语需要转换提供方特有的语义，而当前没有需要可移植性的消费者。由提供方拥有工具可保留这些语义。

**Session 所有权代理。** 在完整流程期间预留桌面需要显式获取和释放策略。当前服务仅约束提供方注册，将流程协调留给调用方。

## Consequences

服务保持独立于其提供方。配置选择提供方，切换需要先卸载当前提供方。取消会停止等待；不承诺回滚已交付的桌面输入。
