// The keyboard's launch keys (calculator, mail, media player, file browser):
// WebView2 keeps them while it has the focus, so Windows never opens their
// app (MicrosoftEdge/WebView2Feedback#2996). They are given back as the
// WM_APPCOMMAND Windows itself makes from them.

use webview2_com::AcceleratorKeyPressedEventHandler;
use webview2_com::Microsoft::Web::WebView2::Win32::{
    COREWEBVIEW2_KEY_EVENT_KIND, COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN,
    COREWEBVIEW2_KEY_EVENT_KIND_SYSTEM_KEY_DOWN, COREWEBVIEW2_PHYSICAL_KEY_STATUS,
};
use windows::Win32::Foundation::{HWND, LPARAM, WPARAM};
use windows::Win32::UI::WindowsAndMessaging::{DefWindowProcW, WM_APPCOMMAND};

// VK_LAUNCH_MAIL, VK_LAUNCH_MEDIA_SELECT, VK_LAUNCH_APP1 and VK_LAUNCH_APP2
// are in the same order as their APPCOMMAND_LAUNCH_* commands
const VK_LAUNCH_MAIL: u32 = 0xB4;
const VK_LAUNCH_APP2: u32 = 0xB7;
const APPCOMMAND_LAUNCH_MAIL: u32 = 15;

fn app_command_for(virtual_key: u32) -> Option<u32> {
    (VK_LAUNCH_MAIL..=VK_LAUNCH_APP2)
        .contains(&virtual_key)
        .then(|| virtual_key - VK_LAUNCH_MAIL + APPCOMMAND_LAUNCH_MAIL)
}

pub fn pass_to_windows(window: &tauri::WebviewWindow) {
    let Ok(hwnd) = window.hwnd() else { return };
    // The window outlives its webview, and the handler runs on its thread
    let hwnd = hwnd.0 as isize;
    let attached = window.with_webview(move |webview| {
        let handler = AcceleratorKeyPressedEventHandler::create(Box::new(move |_, args| {
            let Some(args) = args else { return Ok(()) };
            let mut key = 0u32;
            unsafe { args.VirtualKey(&mut key)? };
            let Some(command) = app_command_for(key) else {
                return Ok(());
            };
            let mut kind = COREWEBVIEW2_KEY_EVENT_KIND::default();
            let mut status = COREWEBVIEW2_PHYSICAL_KEY_STATUS::default();
            unsafe {
                args.KeyEventKind(&mut kind)?;
                args.PhysicalKeyStatus(&mut status)?;
                args.SetHandled(true)?;
            }
            let down = kind == COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN
                || kind == COREWEBVIEW2_KEY_EVENT_KIND_SYSTEM_KEY_DOWN;
            // Holding the key opens the app once
            if down && !status.WasKeyDown.as_bool() {
                let hwnd = HWND(hwnd as *mut _);
                unsafe {
                    DefWindowProcW(
                        hwnd,
                        WM_APPCOMMAND,
                        WPARAM(hwnd.0 as usize),
                        LPARAM((command << 16) as isize),
                    );
                }
            }
            Ok(())
        }));
        let mut token = 0;
        if let Err(e) = unsafe {
            webview
                .controller()
                .add_AcceleratorKeyPressed(&handler, &mut token)
        } {
            eprintln!("[launch-keys] not available: {e}");
        }
    });
    if let Err(e) = attached {
        eprintln!("[launch-keys] no webview: {e}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn maps_only_the_launch_keys() {
        assert_eq!(app_command_for(0xB4), Some(15)); // mail
        assert_eq!(app_command_for(0xB5), Some(16)); // media player
        assert_eq!(app_command_for(0xB6), Some(17)); // app 1
        assert_eq!(app_command_for(0xB7), Some(18)); // app 2 (calculator)
        assert_eq!(app_command_for(0xB3), None); // media play / pause
        assert_eq!(app_command_for(0xBA), None); // ;
    }
}
