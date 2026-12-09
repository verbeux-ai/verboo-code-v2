# Agent Note: Verboo desktop navigation

Status: implemented

English | [中文](2026-12-08-verboo-desktop-navigation.zh.md)

## Problem

Collapsing the desktop sidebar removed navigation and account access from the left edge. The old sidebar search required opening the panel and only filtered its lists. Moving between areas also needed to preserve the work in the current conversation.

## Decision

The Verboo desktop frame keeps a 52 px navigation rail and a 236–280 px contextual panel. The native header owns the toggle in both postures and exposes Search and New conversation while the Home panel is unavailable. Below the drawer breakpoint, the contextual panel overlays the conversation while the rail retains its grid track.

Home retains the project and recent lists as it switches areas or collapses. Recent conversations come from the existing session and workspace snapshots and sort by activity. The picker opens from the panel or the header, searches those snapshots and known navigation actions, and delegates selection to the existing workspace and layout commands. The scheduler contributes its existing chat-based creation command to the contextual slot. The account and update controls keep their existing actions.

## Alternatives considered

**Keep the previous collapse and inline filter.** The collapsed view would still require expanding it before accessing the account or searching, and the filter could only find entries rendered by the sidebar.

## Consequences

The rail reserves 52 px even with the contextual panel closed. A narrow window gives the conversation the remaining width until the user opens the overlay. Existing draft and selection state stays with the conversation and workspace owners.
