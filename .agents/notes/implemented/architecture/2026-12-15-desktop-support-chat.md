# Agent Note: Isolated desktop support chat

Status: implemented

English | [中文](2026-12-15-desktop-support-chat.zh.md)

## Problem

Desktop customers need the same support inbox as the signed-in website. The main Tauri WebView owns the local Host session, native commands and coding tools, while Quackback loads a remote frame.

## Decision

The signed-in sidebar opens an ephemeral native child with the bundled support shell. The Host uses the account's existing grant to obtain a short-lived widget identity from the first-party signer. It clears pending requests on account changes and closes that account's child window. The Remote operation is owner-only.

The support shell loads the workspace SDK and opens Messages after the identity is confirmed. Native permissions stay scoped to the main window. The child receives only a support token and localized copy. A dedicated loopback HTTP origin serves the two bundled support assets. This gives the workspace widget an HTTP ancestor in packaged WebViews and keeps the support origin separate from the authenticated Host. Navigation admits the local shell and the workspace's widget frame.

## Alternatives considered

**Place the widget in the main WebView.** Its navigation policy sends third-party frame requests to the system browser. An isolated child keeps the main navigation and permission rules intact.

**Open the web dashboard in the system browser.** That delegates account continuity to the browser session. The child can use the active desktop account and keeps support inside the app.

After sign-in, the main window prepares the child without showing it. The SDK listens for new replies and unread message counts even while the support window is hidden. Its bundled shell reports the count and a new-reply flag through navigation intercepted by Rust and scoped to the active operation. The main window shows a badge and an alert when the support window lacks focus. Signing out destroys the child and clears those indicators.

## Consequences

The same Quackback inbox receives web and desktop conversations. The SDK can update independently, and the child has no Host session or desktop capability. It shows localized feedback when the SDK fails to load or the workspace rejects identity.
