use std::error::Error;
use tao::{
    dpi::{LogicalSize, PhysicalPosition, PhysicalSize},
    event_loop::EventLoop,
    platform::windows::{MonitorHandleExtWindows, WindowBuilderExtWindows},
    window::{Window, WindowBuilder, WindowId},
};
use windows_sys::Win32::Graphics::Gdi::{GetMonitorInfoW, MONITORINFO};
use wry::{
    NewWindowResponse, PermissionResponse, WebContext, WebView, WebViewBuilder,
    WebViewBuilderExtWindows,
};

use crate::{HostEvent, assets, bridge};

const SPLASH_W: f64 = 460.0;
const SPLASH_H: f64 = 300.0;

pub struct SplashScreen {
    // Drop the WebView before its parent Window.
    view: WebView,
    window: Window,
}

fn center_splash(window: &Window) {
    let Some(screen) = window.primary_monitor() else {
        return;
    };
    let mut info = MONITORINFO {
        cbSize: std::mem::size_of::<MONITORINFO>() as u32,
        ..Default::default()
    };
    // SAFETY: Tao supplies a valid HMONITOR and info is a writable MONITORINFO.
    if unsafe { GetMonitorInfoW(screen.hmonitor() as _, &mut info) } == 0 {
        return;
    }
    let work = info.rcWork;
    let ww = (work.right - work.left).max(1) as u32;
    let wh = (work.bottom - work.top).max(1) as u32;
    let scale = screen.scale_factor();
    let desired: PhysicalSize<u32> = LogicalSize::new(SPLASH_W, SPLASH_H).to_physical(scale);
    let w = desired.width.min(ww).max(1);
    let h = desired.height.min(wh).max(1);
    window.set_inner_size(PhysicalSize::new(w, h));
    window.set_outer_position(PhysicalPosition::new(
        work.left + (ww.saturating_sub(w) / 2) as i32,
        work.top + (wh.saturating_sub(h) / 2) as i32,
    ));
}

impl SplashScreen {
    pub fn new(
        events: &EventLoop<HostEvent>,
        context: &mut WebContext,
        version: &str,
    ) -> Result<Self, Box<dyn Error>> {
        let window = WindowBuilder::new()
            .with_title("Isotopia")
            .with_inner_size(LogicalSize::new(SPLASH_W, SPLASH_H))
            .with_decorations(false)
            .with_resizable(false)
            .with_undecorated_shadow(true)
            .with_skip_taskbar(true)
            .with_visible(false)
            .build(events)?;
        center_splash(&window);

        let view = WebViewBuilder::new_with_web_context(context)
            .with_https_scheme(true)
            .with_custom_protocol("isotopia".into(), |_, req| assets::serve(req))
            .with_url(assets::SPLASH)
            .with_navigation_handler(|url| assets::is_splash_url(&url))
            .with_new_window_req_handler(|_, _| NewWindowResponse::Deny)
            .with_background_color((15, 23, 21, 255))
            .with_devtools(false)
            .with_browser_accelerator_keys(false)
            .with_general_autofill_enabled(false)
            .with_autoplay(false)
            .with_additional_browser_args("")
            .with_permission_handler(|_| PermissionResponse::Deny)
            .build(&window)
            .map_err(|e| {
                format!(
                    "无法创建启动画面。请更新 WebView2 运行时。\nCannot initialize splash WebView2 {version}.\n\n{e}"
                )
            })?;

        Ok(Self { view, window })
    }

    pub fn id(&self) -> WindowId {
        self.window.id()
    }

    pub fn show(&self) {
        self.window.set_visible(true);
    }

    pub fn set_progress(&self, percent: u8, stage: &str) {
        let clamped = percent.min(100);
        let stage_json = bridge::json_string(stage);
        let script = format!(
            "(() => {{\
                const s = document.getElementById('stage');\
                const p = document.getElementById('pct');\
                const b = document.getElementById('bar');\
                const t = document.querySelector('.track');\
                if (s) s.textContent = {stage_json};\
                if (p) p.textContent = '{clamped}%';\
                if (b) b.style.width = '{clamped}%';\
                if (t) t.setAttribute('aria-valuenow', '{clamped}');\
            }})();"
        );
        let _ = self.view.evaluate_script(&script);
    }

    pub fn begin_fade(&self) {
        let _ = self.view.evaluate_script(
            "if (document.body) { document.body.classList.add('closing'); }",
        );
    }
}
