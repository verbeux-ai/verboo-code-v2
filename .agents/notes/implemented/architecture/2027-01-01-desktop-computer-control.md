# Agent Note: Computer control inside the desktop application

Status: implemented

English | [中文](2027-01-01-desktop-computer-control.zh.md)

## Problem

Computer use depended on a separately distributed driver and, in the optional macOS bundle, on a second signed application. Every window list, picture, and input asked for approval, so a short task needed many answers. Users saw names and permission entries that did not belong to Verboo Code, and Windows and macOS behaved differently.

## Decision

The desktop application captures windows and sends input from its own process, in the `verboo-computer-use` crate. It installs no helper, driver, or second application, and macOS permissions belong to Verboo Code. Parts of the crate derive from MiniSkydive under Apache-2.0; the third-party notices carry its license.

The user controls one switch. Rust owns it together with an `epoch` that changes whenever the switch changes. Every native operation carries the epoch it was allowed under, so turning the switch off invalidates all permissions even if the Node process or the page still remembers them. The model has no operation that turns the switch on.

The user allows an application once for a conversation, through the existing approval service. The permission ends with the epoch and is never stored. The choice therefore says "Allow until turned off" instead of "Allow once"; the approval request carries that text in `displayAllow`.

An action refers to the last picture of a window. Before sending input, the application brings the window forward and refuses if it moved, changed size, or is covered at the target position. Every action returns a new picture with a mark where the pointer acted, so the model corrects a miss instead of repeating it.

The bar opened by the shortcut is a second window of the same application. The main window owns the conversation; the bar only sends messages and shows state.

## Alternatives considered

**A separate assistant application.** It would isolate native failures but adds an installation, a second identity in the system permissions, and another product for the user to understand.

**Approval for each action.** It limits every step but interrupts a task so often that users approve without reading. Application permission keeps one meaningful question.

**Recognizing payments, sending, and deletion in code.** Buttons and pages have no reliable marker for these steps. The tool description asks the model to confirm them, and terminals, system settings, password managers, and other assistants are blocked in Rust.

**Accessibility actions without the real pointer.** They keep the user's pointer free, but support varies by application and a silent failure looks like success. Pointer input with a returned picture behaves the same everywhere.

## Consequences

The user shares the pointer and keyboard with the model and can stop it with Escape, the stop button, or the switch. Inside an allowed application, confirming a consequential step depends on the model. Linux loses computer use until it has native input with the same checks.
