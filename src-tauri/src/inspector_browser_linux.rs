//! Tauri/Wry adds Linux child webviews to the window's vertical GtkBox.
//! That is a split layout, not a positioned child: it shrinks the main view
//! and ignores child bounds. Keep the main view as an overlay's sole content
//! child, with browser views in a separate, non-measuring fixed layer.
use base64::Engine;
use gtk::prelude::*;
use tauri::{AppHandle, Manager, Webview, Window};
use webkit2gtk::{
    FaviconDatabaseExt, FindControllerExt, FindOptions, LoadEvent, SettingsExt, SnapshotOptions,
    SnapshotRegion, WebContextExt, WebInspectorExt, WebViewExt, WebsiteDataManagerExtManual,
    WebsiteDataTypes,
};

const MAX_SCREENSHOT_BYTES: usize = 6 * 1024 * 1024;
const MAX_FAVICON_BYTES: usize = 64 * 1024;
const MAX_FAVICON_DIM: i32 = 64;

const OVERLAY_NAME: &str = "lmcode-browser-overlay";
const LAYER_NAME: &str = "lmcode-browser-layer";

fn layer(window: &Window) -> Result<gtk::Fixed, String> {
    let root = window.default_vbox().map_err(|e| e.to_string())?;
    let overlay = root
        .children()
        .into_iter()
        .find(|child| child.widget_name() == OVERLAY_NAME)
        .ok_or("The browser overlay is unavailable.")?
        .downcast::<gtk::Overlay>()
        .map_err(|_| "Invalid browser overlay.")?;
    overlay
        .children()
        .into_iter()
        .find(|child| child.widget_name() == LAYER_NAME)
        .ok_or("The browser layer is unavailable.")?
        .downcast::<gtk::Fixed>()
        .map_err(|_| "Invalid browser layer.".into())
}

pub async fn prepare(app: &AppHandle, window: &Window) -> Result<(), String> {
    let main = app
        .get_webview(window.label())
        .ok_or("The application view is closed.")?;
    let window = window.clone();
    let (tx, rx) = tokio::sync::oneshot::channel();
    main.with_webview(move |platform| {
        let result = (|| {
            if layer(&window).is_ok() {
                return Ok(());
            }
            let primary = platform.inner();
            let root = window.default_vbox().map_err(|e| e.to_string())?;
            if primary.parent().as_ref() != Some(root.upcast_ref()) {
                return Err("Cannot attach the browser to this application layout.".into());
            }
            let overlay = gtk::Overlay::new();
            overlay.set_widget_name(OVERLAY_NAME);
            overlay.set_hexpand(true);
            overlay.set_vexpand(true);
            let fixed = gtk::Fixed::new();
            fixed.set_widget_name(LAYER_NAME);
            fixed.set_hexpand(true);
            fixed.set_vexpand(true);
            // GTK does not measure overlay children when their requested
            // sizes change. Reapply each browser's dimensions after the fixed
            // layer allocates, including restoration of a hidden tab.
            fixed.connect_size_allocate(|fixed, _| {
                for child in fixed.children() {
                    if !child.is_visible() {
                        continue;
                    }
                    let allocation = child.allocation();
                    child.size_allocate(&gtk::Allocation::new(
                        allocation.x(),
                        allocation.y(),
                        child.width_request().max(1),
                        child.height_request().max(1),
                    ));
                }
            });
            // Overlay children do not contribute their minimum sizes to the
            // window, so a browser can never resize the application's content.
            root.remove(&primary);
            overlay.add(&primary);
            overlay.add_overlay(&fixed);
            // The full-window positioning layer is transparent to input.
            // Browser child windows still receive input within their bounds;
            // the application receives clicks everywhere else.
            overlay.set_overlay_pass_through(&fixed, true);
            root.pack_start(&overlay, true, true, 0);
            overlay.show_all();
            Ok(())
        })();
        let _ = tx.send(result);
    })
    .map_err(|e| e.to_string())?;
    rx.await
        .map_err(|_| "The browser layout operation was cancelled.".to_string())?
}

pub async fn place(
    view: &Webview,
    window: &Window,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
) -> Result<(), String> {
    let window = window.clone();
    let (tx, rx) = tokio::sync::oneshot::channel();
    view.with_webview(move |platform| {
        let result = (|| {
            let fixed = layer(&window)?;
            let child = platform.inner();
            if child.parent().as_ref() != Some(fixed.upcast_ref()) {
                if let Some(parent) = child.parent() {
                    parent
                        .downcast::<gtk::Container>()
                        .map_err(|_| "Invalid browser parent.")?
                        .remove(&child);
                }
                child.set_hexpand(false);
                child.set_vexpand(false);
                fixed.put(&child, x.round() as i32, y.round() as i32);
            } else {
                fixed.move_(&child, x.round() as i32, y.round() as i32);
            }
            child.set_size_request(
                width.round().max(1.0) as i32,
                height.round().max(1.0) as i32,
            );
            child.show();
            let _ = child.preferred_size();
            // GtkOverlay excludes overlay children from size negotiation, so
            // a changed request alone does not always allocate a new size.
            // Apply the host allocation explicitly, as Wry does for views it
            // originally created under a GtkFixed container.
            child.size_allocate(&gtk::Allocation::new(
                x.round() as i32,
                y.round() as i32,
                width.round().max(1.0) as i32,
                height.round().max(1.0) as i32,
            ));
            fixed.queue_resize();
            fixed.check_resize();
            Ok(())
        })();
        let _ = tx.send(result);
    })
    .map_err(|e| e.to_string())?;
    rx.await
        .map_err(|_| "The browser layout operation was cancelled.".to_string())?
}

pub async fn hard_reload(view: &Webview) -> Result<(), String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    view.with_webview(move |platform| {
        platform.inner().reload_bypass_cache();
        let _ = tx.send(Ok::<(), String>(()));
    })
    .map_err(|e| e.to_string())?;
    rx.await
        .map_err(|_| "The reload operation was cancelled.".to_string())?
}

pub async fn open_devtools(view: &Webview) -> Result<(), String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    view.with_webview(move |platform| {
        let webview = platform.inner();
        let result = (|| {
            if let Some(settings) = WebViewExt::settings(&webview) {
                settings.set_enable_developer_extras(true);
            }
            let inspector = webview
                .inspector()
                .ok_or_else(|| "Developer tools are unavailable for this page.".to_string())?;
            inspector.show();
            Ok(())
        })();
        let _ = tx.send(result);
    })
    .map_err(|e| e.to_string())?;
    rx.await
        .map_err(|_| "Could not open developer tools.".to_string())?
}

pub async fn find(view: &Webview, query: String, direction: String) -> Result<(), String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    view.with_webview(move |platform| {
        let result = (|| {
            let controller = platform
                .inner()
                .find_controller()
                .ok_or_else(|| "Find on page is unavailable.".to_string())?;
            match direction.as_str() {
                "clear" => controller.search_finish(),
                "prev" => {
                    if !query.is_empty()
                        && controller.search_text().as_deref() != Some(query.as_str())
                    {
                        controller.search(
                            &query,
                            (FindOptions::CASE_INSENSITIVE | FindOptions::WRAP_AROUND).bits(),
                            1000,
                        );
                    } else {
                        controller.search_previous();
                    }
                }
                _ => {
                    if query.is_empty() {
                        controller.search_finish();
                    } else if controller.search_text().as_deref() == Some(query.as_str()) {
                        controller.search_next();
                    } else {
                        controller.search(
                            &query,
                            (FindOptions::CASE_INSENSITIVE | FindOptions::WRAP_AROUND).bits(),
                            1000,
                        );
                    }
                }
            }
            Ok(())
        })();
        let _ = tx.send(result);
    })
    .map_err(|e| e.to_string())?;
    rx.await
        .map_err(|_| "Find on page was cancelled.".to_string())?
}

pub async fn clear_data(view: &Webview, cookies: bool, cache: bool) -> Result<(), String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    view.with_webview(move |platform| {
        let mut types = WebsiteDataTypes::empty();
        if cookies {
            types |= WebsiteDataTypes::COOKIES;
        }
        if cache {
            types |= WebsiteDataTypes::DISK_CACHE | WebsiteDataTypes::MEMORY_CACHE;
        }
        let Some(manager) = platform.inner().website_data_manager() else {
            let _ = tx.send(Err("Website data storage is unavailable.".to_string()));
            return;
        };
        manager.clear(
            types,
            gtk::glib::TimeSpan(0),
            None::<&gtk::gio::Cancellable>,
            move |res| {
                let _ = tx.send(res.map_err(|e| e.to_string()));
            },
        );
    })
    .map_err(|e| e.to_string())?;
    rx.await
        .map_err(|_| "Clearing browser data was cancelled.".to_string())?
}

fn encode_image_surface_png(
    img: &mut cairo::ImageSurface,
    max_bytes: usize,
) -> Result<String, String> {
    if let Err(status) = img.status() {
        return Err(format!("Image surface is invalid: {status}"));
    }
    img.flush();
    let px_w = img.width();
    let px_h = img.height();
    if px_w <= 0 || px_h <= 0 {
        return Err("Image surface was empty.".to_string());
    }
    let stride_i32 = img.stride();
    let width = px_w as usize;
    let height = px_h as usize;
    let row_bytes = width
        .checked_mul(4)
        .ok_or_else(|| "Image surface dimensions overflowed.".to_string())?;
    if stride_i32 <= 0 {
        return Err("Image surface has invalid stride.".to_string());
    }
    let stride = stride_i32 as usize;
    if stride < row_bytes {
        return Err("Image surface stride is smaller than row width.".to_string());
    }
    let total_rgba = row_bytes
        .checked_mul(height)
        .ok_or_else(|| "Image surface buffer size overflowed.".to_string())?;
    let data = img
        .data()
        .map_err(|e| format!("Could not read image pixels: {e}"))?;
    let mut rgba = Vec::with_capacity(total_rgba);
    for y in 0..height {
        let start = y
            .checked_mul(stride)
            .ok_or_else(|| "Image row offset overflowed.".to_string())?;
        let end = start
            .checked_add(row_bytes)
            .ok_or_else(|| "Image row end overflowed.".to_string())?;
        let row = data
            .get(start..end)
            .ok_or_else(|| "Image surface buffer is truncated.".to_string())?;
        for pixel in row.as_chunks::<4>().0 {
            let packed = u32::from_ne_bytes([pixel[0], pixel[1], pixel[2], pixel[3]]);
            let a = ((packed >> 24) & 0xff) as u8;
            let (mut r, mut g, mut b) = (
                ((packed >> 16) & 0xff) as u8,
                ((packed >> 8) & 0xff) as u8,
                (packed & 0xff) as u8,
            );
            if a > 0 && a < 255 {
                let af = a as f32 / 255.0;
                r = ((r as f32 / af).round().min(255.0)) as u8;
                g = ((g as f32 / af).round().min(255.0)) as u8;
                b = ((b as f32 / af).round().min(255.0)) as u8;
            }
            rgba.extend_from_slice(&[r, g, b, a]);
        }
    }
    let mut png = Vec::new();
    use image::ImageEncoder;
    image::codecs::png::PngEncoder::new(&mut png)
        .write_image(
            &rgba,
            px_w as u32,
            px_h as u32,
            image::ExtendedColorType::Rgba8,
        )
        .map_err(|e| format!("Could not encode PNG: {e}"))?;
    if png.is_empty() {
        return Err("Encoded image was empty.".to_string());
    }
    if png.len() > max_bytes {
        return Err("Encoded image exceeded maximum size.".to_string());
    }
    let b64 = base64::engine::general_purpose::STANDARD.encode(&png);
    Ok(format!("data:image/png;base64,{b64}"))
}

fn encode_favicon_surface(surface: &cairo::Surface) -> Option<String> {
    if surface.status().is_err() {
        return None;
    }
    let src = cairo::ImageSurface::try_from(surface.clone()).ok()?;
    let src_w = src.width();
    let src_h = src.height();
    if src_w <= 0 || src_h <= 0 || src_w > 1024 || src_h > 1024 {
        return None;
    }
    let max_side = src_w.max(src_h);
    let (out_w, out_h) = if max_side > MAX_FAVICON_DIM {
        let ratio = MAX_FAVICON_DIM as f64 / max_side as f64;
        (
            ((src_w as f64 * ratio).round() as i32).clamp(1, MAX_FAVICON_DIM),
            ((src_h as f64 * ratio).round() as i32).clamp(1, MAX_FAVICON_DIM),
        )
    } else {
        (src_w, src_h)
    };
    let (dev_sx, dev_sy) = src.device_scale();
    let eff_sx = if dev_sx.is_finite() && dev_sx > 0.0 {
        dev_sx
    } else {
        1.0
    };
    let eff_sy = if dev_sy.is_finite() && dev_sy > 0.0 {
        dev_sy
    } else {
        1.0
    };
    let logical_w = src_w as f64 / eff_sx;
    let logical_h = src_h as f64 / eff_sy;
    let mut dst = cairo::ImageSurface::create(cairo::Format::ARgb32, out_w, out_h).ok()?;
    {
        let ctx = cairo::Context::new(&dst).ok()?;
        ctx.scale(out_w as f64 / logical_w, out_h as f64 / logical_h);
        ctx.set_source_surface(&src, 0.0, 0.0).ok()?;
        ctx.paint().ok()?;
    }
    encode_image_surface_png(&mut dst, MAX_FAVICON_BYTES).ok()
}

fn emit_view_favicon(app: &AppHandle, label: &str, view: &webkit2gtk::WebView) {
    if let Some(surface) = view.favicon() {
        if let Some(data_url) = encode_favicon_surface(&surface) {
            super::record_linux_favicon(app, label, &data_url);
        }
    }
}

fn fetch_db_favicon_if_missing(app: &AppHandle, label: &str, view: &webkit2gtk::WebView) {
    if let Some(surface) = view.favicon() {
        if let Some(data_url) = encode_favicon_surface(&surface) {
            super::record_linux_favicon(app, label, &data_url);
            return;
        }
    }
    let Some(uri) = view.uri().map(|u| u.to_string()) else {
        return;
    };
    if uri.is_empty() || uri == "about:blank" {
        return;
    }
    let Some(db) = view.context().and_then(|ctx| ctx.favicon_database()) else {
        return;
    };
    let app_cb = app.clone();
    let label_cb = label.to_string();
    let expected_uri = uri.clone();
    let weak_view = view.downgrade();
    db.favicon(&uri, None::<&gtk::gio::Cancellable>, move |res| {
        let Ok(surface) = res else {
            return;
        };
        let Some(live_view) = weak_view.upgrade() else {
            return;
        };
        if live_view.uri().as_deref() != Some(expected_uri.as_str()) {
            return;
        }
        if let Some(data_url) = encode_favicon_surface(&surface) {
            super::record_linux_favicon(&app_cb, &label_cb, &data_url);
        }
    });
}

/// Attach top-level WebKitGTK metadata signals (URI, load state, and real
/// favicon database updates). Runs once per browser tab webview.
pub async fn watch_metadata(app: &AppHandle, view: &Webview, label: &str) -> Result<(), String> {
    let app_handle = app.clone();
    let label = label.to_string();
    let (tx, rx) = tokio::sync::oneshot::channel();
    view.with_webview(move |platform| {
        let webview = platform.inner();

        // Enable WebKitGTK's favicon database once on this context so
        // `view.favicon()` resolves real website logos (ICO/PNG/SVG/data URLs).
        if let Some(context) = webview.context() {
            if context.favicon_database_directory().is_none() {
                if let Ok(cache_dir) = app_handle.path().app_cache_dir() {
                    let icon_dir = cache_dir.join("browser-favicons");
                    if std::fs::create_dir_all(&icon_dir).is_ok() {
                        context.set_favicon_database_directory(icon_dir.to_str());
                    }
                }
            }
            if let Some(db) = context.favicon_database() {
                let db_app = app_handle.clone();
                let db_label = label.clone();
                let weak_view = webview.downgrade();
                let db_handler = db.connect_favicon_changed(move |_db, page_uri, _icon_uri| {
                    let Some(live_view) = weak_view.upgrade() else {
                        return;
                    };
                    if live_view.uri().as_deref() == Some(page_uri) {
                        fetch_db_favicon_if_missing(&db_app, &db_label, &live_view);
                    }
                });
                let db_for_destroy = db.clone();
                let db_handler_slot = std::cell::RefCell::new(Some(db_handler));
                webview.connect_destroy(move |_| {
                    if let Some(id) = db_handler_slot.borrow_mut().take() {
                        db_for_destroy.disconnect(id);
                    }
                });
            }
        }

        // Main-frame URI (covers redirects, back/forward, and SPA pushState).
        let uri_app = app_handle.clone();
        let uri_label = label.clone();
        webview.connect_uri_notify(move |wv| {
            if let Some(uri) = wv.uri() {
                super::record_linux_url(&uri_app, &uri_label, uri.as_str(), None);
                emit_view_favicon(&uri_app, &uri_label, wv);
            }
        });

        // Main-frame load lifecycle.
        let load_app = app_handle.clone();
        let load_label = label.clone();
        webview.connect_load_changed(move |wv, event| {
            let loading = !matches!(event, LoadEvent::Finished);
            if let Some(uri) = wv.uri() {
                super::record_linux_url(&load_app, &load_label, uri.as_str(), Some(loading));
            } else {
                super::record_linux_loading(&load_app, &load_label, loading);
            }
            if let Some(title) = wv.title() {
                super::record_linux_title(&load_app, &load_label, title.as_str());
            }
            if matches!(event, LoadEvent::Finished) {
                fetch_db_favicon_if_missing(&load_app, &load_label, wv);
            }
        });

        // Real favicon surface updates from WebKitGTK.
        let icon_app = app_handle.clone();
        let icon_label = label.clone();
        webview.connect_favicon_notify(move |wv| {
            emit_view_favicon(&icon_app, &icon_label, wv);
        });

        // Sync any already-present metadata immediately.
        if let Some(uri) = webview.uri() {
            super::record_linux_url(
                &app_handle,
                &label,
                uri.as_str(),
                Some(webview.is_loading()),
            );
        }
        if let Some(title) = webview.title() {
            super::record_linux_title(&app_handle, &label, title.as_str());
        }
        fetch_db_favicon_if_missing(&app_handle, &label, &webview);

        let _ = tx.send(Ok::<(), String>(()));
    })
    .map_err(|e| e.to_string())?;
    rx.await
        .map_err(|_| "Could not attach browser metadata watchers.".to_string())?
}

/// Takes a picture of what the page shows and hands it to `finish`.
async fn snapshot<T: Send + 'static>(view: &Webview, finish: impl FnOnce(cairo::ImageSurface) -> Result<T, String> + Send + 'static) -> Result<T, String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    view.with_webview(move |platform| {
        let webview = platform.inner();
        let width = webview.allocated_width().max(1);
        let height = webview.allocated_height().max(1);
        let scale = webview.scale_factor().max(1);
        webview.snapshot(
            SnapshotRegion::Visible,
            SnapshotOptions::NONE,
            None::<&gtk::gio::Cancellable>,
            move |res| {
                let encoded = (|| {
                    let surface = res.map_err(|e| format!("Could not capture screenshot: {e}"))?;
                    let px_w = width.saturating_mul(scale).min(4096);
                    let px_h = height.saturating_mul(scale).min(4096);
                    let img = cairo::ImageSurface::create(cairo::Format::ARgb32, px_w, px_h)
                        .map_err(|e| format!("Could not allocate screenshot buffer: {e}"))?;
                    {
                        let ctx = cairo::Context::new(&img)
                            .map_err(|e| format!("Could not create screenshot context: {e}"))?;
                        ctx.scale(scale as f64, scale as f64);
                        ctx.set_source_surface(&surface, 0.0, 0.0)
                            .map_err(|e| format!("Could not copy screenshot surface: {e}"))?;
                        ctx.paint()
                            .map_err(|e| format!("Could not render screenshot: {e}"))?;
                    }
                    finish(img)
                })();
                let _ = tx.send(encoded);
            },
        );
    })
    .map_err(|e| e.to_string())?;
    rx.await
        .map_err(|_| "Screenshot capture was cancelled.".to_string())?
}

pub async fn screenshot(view: &Webview) -> Result<String, String> {
    snapshot(view, |mut img| {
        encode_image_surface_png(&mut img, MAX_SCREENSHOT_BYTES).map_err(|e| {
            if e.contains("maximum size") {
                "Screenshot is too large to attach.".to_string()
            } else if e.contains("empty") {
                "Captured screenshot was empty.".to_string()
            } else {
                format!("Could not capture screenshot: {e}")
            }
        })
    })
    .await
}

/// The same picture as plain pixels, which is quick enough for a video.
pub async fn frame(view: &Webview) -> Result<super::Frame, String> {
    snapshot(view, |mut img| {
        let (width, height, stride) = (img.width() as usize, img.height() as usize, img.stride() as usize);
        img.flush();
        let data = img.data().map_err(|e| format!("Could not read the picture: {e}"))?;
        let pixels = if stride == width * 4 { data.to_vec() } else { data.chunks(stride).flat_map(|row| &row[..width * 4]).copied().collect() };
        Ok(super::Frame { width, height, pixels })
    })
    .await
}
