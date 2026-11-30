//! Isolated JavaScript execution inside the sidebar's WKWebView.

use super::{
    parse_guest_reply, wait_reply, GuestFence, GuestValue, Page, GUEST_SCRIPT, GUEST_WORLD, UNKNOWN,
};
use block2::RcBlock;
use objc2::runtime::AnyObject;
use objc2::{MainThreadMarker, MainThreadOnly};
use objc2_foundation::{NSError, NSString};
use objc2_web_kit::{WKContentWorld, WKUserScript, WKUserScriptInjectionTime, WKWebView};
use std::cell::RefCell;
use tauri::Webview;
use tokio::sync::oneshot;

pub(super) async fn prepare_guest(guest: &Webview, _: Page) -> Result<(), String> {
    let (send, receive) = oneshot::channel();
    guest
        .with_webview(move |platform| {
            // Tauri runs this closure on the UI thread and owns the live WKWebView.
            let view = unsafe { &*platform.inner().cast::<WKWebView>() };
            let Some(main) = MainThreadMarker::new() else {
                return;
            };
            unsafe {
                let world = WKContentWorld::worldWithName(&NSString::from_str(GUEST_WORLD), main);
                let script =
                    WKUserScript::initWithSource_injectionTime_forMainFrameOnly_inContentWorld(
                        WKUserScript::alloc(main),
                        &NSString::from_str(GUEST_SCRIPT),
                        WKUserScriptInjectionTime::AtDocumentStart,
                        true,
                        &world,
                    );
                view.configuration()
                    .userContentController()
                    .addUserScript(&script);
            }
            let _ = send.send(Ok(()));
        })
        .map_err(|_| "sidebar_guest_unavailable")?;
    wait_reply(receive).await
}

pub(super) async fn evaluate_guest(
    guest: Webview,
    fence: GuestFence,
    script: String,
) -> Result<GuestValue, String> {
    let (send, receive) = oneshot::channel();
    guest
        .with_webview(move |platform| {
            let view = unsafe { &*platform.inner().cast::<WKWebView>() };
            let Some(main) = MainThreadMarker::new() else {
                return;
            };
            let mut send = Some(send);
            let dispatch = fence.dispatch(|| {
                let Some(send) = send.take() else { return };
                let send = RefCell::new(Some(send));
                let reply = RcBlock::new(move |value: *mut AnyObject, error: *mut NSError| {
                    let Some(send) = send.borrow_mut().take() else {
                        return;
                    };
                    let result = if error.is_null() {
                        // The expression returns a JSON-encoded string from the named content world.
                        unsafe { value.as_ref() }
                            .and_then(|value| value.downcast_ref::<NSString>())
                            .ok_or(UNKNOWN)
                            .and_then(|value| parse_guest_reply(&value.to_string()))
                    } else {
                        Err(UNKNOWN)
                    };
                    let _ = send.send(result);
                });
                unsafe {
                    let world =
                        WKContentWorld::worldWithName(&NSString::from_str(GUEST_WORLD), main);
                    view.evaluateJavaScript_inFrame_inContentWorld_completionHandler(
                        &NSString::from_str(&script),
                        None,
                        &world,
                        Some(&reply),
                    );
                }
            });
            if let (Err(blocked), Some(send)) = (dispatch, send) {
                let _ = send.send(Ok(blocked));
            }
        })
        .map_err(|_| UNKNOWN)?;
    wait_reply(receive).await
}

pub(super) async fn snapshot(guest: &Webview, fence: GuestFence) -> Result<Vec<u8>, String> {
    use objc2::AnyThread;
    use objc2_app_kit::{NSBitmapImageFileType, NSBitmapImageRep, NSImage};
    use objc2_foundation::NSDictionary;

    const FAILED: &str = "sidebar_area_capture_failed";
    let (send, receive) = oneshot::channel();
    guest.with_webview(move |platform| {
        let view = unsafe { &*platform.inner().cast::<WKWebView>() };
        let mut send = Some(send);
        let dispatch = fence.dispatch(|| {
            let Some(send) = send.take() else { return };
            let send = RefCell::new(Some(send));
            let reply = RcBlock::new(move |image: *mut NSImage, _error: *mut NSError| {
                let Some(send) = send.borrow_mut().take() else { return };
                let png = unsafe { image.as_ref() }
                    .and_then(|image| image.TIFFRepresentation())
                    .and_then(|tiff| NSBitmapImageRep::initWithData(NSBitmapImageRep::alloc(), &tiff))
                    .and_then(|bitmap| unsafe {
                        bitmap.representationUsingType_properties(NSBitmapImageFileType::PNG, &NSDictionary::new())
                    })
                    .map(|data| data.to_vec())
                    .ok_or(FAILED);
                let _ = send.send(png);
            });
            unsafe { view.takeSnapshotWithConfiguration_completionHandler(None, &reply); }
        });
        if let (Err(_), Some(send)) = (dispatch, send) { let _ = send.send(Err(FAILED)); }
    }).map_err(|_| FAILED)?;
    wait_reply(receive).await
}
