# Agent Note: Computer-use provider registration

Status: implemented

English | [中文](2026-09-12-computer-use-provider-registration.zh.md)

## Problem

Desktop providers expose different operations, observation formats, and platform facilities. DSH needs to prevent accidentally enabling two providers in one composition while allowing provider-specific integrations to work without committing to a common action API.

## Decision

The DSH capability is named **computer use**. [`dsh-computer-use`](../../../../packages/computer-use/computer-use/README.md) owns `ctx.computerUse`, which registers one provider-owned name and returns its effect disposer. A second registration fails regardless of its name. The service contains no provider object, shared operation type, dispatch method, Session lock, or runtime selector.

The [Verboo Code desktop provider](../../../../packages/computer-use/verboo-computer-use/README.md) is the shipped provider. The [desktop control note](2027-01-01-desktop-computer-control.md) owns its decision.

Provider teardown retains the registration until tool admission stops and owned work and resources close. Concurrent Sessions remain caller-coordinated because a provider registration does not own an observe, act, and verify workflow.

## Alternatives considered

**Unified action API.** A common screenshot, input, and window vocabulary would require translating provider-specific semantics without a current consumer that needs portability. Provider-owned tools preserve those semantics.

**Session ownership broker.** Reserving a desktop across a whole workflow requires an explicit acquisition and release policy. The current service enforces provider registration only, leaving workflow coordination to callers.

## Consequences

The service remains independent of its providers. Configuration selects a provider, and switching requires unloading the current provider first. Cancellation stops waiting; it does not promise rollback of delivered desktop input.
