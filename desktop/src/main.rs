#![cfg_attr(not(feature = "smoke"), windows_subsystem = "windows")]

mod assets;
#[cfg(feature = "smoke")]
mod smoke;

use std::{env, error::Error, fs, io, path::PathBuf, process::ExitCode};
use tao::{
    dpi::{LogicalSize, PhysicalPosition, PhysicalSize},
    event::{Event, WindowEvent},
    event_loop::{ControlFlow, EventLoopBuilder, EventLoopProxy},
    platform::{
        run_return::EventLoopExtRunReturn,
        windows::{IconExtWindows, MonitorHandleExtWindows, WindowBuilderExtWindows},
    },
    window::{Fullscreen, Icon, Window, WindowBuilder},
};
use webview2_com::{
    ContainsFullScreenElementChangedEventHandler, DownloadStartingEventHandler,
    Microsoft::Web::WebView2::Win32::{
        COREWEBVIEW2_PROCESS_FAILED_KIND,
        COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED,
        COREWEBVIEW2_PROCESS_FAILED_KIND_FRAME_RENDER_PROCESS_EXITED,
        COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED,
        COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_UNRESPONSIVE, ICoreWebView2_4,
        ICoreWebView2ProcessFailedEventArgs2,
    },
    ProcessFailedEventHandler,
};
use windows_core::Interface;
use windows_sys::Win32::Graphics::Gdi::{GetMonitorInfoW, MONITORINFO};
use wry::{
    NewWindowResponse, PermissionKind, PermissionResponse, WebContext, WebView, WebViewBuilder,
    WebViewBuilderExtWindows, WebViewExtWindows,
};

enum HostEvent {
    Fullscreen(bool),
    RecoverRender(String),
    Crashed,
    #[cfg(feature = "smoke")]
    Probe(smoke::Result),
}

fn process_failed_kind_name(kind: COREWEBVIEW2_PROCESS_FAILED_KIND) -> &'static str {
    match kind {
        COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED => "browser_process_exited",
        COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED => "render_process_exited",
        COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_UNRESPONSIVE => {
            "render_process_unresponsive"
        }
        COREWEBVIEW2_PROCESS_FAILED_KIND_FRAME_RENDER_PROCESS_EXITED => {
            "frame_render_process_exited"
        }
        _ => "other_process_failed",
    }
}

fn main() -> ExitCode {
    match run() {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            show_error(&error.to_string());
            ExitCode::FAILURE
        }
    }
}

#[cfg(not(feature = "smoke"))]
fn show_error(message: &str) {
    use windows_sys::Win32::UI::WindowsAndMessaging::{MB_ICONERROR, MB_OK, MessageBoxW};
    let text: Vec<_> = message.encode_utf16().chain([0]).collect();
    // SAFETY: both strings are NUL-terminated UTF-16, valid throughout this call.
    unsafe {
        MessageBoxW(
            std::ptr::null_mut(),
            text.as_ptr(),
            windows_sys::w!("Isotopia"),
            MB_OK | MB_ICONERROR,
        );
    }
}

#[cfg(feature = "smoke")]
fn show_error(message: &str) {
    eprintln!("{message}");
}

/// Bound the initial client area using the monitor's actual work area, its
/// current DPI and the measured non-client border, including the title bar.
fn fit_window(window: &Window) {
    let Some(screen) = window.primary_monitor() else {
        return;
    };
    let mut info = MONITORINFO {
        cbSize: std::mem::size_of::<MONITORINFO>() as u32,
        ..Default::default()
    };
    // SAFETY: Tao supplies the monitor handle, and info is a writable MONITORINFO.
    if unsafe { GetMonitorInfoW(screen.hmonitor() as _, &mut info) } == 0 {
        return;
    }
    let work = info.rcWork;
    let ww = (work.right - work.left).max(1) as u32;
    let wh = (work.bottom - work.top).max(1) as u32;
    let inner = window.inner_size();
    let outer = window.outer_size();
    let border_w = outer.width.saturating_sub(inner.width);
    let border_h = outer.height.saturating_sub(inner.height);
    let scale = screen.scale_factor();
    let desired: PhysicalSize<u32> = LogicalSize::new(1200., 800.).to_physical(scale);
    let w = desired.width.min(ww.saturating_sub(border_w + 28)).max(1);
    let h = desired.height.min(wh.saturating_sub(border_h + 28)).max(1);
    let minimum: PhysicalSize<u32> = LogicalSize::new(360., 400.).to_physical(scale);
    window.set_min_inner_size(Some(PhysicalSize::new(
        minimum.width.min(w),
        minimum.height.min(h),
    )));
    window.set_inner_size(PhysicalSize::new(w, h));
    window.set_outer_position(PhysicalPosition::new(
        work.left + (ww.saturating_sub(w + border_w) / 2) as i32,
        work.top + (wh.saturating_sub(h + border_h) / 2) as i32,
    ));
}

fn attach_events(view: &WebView, proxy: EventLoopProxy<HostEvent>) -> windows_core::Result<()> {
    let core = view.webview();
    let full_proxy = proxy.clone();
    let mut token = 0;
    // SAFETY: handlers run and are retained by this WebView2 instance on its
    // owning STA. Queue window changes to avoid re-entering the COM callbacks.
    unsafe {
        core.add_ContainsFullScreenElementChanged(
            &ContainsFullScreenElementChangedEventHandler::create(Box::new(move |sender, _| {
                if let Some(sender) = sender {
                    let mut state = windows_core::BOOL::default();
                    sender.ContainsFullScreenElement(&mut state)?;
                    let _ = full_proxy.send_event(HostEvent::Fullscreen(state.as_bool()));
                }
                Ok(())
            })),
            &mut token,
        )?;
        core.add_ProcessFailed(
            &ProcessFailedEventHandler::create(Box::new(move |_, args| {
                if let Some(args) = args {
                    let mut kind = Default::default();
                    args.ProcessFailedKind(&mut kind)?;
                    let mut detail = format!(
                        "kind={} ({})",
                        process_failed_kind_name(kind),
                        kind.0
                    );
                    if let Ok(args2) = args.cast::<ICoreWebView2ProcessFailedEventArgs2>() {
                        let mut reason = Default::default();
                        let mut exit_code = 0i32;
                        if args2.Reason(&mut reason).is_ok() {
                            detail.push_str(&format!(", reason={}", reason.0));
                        }
                        if args2.ExitCode(&mut exit_code).is_ok() {
                            detail.push_str(&format!(", exit_code={exit_code}"));
                        }
                    }
                    if kind == COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED {
                        eprintln!("WebView2 fatal process failure: {detail}");
                        let _ = proxy.send_event(HostEvent::Crashed);
                    } else if matches!(
                        kind,
                        COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED
                            | COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_UNRESPONSIVE
                            | COREWEBVIEW2_PROCESS_FAILED_KIND_FRAME_RENDER_PROCESS_EXITED
                    ) {
                        eprintln!("WebView2 render process failure: {detail}");
                        let _ = proxy.send_event(HostEvent::RecoverRender(detail));
                    } else {
                        eprintln!("WebView2 auxiliary process failure: {detail}");
                    }
                }
                Ok(())
            })),
            &mut token,
        )?;
        // Wry marks downloads handled, suppressing Edge's native progress and
        // error UI. Restore this UI for allowed exports. Never clear Cancel.
        core.cast::<ICoreWebView2_4>()?.add_DownloadStarting(
            &DownloadStartingEventHandler::create(Box::new(|_, args| {
                if let Some(args) = args {
                    args.SetHandled(false)?;
                }
                Ok(())
            })),
            &mut token,
        )?;
    }
    Ok(())
}

fn run() -> Result<(), Box<dyn Error>> {
    let version = wry::webview_version().map_err(|e| format!(
        "无法启动，请安装或修复 Microsoft Edge WebView2 运行时。\nInstall or repair Microsoft Edge WebView2 Runtime.\n\n{e}"
    ))?;
    let profile = env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
        .ok_or("无法定位本地用户数据目录。 LOCALAPPDATA is unavailable.")?
        .join("Isotopia")
        .join(if cfg!(feature = "smoke") {
            "Smoke"
        } else {
            "WebView2"
        });
    fs::create_dir_all(&profile).map_err(|e| {
        io::Error::new(
            e.kind(),
            format!("无法创建本地用户数据目录。\n{}\n{e}", profile.display()),
        )
    })?;
    let mut context = WebContext::new(Some(profile));
    let mut events = EventLoopBuilder::<HostEvent>::with_user_event().build();
    let window = WindowBuilder::new()
        .with_title("Isotopia")
        .with_inner_size(LogicalSize::new(1200., 800.))
        .with_visible(false)
        .with_resizable(true)
        .with_window_icon(Some(Icon::from_resource(
            32512,
            Some(PhysicalSize::new(32, 32)),
        )?))
        .with_taskbar_icon(Some(Icon::from_resource(
            32512,
            Some(PhysicalSize::new(64, 64)),
        )?))
        .build(&events)?;
    fit_window(&window);

    let builder = WebViewBuilder::new_with_web_context(&mut context)
        .with_https_scheme(true)
        .with_custom_protocol("isotopia".into(), |_, req| assets::serve(req))
        .with_url(assets::HOME)
        .with_navigation_handler(|url| assets::internal(&url))
        .with_new_window_req_handler(|_, _| NewWindowResponse::Deny)
        .with_download_started_handler(|url, path| assets::download_allowed(&url, path))
        .with_general_autofill_enabled(false)
        .with_browser_accelerator_keys(false)
        .with_devtools(false)
        .with_autoplay(false)
        // Keep the runtime's security features, including SmartScreen, intact.
        .with_additional_browser_args("")
        .with_permission_handler(|kind| match kind {
            // Standard user-selected files and user-initiated Clipboard.write
            // do not need broad file or clipboard read permissions.
            PermissionKind::AutomaticDownloads => PermissionResponse::Default,
            _ => PermissionResponse::Deny,
        });
    #[cfg(feature = "smoke")]
    let builder = smoke::install(builder, events.create_proxy());
    let view = builder.build(&window).map_err(|e| {
        format!(
            "无法创建窗口。请更新 WebView2 运行时。\nCannot initialize WebView2 {version}.\n\n{e}"
        )
    })?;
    attach_events(&view, events.create_proxy())?;
    window.set_visible(true);
    let _ = view.focus();
    #[cfg(feature = "smoke")]
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(25);
    let mut render_recoveries: Vec<std::time::Instant> = Vec::new();
    let code = events.run_return(|event, _, flow| {
        *flow = ControlFlow::Wait;
        #[cfg(feature = "smoke")]
        {
            *flow = ControlFlow::WaitUntil(deadline);
            if std::time::Instant::now() >= deadline {
                *flow = ControlFlow::ExitWithCode(3);
                return;
            }
        }
        match event {
            Event::WindowEvent {
                event: WindowEvent::CloseRequested,
                ..
            } => {
                *flow = ControlFlow::ExitWithCode(if cfg!(feature = "smoke") { 2 } else { 0 });
            }
            Event::UserEvent(HostEvent::Fullscreen(enabled)) => {
                window.set_fullscreen(enabled.then_some(Fullscreen::Borderless(None)));
            }
            Event::UserEvent(HostEvent::RecoverRender(detail)) => {
                let now = std::time::Instant::now();
                render_recoveries
                    .retain(|t| now.duration_since(*t) < std::time::Duration::from_secs(30));
                if render_recoveries.len() >= 3 {
                    eprintln!(
                        "WebView2 render process failed repeatedly ({detail}); aborting recovery."
                    );
                    *flow = ControlFlow::ExitWithCode(1);
                    return;
                }
                render_recoveries.push(now);
                eprintln!("Reloading WebView2 after render failure ({detail})...");
                if let Err(err) = view.reload().or_else(|_| view.load_url(assets::HOME)) {
                    eprintln!("WebView2 reload failed ({err}); exiting.");
                    *flow = ControlFlow::ExitWithCode(1);
                }
            }
            Event::UserEvent(HostEvent::Crashed) => *flow = ControlFlow::ExitWithCode(1),
            #[cfg(feature = "smoke")]
            Event::UserEvent(HostEvent::Probe(status)) => {
                println!("WebView2 {version} / {status:?}");
                *flow = ControlFlow::ExitWithCode(if status == smoke::Result::Failed {
                    4
                } else {
                    0
                });
            }
            _ => {}
        }
    });
    drop(view);
    match code {
        0 => Ok(()),
        2 => Err("Window closed before smoke completed".into()),
        3 => Err("Smoke timed out waiting for the rendered surface".into()),
        4 => Err("Smoke reported an error".into()),
        _ => Err("WebView2 意外退出，请重新启动 Isotopia。\nWebView2 stopped unexpectedly. Reopen Isotopia.".into()),
    }
}
