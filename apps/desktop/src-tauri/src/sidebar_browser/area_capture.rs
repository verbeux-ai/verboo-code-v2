//! Snapshots scoped to the visible sidebar guest.

use super::{run_guest, GuestCommand, GuestFence, GuestValue, Page, PickerPhase, GUEST_TIMEOUT};
use base64::{engine::general_purpose::STANDARD, Engine as _};
use std::io::Cursor;
use std::time::Instant;
use tauri::Webview;

const FAILED: &str = "sidebar_area_capture_failed";
const MAX_PIXELS: u64 = 16 * 1024 * 1024;
pub(crate) const MAX_VIEWPORT_BASE64: usize = 3 * 1024 * 1024;
const MAX_IMAGE_BYTES: usize = 8 * 1024 * 1024;

#[derive(Clone, Copy, Debug, PartialEq, serde::Deserialize)]
struct Area([f64; 4]);

impl Area {
    fn valid(self) -> bool {
        let [left, top, right, bottom] = self.0;
        self.0.iter().all(|v| (0.0..=1.0).contains(v)) && left < right && top < bottom
    }

    fn pixels(self, width: u32, height: u32) -> [u32; 4] {
        let [left, top, right, bottom] = self.0;
        let (w, h) = (f64::from(width), f64::from(height));
        // Round to the nearest device pixel so CSS-to-pixel conversion preserves aligned edges.
        [
            (left * w).round() as u32,
            (top * h).round() as u32,
            (right * w).round() as u32,
            (bottom * h).round() as u32,
        ]
    }
}

pub(super) async fn capture(
    guest: Webview,
    page: Page,
    id: String,
    expected_url: String,
) -> Result<GuestValue, String> {
    let generation = page.lock().map_err(|_| FAILED)?.navigation_generation;
    let select = |phase| {
        run_guest(
            guest.clone(),
            page.clone(),
            GuestCommand::Picker {
                id: id.clone(),
                expected_url: expected_url.clone(),
                phase,
                mode: None,
            },
            None,
        )
    };
    let prepared = select(PickerPhase::Capture).await?;
    if prepared["status"] != "ready" {
        return Ok(prepared);
    }
    let bounds = serde_json::from_value::<Area>(prepared["bounds"].clone()).map_err(|_| FAILED)?;
    if !bounds.valid() {
        return Err(FAILED.into());
    }
    let fence = GuestFence {
        page: page.clone(),
        generation,
        epoch: None,
        cancels_picker: false,
        deadline: Instant::now() + GUEST_TIMEOUT,
    };
    let image = snapshot(&guest, fence).await?;
    let verified = select(PickerPhase::ValidateCapture).await?;
    if verified != prepared {
        return Ok(serde_json::json!({ "status": "changed" }));
    }
    let png = tauri::async_runtime::spawn_blocking(move || crop_png(image, bounds))
        .await
        .map_err(|_| FAILED)??;
    let state = page.lock().map_err(|_| FAILED)?;
    if state.navigation_generation != generation || !state.visible || state.loading || state.blocked
    {
        return Ok(serde_json::json!({ "status": "changed" }));
    }
    Ok(serde_json::json!({ "status": "captured", "image": png }))
}

pub(super) async fn capture_viewport(
    guest: Webview,
    page: Page,
    observation_ref: String,
    epoch: Option<u32>,
) -> Result<GuestValue, String> {
    let generation = page.lock().map_err(|_| FAILED)?.navigation_generation;
    let inspect = || {
        run_guest(
            guest.clone(),
            page.clone(),
            GuestCommand::Screenshot {
                observation_ref: observation_ref.clone(),
            },
            epoch,
        )
    };
    let prepared = inspect().await?;
    if prepared["status"] != "ready" {
        return Ok(prepared);
    }
    let image = snapshot(
        &guest,
        GuestFence {
            page: page.clone(),
            generation,
            epoch,
            cancels_picker: false,
            deadline: Instant::now() + GUEST_TIMEOUT,
        },
    )
    .await?;
    // The check covers user input, scrolling, navigation and mutation around capture.
    let verified = inspect().await?;
    if verified != prepared {
        return Ok(serde_json::json!({ "status": "stale" }));
    }
    if image.len() > MAX_VIEWPORT_BASE64 / 4 * 3 {
        return Ok(serde_json::json!({ "status": "image-too-large" }));
    }
    let dimensions = png::Decoder::new(Cursor::new(&image))
        .read_header_info()
        .map(|info| (info.width, info.height))
        .map_err(|_| FAILED)?;
    if u64::from(dimensions.0) * u64::from(dimensions.1) > MAX_PIXELS {
        return Err(FAILED.into());
    }
    let data = STANDARD.encode(image);
    let state = page.lock().map_err(|_| FAILED)?;
    if state.navigation_generation != generation
        || !state.visible
        || state.loading
        || state.blocked
        || super::blocked_agent_command(&state, epoch).is_some()
    {
        return Ok(serde_json::json!({ "status": "stale" }));
    }
    Ok(serde_json::json!({
        "status": "viewport-captured", "image": data, "width": dimensions.0, "height": dimensions.1,
        "url": prepared["url"], "title": prepared["title"],
        "viewportWidth": prepared["viewportWidth"], "viewportHeight": prepared["viewportHeight"],
    }))
}

fn crop_png(image: Vec<u8>, bounds: Area) -> Result<String, &'static str> {
    let mut decoder = png::Decoder::new(Cursor::new(image));
    decoder.set_transformations(png::Transformations::normalize_to_color8());
    let mut reader = decoder.read_info().map_err(|_| FAILED)?;
    let info = reader.info();
    if u64::from(info.width) * u64::from(info.height) > MAX_PIXELS {
        return Err(FAILED);
    }
    let mut pixels = vec![0; reader.output_buffer_size().ok_or(FAILED)?];
    let output = reader.next_frame(&mut pixels).map_err(|_| FAILED)?;
    let [left, top, right, bottom] = bounds.pixels(output.width, output.height);
    if right <= left || bottom <= top {
        return Err(FAILED);
    }
    let pixel_size = output.color_type.samples();
    let mut cropped =
        Vec::with_capacity((bottom - top) as usize * (right - left) as usize * pixel_size);
    for row in top as usize..bottom as usize {
        let start = row * output.line_size;
        cropped.extend_from_slice(
            &pixels[start + left as usize * pixel_size..start + right as usize * pixel_size],
        );
    }
    let mut image = Vec::new();
    let mut encoder = png::Encoder::new(&mut image, right - left, bottom - top);
    encoder.set_color(output.color_type);
    encoder.set_depth(output.bit_depth);
    encoder
        .write_header()
        .map_err(|_| FAILED)?
        .write_image_data(&cropped)
        .map_err(|_| FAILED)?;
    if image.len() > MAX_IMAGE_BYTES {
        return Err(FAILED);
    }
    Ok(STANDARD.encode(image))
}

#[cfg(target_os = "linux")]
async fn snapshot(guest: &Webview, fence: GuestFence) -> Result<Vec<u8>, String> {
    use gtk::{cairo::ImageSurface, gdk::pixbuf_get_from_surface};
    use webkit2gtk::{SnapshotOptions, SnapshotRegion, WebViewExt};
    let (send, receive) = tokio::sync::oneshot::channel();
    guest
        .with_webview(move |platform| {
            let mut send = Some(send);
            let dispatch = fence.dispatch(|| {
                let Some(send) = send.take() else { return };
                platform.inner().snapshot(
                    SnapshotRegion::Visible,
                    SnapshotOptions::NONE,
                    None::<&gtk::gio::Cancellable>,
                    move |result| {
                        let png = (|| {
                            let surface = ImageSurface::try_from(result.map_err(|_| FAILED)?)
                                .map_err(|_| FAILED)?;
                            let (width, height) = (surface.width(), surface.height());
                            if width <= 0
                                || height <= 0
                                || width as u64 * height as u64 > MAX_PIXELS
                            {
                                return Err(FAILED);
                            }
                            let pixbuf = pixbuf_get_from_surface(&surface, 0, 0, width, height)
                                .ok_or(FAILED)?;
                            pixbuf.save_to_bufferv("png", &[]).map_err(|_| FAILED)
                        })();
                        let _ = send.send(png);
                    },
                );
            });
            if let (Err(_), Some(send)) = (dispatch, send) {
                let _ = send.send(Err(FAILED));
            }
        })
        .map_err(|_| FAILED)?;
    super::wait_reply(receive).await
}

#[cfg(target_os = "windows")]
use super::windows_guest::snapshot;

#[cfg(target_os = "macos")]
use super::mac_guest::snapshot;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn crop_excludes_pixels_outside_the_selection() {
        let mut original = Vec::new();
        let mut encoder = png::Encoder::new(&mut original, 3, 2);
        encoder.set_color(png::ColorType::Rgb);
        let red = [250, 0, 0];
        let green = [0, 250, 0];
        let blue = [0, 0, 250];
        encoder
            .write_header()
            .unwrap()
            .write_image_data(&[red, green, blue, red, blue, green].concat())
            .unwrap();

        let encoded = crop_png(original, Area([1.0 / 3.0, 0.0, 1.0, 0.5])).unwrap();
        let image = STANDARD.decode(encoded).unwrap();
        let mut reader = png::Decoder::new(Cursor::new(image)).read_info().unwrap();
        let mut pixels = vec![0; reader.output_buffer_size().unwrap()];
        let frame = reader.next_frame(&mut pixels).unwrap();
        assert_eq!((frame.width, frame.height), (2, 1));
        assert_eq!(pixels, [green, blue].concat());
    }

    #[test]
    fn refuses_unbounded_or_empty_areas() {
        for area in [
            Area([0.0, 0.0, f64::NAN, 1.0]),
            Area([-0.1, 0.0, 1.0, 1.0]),
            Area([0.5, 0.0, 0.5, 1.0]),
            Area([0.0, 0.5, 1.0, 0.4]),
        ] {
            assert!(!area.valid());
        }
    }
}
