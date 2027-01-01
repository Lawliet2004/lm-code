//! What WKWebView offers beyond Tauri's own functions.
use base64::Engine;
use block2::RcBlock;
use objc2::{msg_send, rc::Retained, runtime::AnyObject, AnyThread};
use objc2_app_kit::{NSBitmapImageFileType, NSBitmapImageRep, NSImage};
use objc2_foundation::{NSDate, NSDictionary, NSError, NSNumber, NSObjectNSKeyValueCoding, NSObjectProtocol, NSSet, NSString};
use objc2_web_kit::{WKWebView, WKWebsiteDataTypeCookies, WKWebsiteDataTypeDiskCache, WKWebsiteDataTypeMemoryCache};
use tauri::Webview;

const MAX_SCREENSHOT_BYTES: usize = 6 * 1024 * 1024;
type Tell<T> = std::rc::Rc<std::cell::RefCell<Option<tokio::sync::oneshot::Sender<Result<T, String>>>>>;

fn tell<T>(to: &Tell<T>, value: Result<T, String>) {
    if let Some(to) = to.borrow_mut().take() {
        let _ = to.send(value);
    }
}

/// Runs `start` on the main thread and waits until it reports.
async fn ask<T: Send + 'static>(view: &Webview, start: impl FnOnce(&WKWebView, Tell<T>) + Send + 'static) -> Result<T, String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    view.with_webview(move |platform| {
        // The view outlives this call: Tauri holds it while the closure runs.
        let view = unsafe { &*platform.inner().cast::<WKWebView>() };
        start(view, std::rc::Rc::new(std::cell::RefCell::new(Some(tx))));
    })
    .map_err(|e| e.to_string())?;
    rx.await.map_err(|_| "The browser was closed.".to_string())?
}

pub async fn hard_reload(view: &Webview) -> Result<(), String> {
    ask(view, |view, to| {
        unsafe { view.reloadFromOrigin() };
        tell(&to, Ok(()));
    })
    .await
}

pub async fn open_devtools(view: &Webview) -> Result<(), String> {
    ask(view, |view, to| {
        unsafe {
            // Safari's Develop menu can attach since macOS 13.3.
            if view.respondsToSelector(objc2::sel!(setInspectable:)) {
                view.setInspectable(true);
            }
            let preferences = view.configuration().preferences();
            preferences.setValue_forKey(Some(&NSNumber::numberWithBool(true)), &NSString::from_str("developerExtrasEnabled"));
            let inspector: Option<Retained<AnyObject>> = msg_send![view, _inspector];
            match inspector {
                Some(inspector) => {
                    let _: () = msg_send![&*inspector, show];
                    tell(&to, Ok(()));
                }
                None => tell(&to, Err("Developer tools are unavailable for this page.".into())),
            }
        }
    })
    .await
}

/// Cookies and files of websites. The app's own storage lives beside them and stays.
pub async fn clear_data(view: &Webview, cookies: bool, cache: bool) -> Result<(), String> {
    ask(view, move |view, to| unsafe {
        let mut types: Vec<&NSString> = Vec::new();
        if cookies {
            types.push(WKWebsiteDataTypeCookies);
        }
        if cache {
            types.extend([WKWebsiteDataTypeDiskCache, WKWebsiteDataTypeMemoryCache]);
        }
        let store = view.configuration().websiteDataStore();
        store.removeDataOfTypes_modifiedSince_completionHandler(&NSSet::from_slice(&types), &NSDate::distantPast(), &RcBlock::new(move || tell(&to, Ok(()))));
    })
    .await
}

pub async fn screenshot(view: &Webview) -> Result<String, String> {
    let png = picture(view).await?;
    if png.len() > MAX_SCREENSHOT_BYTES {
        return Err("Screenshot is too large to attach.".into());
    }
    Ok(format!("data:image/png;base64,{}", base64::engine::general_purpose::STANDARD.encode(png)))
}
pub async fn frame(view: &Webview) -> Result<super::Frame, String> {
    super::pixels(picture(view).await?).await
}
/// What the page shows, as a PNG.
async fn picture(view: &Webview) -> Result<Vec<u8>, String> {
    ask(view, |view, to| unsafe {
        view.takeSnapshotWithConfiguration_completionHandler(None, &RcBlock::new(move |image: *mut NSImage, error: *mut NSError| {
            let result = match (image.as_ref(), error.as_ref()) {
                (Some(image), _) => encode(image),
                (None, Some(error)) => Err(format!("Could not capture screenshot: {}", error.localizedDescription())),
                (None, None) => Err("Captured screenshot was empty.".into()),
            };
            tell(&to, result);
        }));
    })
    .await
}
fn encode(image: &NSImage) -> Result<Vec<u8>, String> {
    let empty = || "Captured screenshot was empty.".to_string();
    let data = image.TIFFRepresentation().ok_or_else(empty)?;
    let bitmap = NSBitmapImageRep::initWithData(NSBitmapImageRep::alloc(), &data).ok_or_else(empty)?;
    Ok(unsafe { bitmap.representationUsingType_properties(NSBitmapImageFileType::PNG, &NSDictionary::new()) }.ok_or_else(empty)?.to_vec())
}
