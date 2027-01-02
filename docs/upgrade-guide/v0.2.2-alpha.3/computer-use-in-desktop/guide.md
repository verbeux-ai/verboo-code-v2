---
kind: upgrade-guide
description: "Computer use runs inside Verboo Code Desktop; the optional macOS bundle and the Cua Driver packages are gone."
---
# Computer use in Verboo Code Desktop

English | [中文](guide.zh.md)

## Change

Verboo Code Desktop controls the computer itself on macOS, Windows, and Linux. The computer button in the message box is the only permission: while it is on, conversations may use every application, including terminals, whose commands run outside the command sandbox. Before, every window list, picture, and input asked for approval, and a separate driver sent the input.

These packages no longer exist:

- `@deepseek-ai/dsh-cua-bundle`, `@deepseek-ai/dsh-cua`, and `@deepseek-ai/dsh-experimental-cua-macos`;
- `@deepseek-ai/dsh-experimental-computer-use-cua-driver-mcp` and `@deepseek-ai/dsh-experimental-computer-use-cua-driver-native`.

Computer use is unavailable in the `web`, `headless`, and SDK profiles. PTC programs that call `cua` stop working. Arguments of `desktop_computer_use` changed; see the [tool source](../../../../packages/computer-use/verboo-computer-use/src/tool.ts).

## Migration

1. Loading a profile removes `@deepseek-ai/dsh-cua-bundle` from its bundle list. Remove rows that name any of the packages above from your own `cordis.yml`, patch, and overlay files; a remaining row fails to load.
2. In Verboo Code Desktop, select the computer button in the message box and turn computer control on.
3. On macOS, drag the icon of the card that appears into the Accessibility and Screen Recording lists. On Linux with Wayland, choose the screen and allow remote interaction in the question of the desktop. Permissions granted to `DSH Computer Use.app` do not apply; remove that entry in System Settings if it is still listed.
4. Ask for a task in an open application and confirm that the conversation shows a **Computer** line for each step.
5. To build the desktop application on Linux, install `libpipewire-0.3-dev`.
