# Agent Note: Verboo stamina presentation

Status: implemented

English | [中文](2026-11-04-verboo-stamina.zh.md)

## Problem

Selected unlimited-plan users need a compact stamina reading without exposing internal budgets or inference rates. An account switch can leave earlier HTTP reads outstanding.

## Decision

The product API reads the authenticated server's public stamina projection. The gateway owns enrollment, consumption and throttling. The Client adds no admission policy and displays no monetary reserves.

The sidebar and the composer consume the registered resource. Its address includes the current credential revision and profile ID; account replacement aborts the old read and rejects late responses. Visible, online holders drive one bounded read at a time. Failures preserve the last confirmed value and mark the ring and the water stale; an empty server list hides stamina. A missing endpoint supports older deployments by returning that empty list.

Stamina is a neutral ring around the Verboo mascot in a small ball beside the sidebar account control. Every provider uses the same ring and color around its own mark, so the balls read as one set and future providers join without a new form. Hover or keyboard focus shows the remaining percentage, and the accessible name states the precise value. The Verboo model accepted in the focused conversation selects its server group by routing slug and group ID. The ball outlives any one conversation, so it never disappears because of the conversation in focus: when that conversation is empty, uses another provider, names a retired route or belongs to a plan without stamina, the latest conversation whose group has a reading supplies it. Without one, only a sole reading is shown. The accessible name states the group shown. Clicking the ball opens the measured account speed and the requests in progress, read from the Analytics stream only while the panel is open because the server limits live connections per account. A connected ChatGPT account adds its own ball above, with the OpenAI mark inside a neutral ring and a panel listing every account window. The ring follows the longest window because the short one can look healthy while the week is nearly spent. That service is external, so it is read at its own slower interval. Reduced-motion preferences stop the transitions.

Stamina also fills the primary Send/Stop button as water inside a thin purple ring, where the reader looks before sending. It follows only the model accepted in its own conversation and never the ball's remembered group; without a reading the button keeps its plain appearance. The composer keeps the action, disabled state and keyboard focus.

## Alternatives considered

**Infer the limit from observed TPS.** Provider capacity and transport delay affect observed speed independently of the server's budgets, so that reading cannot establish an admission limit.

**Poll independently in each component.** Separate caches can disagree and retain different account generations. The existing resource registry supplies shared values and releases the provider when its last holder leaves.

**Show stamina only in the Send/Stop button.** The first release did this. The reading disappeared outside Chat, depended on a tooltip for its number and could not sit beside the Codex reading.

**Show stamina only in the sidebar.** Version 0.2.2-alpha.66 did this. Send lost the level that readers had learned to check before sending, so the water returned beside the ball.

## Consequences

Stamina does not enter prompts, Session persistence or local credentials. Offline windows show retained readings rather than a fabricated recharge. Availability still requires the backend pilot to select the account and plan.

The owning API, resource lifecycle and component tests exercise malformed responses, failures, replayed account changes, cancellation, both balls and the button decoration. Built-browser acceptance uses a loopback API to cover the desktop rail, the water in Send, its absence with another provider and page content without stamina.
