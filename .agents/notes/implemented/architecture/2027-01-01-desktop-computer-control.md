# Agent Note: Computer control inside the desktop application

Status: implemented

English | [中文](2027-01-01-desktop-computer-control.zh.md)

## Problem

Computer use depended on a separately distributed driver and, in the optional macOS bundle, on a second signed application. Every window list, picture, and input asked for approval, so a short task needed many answers. Users saw names and permission entries that did not belong to Verboo Code, and the systems behaved differently.

## Decision

The desktop application captures windows and screens and sends input from its own process, in the `verboo-computer-use` crate, on macOS, Windows, and Linux. It installs no helper, driver, or second application, and the permissions of the system belong to Verboo Code. Parts of the crate derive from MiniSkydive under Apache-2.0; the third-party notices carry its license.

One switch is the permission for the whole computer. Rust owns it together with an `epoch` that changes whenever the switch changes. Every native operation carries the epoch it was allowed under, so turning the switch off refuses all earlier requests even if the Node process or the page still remembers them. The model has no operation that turns the switch on.

Two things stay with the user: Verboo Code itself, whose switch and questions the model must not answer, and the dialogs in which the system asks for a password or a permission. Combinations of keys that open the bar or end the session are refused.

An action refers to the last picture of a window or screen. Before sending input to a window, the application brings it forward and refuses if it moved, changed size, or is covered at the target position. Every action returns a new picture with a mark where the pointer acted, so the model corrects a miss instead of repeating it.

On Wayland, the desktop shares a screen and its input through its portals after one question to the user. Wayland reports neither windows of other applications nor the owner of a position, so only screens are targets and the windows of Verboo Code leave the screen while the model acts. Dialogs of the system cannot be recognized there and receive input; the sharing sign and the question of the desktop are the remaining limits.

The bar opened by the shortcut is a second window of the same application. The main window owns the conversation; the bar only sends messages and shows state.

## Alternatives considered

**A separate assistant application.** It would isolate native failures but adds an installation, a second identity in the system permissions, and another product for the user to understand.

**Approval for each action or application.** Each question limits one step or application but interrupts tasks that use several, and users approve without reading. The user chose one switch for the whole computer.

**Blocking terminals, system settings, and password managers.** It would keep commands inside the sandbox but contradicts the permission for the whole computer, and ordinary tasks need those applications.

**Recognizing payments, sending, and deletion in code.** Buttons and pages have no reliable marker for these steps. The tool description asks the model to confirm them.

**Accessibility actions without the real pointer.** They keep the user's pointer free, but support varies by application and a silent failure looks like success. Pointer input with a returned picture behaves the same everywhere.

**Command-line input tools on Linux.** They need an installation by the user, and some need access to input devices as an administrator.

## Consequences

The user shares the pointer and keyboard with the model and can stop it with Escape, the bar, or the switch; on Wayland, the sharing sign of the desktop replaces Escape. Confirming a consequential step depends on the model. Commands typed into a terminal window run outside the command sandbox.
