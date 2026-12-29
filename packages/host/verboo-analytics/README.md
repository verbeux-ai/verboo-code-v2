---
description: "Measure consented Verboo desktop response and feature use with a durable, receipt-checked outbox."
kind: "package-reference"
---

# @deepseek-ai/dsh-host-verboo-analytics

English | [中文](README.zh.md)

## Summary

Measure eligible Verboo product use after an explicit product analytics choice. The Host stores the choice and a bounded outbox in the credential provider, sends events to the Verboo collector, and keeps events until a matching receipt arrives. The receiver owns PostHog delivery; no destination secret or conversation content enters the client.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

The Verboo product layer mounts the service alongside account, credentials, and session projections. A transport failure can leave a failed model attempt followed by a completed turn. A blocked tool call during a text-only recovery is classified as a tool failure.

### When to choose it

Use it in a Verboo composition that can show and change the product privacy choice. A separate advertising choice does not enable this service.

### Minimal configuration

The product bundle supplies the collector origin and surface. Its desktop overlay sets `surface: desktop`; the service also accepts `cli` and `dashboard`.

```yaml
- name: '@deepseek-ai/dsh-host-verboo-analytics'
  config:
    surface: desktop
    appVersion: 'development'
```

The collector must enable product analytics separately. See the [product layer](../../bundle/verboo-app/README.md) for the mounted composition.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

A projection records only bounded response facts for root human turns. Live completed responses create events; replay rebuilds state without resending observations. Consent revision and account ownership guard every queued event. An exact event ID and payload hash receipt permits deletion; denial discards pending events for that grant. Feature calls accept fixed categories, outcomes, and the consent subject captured at action start. They never accept page content, tool names, arguments, prompts, or responses.

An authenticated desktop asks whether the collector supports billing observations through the `X-Verboo-Analytics-Desktop-Billing-Telemetry` request header. The collector must return `desktopBillingTelemetrySupported` before the Host queues these `product_feature_used` events. An interaction uses a random ID, fixed step and outcome categories, and public plan tiers and billing intervals. Only a result contains its observed status. The collector receives no payment identifiers, provider links, amounts or custom plan names. The billing service remains authoritative for charges and renewals.

The Host discards the shared consent endpoint's web acquisition capability and regional defaults before storing the consent decision. Native collection requires an active grant.

The credential store holds a randomly generated installation secret independently of account contexts. The Host sends it to the collector over the collector transport; the collector derives a pseudonym for distinct-installation counts and does not send the account ID to PostHog. The Host does not link an anonymous context to an account. Existing stored records gain the optional secret on their next selection; queued event bytes and their receipts are unchanged. One person using several installations may be counted more than once.

After an authorized desktop account is observed, `product_authenticated_observed` records that state at the observation time. It does not assert when sign-in occurred or reconstruct activity before authorization. It is emitted alongside the authorized opening observation and can recur after restart or an account change; reports count installations rather than treating occurrences as new users.

For an authorized desktop root turn with human input, the first nonempty streamed text delta records elapsed time since turn start without its text. This observation can precede a failed or cancelled turn; turns without a text delta have no first-text observation. Completed response duration remains a separate measurement.

When the collector advertises desktop response diagnostics before a consented human turn starts, reaching the output-token ceiling records one `desktop_response_output_limit` observation. The ceiling has its own series, separate from completed responses and HTTP failures. With the same capability, known request failures carry a bounded reason for trial image limits, trial request size, trial exhaustion, context size, or model availability. The signed-in adapter’s fixed invalid tool call error belongs to the tools category. Other malformed responses belong to the service category. A stream interruption requires a stream closure or an explicit transport diagnostic.

With desktop technical telemetry enabled in the collector, the Host records elapsed time for model attempts, tool calls, logged turn outcomes, queue waits, trial retries, and completed sign-ins. Tool duration includes the time waiting for approval and uses a fixed category. Reopening a cold transcript or resuming a session can observe an interrupted turn once for the current consent owner. It records the observation time without a crash cause or elapsed duration.

Schedule tool calls in such turns record bounded creation, edit, pause, resume, and deletion categories. Only recognizable tool results produce a settled outcome; unknown results are not counted as successes or failures. Task instructions and tool arguments are never sent.

Native sidebar tools also emit a Browser feature event with the same outcome as their generic tool event. Count the Browser series for sidebar tool usage and the tool series for all tools. Tab and download lists, attachment of the visible tab, observations, screenshots, style verification, and browser actions use their declared result status. A screenshot completes only when the result has an image. User interruptions record cancellation. Unavailable and unverified results record failure. Neither event includes screenshots, page content, or tool names.

Product interactions include the split and Stop buttons, project adoption, ordinary message gestures, accepted model choices, and snapshots of selected interface preferences. Desktop updater observations distinguish download starts, completions and failures from installation starts and failures; an unattributed updater error has its own category. Failed root human responses are counted without the error code or text; cancellations are excluded. Recovered Host disconnections are counted only when the loss was observed after connection and the same grant remains valid. The collector response may contain regional metadata, which the Host validates without using it to grant collection. A restored ready state or a later app launch does not prove that an observed installation succeeded. Model and effort dimensions are restricted to bounded identifiers from the Verboo, OpenAI account and official DeepSeek catalogs; custom provider and model labels are grouped as `other`. `default` means no explicit effort was observed, not a specific resolved effort. A committed trial-modal opening records one of four fixed reasons. Openings that present the plans button pair the visible impression and first click with a random ID scoped to that opening. Composer trial offers pair their visible impression and first click the same way. Each human turn that enters automatic trial-accounting retry records whether it completed a response, stayed blocked, ended without a response for another reason, or was cancelled. A terminal trial-accounting refusal also carries a distinct failure reason. These fields require collector support. These observations contain neither conversation text nor account identifiers. Event counts and distinct installations are separate measures, and preference reports must use each installation's latest observation.

With issue tracking enabled, the collector binds eligible terminal failures and visible turn notices with an opaque per-account occurrence ID. The renderer observes notices in the viewport and records local attachment failures using fixed reasons. Unclassified alerts and uncaught renderer failures remain distinct from shown notices. If the app cannot start or send, a missing observation cannot establish success.

A live Desktop continuation inherits the consent capture of the immediately preceding output cut. Its terminal failure can be matched to the notice for that continuation. A continuation with visible final text records completion against the original human turn and includes elapsed time from the original start. An empty terminator or a continuation loaded without its live predecessor cannot create a completion observation.

| Source | Responsibility |
|---|---|
| [index.ts](src/index.ts) | Consent, event submission, receipt and account fencing |
| [projection.ts](src/projection.ts) | Eligible response facts |
| [storage.ts](src/storage.ts) | Durable identities and bounded outbox |

</details>

-----

On the Desktop, a signed-in, consented human turn on a trial-only route can use one random diagnostic ID across its model requests. The Host reports the bounded terminal outcome to the Router's operational diagnostics endpoint. This ID travels outside the product event queue and never enters PostHog. An interrupted or unreported turn may have request logs without a terminal observation.

<a id="further-exploration"></a>
## Further Exploration

- [Verboo product bundle](../../bundle/verboo-app/README.md) — mounted product composition.
- [Verboo account](../../credentials/verboo-account/README.md) — account session and credentials.
- [Session projections](../../session/session-projection/README.md) — deterministic session facts.

<a id="model-experience"></a>
## Model Experience

None, as the service records product events without contributing model context.

#### KV Cache effect

None; event submission does not change model requests.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

The current service has these boundaries.

- The outbox is bounded; persistent credential storage must be available to survive restart.
- CLI mounting and browser-extension instrumentation require their own product compositions.
- Collector acceptance is not proof of PostHog ingestion; confirm the destination independently.
- A request already in flight at revocation may have reached the collector.

<a id="dev-note"></a>
### Dev Note

None.
