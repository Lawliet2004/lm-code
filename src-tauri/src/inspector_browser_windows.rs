//! What WebView2 offers beyond Tauri's own functions.
use base64::Engine;
use tauri::{webview::PlatformWebview, Webview};
use webview2_com::{
    CapturePreviewCompletedHandler, ClearBrowsingDataCompletedHandler,
    Microsoft::Web::WebView2::Win32::{
        ICoreWebView2, ICoreWebView2Profile2, ICoreWebView2_13, COREWEBVIEW2_BROWSING_DATA_KINDS, COREWEBVIEW2_BROWSING_DATA_KINDS_COOKIES,
        COREWEBVIEW2_BROWSING_DATA_KINDS_DISK_CACHE, COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_PNG,
    },
};
use windows_webview::{
    core::{Interface, HSTRING},
    Win32::System::Com::{IStream, StructuredStorage::CreateStreamOnHGlobal, STREAM_SEEK_SET},
};

const MAX_SCREENSHOT_BYTES: usize = 6 * 1024 * 1024;
type Tell<T> = std::rc::Rc<std::cell::RefCell<Option<tokio::sync::oneshot::Sender<Result<T, String>>>>>;

fn core(platform: &PlatformWebview) -> windows_webview::core::Result<ICoreWebView2> {
    unsafe { platform.controller().CoreWebView2() }
}
fn tell<T>(to: &Tell<T>, value: Result<T, String>) {
    if let Some(to) = to.borrow_mut().take() {
        let _ = to.send(value);
    }
}

/// Runs `start` on the view's own thread and waits until it reports.
async fn ask<T: Send + 'static>(view: &Webview, start: impl FnOnce(ICoreWebView2, Tell<T>) -> windows_webview::core::Result<()> + Send + 'static) -> Result<T, String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    view.with_webview(move |platform| {
        let to: Tell<T> = std::rc::Rc::new(std::cell::RefCell::new(Some(tx)));
        if let Err(error) = core(&platform).and_then(|view| start(view, to.clone())) {
            tell(&to, Err(error.message()));
        }
    })
    .map_err(|e| e.to_string())?;
    rx.await.map_err(|_| "The browser was closed.".to_string())?
}

pub async fn hard_reload(view: &Webview) -> Result<(), String> {
    ask(view, |view, to| {
        unsafe { view.CallDevToolsProtocolMethod(&HSTRING::from("Page.reload"), &HSTRING::from(r#"{"ignoreCache":true}"#), None)? };
        tell(&to, Ok(()));
        Ok(())
    })
    .await
}

pub async fn open_devtools(view: &Webview) -> Result<(), String> {
    ask(view, |view, to| {
        unsafe {
            view.Settings()?.SetAreDevToolsEnabled(true)?;
            view.OpenDevToolsWindow()?;
        }
        tell(&to, Ok(()));
        Ok(())
    })
    .await
}

/// Cookies and files of websites. The app's own storage lives beside them and stays.
pub async fn clear_data(view: &Webview, cookies: bool, cache: bool) -> Result<(), String> {
    ask(view, move |view, to| {
        let mut kinds = COREWEBVIEW2_BROWSING_DATA_KINDS(0);
        if cookies {
            kinds |= COREWEBVIEW2_BROWSING_DATA_KINDS_COOKIES;
        }
        if cache {
            kinds |= COREWEBVIEW2_BROWSING_DATA_KINDS_DISK_CACHE;
        }
        unsafe {
            let profile: ICoreWebView2Profile2 = view.cast::<ICoreWebView2_13>()?.Profile()?.cast()?;
            profile.ClearBrowsingData(kinds, &ClearBrowsingDataCompletedHandler::create(Box::new(move |result| {
                tell(&to, result.map_err(|e| e.message()));
                Ok(())
            })))
        }
    })
    .await
}

pub async fn screenshot(view: &Webview) -> Result<String, String> {
    picture(view).await.and_then(encode)
}
pub async fn frame(view: &Webview) -> Result<super::Frame, String> {
    super::pixels(picture(view).await?).await
}
/// What the page shows, as a PNG.
async fn picture(view: &Webview) -> Result<Vec<u8>, String> {
    ask(view, |view, to| unsafe {
        let stream = CreateStreamOnHGlobal(Default::default(), true)?;
        let kept = stream.clone();
        view.CapturePreview(COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_PNG, &stream, &CapturePreviewCompletedHandler::create(Box::new(move |result| {
            tell(&to, result.and_then(|()| read(&kept)).map_err(|e| format!("Could not capture screenshot: {}", e.message())));
            Ok(())
        })))
    })
    .await
}
fn read(stream: &IStream) -> windows_webview::core::Result<Vec<u8>> {
    let mut bytes = Vec::new();
    let mut part = vec![0u8; 64 * 1024];
    unsafe { stream.Seek(0, STREAM_SEEK_SET, None)? };
    loop {
        let mut count = 0u32;
        unsafe { stream.Read(part.as_mut_ptr().cast(), part.len() as u32, Some(&mut count)).ok()? };
        if count == 0 || bytes.len() > 16 * MAX_SCREENSHOT_BYTES {
            return Ok(bytes);
        }
        bytes.extend_from_slice(&part[..count as usize]);
    }
}
fn encode(png: Vec<u8>) -> Result<String, String> {
    if png.is_empty() {
        return Err("Captured screenshot was empty.".into());
    }
    if png.len() > MAX_SCREENSHOT_BYTES {
        return Err("Screenshot is too large to attach.".into());
    }
    Ok(format!("data:image/png;base64,{}", base64::engine::general_purpose::STANDARD.encode(png)))
}
