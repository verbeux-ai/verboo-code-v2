# Verboo Code 桌面应用

[English](README.md) | 中文

## 开发

安装 Node.js、仓库锁定的 pnpm、Rust 1.97 或更高版本，以及 [Tauri 开发依赖](https://v2.tauri.app/start/prerequisites/)。在仓库根目录运行：

```sh
pnpm run dev:desktop
```

该命令构建共享应用、启动客户端重建监视器并启动 Tauri。Rust 负责原生窗口和运行产品 `verboo` 配置的私有 Node 进程。打包后的 Windows 应用是 GUI 程序，因此 Host 控制台进程以 `CREATE_NO_WINDOW` 创建；否则 Windows 会在产品窗口旁打开一个终端窗口。Host 仅绑定 `127.0.0.1`，使用操作系统分配的端口及每次启动生成的浏览器 Cookie 进行认证，并保留现有会话、工具、模型和插件服务。WebView 先在 Host 来源显示打包的启动动画，避免请求受保护的首页，再从该来源交换启动令牌，使 WebKit 在认证重定向时保留 `SameSite=Strict` Cookie。原生目录选择使用 Tauri 对话框插件。原生权限仅授予应用窗口和该 Host 的确切来源；窗口不能跳转到其他来源。

仓库构建完成后，可复用产物：

```sh
pnpm run start:desktop
```

`pnpm run dev:desktop --skip-build` 同样复用产物，并启动客户端监视器。Rust 源码变更由 Tauri 重建；客户端变更通过 Web 使用的同一套监视构建更新。退出应用时先释放配置资源，再等待 Node 进程退出；超过关闭期限会明确报告失败，不会误报成功。

启动失败时，本地恢复窗口显示安全的错误代码和说明；Host 安全停止后可重试，仅对已识别原因提供可展开的检查建议。Desktop 在挂载客户端前从有大小限制的原生存储恢复侧栏布局和终端身份，避免 Host 端口变化导致丢失。启动时仅打开原生聊天窗口，即使用户配置启用了自动打开浏览器。浏览器登录和用户明确请求的外部链接仍使用系统浏览器。

桌面登录会分别提示何时需要在浏览器中操作、应用何时正在完成授权以及何时需要重新登录。浏览器打开失败时，可以在同一次授权中重新打开。产品分析分别记录这些阶段，并在采集符合条件的事件前检查当前有效的同意记录。

打包应用会在本地保留最近一次有限的启动诊断。同一版本在 24 小时内成功启动后，如果当前范围已启用产品分析，可以上报恢复事件。报告包含固定原因以及常规的平台和版本维度。此后始终未成功启动的故障仅能通过本地诊断查看。

原生关闭命令（macOS 的 Command+W、Windows 的 Control+W）关闭当前对话窗格，不关闭应用窗口。macOS 按下 Command+Q 或 Windows 按下 Control+Q 会显示提示；三秒内再次按下该快捷键即可退出。按 Escape、失去焦点、隐藏文档或等待三秒会取消确认。长按不会算作第二次按键。原生菜单退出和窗口关闭按钮仍会先请求确认，再中断工作或释放 Host。取消后窗口与工作保持运行，确认后仍执行有时限的正常关闭。重复退出请求共用一个确认，不能跳过 Host 释放。

开发目录为 `apps/desktop/.desktop-build/tauri/home`，可用 `DSH_HOME` 覆盖。生成配置仅包含路径，不含凭据。构建产物和开发状态均已被 Git 忽略。

登录后可以通过 **帮助 → 查看导览** 重新打开导览，即使配置中已有对话。点击欢迎窗口外部会保持窗口打开。主动关闭或完成首次导览后，本地配置会记录已看过导览。重复查看不会修改该偏好或计入首次使用遥测。

## 原生分发

`pnpm run build:desktop` 为当前主机平台构建 Tauri 应用。它打包工作区依赖与 peer 闭包，保留经过审核的补丁和构建脚本权限，使用 SHA-256 验证官方独立 Node 压缩包，并在调用 Tauri 打包器前运行真实配置冒烟测试。锁定依赖安装完成后会丢弃工作区包归档，只分发已安装的依赖树，避免公证扫描到构建 tarball 中未签名的副本。运行时不包含开发目录或模型凭据。产物位于 `apps/desktop/.desktop-build/tauri/target/release/bundle`。

Linux 桌面使用官方 glibc Node 运行时。在 AppImage 扫描 ELF 依赖前，暂存目录会保留 glibc 系统和 FFI 插件、主机 PTY 预构建文件以及静态 Landlock launcher。未使用的 musl 和其他平台 PTY 二进制文件仅从暂存目录中移除，源代码包保持完整。

Windows 打包会从 Visual Studio C++ Build Tools 复制 [Microsoft Visual C++ 可再分发 DLL](https://learn.microsoft.com/en-us/cpp/windows/redistributing-visual-cpp-files)，将其放在原生凭据绑定旁。Node 加载该绑定时，Windows 会搜索这个目录，因此使用当前用户安装器在全新 Windows 系统上安装后，登录流程也能访问 Windows 凭据管理器。暂存与安装后的冒烟测试均检查随包 DLL 并加载该绑定。

保留的 Electron 安装器和更新器测试属于[Electron 参考](../README.zh.md)描述的旧工具。Tauri 改用自带的更新器，不再连接 Electron 更新服务。

## 更新

Tauri 更新器在 Host 启动后每次检查一次更新源，在后台下载新版本并验证签名后暂存。侧边栏显示下载进度，检查或下载失败后可重试，暂存完成后可选择重启；仅当有工作正在进行或其状态未知时，重启前才请求确认。没有其他受支持窗口运行时，暂存的更新会在下次启动 Host 前再次验证并安装，即使没有网络也可以进行。支持该协议的版本通过进程锁协调；不使用这些锁的旧版本无法可靠检测。如果其他实例正在安装，启动窗口会显示等待提示，关闭此窗口不会中断该安装。安装失败时显示错误并避免自动重启循环。开发构建不检查更新。Linux 使用与安装包相匹配的 AppImage、Debian 或 RPM；Windows 使用 `passive` 模式的 NSIS 安装器，macOS 用归档中的 `.app` 替换应用包。

`bundle.createUpdaterArtifacts` 让打包器输出更新包及其签名；由于 RPM 的包元数据使用规范化的预发布版本，发布工作流还用产品版本签署 RPM。`plugins.updater.pubkey` 中的公钥是唯一信任锚，更新器拒绝由其他密钥签名的更新包；私钥一旦丢失，后续安装器将永远无法更新。

更新源是 `update-feed` 分支上的 `latest.json`，而不是发布附件，因为 `releases/latest` 永远不会指向预发布版本。`verify-release.mjs` 依据校验后的清单写出它，`publish-feed.mjs` 在发布公开后提交它；重跑旧版本发布不会让更新源倒退。

## 发布流水线

[发布工作流](../../../.github/workflows/verboo-desktop-release.yml) 会在 GitHub release 发布时运行，也支持手动创建首次发布。标签必须为 `v` 加上已提交的桌面版本。它会原生构建 macOS Apple Silicon 和 Intel DMG，以及 Linux x64 AppImage、Debian 和 RPM 安装包，并保留已有的 Windows x64 安装包。Linux 构建机需要 `musl-tools`；工作流会在打包运行时前构建完整的主机原生文件，包括 Landlock launcher。

macOS 的可执行文件和应用显示名称均为 `Verboo Code`；开发模式也嵌入相同的显示名称。打包时会先校验 `CFBundleName`、`CFBundleDisplayName` 和 `CFBundleExecutable`，再检查签名，并通过原生 `hdiutil create` 和 `verify` 生成 DMG，无需挂载可写镜像来定制 Finder。临时文件归当前构建所有，完成或失败后都会删除。AppImage 打包使用 `NO_STRIP` 禁用打包器的符号剥离。

每个平台记录精确的源代码 SHA、安装包大小和 SHA-256。发布前会检查完整文件集，将轻量标签或附注标签解析到该 SHA，并确认 GitHub 上传的摘要。已有 release 会被复用；相同文件会跳过，缺失文件可继续上传，已发布但字节不同的文件绝不覆盖。手动构建仅在校验后将草稿公开；release 触发的构建会附加到已有发布。下载保留在 GitHub Releases，校验值包含在 `SHA256SUMS` 中。

经操作者批准，不包含一个或两个 macOS 目标的发布使用 [Publish verified Verboo desktop artifacts](../../../.github/workflows/verboo-desktop-publish-existing.yml)。提供已完成的桌面构建运行、精确源提交 SHA 和显式省略标志；两个标志均默认为 false。工作流要求所选任务来自可信桌面发布工作流且已成功，并在发布前检查产品版本一致性、安装包哈希及更新器元数据。省略的平台不会出现在此版本的更新 feed 中。

### Windows 分发签名

构建用户的个人证书存储中有 [Windows 代码签名证书](https://v2.tauri.app/distribute/sign/windows/)时，在运行 `pnpm run build:desktop` 前将 `VERBOO_WINDOWS_SIGNING_THUMBPRINT` 设置为证书的 SHA-1 指纹。指纹用于选择证书。Tauri 使用 SHA-256 和 RFC 3161 时间戳签名，随后生成更新器签名。

对托管 Actions，将 `WINDOWS_CERTIFICATE` 设为受支持且可导入的证书 PFX 文件的 Base64 编码，将 `WINDOWS_CERTIFICATE_PASSWORD` 设为其密码。Windows 任务把证书导入一次性运行器，删除临时 PFX 文件，并检查安装包与已安装应用是否有有效签名、预期证书和时间戳。发布要求通过此验证。Authenticode 和 Tauri 更新器使用独立密钥。

### Apple 分发签名

两个 macOS 发布任务都要求提供 [Developer ID Application 证书](https://developer.apple.com/help/account/certificates/create-developer-id-certificates/)和具有 Developer 权限的 [App Store Connect 团队 API 密钥](https://v2.tauri.app/distribute/sign/macos/#notarization)。发布前需配置以下仓库 Actions secrets：

| Secret | 值 |
| --- | --- |
| `APPLE_CERTIFICATE` | 包含证书、私钥和 Apple 中间证书的 `.p12` 文件，经 Base64 编码。 |
| `APPLE_CERTIFICATE_PASSWORD` | 保护该 `.p12` 文件的密码。 |
| `APPLE_SIGNING_IDENTITY` | 证书的完整通用名称，格式为 `Developer ID Application: Name (TEAMID)`。 |
| `APPLE_TEAM_ID` | 证书所属的十字符 Apple Developer Team ID。 |
| `APPLE_API_KEY` | App Store Connect 团队 API Key ID。 |
| `APPLE_API_ISSUER` | App Store Connect 团队 API Issuer ID。 |
| `APPLE_API_PRIVATE_KEY` | 下载的 `.p8` 文件的完整 PEM 内容。 |

若任一 secret 缺失或格式错误，凭据预检会在安装依赖前停止 macOS 任务。`macos-release.mjs` 将证书和 API 密钥写入私有临时目录，并在打包与验证结束前持有临时钥匙串。正常成功或失败都会恢复原有钥匙串搜索列表并删除这些文件；强制终止时由托管 runner 的销毁负责清理。密码和私钥不会进入生成的应用配置或构建产物。

发布流程先为所有内嵌 Mach-O 文件签名，包括 Node、原生插件和辅助程序，并启用安全时间戳和强化运行时，再由 Tauri 为外层应用签名和公证。Node 的授权保留 JIT、可执行内存和第三方原生库加载能力。打包要求证书和 Team ID 与预期一致，验证附加的应用公证票据和 Gatekeeper 接受结果，再为最终 DMG 签名、公证并附加票据。更新器归档会被解压，接受相同检查，并通过其打包的 Node Host 运行测试。票据缺失、公证被拒、超时、签名失败或运行时失败都会阻止产物发布。本地开发保留 ad-hoc 签名。

由于 GitHub 已确认 [HTTP/3 间歇性故障](https://github.com/actions/runner-images/issues/14924)，一次性托管 Intel runner 通过使用 TCP 的 HTTPS 发送 Apple 票据请求。附加、验证票据与 Gatekeeper 评估均保留正常的失败行为，并输出工具的诊断信息。应用被拒绝时，若工具可用，还会输出 `codesign --verify --verbose=4` 与 `syspolicy_check distribution` 的诊断；这些诊断不能将被拒绝的评估改为通过。

DMG 公证只上传一次，记录提交 ID 后，针对该请求轮询最多 20 分钟。每次状态读取限时 10 秒，遇到已知传输故障时，在 35 秒内最多尝试三次，并遵守工具返回的 `Retry-After`；认证失败或响应无效时立即停止。状态读取失败不会触发再次上传。

磁盘映像创建过程会持续输出进度，并为托管 Intel 机器复制和压缩完整的运行时文件系统留出 30 分钟。外层安装包进程有 60 分钟的总预算，用于创建映像、公证和评估；超时仍会阻止发布。

若要完整演练 CI，可使用 `verify_only: true` 手动触发发布工作流。结合 `verify_windows_only: true` 可仅保留 Windows 测试产物。Windows 任务的每次运行都要求 Authenticode 凭据，验证安装包和已安装的可执行文件，并使用全新配置首次启动应用后才保留产物。任务记录启动阶段，如果产品界面未在首次启动时挂载，则任务失败。

发布验证为每个安装包准备字节完全一致的站点与控制台副本，并记录校验值。GitHub 资产计数器分别测量各个下载渠道。更新器使用规范资产名称。

## 验证

```sh
node --test apps/desktop/tauri/tests/bridge.test.mjs apps/desktop/tauri/tests/host.test.mjs
cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml
```

桥接测试覆盖缓存和异步客户端挂载，并确认不设置 Electron 标记。Node 集成测试覆盖真实配置的认证 HTML 和资源、重复关闭、启动失败以及父进程断开。Rust 测试拒绝远程或无效的启动 URL。

产品 Client 条目在启动时为必需项，原生就绪状态要求 Verboo 导航已挂载。普通 Harness 根节点不能报告产品启动成功。构建后，在仓库根目录运行 `node apps/desktop/tauri/product-qa.mjs`，使用临时配置与操作系统凭据、外部 HTTP 测试服务，验证 OAuth PKCE、令牌实时刷新时不闪现引导页且保留草稿、焦点和运行中的对话、模型选择、方案、连接、对话框及两种主题。`VERBOO_QA_OUTPUT` 指定截图目录，`VERBOO_QA_CHROME` 指定浏览器可执行文件。

设置 `VERBOO_QA_SIGNIN=1` 可通过本地测试服务验证桌面登录界面、打开浏览器失败后的重试、OAuth 回调以及诊断事件送达。

浏览器验证在真实对话流程中覆盖订阅工具，包括拒绝批准、响应丢失和取消续订。在 Linux 上设置 `VERBOO_QA_NATIVE_BILLING=1`，可在调试版 Tauri 应用中使用同一个回环测试服务重复验证。原生检查通过 Python GI 和 AT-SPI 输入提示并操作应用内的批准卡片，然后确认服务端仅收到一次获批的操作。若 Wayland 上的 AT-SPI 无法向编辑器输入，还需要有当前用户输入设备权限的 `ydotool`。运行器只在独立的测试窗口及输入框获得焦点时输入。
