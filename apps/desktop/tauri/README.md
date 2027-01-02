# Verboo Code desktop

English | [中文](README.zh.md)

## Development

Install Node.js, the pinned pnpm version, Rust 1.97 or newer and the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/). Installers also need the Go version of [native/cloud-files](../../../native/cloud-files/go.mod); without Go, development runs with the cloud mode unavailable. From the repository root, run:

```sh
pnpm run dev:desktop
```

The command builds the shared application, starts the client rebuild watchers and launches Tauri. Rust owns the native window and a private Node process running the product `verboo` profile. The packaged Windows application is a GUI program, so the Host console process is created with `CREATE_NO_WINDOW`; without it Windows opens a terminal beside the product window. The Host binds only `127.0.0.1` on an OS-assigned port, authenticates the WebView with its per-launch browser cookie, and retains the existing session, tool, model and plugin services. The WebView first commits the packaged startup animation on the Host origin without requesting the protected index, then exchanges the launch token from that origin so WebKit preserves the authenticated redirect with `SameSite=Strict` cookies. Native directory selection uses the Tauri dialog plugin. Native permissions are restricted to the owned window and the exact Host origin; links cannot navigate that window to another origin.

On macOS, the application toolbar shares a row with the native window controls. Drag empty space in the toolbar to move the window. WebView zoom keeps the toolbar clear of the native controls.

The native startup document supplies the same dark background and infinity indicator to the Host handoff and the authenticated page. The authenticated page keeps the indicator mounted through client boot and the initial account check. Reduced motion keeps the symbol still.

After building the repository, reuse its artifacts with:

```sh
pnpm run start:desktop
```

`pnpm run dev:desktop --skip-build` also reuses artifacts and starts the client watchers. Tauri rebuilds Rust source changes. A client bundle rebuild refreshes the development window while the Host keeps running. Closing the application requests profile disposal and waits for the Node process to exit; exceeding the shutdown deadline fails visibly instead of reporting a clean stop.

If startup fails, a local recovery window shows a safe error code and description, retry when the Host has stopped safely, and expandable checks only for recognized causes. Desktop restores sidebar layout and terminal identity from a bounded native store before mounting the client, so a new Host port does not discard them. Startup opens only the native chat window, including when a user profile enables automatic browser startup. Browser sign-in and explicitly requested external links use the system browser.

On Windows the Host binds a loopback listener for the splash before loading the profile. WebView2 opens that page while Host plugins activate. The profile adopts the same listener, keeping the origin stable. The preview carries no native capabilities or launch credential. The authenticated handoff starts after both the preview document and the Host are ready.

Desktop sign-in shows when the browser needs attention, when the app is finishing authorization and when a new attempt is required. A refused browser handoff can be reopened from the same attempt. Product analytics keeps these stages separate and requires the current trusted consent before recording eligible observations.

The packaged app retains the latest bounded startup diagnosis locally. The next successful launch of the same version can report that recovery within 24 hours if product analytics is enabled for the current scope. The report contains a fixed reason and the normal platform and version dimensions. A failure with no later successful launch is visible only in local diagnostics.

The native Close command (Command+W on macOS, Control+W on Windows) closes the focused conversation pane instead of the application window. Pressing Command+Q on macOS or Control+Q on Windows shows a localized hint; pressing the shortcut a second time within three seconds quits. Escape, losing focus, hiding the document or waiting three seconds cancels the confirmation. Holding the keys never counts as a second press. The native menu Quit action and window close button still ask for confirmation before interrupting work or disposing the Host. Cancel keeps the window and all work running; confirmation retains the bounded graceful shutdown. Repeated quit requests share one confirmation and cannot bypass Host disposal.

The development home is `apps/desktop/.desktop-build/tauri/home`; `DSH_HOME` overrides it. Generated configuration contains paths, never credentials. Build outputs and development state are gitignored.

After sign-in, **Preferences → General → View guided tour** reopens the tour, including for profiles with existing conversations. Clicking outside the welcome dialog keeps it open. Dismissing or completing the initial tour records that it was seen in the local profile. A replay leaves that preference and first-use telemetry untouched.

## Project preview

In the right Sidebar, open Browser, select **Project controls**, then open **Project preview**. Start the detected `dev` script, or `start` when the project provides only that script. The package manager is resolved from the workspace’s package manifest and lockfile. The command receives a local address and port. Vite and Next.js receive explicit arguments, and other scripts can use `HOST` and `PORT`.

An optional `.verboo/preview.json` in the workspace configures the local route, port, or visible text to verify. For example:

```json
{ "path": "/settings", "expectedText": "Profile settings" }
```

The app checks the HTTP response and verifies the rendered page in the open tab. A completed conversation turn rechecks that preview while its tab is visible. If the page is under manual control or contains edits, the app preserves it and lets you verify again. **Stop server** ends the process started by the app.

### Visual adjustments

In the sidebar browser, choose **Request changes**, select a page element, and describe the change in the comment bubble. Press Enter or choose **Add to queue**. Ctrl+Enter and Alt+Enter insert a newline. Open **Requests** above the conversation composer to edit or remove entries. **Submit requests** sends the whole list to the agent in one conversation turn.

### Page diagnostics

Open **Page diagnostics** on the current sidebar tab to see JavaScript errors and HTTP failures reported by its system WebView. The panel keeps recent entries for the current page, omits URL queries and fragments, and discards the entries when the document changes. **Add to chat** inserts the selected issue and its route into the current draft.

### Project browser sessions

The sidebar browser opens normal sites and local project previews in the same tab shared with the agent on Linux, macOS and Windows. The app uses the sidebar when a task needs a live page. For a site that requires a separate browser, use **Open in browser**.

The sidebar starts with temporary storage. Persistent project stores are available on Linux, Windows and macOS 14 or later. Turn on **Remember session for this project** under **Project browser session** to use an isolated browser store on this device. Existing tabs in the project reopen at their current URLs using the selected store. Sign in to the site after enabling it. Persistent cookies and site storage are available to browser tabs in that project after a restart.

**Clear project browser data** signs sites out of the selected project by clearing the underlying store. Switching back to temporary storage closes the persistent guests. The saved store can be opened again by re-enabling the option.

## Computer use

The computer button in the message box turns computer control on. The model can then open applications, look at windows and screens, and use the pointer and keyboard in all of them until the user turns computer control off. Nothing else asks for permission, and a command typed into a terminal window runs outside the command sandbox. A Linux desktop without X11 or a Wayland screen-sharing service does not show the button. The selected model must accept images.

Ctrl+Space opens a small bar over other applications. It appears once its page has the theme and the texts of the application, or after one second at most. It sends a message to the current conversation with Enter and has one control, which closes the bar or stops the work. Drag the bar to move it. The button's panel changes the shortcut. Escape stops the running work.

While the model uses the computer, its own purple pointer glides to each position. Words appear beside it in a balloon only when the user has to do a step or answer a question; everything else stays in the conversation. Neither the pointer nor the balloon takes clicks or the keyboard, and the pictures show neither. The pointer of the user stays where it is: macOS delivers clicks and scrolling to one application. For a drag, for a pointer that rests on something, for menus, for the Dock, and for every input on Windows and X11, the system only has the pointer of the user, which goes there for that moment and comes back. The window still comes to the front, and typing uses the keyboard of the computer. When only the user can do a step, the balloon asks for it. The application then watches the screen and the time of the last input, and continues after a change without a confirmation. A change of the screen approves nothing: sending, paying, and deleting still wait for an answer. A message in the bar also ends the wait. The answer to a message of the bar appears there, shortened.

macOS requires Accessibility for input and Screen Recording for pictures, both granted to Verboo Code. Turning computer control on asks for what is missing: it opens the list in System Settings and shows a card whose icon the user drags into that list. macOS keeps these permissions for each application and signature, so `pnpm run dev:desktop` runs as **Verboo Code Dev** with its own entries, and a new native build needs them again.

A Wayland desktop asks the user to choose a screen and to allow remote interaction; the answer is kept for later starts. The desktop shows its own sign while the screen is shared, and ending the sharing there stops the work, because Escape is not available to applications. The windows of Verboo Code leave the screen while the model acts. The desktop also decides where the bar opens and whether it stays over other windows. Applications cannot place a window there, so the model moves the pointer of the user, and the bar shows the short sentences and opens when the user has to do something. The shortcut is offered where the desktop has the `GlobalShortcuts` portal, which may assign other keys; elsewhere the panel opens the bar. Building on Linux needs `libpipewire-0.3-dev`; the application loads the library when it shares a screen.

Capture and input run inside the application process, in the [`computer-use`](../src-tauri/computer-use/src/lib.rs) crate; no helper application or driver is installed. The [switch](../src-tauri/src/computer_use.rs) is enforced there: each time it changes, earlier requests stop working. Verboo Code itself and the dialogs in which the system asks for a password or a permission are refused, except on Wayland, which does not tell which program a position belongs to. The [crate workflow](../../../.github/workflows/desktop-computer-use.yml) also clicks, types, and saves in a real application on Windows, X11, and GNOME with Wayland, and runs the desktop application on [Windows](tests/computer/windows.ps1), [X11](tests/computer/x11.sh), and that [GNOME desktop](tests/computer/wayland.sh). The [provider](../../../packages/computer-use/verboo-computer-use/README.md) owns the tool.

## Native distribution

`pnpm run build:desktop` builds a Tauri application for the current host platform. It packs the workspace dependency and peer closure, preserves reviewed patches and build-script permissions, verifies the official standalone Node archive against its SHA-256, and runs real-profile smoke tests before invoking the Tauri bundler. Workspace package archives are discarded after the locked installation; only the installed dependency tree ships, so notarization never encounters unsigned copies inside build tarballs. The runtime contains no development home or model credentials. Outputs live under `apps/desktop/.desktop-build/tauri/target/release/bundle`.

The build also creates the Chrome Native Messaging executable. Set the public repository variable `VERBOO_CHROME_EXTENSION_ID` to the published Chrome Web Store extension ID to enable registration in packaged builds. Development may use the ID assigned to the unpacked extension. Startup registers a per-user manifest and, on Windows, a Chrome registry entry when an ID is provided. The sidebar and computer use work independently of Chrome Native Messaging. The extension source and Web Store workflow live in the [verboo-code-browser-extension repository](https://github.com/verbeux-ai/verboo-code-browser-extension).

Linux desktop uses the official glibc Node runtime. Staging keeps the glibc system and FFI addons and host PTY prebuild before AppImage scans ELF dependencies, preserving the static Landlock launcher. Unused musl and foreign PTY binaries are excluded only from staging; source packages remain intact.

Windows packaging copies the [Microsoft Visual C++ redistributable DLLs](https://learn.microsoft.com/en-us/cpp/windows/redistributing-visual-cpp-files) from Visual Studio C++ Build Tools next to the native credential binding. Windows searches that directory when Node loads the binding, so sign-in can open Windows Credential Manager on a fresh system using the current-user installer. The staging and installed-runtime smoke tests require the app-local DLL and load the bundled binding.

The retained Electron installers and updater tests are legacy tools described in the [Electron reference](../README.md). Tauri runs its own updater instead of the Electron update service.

On Linux, the main chat uses an ephemeral WebView. Its loopback origin changes on every boot, while the Host profile, saved layout and opt-in project browser stores have their own storage. The standalone runtime indexes its own package manifest.

## Updates

The Tauri updater checks its feed once per launch after the Host starts and downloads available updates automatically. The sidebar shows progress and offers pause, resume and cancel. Pause interrupts the request and keeps the bytes already received. Resume requests the remaining bytes and starts from the beginning if the server returns the full package. Cancel discards the partial package for this launch. The updater verifies the signature before staging the package and showing **Restart now** in the sidebar. A failed check or download offers a retry. Restarting asks for confirmation only if work is active or its state is unknown. A staged update is verified again and installed before the Host starts on the next launch, including offline, when no other supported window is running. Supported versions coordinate through process locks; older versions that do not use these locks cannot be detected reliably. If another instance is installing, the startup window shows a waiting message and can be closed without interrupting the installation. Installation failures display an error and avoid an automatic restart loop. Development builds keep automatic update checks disabled. Linux selects the AppImage, Debian package, or RPM matching the installed bundle; Windows uses the NSIS installer in `passive` mode, and macOS replaces the application bundle from the archived `.app`.

`bundle.createUpdaterArtifacts` makes the bundler emit the bundle and its signature, and the release workflow signs the RPM with the product version because its package metadata uses a normalized prerelease version. The public key in `plugins.updater.pubkey` is the only trust anchor, and the updater refuses any bundle another key signed; losing the private key means shipping installers that can never update.

Production downloads the `latest.json` manifest from the release marked **Latest** on GitHub. **Preferences → General → I want to receive Beta updates** is off by default and stored on this device. After reopening the app with Beta enabled, the updater considers published GitHub prereleases with an updater manifest alongside production and chooses the newer compatible version. Turning Beta off withdraws a staged Beta offer. The updater installs only versions newer than the running app.

The release workflow attaches the manifest generated from the verified installers. Manual publication starts as a prerelease. Promote a verified release by clearing its prerelease flag and setting it as **Latest**. The promotion also syncs the compatibility feed on the `update-feed` branch for older installations. The separate private Dev installers have a different application identity and stay outside these channels.

## Release pipeline

The [release workflow](../../../.github/workflows/verboo-desktop-release.yml) runs when a GitHub release is published and also supports a manual first release. The tag must be `v` followed by the committed desktop version. It builds native macOS Apple Silicon and Intel DMGs and Linux x64 AppImage, Debian and RPM installers; the existing Windows x64 installer is retained. Linux builders need `musl-tools`; the workflow builds the complete host-native payload, including the Landlock launcher, before packing.

Both macOS jobs default to GetMac `getmac-sequoia` for releases and verification runs on `master`. The project needs available compute minutes and the runner group must allow the release workflow on `master`. GetMac machines are Apple Silicon: the Intel job runs the x64 Node distribution through Rosetta, so the packaged Node, native addons, helper programs and application are x86_64, and the signed application starts through Rosetta before publication. Because these machines also run arm64 code, packaging rejects an application with a native file that does not support its target processor. Other branches and tags use GitHub's `macos-26` and `macos-15-intel` when GetMac is selected. Manual runs can choose a GitHub-hosted image with `macos_arm64_runner` and `macos_intel_runner`.

The scheduler checks hourly and starts a Desktop Beta from master after 72 hours without a Desktop release. It skips an unchanged source tree. Each build reserves an alpha version on a separate Git ref, leaving master available for merges. Manual Beta publication uses the same minimum interval. Stable promotion and its compatibility feed follow the existing workflow.

macOS uses `Verboo Code` for the executable and application display name; development embeds the same display name. Packaging verifies `CFBundleName`, `CFBundleDisplayName` and `CFBundleExecutable` before checking the signature, then uses native `hdiutil create` and `verify` to produce the DMG without mounting a writable image for Finder customization. Temporary files belong to that build and are removed after completion or failure. Release build dependencies use `strip = false` so proc-macro dylibs remain loadable on macOS 27 without changing the app's minimum system version. AppImage packaging disables the bundler's symbol stripping with `NO_STRIP`.

Every platform records the exact source SHA, installer size and SHA-256. Publication checks the complete set, resolves lightweight or annotated tags to that SHA, and confirms GitHub’s uploaded digests. An existing release is reused; matching files are skipped, missing files can be resumed, and differing published bytes are never overwritten. Manual builds publish a draft only after verification; release-triggered builds attach to the existing release. Downloads remain in GitHub Releases and checksums are included in `SHA256SUMS`.

New releases require Apple Silicon and a successful Verboo Code E2E run for the source on `master`. Scheduled Betas use the tested parent commit for their version-only changes. [Publish verified Verboo desktop artifacts](../../../.github/workflows/verboo-desktop-publish-existing.yml) accepts a completed build run, its exact source SHA and an optional Intel omission. It checks the selected jobs, product versions, installer hashes and updater metadata before publication.

To add missing Apple Silicon DMGs to the current stable release, dispatch the release workflow on `master` with its exact tag in `add_apple_silicon_to`. The job builds the tagged commit, checks the signed app on first launch and uploads the canonical, site and dashboard DMGs. The existing update feed and release files retain their published bytes.

After the installers are published, the [Quackback sync workflow](../../../.github/workflows/verboo-desktop-changelog.yml) uses the Verboo Code Router to review the GitHub release notes and installer inventory and write an English changelog. The workflow publishes the reviewed notes directly or updates and publishes an existing draft for the tag. Reruns preserve published and scheduled entries. A failed review stops publication and fails the job. Dispatch the workflow with a published tag to retry without rebuilding installers, or set `review_only` to preview the reviewed notes in the job log. The workflow uses `VERBOO_CODE_CI_API_KEY` for review and `QUACKBACK_CHANGELOG_MCP_KEY` with `read:feedback` and `write:changelog` for publication.

### Windows distribution signing

With a [Windows code-signing certificate](https://v2.tauri.app/distribute/sign/windows/) available in the build user's personal certificate store, set `VERBOO_WINDOWS_SIGNING_THUMBPRINT` to its SHA-1 thumbprint before running `pnpm run build:desktop`. The thumbprint selects the certificate. Tauri signs with SHA-256 and an RFC 3161 timestamp before generating the updater signature.

Hosted release and verification builds use [Azure Artifact Signing](https://learn.microsoft.com/en-us/azure/artifact-signing/how-to-signing-integrations). In the `windows-signing` GitHub environment, set `AZURE_CLIENT_ID` and `AZURE_TENANT_ID` as secrets and `AZURE_ARTIFACT_SIGNING_ENDPOINT`, `AZURE_ARTIFACT_SIGNING_ACCOUNT`, `AZURE_ARTIFACT_SIGNING_PROFILE` and `AZURE_ARTIFACT_SIGNING_PUBLISHER` as variables. Restrict the environment to trusted release refs. Federate its GitHub OIDC subject to a dedicated Azure identity with the Artifact Signing Certificate Profile Signer role on the selected Public Trust profile.

SignTool uses the pinned Microsoft client and Azure CLI session to sign the native browser host and the files Tauri submits for signing. The signer commits each binary after SignTool verifies its Authenticode chain and RFC 3161 timestamp. The timestamp service gets up to three attempts for known transport failures, using copies of the same signed bytes. With the Azure login cleared, Windows verifies the publisher, trusted Authenticode signature and timestamp of the installer, installed application, native host and uninstaller. Publication requires these checks and the installed first-launch test to pass. Azure rotates its leaf certificate, so the publisher check uses the verified name. Authenticode and the Tauri updater key are independent.

The [SignPath QA workflow](../../../.github/workflows/verboo-windows-signing-qa.yml) is manually dispatched in a private repository approved by SignPath for this build. Link the repository as a [trusted build system](https://docs.signpath.io/trusted-build-systems/github) and configure `SIGNPATH_API_TOKEN` as a secret in the `windows-signing-qa` environment. Set `SIGNPATH_ORGANIZATION_ID`, `SIGNPATH_PROJECT_SLUG`, `SIGNPATH_POLICY_SLUG` and `SIGNPATH_SIGNER_THUMBPRINT` to the approved organization, project, signing policy and certificate. Set `SIGNPATH_PAYLOAD_CONFIG` and `SIGNPATH_INSTALLER_CONFIG` to the slugs for the [payload](signpath/payload.xml) and [installer](signpath/installer.xml) configurations.

The Windows runner builds the selected revision, signs the application, native Chrome host and uninstaller, bundles their signed bytes, and submits the finished NSIS installer for a second signing request. The workflow checks Authenticode, timestamps, product metadata and the exact installed payload, then runs the installed Host smoke test and uninstalls. The private `verboo-windows-signed-qa` artifact contains the installer and a manifest with its source SHA, publisher and SHA-256 hashes. The workflow omits updater credentials, release assets and feed updates. Smart App Control acceptance requires a separate installation, first launch and uninstallation in the Windows 11 VM with the setting turned on.

### Apple distribution signing

Both macOS release jobs require a [Developer ID Application certificate](https://developer.apple.com/help/account/certificates/create-developer-id-certificates/) and an [App Store Connect team API key](https://v2.tauri.app/distribute/sign/macos/#notarization) with Developer access. Configure these repository Actions secrets before releasing:

| Secret | Value |
| --- | --- |
| `APPLE_CERTIFICATE` | Base64-encoded `.p12` containing the certificate, private key and Apple intermediate certificate. |
| `APPLE_CERTIFICATE_PASSWORD` | Password protecting that `.p12`. |
| `APPLE_SIGNING_IDENTITY` | Full `Developer ID Application: Name (TEAMID)` certificate common name. |
| `APPLE_TEAM_ID` | The certificate's ten-character Apple Developer Team ID. |
| `APPLE_API_KEY` | App Store Connect team API Key ID. |
| `APPLE_API_ISSUER` | App Store Connect team API Issuer ID. |
| `APPLE_API_PRIVATE_KEY` | Complete downloaded `.p8` PEM contents. |

The credential preflight stops a macOS job before dependency installation if a secret is missing or malformed. `macos-release.mjs` materializes the certificate and API key in a private temporary directory and owns a temporary keychain until packaging and verification finish. Normal success and failure restore the previous keychain search list and remove these files; hosted runner disposal handles forced termination. Passwords and private keys never enter generated app configuration or build artifacts.

The release signs the Mach-O files in both Tauri resource directories, including Node, native addons and the Native Messaging host, with a secure timestamp and hardened runtime before Tauri seals and notarizes the application. Node's entitlements retain JIT, executable memory and third-party native library loading. Packaging requires the expected certificate and Team ID, validates the stapled app ticket and Gatekeeper acceptance, then signs, notarizes and staples the final DMG. The updater archive is extracted, verified with the same checks and exercised through its packaged Node Host. Missing tickets, rejected notarization, timeouts and signature or runtime failures stop artifact publication. Local development keeps ad-hoc signing.

When the Intel job runs on GitHub's disposable hosted runner, it routes Apple ticket requests over HTTPS using TCP because GitHub confirmed [intermittent HTTP/3 failures](https://github.com/actions/runner-images/issues/14924). Stapling, validation and Gatekeeper assessment retain their normal failure behavior and print the tool's diagnostics. A rejected app also prints `codesign --verify --verbose=4` and `syspolicy_check distribution` diagnostics when those tools are available; neither diagnostic can turn a rejected assessment into a passing one.

DMG notarization uploads once and records the submission ID before polling that exact request for up to 20 minutes. Ten-second status reads retry known transport failures up to three times within 35 seconds, honoring any exposed `Retry-After`; authentication failures and invalid responses stop immediately. A failed status read never triggers another upload.

Disk-image creation streams progress and allows 30 minutes to copy and compress the complete runtime filesystem on hosted Intel machines. The enclosing installer process has a 60-minute budget for image creation, notarization and assessment; timeouts still block publication.

For a complete CI rehearsal, dispatch the release workflow with `verify_only: true`. Use `verify_windows_only: true` with it to retain just the Windows test artifact. The Windows job requires Authenticode credentials for every run, verifies the installer and installed executable, and launches the installed application once with a fresh profile before retaining artifacts. The Linux job starts the built AppImage with a fresh profile and opens it again with the same profile. The macOS job starts the application from the signed updater archive. Each job records startup phases and requires the native product shell to mount. The packaged Host smoke also checks Computer Use registration.

Release verification prepares byte-identical site and dashboard copies of every installer and records their checksums. Their GitHub asset counters measure each download channel separately. The public Windows installer and Windows updater use `VerbooCodeSetup.exe`. Verification copies the signed NSIS installer and checks the copy against the build manifest. Existing versioned download names are available for compatible clients.

## Validation

```sh
node --test apps/desktop/tauri/tests/bridge.test.mjs apps/desktop/tauri/tests/host.test.mjs
cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml
cargo test --manifest-path apps/desktop/src-tauri/computer-use/Cargo.toml
```

The bridge tests cover cached and asynchronous client mounting without Electron markers. The Node integration tests exercise the real profile's authenticated HTML and assets, repeated shutdown, startup failure and parent disconnection. Rust tests reject remote or malformed bootstrap URLs.

The product Client entry is required during boot, and native readiness requires the Verboo navigation to mount. A generic Harness root cannot report successful product startup. Run `node apps/desktop/tauri/product-qa.mjs` from the repository root after building for browser QA with a temporary profile and OS credential, external HTTP fixtures, OAuth PKCE, live token renewal without an onboarding flash or loss of draft, focus and running conversation, model selection, plans, connections, dialogs and both themes. `VERBOO_QA_OUTPUT` selects the screenshot directory; `VERBOO_QA_CHROME` selects a browser executable.

Set `VERBOO_QA_SIGNIN=1` to exercise the desktop sign-in appearance, a refused browser handoff, reopening, the OAuth callback and the delivered diagnostic events with local fixtures.

The browser QA exercises subscription tools through the composed conversation, including a rejected approval, a lost response, and cancellation. On Linux, set `VERBOO_QA_NATIVE_BILLING=1` to repeat the scenario in the debug Tauri build with the same loopback fixture. The native check uses Python GI and AT-SPI to enter prompts and answer the app's approval cards, then verifies that each accepted operation reached the fixture once. Wayland systems that do not deliver editor input through AT-SPI also need `ydotool` with access to the current user's input device. The runner types only while the isolated test window and composer have focus.

### Shared browser acceptance

- Select rows in the native sidebar and add them to a draft that already contains an instruction. The draft keeps the instruction and adds only the selected rows with the source and collection time. Submit the draft and use the shipped terminal tool to compare the rows with a workspace CSV. Read the generated file independently to verify values, source, and CSV line numbers. An empty selection leaves the draft unchanged.
- Take control after the agent observes a form and before it acts. Change a field, collapse and reopen the sidebar, and wait longer than one native request deadline. Confirm that the form still contains the manual edit and the site received no submission during the pause. Resume in the same tab and verify a fresh observation and one submission. Repeat by editing the form directly without the explicit pause and check automatic reconciliation.
- Submit against a test site that acknowledges one write with a delayed protocol and another write without visible confirmation. A verified receipt contains the rendered protocol, page URL, and check time. A form submission without an expected confirmation does not dispatch. Verify the server recorded the uncertain write exactly once even when the agent attempts it again in a subsequent turn.
