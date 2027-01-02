# Verboo Code 桌面应用

[English](README.md) | 中文

## 开发

安装 Node.js、仓库锁定的 pnpm、Rust 1.97 或更高版本，以及 [Tauri 开发依赖](https://v2.tauri.app/start/prerequisites/)。构建安装包还需要 [native/cloud-files](../../../native/cloud-files/go.mod) 所指定的 Go 版本；没有 Go 时，开发环境照常运行，但云端模式不可用。在仓库根目录运行：

```sh
pnpm run dev:desktop
```

该命令构建共享应用、启动客户端重建监视器并启动 Tauri。Rust 负责原生窗口和运行产品 `verboo` 配置的私有 Node 进程。打包后的 Windows 应用是 GUI 程序，因此 Host 控制台进程以 `CREATE_NO_WINDOW` 创建；否则 Windows 会在产品窗口旁打开一个终端窗口。Host 仅绑定 `127.0.0.1`，使用操作系统分配的端口及每次启动生成的浏览器 Cookie 进行认证，并保留现有会话、工具、模型和插件服务。WebView 先在 Host 来源显示打包的启动动画，避免请求受保护的首页，再从该来源交换启动令牌，使 WebKit 在认证重定向时保留 `SameSite=Strict` Cookie。原生目录选择使用 Tauri 对话框插件。原生权限仅授予应用窗口和该 Host 的确切来源；窗口不能跳转到其他来源。

在 macOS 上，应用工具栏和原生窗口控件位于同一行。拖动工具栏的空白处即可移动窗口。WebView 缩放时会为原生控件保留空间。

原生启动页面为 Host 切换和认证后的页面提供相同的深色背景和无限符号。认证后的页面会在客户端启动和首次账户检查期间持续显示该符号。启用减少动态效果时，符号保持静止。

仓库构建完成后，可复用产物：

```sh
pnpm run start:desktop
```

`pnpm run dev:desktop --skip-build` 同样复用产物，并启动客户端监视器。Rust 源码变更由 Tauri 重建。客户端 bundle 重建后会刷新开发窗口，Host 继续运行。退出应用时先释放配置资源，再等待 Node 进程退出；超过关闭期限会明确报告失败，不会误报成功。

启动失败时，本地恢复窗口显示安全的错误代码和说明；Host 安全停止后可重试，仅对已识别原因提供可展开的检查建议。Desktop 在挂载客户端前从有大小限制的原生存储恢复侧栏布局和终端身份，避免 Host 端口变化导致丢失。启动时仅打开原生聊天窗口，即使用户配置启用了自动打开浏览器。浏览器登录和用户明确请求的外部链接仍使用系统浏览器。

在 Windows 上，Host 在加载配置前绑定环回监听器以提供启动页。WebView2 在 Host 插件激活期间打开此页面。配置接管同一监听器，使来源地址保持不变。启动页不持有原生权限或启动凭据。页面和 Host 均就绪后才开始经过身份验证的跳转。

桌面登录会分别提示何时需要在浏览器中操作、应用何时正在完成授权以及何时需要重新登录。浏览器打开失败时，可以在同一次授权中重新打开。产品分析分别记录这些阶段，并在采集符合条件的事件前检查当前有效的同意记录。

打包应用会在本地保留最近一次有限的启动诊断。同一版本在 24 小时内成功启动后，如果当前范围已启用产品分析，可以上报恢复事件。报告包含固定原因以及常规的平台和版本维度。此后始终未成功启动的故障仅能通过本地诊断查看。

原生关闭命令（macOS 的 Command+W、Windows 的 Control+W）关闭当前对话窗格，不关闭应用窗口。macOS 按下 Command+Q 或 Windows 按下 Control+Q 会显示提示；三秒内再次按下该快捷键即可退出。按 Escape、失去焦点、隐藏文档或等待三秒会取消确认。长按不会算作第二次按键。原生菜单退出和窗口关闭按钮仍会先请求确认，再中断工作或释放 Host。取消后窗口与工作保持运行，确认后仍执行有时限的正常关闭。重复退出请求共用一个确认，不能跳过 Host 释放。

开发目录为 `apps/desktop/.desktop-build/tauri/home`，可用 `DSH_HOME` 覆盖。生成配置仅包含路径，不含凭据。构建产物和开发状态均已被 Git 忽略。

登录后，可以通过 **偏好设置 → 通用 → 查看引导教程** 重新打开导览，即使配置中已有对话。点击欢迎窗口外部会保持窗口打开。关闭或完成首次导览后，本地配置会记录已看过导览。重复查看不会修改该偏好或计入首次使用遥测。

## 项目预览

在右侧栏打开浏览器，选择**项目设置**，再打开**项目预览**。启动检测到的 `dev` 脚本；若项目仅提供 `start`，则使用该脚本。包管理器由工作区的包清单和锁文件决定。命令接收本地地址和端口。Vite 和 Next.js 接收显式参数，其他脚本可使用 `HOST` 和 `PORT`。

工作区中的可选文件 `.verboo/preview.json` 可配置本地路由、端口或需要验证的可见文本。例如：

```json
{ "path": "/settings", "expectedText": "Profile settings" }
```

应用检查 HTTP 响应，并在受支持的平台验证当前标签页渲染的页面。对话轮次完成后，如果该标签页可见，应用会重新检查预览。如果页面由用户控制或包含编辑，应用会保留其状态，允许稍后重试。**停止服务器**会结束由应用启动的进程。

### 实时外观调整

在侧栏浏览器中选择**请求修改**，选中页面元素并在对话气泡中描述修改要求。按 Enter 或选择**添加到队列**。使用 Ctrl+Enter 或 Alt+Enter 换行。打开对话输入框上方的**修改请求**即可编辑或移除条目。选择**提交请求**后，整个列表将发送给代理，在一轮对话中处理。

### 网页诊断

在当前侧栏标签页打开**网页诊断**，查看系统 WebView 报告的 JavaScript 错误和 HTTP 请求失败。面板保存当前页面最近的问题，省略 URL 查询参数和片段，并在切换文档时清除。选择**添加到对话**可将选中的问题及所在路由写入当前草稿。

### 项目浏览器会话

在 Linux、macOS 和 Windows 上，侧栏浏览器与代理共享标签页，可打开网站和本地项目预览。任务需要访问页面时，应用使用侧栏浏览器。网站需要单独的浏览器时，请选择**在浏览器中打开**。

侧栏默认使用临时存储。Linux、Windows 和 macOS 14 或更高版本支持持久的项目存储。打开**项目浏览器会话**中的**记住此项目的会话**，即可使用此设备上的独立浏览器存储。项目的现有标签页将使用选定的存储重新打开当前 URL。请在启用后登录网站。重启后，此项目的浏览器标签页仍可使用持久 Cookie 和站点存储。

**清除项目浏览器数据**会清除选定项目的存储并退出网站。切回临时存储会关闭持久浏览器页面；重新启用选项可再次打开保存的存储。

<a id="computer-use"></a>
## 电脑控制

消息框中的电脑按钮用于开启电脑控制。之后模型可以打开应用、查看窗口和屏幕，并在其中使用指针和键盘，直到用户关闭电脑控制。不再询问其他许可；在终端窗口中输入的命令在命令沙箱之外运行。既没有 X11 也没有 Wayland 屏幕共享服务的 Linux 桌面不显示此按钮。所选模型必须接受图像输入。

按 Ctrl+Space 可在其他应用上方打开一个小条。小条的页面取得应用的主题和文本后才会显示，最多等待一秒。按 Enter 向当前会话发送消息；小条有一个用于关闭小条或停止工作的控件。拖动小条可移动它。可在按钮的面板中更改快捷键。按 Escape 停止正在进行的工作。

模型使用电脑时，它自己的紫色指针平滑移动到每个位置。只有需要用户完成步骤或回答问题时，旁边的气泡才会显示文字；其余内容保留在会话中。指针和气泡都不接收点击，也不占用键盘，也不会出现在图片中。用户的指针留在原处：macOS 将点击和滚动送达单个应用。对于拖动、悬停、菜单和程序坞，以及 Windows 和 X11 上的所有输入，系统只有用户的指针可用，它会在那一刻移过去，随后返回。窗口仍会置于前台，打字使用电脑的键盘。只有用户能完成某个步骤时，气泡会提出请求。随后应用观察屏幕和最近一次输入的时间，出现变化后无需确认即继续。屏幕变化不代表批准：发送、付款和删除仍需等待回答。在小条中发送消息也会结束等待。对小条中消息的回答以缩短的形式显示在小条中。

macOS 需要辅助功能权限来输入，需要屏幕录制权限来获取图片，两者都授予 Verboo Code。开启电脑控制时会请求缺少的权限：打开系统设置中的列表，并显示一张卡片，用户将其中的图标拖入该列表。macOS 按应用和签名保存这些权限，因此 `pnpm run dev:desktop` 以 **Verboo Code Dev** 的身份运行并拥有自己的条目，新的原生构建需要重新授权。

Wayland 桌面会请用户选择屏幕并允许远程交互；选择会保留到之后的启动。共享屏幕时，桌面显示自己的标志；由于应用无法使用 Escape，在该处结束共享即可停止工作。模型操作期间，Verboo Code 的窗口会离开屏幕。小条在何处打开以及是否保持在其他窗口上方也由桌面决定。应用在那里无法放置窗口，因此模型移动用户的指针，短句显示在小条中；需要用户操作时，小条会打开。桌面具有 `GlobalShortcuts` 门户时提供快捷键，该门户可能分配其他按键；否则通过面板打开小条。在 Linux 上构建需要 `libpipewire-0.3-dev`；应用在共享屏幕时加载该库。

截图和输入在应用进程内的 [`computer-use`](../src-tauri/computer-use/src/lib.rs) crate 中运行；不安装辅助应用或驱动。[开关](../src-tauri/src/computer_use.rs)在此强制执行：每次改变开关，之前的请求都会失效。Verboo Code 自身以及系统请求密码或权限的对话框会被拒绝；Wayland 除外，因为它不说明某个位置属于哪个程序。[crate 工作流](../../../.github/workflows/desktop-computer-use.yml)还会在 Windows、X11 和使用 Wayland 的 GNOME 上，在真实应用中点击、输入并保存，并在 [Windows](tests/computer/windows.ps1)、[X11](tests/computer/x11.sh) 和该 [GNOME 桌面](tests/computer/wayland.sh)上运行桌面应用。[提供方](../../../packages/computer-use/verboo-computer-use/README.zh.md)拥有该工具。

## 原生分发

`pnpm run build:desktop` 为当前主机平台构建 Tauri 应用。它打包工作区依赖与 peer 闭包，保留经过审核的补丁和构建脚本权限，使用 SHA-256 验证官方独立 Node 压缩包，并在调用 Tauri 打包器前运行真实配置冒烟测试。锁定依赖安装完成后会丢弃工作区包归档，只分发已安装的依赖树，避免公证扫描到构建 tarball 中未签名的副本。运行时不包含开发目录或模型凭据。产物位于 `apps/desktop/.desktop-build/tauri/target/release/bundle`。

构建还会生成 Chrome Native Messaging 可执行文件。将公开仓库变量 `VERBOO_CHROME_EXTENSION_ID` 设置为已发布的 Chrome Web Store 扩展 ID，可在打包版启用注册。开发环境可使用未打包扩展的 ID。设置 ID 后，应用启动时会注册每用户清单，并在 Windows 上写入 Chrome 注册表项。侧栏浏览器和电脑控制独立于 Chrome Native Messaging。扩展源码与 Web Store 工作流位于 [verboo-code-browser-extension 仓库](https://github.com/verbeux-ai/verboo-code-browser-extension)。

Linux 桌面使用官方 glibc Node 运行时。在 AppImage 扫描 ELF 依赖前，暂存目录会保留 glibc 系统和 FFI 插件、主机 PTY 预构建文件以及静态 Landlock launcher。未使用的 musl 和其他平台 PTY 二进制文件仅从暂存目录中移除，源代码包保持完整。

Windows 打包会从 Visual Studio C++ Build Tools 复制 [Microsoft Visual C++ 可再分发 DLL](https://learn.microsoft.com/en-us/cpp/windows/redistributing-visual-cpp-files)，将其放在原生凭据绑定旁。Node 加载该绑定时，Windows 会搜索这个目录，因此使用当前用户安装器在全新 Windows 系统上安装后，登录流程也能访问 Windows 凭据管理器。暂存与安装后的冒烟测试均检查随包 DLL 并加载该绑定。

保留的 Electron 安装器和更新器测试属于[Electron 参考](../README.zh.md)描述的旧工具。Tauri 改用自带的更新器，不再连接 Electron 更新服务。

在 Linux 上，主聊天窗口使用临时 WebView。其本地回环来源在每次启动时变化，Host 配置、已保存的布局和用户选择保留的项目浏览器数据各自存储。独立运行时索引自己的包清单。

## 更新

Tauri 更新器在每次启动 Host 后检查一次更新源，并自动下载可用更新。侧边栏显示进度，并提供暂停、继续和取消操作。暂停会中断当前请求并保留已收到的字节。继续时请求剩余字节，如果服务器返回完整安装包，则从头下载。取消会丢弃本次启动中下载的部分文件。更新器验证签名后暂存安装包，并在侧边栏显示**立即重启**。检查或下载失败后可重试。仅当有工作正在进行或其状态未知时，重启前才请求确认。没有其他受支持窗口运行时，暂存的更新会在下次启动 Host 前再次验证并安装，即使没有网络也可以进行。支持该协议的版本通过进程锁协调；不使用这些锁的旧版本无法可靠检测。如果其他实例正在安装，启动窗口会显示等待提示，关闭此窗口不会中断该安装。安装失败时显示错误并避免自动重启循环。开发构建禁用自动更新检查。Linux 使用与安装包相匹配的 AppImage、Debian 或 RPM；Windows 使用 `passive` 模式的 NSIS 安装器，macOS 用归档中的 `.app` 替换应用包。

`bundle.createUpdaterArtifacts` 让打包器输出更新包及其签名；由于 RPM 的包元数据使用规范化的预发布版本，发布工作流还用产品版本签署 RPM。`plugins.updater.pubkey` 中的公钥是唯一信任锚，更新器拒绝由其他密钥签名的更新包；私钥一旦丢失，后续安装器将永远无法更新。

生产渠道从 GitHub 标为 **Latest** 的发布下载 `latest.json` 清单。**偏好设置 → 通用 → 我希望接收 Beta 更新** 默认关闭，设置保存在本机。开启后重新打开应用，更新器将有更新清单的已发布预览版和生产版本一起比较，选择兼容的较新版本。关闭 Beta 会撤下已暂存的 Beta 更新。更新器只安装高于当前运行版本的版本。

发布工作流将从已验证的安装包生成的清单添加为发布附件。手动发布默认使用预发布。推广已验证的发布时，清除预发布标记并设为 **Latest**。推广时也会同步 `update-feed` 分支上的兼容更新源，供旧版应用使用。私有 Dev 安装包拥有独立的应用标识，不属于这些更新渠道。

## 发布流水线

[发布工作流](../../../.github/workflows/verboo-desktop-release.yml) 会在 GitHub release 发布时运行，也支持手动创建首次发布。标签必须为 `v` 加上已提交的桌面版本。它会原生构建 macOS Apple Silicon 和 Intel DMG，以及 Linux x64 AppImage、Debian 和 RPM 安装包，并保留已有的 Windows x64 安装包。Linux 构建机需要 `musl-tools`；工作流会在打包运行时前构建完整的主机原生文件，包括 Landlock launcher。

`master` 上的发布和验证任务默认使用 GetMac 的 `getmac-sequoia` 镜像运行两个 macOS 任务。GetMac 项目需要有可用的计算分钟数，并且运行器组必须允许 `master` 上的发布工作流。GetMac 机器均为 Apple Silicon：Intel 任务通过 Rosetta 运行 x64 版 Node，因此打包的 Node、原生插件、辅助程序和应用均为 x86_64，签名后的应用会在发布前通过 Rosetta 启动。这些机器也能运行 arm64 代码，因此只要有原生文件不支持目标处理器，打包就会失败。选择 GetMac 时，其他分支和标签使用 GitHub 的 `macos-26` 和 `macos-15-intel`。手动运行时可以通过 `macos_arm64_runner` 和 `macos_intel_runner` 选择 GitHub 托管镜像。

调度器每小时检查一次。距最近一次桌面发布满 72 小时后，它从 master 构建 Beta 版；源码树没有变化时跳过。每次构建使用独立 Git 引用预留 alpha 版本，master 仍可继续合并变更。手动发布 Beta 也遵循相同的最短间隔。稳定版推广和兼容更新源沿用原有流程。

macOS 的可执行文件和应用显示名称均为 `Verboo Code`；开发模式也嵌入相同的显示名称。打包时会先校验 `CFBundleName`、`CFBundleDisplayName` 和 `CFBundleExecutable`，再检查签名，并通过原生 `hdiutil create` 和 `verify` 生成 DMG，无需挂载可写镜像来定制 Finder。临时文件归当前构建所有，完成或失败后都会删除。AppImage 打包使用 `NO_STRIP` 禁用打包器的符号剥离。

每个平台记录精确的源代码 SHA、安装包大小和 SHA-256。发布前会检查完整文件集，将轻量标签或附注标签解析到该 SHA，并确认 GitHub 上传的摘要。已有 release 会被复用；相同文件会跳过，缺失文件可继续上传，已发布但字节不同的文件绝不覆盖。手动构建仅在校验后将草稿公开；release 触发的构建会附加到已有发布。下载保留在 GitHub Releases，校验值包含在 `SHA256SUMS` 中。

新发布必须包含 Apple Silicon，且 `master` 上的源提交必须通过 Verboo Code E2E 测试。定时 Beta 仅修改版本号，因此使用已通过测试的父提交。[Publish verified Verboo desktop artifacts](../../../.github/workflows/verboo-desktop-publish-existing.yml) 接受已完成的构建运行、精确的源提交 SHA 和可选的 Intel 省略标志。它会在发布前检查所选任务、产品版本、安装包哈希和更新器元数据。

若要为当前稳定版补充缺失的 Apple Silicon DMG，请在 `master` 上手动触发发布工作流，在 `add_apple_silicon_to` 中填入精确的标签。任务会构建标签对应的提交，检查签名应用的首次启动，并上传标准版、网站版和仪表板版 DMG。现有更新 feed 和已发布文件的字节保持原样。

安装包发布后，[Quackback 同步工作流](../../../.github/workflows/verboo-desktop-changelog.yml) 通过 Verboo Code Router 审核 GitHub 发布说明和安装包清单，并撰写英文更新日志。工作流直接发布审核后的内容，或更新并发布同一标签的现有草稿。重新运行会保留已发布和已排期的条目。审核失败会阻止发布并使任务失败。手动运行工作流时可以使用已发布的标签重试，无需重新构建安装包，也可以设置 `review_only` 在任务日志中预览审核后的内容。审核使用 `VERBOO_CODE_CI_API_KEY`，发布使用具有 `read:feedback` 和 `write:changelog` 权限的 `QUACKBACK_CHANGELOG_MCP_KEY`。

### Windows 分发签名

构建用户的个人证书存储中有 [Windows 代码签名证书](https://v2.tauri.app/distribute/sign/windows/)时，在运行 `pnpm run build:desktop` 前将 `VERBOO_WINDOWS_SIGNING_THUMBPRINT` 设置为证书的 SHA-1 指纹。指纹用于选择证书。Tauri 使用 SHA-256 和 RFC 3161 时间戳签名，随后生成更新器签名。

托管发布和验证构建使用 [Azure Artifact Signing](https://learn.microsoft.com/en-us/azure/artifact-signing/how-to-signing-integrations)。在 GitHub 的 `windows-signing` 环境中，将 `AZURE_CLIENT_ID` 和 `AZURE_TENANT_ID` 设置为机密，将 `AZURE_ARTIFACT_SIGNING_ENDPOINT`、`AZURE_ARTIFACT_SIGNING_ACCOUNT`、`AZURE_ARTIFACT_SIGNING_PROFILE` 和 `AZURE_ARTIFACT_SIGNING_PUBLISHER` 设置为变量。此环境只允许受信任的发布引用。将该环境的 GitHub OIDC 主体与专用 Azure 身份建立联合，并在所选的 Public Trust 配置文件上授予 Artifact Signing Certificate Profile Signer 角色。

SignTool 使用固定版本的 Microsoft 客户端和 Azure CLI 会话，在生成更新器签名前签署浏览器原生主机和 Tauri 提交签署的文件。SignTool 验证 Authenticode 证书链和 RFC 3161 时间戳后才写入签名后的文件。对已知传输故障，时间戳服务最多尝试三次，每次使用同一份已签名字节的副本。清除 Azure 登录后，Windows 验证安装包、已安装的应用、原生主机和卸载程序的发布者、受信任的 Authenticode 签名与时间戳。发布要求上述检查和安装后的首次启动测试全部通过。Azure 会轮换终端证书，发布者检查使用已验证的名称。Authenticode 和 Tauri 更新器使用独立密钥。

[SignPath QA 工作流](../../../.github/workflows/verboo-windows-signing-qa.yml)在经 SignPath 批准用于此构建的私有仓库中手动触发。将仓库关联为[受信任的构建系统](https://docs.signpath.io/trusted-build-systems/github)，并在 `windows-signing-qa` 环境中将 `SIGNPATH_API_TOKEN` 配置为机密。将 `SIGNPATH_ORGANIZATION_ID`、`SIGNPATH_PROJECT_SLUG`、`SIGNPATH_POLICY_SLUG` 和 `SIGNPATH_SIGNER_THUMBPRINT` 分别设为已批准的组织、项目、签名策略和证书。将 `SIGNPATH_PAYLOAD_CONFIG` 和 `SIGNPATH_INSTALLER_CONFIG` 分别设为[有效负载](signpath/payload.xml)和[安装包](signpath/installer.xml)配置的标识。

Windows 运行器构建选定的修订版本，为应用、Chrome 原生宿主和卸载程序签名，将已签名的文件打包，再为最终 NSIS 安装程序提交第二次签名请求。工作流验证 Authenticode、时间戳、产品元数据和已安装文件的字节，然后对已安装的 Host 运行冒烟测试并卸载。私有的 `verboo-windows-signed-qa` 产物包含安装程序和清单，记录源码提交 SHA、发布者及 SHA-256 哈希。此工作流不使用更新器凭据，不上传发布附件，也不更新 feed。智能应用控制的验收需要在开启该设置的 Windows 11 虚拟机中另行完成安装、首次启动和卸载。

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

发布流程先对 Tauri 两个资源目录中的 Mach-O 文件签名，包括 Node、原生插件和 Native Messaging 主机，并启用安全时间戳和强化运行时，再由 Tauri 为外层应用签名和公证。Node 的授权保留 JIT、可执行内存和第三方原生库加载能力。打包要求证书和 Team ID 与预期一致，验证附加的应用公证票据和 Gatekeeper 接受结果，再为最终 DMG 签名、公证并附加票据。更新器归档会被解压，接受相同检查，并通过其打包的 Node Host 运行测试。票据缺失、公证被拒、超时、签名失败或运行时失败都会阻止产物发布。本地开发保留 ad-hoc 签名。

由于 GitHub 已确认 [HTTP/3 间歇性故障](https://github.com/actions/runner-images/issues/14924)，Intel 任务在 GitHub 的一次性托管 runner 上运行时，通过使用 TCP 的 HTTPS 发送 Apple 票据请求。附加、验证票据与 Gatekeeper 评估均保留正常的失败行为，并输出工具的诊断信息。应用被拒绝时，若工具可用，还会输出 `codesign --verify --verbose=4` 与 `syspolicy_check distribution` 的诊断；这些诊断不能将被拒绝的评估改为通过。

DMG 公证只上传一次，记录提交 ID 后，针对该请求轮询最多 20 分钟。每次状态读取限时 10 秒，遇到已知传输故障时，在 35 秒内最多尝试三次，并遵守工具返回的 `Retry-After`；认证失败或响应无效时立即停止。状态读取失败不会触发再次上传。

磁盘映像创建过程会持续输出进度，并为托管 Intel 机器复制和压缩完整的运行时文件系统留出 30 分钟。外层安装包进程有 60 分钟的总预算，用于创建映像、公证和评估；超时仍会阻止发布。

若要完整演练 CI，可使用 `verify_only: true` 手动触发发布工作流。结合 `verify_windows_only: true` 可仅保留 Windows 测试产物。Windows 任务的每次运行都要求 Authenticode 凭据，验证安装包和已安装的可执行文件，并使用全新配置首次启动应用后才保留产物。Linux 任务使用全新配置启动构建后的 AppImage，并以同一配置再次打开。macOS 任务从已签名的更新器归档启动应用。各任务记录启动阶段，并要求产品界面成功挂载。已打包的 Host 冒烟测试也检查 Computer Use 提供器的注册。

发布验证为每个安装包准备字节完全一致的站点与控制台副本，并记录校验值。GitHub 资产计数器分别测量各个下载渠道。公开的 Windows 安装程序和 Windows 更新器使用 `VerbooCodeSetup.exe`。发布验证复制已签名的 NSIS 安装包，并根据构建清单校验副本。保留带版本号的下载文件名供现有客户端使用。

## 验证

```sh
node --test apps/desktop/tauri/tests/bridge.test.mjs apps/desktop/tauri/tests/host.test.mjs
cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml
cargo test --manifest-path apps/desktop/src-tauri/computer-use/Cargo.toml
```

桥接测试覆盖缓存和异步客户端挂载，并确认不设置 Electron 标记。Node 集成测试覆盖真实配置的认证 HTML 和资源、重复关闭、启动失败以及父进程断开。Rust 测试拒绝远程或无效的启动 URL。

产品 Client 条目在启动时为必需项，原生就绪状态要求 Verboo 导航已挂载。普通 Harness 根节点不能报告产品启动成功。构建后，在仓库根目录运行 `node apps/desktop/tauri/product-qa.mjs`，使用临时配置与操作系统凭据、外部 HTTP 测试服务，验证 OAuth PKCE、令牌实时刷新时不闪现引导页且保留草稿、焦点和运行中的对话、模型选择、方案、连接、对话框及两种主题。`VERBOO_QA_OUTPUT` 指定截图目录，`VERBOO_QA_CHROME` 指定浏览器可执行文件。

设置 `VERBOO_QA_SIGNIN=1` 可通过本地测试服务验证桌面登录界面、打开浏览器失败后的重试、OAuth 回调以及诊断事件送达。

浏览器验证在真实对话流程中覆盖订阅工具，包括拒绝批准、响应丢失和取消续订。在 Linux 上设置 `VERBOO_QA_NATIVE_BILLING=1`，可在调试版 Tauri 应用中使用同一个回环测试服务重复验证。原生检查通过 Python GI 和 AT-SPI 输入提示并操作应用内的批准卡片，然后确认服务端仅收到一次获批的操作。若 Wayland 上的 AT-SPI 无法向编辑器输入，还需要有当前用户输入设备权限的 `ydotool`。运行器只在独立的测试窗口及输入框获得焦点时输入。

### 共享浏览器验收

- 在原生侧栏中选择表格行并加入已有指令的草稿。草稿保留指令，只附加选中的内容、来源和采集时间。发送后用实际终端工具与工作区 CSV 对照，并独立读取输出文件，核查字段值、来源和 CSV 行号。未选中文本时，草稿保持不变。
- 在代理读取表单后、执行操作前接管。修改字段，收起并重新打开侧栏，等待时间超过一次原生命令的超时上限。确认字段保留人工修改，且暂停期间没有提交。交还控制后，验证代理在同一标签页中重新读取并只提交一次。直接编辑表单而不主动暂停时，另行验证自动恢复。
- 测试站点对一次写入延迟显示凭据，另一次写入不显示确认。已核验的凭据包含网页展示的编号、网页地址和核验时间。没有指定预期确认的表单提交不会执行。即使代理在下一轮尝试重发，服务端也只记录一次结果未确认的写入。
