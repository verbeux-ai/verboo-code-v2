---
description: "Use the Verboo Code onboarding, project navigation, connections and subscription pages. Neutral surfaces, a small Verboo accent, the official icon and Lucide replacements are owned here."
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-verboo

English | [中文](README.zh.md)

<a id="summary"></a>
## Summary

Use the Verboo Code onboarding, project navigation, connections and subscription pages. Neutral surfaces, a small Verboo accent, the official icon and Lucide replacements are owned here. Connection errors show a mascot and retain retry. When the Desktop bridge reports an update, the sidebar shows a circular download indicator and confirms interruption when work may be active.

ChatGPT uses `remote.openaiAccountLogin` and `remote.llmOpenaiAccount`. The selector refreshes after sign-in, model discovery, and sign-out. The conversation keeps its selection. Client Remote re-exports the subscription usage types.

<a id="table-of-contents"></a>
## Table of Contents

- [Use this package](#use-this-package)
  - [Desktop navigation](#desktop-navigation)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

<a id="use-this-package"></a>
## Use this package

Failed plan or connection reads retain previous data with a stale-data notice and a retry action; signed-out accounts also offer sign-in. Update failures appear in the sidebar with a retry action.

**Connections → Providers** gives each provider its own row. ChatGPT opens the account sign-in. For accounts with an active server, that window also says that projects in the cloud use the account. Claude opens the [Claude Console sign-in](../../llm/llm-anthropic-console/README.md#console-sign-in) through `remote.llmAnthropicConsole`: the dialog sends the reader to the browser and waits, or shows how to install Anthropic's `ant` program when it is missing. Closing the dialog ends a sign-in in progress. Connecting or disconnecting Claude refreshes the selector and never changes the model of a conversation or the default, since Anthropic bills each token to the reader. For accounts with an active server, the dialog also says that Claude works only on this computer.

Open **Connections → Plugins** or run `/plugin` in the chat. Discover lists curated skill bundles. **Review** shows the skills before you choose Project or Profile and install. The import menu accepts a GitHub link, an npm package, or a local folder. `/plugin install <source>` opens a prefilled GitHub or npm import.

The `verboo` profile mounts this plugin. `refreshIntervalMs` controls visible-window account and trial refresh (5000ms); `staminaRefreshIntervalMs` controls stamina reads (2000ms); `subscriptionUsageRefreshIntervalMs` controls reads of the connected ChatGPT account's limit service (30000ms); `creditsRefreshIntervalMs` controls reads of the pay-as-you-go balance (60000ms); `serverUsageRefreshIntervalMs` controls the wait between readings of a server on screen (8000ms), each of which runs a command there for about a second; `handoffTimeoutMs` bounds authorization and checkout reconciliation (180000ms). `backgroundReads` limits how many account reads run together (3), because the page has six connections to the Host and opening a conversation must not wait for them. [Config](src/config.ts) validates these settings.

Server-selected accounts see stamina as a purple ring around the Verboo mascot in a small ball beside the sidebar account control. Hover or keyboard focus replaces the mascot with the remaining percentage, rounded down; assistive technology receives the precise value, the group name and any stale or pending state. The ring follows the Verboo model accepted in the focused conversation, matching its routing slug from subscriptions or the catalog to the server group ID. While that conversation is empty, uses another provider, names a route that matches no known group or belongs to a plan without stamina, the ball keeps the last used Verboo group of the same account that has a reading, taken from conversation history, or shows the account's only reading. Its accessible name always states the group it shows. The ball is absent only when no reading can be attributed to a used group. The same stamina fills the Send/Stop button as water inside a thin purple ring, and its tooltip states the group, the precise percentage and the last drop. The water follows only the model accepted in its own conversation; with another provider, an unknown group or no reading, the button keeps its plain appearance. The arrow, actions, disabled state and keyboard focus stay with the composer. Clicking it opens a panel with the group's stamina, the account's measured generation speed and its requests in progress; that live stream is read only while the panel is open, and a missing value shows a dash. A connected ChatGPT account adds its own ball directly above, with the OpenAI mark inside a green ring, whichever model is selected. The ring shows the remaining share of the longest account window, normally the weekly one. Both rings change color from 20% remaining and again from 10%. Clicking the ChatGPT ball lists every account window with its remaining share and reset time, where a tick on each bar marks the time left before the reset. Both panels offer a refresh. A reached limit empties the ring, an unlimited plan shows ∞, a failed first read says so in the panel, and disconnecting the account removes the ball. The composer still warns about Codex usage from 80% while a Codex model is selected. Reduced-motion preferences stop the ring, number and water transitions. The account-addressed resource pauses reads while hidden or offline, retains the last confirmed value after failures and discards old responses on account changes. The interface does not expose rate ceilings beside stamina, and the ball exposes no server budget or pricing data. Stamina also appears by plan on the Analytics page.

An account with pay-as-you-go credits has a third ball, between ChatGPT and stamina, with a wallet inside an indigo ring. Hover or keyboard focus shows the balance in whole dollars, or in cents below one dollar, always rounded down. The ring shows the share left of the balance right after the last top-up. Its panel states the balance and the amount used since then, and offers amounts to add. The ball is absent at a zero balance; the Plans page always offers credits, with or without a plan. Payment opens in the browser. The app checks it while its window is visible and when the window regains focus, then updates the balance and the model list. The balance is also read when a paid conversation stops, including after a refusal or an interruption. When a conversation uses a paid model and the balance has run out, a notice below the composer offers the same amounts. Accounts that have not accepted the current terms open them first.

Conversation rows are compact and single-line, reserve a separate menu column and truncate long titles. A small spinner precedes the title only while that conversation is working; inactive rows have no status text or indicator space. The composer reports pending user actions, first-turn admission, reconnection and failures. A centered infinity indicator appears after two seconds while restoring the workspace or opening a conversation. Connections uses the same page insets, heading and tab style as Automation tasks. Compact counts jump to the owned accounts, custom MCP servers and service catalog. MCP servers are this page's own inventory, so they follow the account lists without a heading of their own: the page heading carries one Add MCP server action beside Refresh, and the Active MCP servers tally scrolls to the same list. The catalog starts closed: it offers one card per category with its service count, and choosing a category reveals only its services, forty at a time. The search field below the tabs shows matches across every category. Clearing the search returns to the previous catalog view. A service card and its owned account show the catalog’s brand mark beside the name, falling back to a product glyph when the catalog carries none or the mark fails to load. Public services are available without a sign-in flow. An MCP server is defined in one dialog — name, transport, endpoint or command, and its header or environment keys — validated before it can be saved, and testable without saving. A remote MCP server chooses how it authenticates: static headers, or OAuth, where one Sign in action opens the browser and the Host keeps the resulting token. A server the browser flow cannot reach accepts a pasted token instead, and Sign out drops the grant. Secret values are submitted once, stored by the Host and never shown again; editing a server lists its keys with blank values. Enabling, testing and removing a server are one click or one confirmation away, and a removal withdraws its stored secrets.

The sidebar account menu shows the account name and opens Plans, Preferences, Analytics, and the Help submenu. Selecting the help center or documentation closes the menu and opens the chosen page in the external browser. Only Sign Out opens the confirmation dialog, and it is available only to signed-in users. Analytics offers live account generation speed, a 365-day activity calendar, server stamina by plan, input and output tokens, cached tokens, requests, period charts and usage by active plan. Counts come from subscription usage, default to 30 days and retain explicit failure states. Account totals and per-plan usage load independently.

Accounts with server access see **Servers** in the sidebar. The page lists each server with its status, address, resources and paid period, and offers a new name, power controls and reinstall. Reinstalling requires typing the server name. A server that is on also shows memory, processor and disk in use, each as a share of what the plan states. **Pin to sidebar** keeps the server in view on this profile: a ball beside the account shows memory in a blue outer ring and processor in a cyan inner one, its center gives the processor share under the pointer, and pressing it opens the same three bars. A reading that fails keeps the last one, marked as old; a server that is off has none. Buying, creating and renewing open the website. The page refreshes every ten seconds while visible and keeps the last reading after a failure.

For accounts with an active server, the folder of a project in the sidebar turns into a cloud under the pointer, and pressing it takes the project to the cloud. The menu of the project has the same action, **Work in the cloud**, and **Work on this computer** while the project works there. Either one changes that project at once, without reloading the window, opening the project or changing another one; with several servers, the first time opens a window to choose one. While a server can take a project and none of the listed ones uses the cloud, a tip above the projects tells how; closing it hides it for good on this profile. A project in the cloud keeps the cloud in the place of its folder, in the same color, crossed out while its server is off or unavailable. When files need attention, a warning takes that place, inside the cloud for a project that works there. During a change, a ring takes its place and the percentage of the whole folder appears beside the name, or a spinner turns while there is nothing to count. Pressing the cloud or the ring opens a window with both sides of the project and what goes between them: during a change, its progress and the choice to cancel it; then, that the project arrived, its files and the way back. A suspended server does not count as active, but a project that works on one keeps its cloud and its menu, so that it can return. A copy that began continues by itself after a lost connection, a reload or a restart, and then takes the conversation along; cancelling stops the copy too. A change waits for work in progress without asking. The same window, which opens by itself after half a minute of waiting, offers to interrupt the work, because some of it never ends, such as a development server. A server that is off is turned on when a project goes to it, and is left at once when the project returns. **Cloud details** in the project menu opens that window too, with the choices for the server, files that changed on both sides, files that could not be copied and files with keys. So does the warning about files. A dialog asks once for each project whether files with keys go too, and offers to continue on this computer when the server does not answer. Accounts without a server see no difference.

When the user grants product analytics consent, desktop billing observations follow explicit period and plan choices, previews, confirmations, dismissals and status changes. Rendering a default or polling the same status again adds no observation. Switching accounts clears the operation and its grant.

While a conversation works on a server, its [Browser tab](../ui-sidebar-browser/README.md) shows the page that the AI uses there. When the AI needs the user, a card takes the place of the composer: it says what is needed and opens the page, or asks for a sign-in or a key that goes straight to the vault of the server. The conversation is marked as waiting, also while another one is open.

**Vault**, on the card of a server, lists its sign-ins and keys with their sites, projects and recent use, and adds, edits, imports from CSV and deletes them. A saved secret is never shown again, not even in its own form. **Email me when the app is closed** sends a message without any text of the conversation. At the first opening afterwards, a notice sums up what happened and opens each conversation.

Plans appear in comparable cards with server prices, full descriptions and one action per plan. The subscription details show the full price per renewal period, including quarterly renewals for plans purchased on the web. During an eligible campaign, monthly and quarterly cards show the first payment and the full renewal amount. A quarterly payment covers all three months. Annual and plan change prices stay separate. Users can switch plans or keep the same plan and switch billing cycles. The preview shows the server's charge, credit for unused time, effective date, and renewal terms. Previous canceled or expired subscriptions stay collapsed; payment issues remain visible. The purchase panel asks the server for a signed price when a catalog amount is unavailable. Subscription management and trial offers live in the app; payment entry and provider authentication use the provider’s secure page.

The desktop toolbar uses the sidebar background at both sidebar widths and holds New Conversation and both sidebar toggles. The toolbar meets the sidebar without a horizontal rule, including in split view. The main panel rounds into that same background at the two corners beside the sidebar and at the top corner beside the window edge; an open right sidebar takes that last corner. The conversation title stays clear of the navigation buttons while resizing or zooming. The right toggle stays in the same position as the current sidebar opens and closes. A single conversation puts its title, chooser, and header actions in this toolbar. In a split desktop workspace, the window toolbar also holds the split commands. The right sidebar docks when the panes fit and opens fullscreen when the available width is smaller. Titles and close buttons stay in their respective pane headers. The transcript and message field use the same horizontal margins, with tighter spacing in split panes. Sidebar navigation starts at the same height in the expanded sidebar and the collapsed icon rail.

Conversations start in one pane. On the desktop, the expanded sidebar appears only beside conversations. Connections, Automations and the other pages keep the icon rail without a sidebar toggle, and returning to a conversation restores the previous open or collapsed choice. The sidebar toggle remains available on the New Conversation page and inside a conversation, and collapses it to a 56px icon rail or expands it again; collapsing is a slide plus crossfade — the content fades in place at its frozen expanded width while the frame's column slides and clips it, and the rail layout applies only after the fade settles, so no row reflows mid-slide. Reduced-motion preferences disable both transitions. Project conversation lists expand and collapse with a short transition, disabled for reduced motion. Collapsed contents are inert. The Host profile remembers each project folder’s disclosure across restarts. Search expands a collapsed rail before it takes focus. Split a focused pane right with Command+D on macOS or Control+D on Windows, or below with Shift added. Option+Command+arrows on macOS and Alt+Control+arrows on Windows move between panes. Up to four panes retain independent Session references and reuse the shared Conversation content, composer and action registrations. Escape stops the selected pane’s running response; Up and Down in the composer recall its sent messages and restore the current draft. Select a pane title to open a compact conversation chooser with search, a project filter and a new conversation action. When the title sits in the window toolbar, the chooser opens inside the rounded conversation panel, clear of its corner. The chooser inherits the pane’s project. Changing it filters recent conversations and sets the project for new ones. Search receives focus, arrows navigate results and Enter opens a match. Rows fit on one line. A check marks the current conversation and a dot marks conversations open in other panes. Selecting an already visible conversation focuses its pane. Closing a pane releases its view without stopping or deleting the conversation. Dividers support dragging and arrow keys; minimum leaf dimensions are controlled by `minimumPaneWidth` and `minimumPaneHeight`. The Host-backed volatile `paneLayout` setting stores conversation identities, focus and proportions across application restarts without reloading the product plugin. Narrower windows keep the arrangement in a scrollable workspace. Global pages preserve mounted conversations while hidden. Pane headers and both split directions share the sidebar’s divider color. Split dividers have an 8px drag target and show a focus ring during keyboard navigation. Header controls remain visible on the selected pane. Inactive headers reveal their controls on hover or keyboard focus, while touch keeps them available. Pane action tooltips show platform shortcuts, and Preferences contains a compact pane-shortcut reference. Header controls keep a stable row height while collapsed or revealed, including background-job labels. Inline conversation choices are ordinary actions rather than popup menus, so an empty pane does not block split or navigation shortcuts. Command+W on macOS and Control+W on Windows close the focused view; closing the last view leaves an empty selector. The composer stays open: its whole control row is present while empty, while running, and when keyboard focus moves between panes, so only the draft’s own height grows. The composer uses a neutral fill and border with a purple text caret. Clicking an inactive input selects its pane without opening editing; clicking the selected input or entering text starts editing. Drafts and attachments keep their existing expanded presentation. Preferences exposes a Host-backed global `minimalist` setting: all current and future panes omit the assistant avatar and keep user messages in subtle neutral bubbles aligned to the right, with assistant replies as plain text on the left. Switching appearance preserves the existing editors, history and running agents.

The product follows the Verboo Code web app with a neutral near-black dark palette, a `verboo:code` wordmark, local Nunito fonts, neutral message bubbles with readable foregrounds and restrained control accents. Pages outside conversations share one centered 960px column and one title size. The Assistant mark uses a Chat slot; composer focus and bubble foreground use optional theme tokens. No service or account credentials are included in these assets.

The composer toolbar uses the Web trial gauge from activation. Its disclosure shows the confirmed percentage and a plans shortcut. The composer offers plans at 50% and 10% remaining, on returning to a trial conversation with an answer and more than half the balance left, and after exhaustion. The Boo dialog offers **View plans** or **Maybe later** when the server confirms exhaustion. Active paid access hides trial controls. Plans and Usage omit trial subscriptions from current paid choices. Desktop model retries keep the regular running indicator. Retry events remain in the session log, and the transcript shows the final failure when recovery ends unsuccessfully.

A trial balance refusal can pause Send on the affected model route while keeping the draft editable. Pending accounting keeps the confirmed positive balance visible. The first refusal for that route opens the Boo dialog. After dismissal, a notice above the composer opens the plans comparison.

Offers show USD catalog prices and require explicit payment authorization. Saved cards show only brand and last four digits. The comparison marks Max as recommended and Lite as limited. New purchases from this screen use card checkout. Browser steps handle card setup, payment collection or additional authentication; returning from them never grants access. Recovery keeps the original account and attempt, including across restarts. Deploy the backend trial-status/card-summary changes and migration 0386 before this client. Trial attention does not alter model prompts, token budgets or KV cache.

The Plans page opens an inline card checkout and shows the original payment status after the app reopens. Lite is labeled as limited in the catalog and plan chooser. My subscription shows the current plan name, price and renewal or access date. Plan changes, card updates, cancellation, reactivation and invoices each open in a dialog. Payment entry and authentication open the provider’s secure page.

<a id="understand-the-implementation"></a>

<a id="desktop-navigation"></a>
### Desktop navigation

| Role | Typeface | Size / line height | Weight |
| --- | --- | --- | --- |
| Projects and Recents section headings | Nunito | 14 px / 20 px | 600 |
| Project and conversation names and list actions | Nunito | 14 px / 20 px | 400 |
| Primary New Conversation action | Nunito | 14 px / 20 px | 600 |

- **Default and selected.** A conversation row uses the product foreground. The selected row keeps the same typography on a neutral fill with `aria-current="page"`. The active rail icon uses the Verboo accent. The row action keeps a separate column beside long titles.
- **Keyboard focus.** Tab to the section control, project, conversation, or row action. `:focus-visible` uses the shared focus token and can appear on an already selected row.
- **Expanded and collapsed.** Projects and Recents keep the same heading style in both states. The chevron and `aria-expanded` reflect each section independently. Collapse hides section contents. In the open sidebar, the two lists share a scroll area that starts below the brand, Search and New Conversation and reaches the bottom of the window, or the update status when one is shown. Recents adds conversations as scrolling approaches the end of the list. Conversations are indented below their project. The sidebar keeps the same neutral surface at both widths. The conversation title aligns with the conversation column. In the collapsed sidebar, the rail keeps navigation and account entries, and Search and New Conversation move to the window toolbar. On macOS the rail starts below the toolbar. The sidebar divider starts below the toolbar.
- **Long names and narrow windows.** Project and conversation names stay on one line with ellipsis. The accessible name retains the full text. The narrow desktop drawer uses the same scale and scroll behavior. Escape closes it and returns focus to the sidebar toggle.

Review normal and selected rows, visible focus, both section states and an overflowing title in both themes. Repeat at 390 px with the drawer open and closed. Reuse the foreground, muted text, neutral surface and focus tokens in [Product.module.css](src/client/Product.module.css). See the [interface work](https://trello.com/c/RvzZWfhp) and the [Design System](https://chatgpt.com/space/page_9450fdf38a44819195fe8ca8c81249e8).

## Understand the implementation

<details>
<summary>Implementation internals</summary>

Components receive renderer-bound hooks and commands. The presenter discards responses from an earlier account generation, joins concurrent reads, retains valid data on refresh failures, and reconciles created OAuth links even when browser navigation fails. Dialog errors stay with their owning dialog. Subscription status comes from the server; browser callbacks never establish payment.

The product registers `conversation.hero.intro` for its quiet opening question and `conversation.chat.running.indicator` for a neutral pulse. Shared Chat defaults remain available to other profiles.

On narrow screens, page headings and their actions stack and wrap within the viewport. The product sidebar declares its own footer seat, `verboo.sidebar.foot`, above the account menu. Tauri shows the download percentage inside a circular indicator. Pause, resume and cancel sit beside the status in the expanded sidebar and stack below the percentage in the collapsed rail. Once the package is verified and staged, the footer offers a neutral **Restart now** button. Until the first account read answers, the entry screen shows only the brand and the account-check spinner, because the welcome copy and sign-in button describe a state nobody has observed yet.

Desktop updater telemetry records bounded phase transitions only when measurement is authorized at the observed start. A previously established Host connection that enters the disconnected state is counted only if it later recovers; a pending disconnection does not survive UI disposal. Repeated progress notifications do not create additional starts, and a restored ready state is not counted as a completed download.

Desktop product action observations cover openings of the terminal, file explorer and file previews, attachment intake and uploads, manual task management, conversation navigation and search, commands, and connection setup. They carry bounded categories and outcomes, not paths, attachment content, task instructions, command text, connection names, or credentials. A request failure does not establish whether a remote write happened.

A live Desktop conversation can offer to open a service that still needs authorization. The offer opens Connections filtered to that service and closes when the same account connects it. Desktop records the impression once when the offer enters the visible window and measurement is authorized. Loading conversation history does not recreate the offer.

</details>

<a id="further-exploration"></a>
## Further Exploration

- [Architecture](../../../docs/architecture.md) — shared Cordis engine.
- [Desktop runtime](../../../apps/desktop/tauri/README.md) — development and builds.

<a id="model-experience"></a>
## Model Experience

### Product integration

#### What the model sees

`ProductModel` adds no model input through the interface; user submissions remain owned by the conversation.

#### Token effect

None; interface preferences and account metadata do not enter prompts.

#### KV Cache effect

Stable tools and prompt prefixes remain unchanged; user submissions and tool results append to the existing Session.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- Payment entry and account authorization open the appropriate hosted page in the system browser. The client resumes its saved checkout and plan-change reads after reopening.

<a id="dev-note"></a>
### Dev Note

None.
