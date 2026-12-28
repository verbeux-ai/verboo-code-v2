# native/

[English](README.md) | 中文

与 DeepSeek Harness 一同维护的原生源码和公开包。[`system/` workspace](system/README.zh.md) 负责 Landlock 启动器、POSIX flock 绑定、平台包和[发布流程](system/docs/release.md)。`cloud-files/` 负责 `verboo-files`，即让项目文件在电脑与客户服务器上保持一致的程序。

## Workspace 与发布边界

`system/` 及其包属于仓库根 pnpm workspace，并共用根锁文件。开发和 CI 中的 harness 消费方直接使用当前 workspace 的入口包，因此启动器约定变更与消费方更新可以在同一个改动中落地并一起测试。

主仓库的 `Node Addon System` 工作流为每个受支持架构构建并测试。由于 Apple Silicon 运行器紧缺，对应任务仅在 `native/system` 有改动或手动触发时运行。`Node Addon System Release` 汇集这些原生产物，打包并验证 npm tarball，随后可选择以同一个原生包版本发布。入口包继续将平台包声明为 npm 可选依赖，因此 npm 仍然只会安装与用户操作系统和 CPU 匹配的包。

## 云端文件程序

`cloud-files/` 是一个 Go 模块，把 Mutagen 以 MIT 许可发布的同步功能作为库使用。桌面端 Host 运行 `verboo-files host`，并通过标准流控制它；服务器为每个连接运行 `verboo-files serve`。两端都不监听端口。桌面端打包与[引擎包](../scripts/cloud-engine.mjs)都用锁定的模块编译它，因此两端来自同一次提交；当两端无法再协同工作时，[main.go](cloud-files/main.go) 中的 `protocol` 会改变。`Cloud files program` 工作流在 Linux、macOS 和 Windows 上测试它，包括每个构建都附带的[许可文件](cloud-files/THIRD-PARTY-LICENSES)。
