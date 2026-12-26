#![cfg_attr(not(feature = "smoke"), windows_subsystem = "windows")]

mod assets;
mod bridge;
#[cfg(feature = "smoke")]
mod smoke;
mod splash;

use std::{
    env,
    error::Error,
    fs, io,
    path::PathBuf,
    process::ExitCode,
    time::{Duration, Instant},
};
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

const SPLASH_FAILSAFE: Duration = Duration::from_secs(5);
const SPLASH_FADE: Duration = Duration::from_millis(180);

pub enum HostEvent {
    AppReady,
    AppProgress {
        percent: u8,
        stage: String,
    },
    WindowDrag,
    WindowMinimize,
    WindowToggleMaximize,
    WindowClose,
    WindowQueryState,
    KnotInfoFetch {
        request_id: String,
        knot_id: String,
    },
    KnotInfoResult {
        request_id: String,
        knot_id: String,
        ok: bool,
        html: Option<String>,
        error: Option<String>,
    },
    ExternalOpen {
        target: bridge::ExternalTarget,
        knot_id: String,
    },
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
/// current DPI and any non-client border (0 for frameless windows).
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

fn current_window_state(window: &Window) -> (bool, bool) {
    (window.is_maximized(), window.fullscreen().is_some())
}

#[allow(clippy::too_many_arguments)]
fn reveal_main(
    main_window: &Window,
    main_view: &WebView,
    splash: &Option<splash::SplashScreen>,
    revealed: &mut bool,
    splash_closing: &mut bool,
    splash_drop_at: &mut Option<Instant>,
    last_window_state: &mut (bool, bool),
) {
    if *revealed {
        return;
    }
    *revealed = true;
    *splash_closing = true;
    if let Some(s) = splash {
        s.set_progress(100, "Ready");
    }
    main_window.set_visible(true);
    let _ = main_view.focus();
    *last_window_state = current_window_state(main_window);
    bridge::emit_window_state(main_view, last_window_state.0, last_window_state.1);
    if let Some(s) = splash {
        s.begin_fade();
        *splash_drop_at = Some(Instant::now() + SPLASH_FADE);
    }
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

    let mut splash = Some(splash::SplashScreen::new(&events, &mut context, &version)?);
    let mut splash_id = splash.as_ref().map(splash::SplashScreen::id);
    if let Some(ref s) = splash {
        s.show();
        s.set_progress(25, "Initializing WebView2 runtime…");
    }

    let main_window = WindowBuilder::new()
        .with_title("Isotopia")
        .with_inner_size(LogicalSize::new(1200., 800.))
        .with_decorations(false)
        .with_resizable(true)
        .with_undecorated_shadow(true)
        .with_visible(false)
        .with_window_icon(Some(Icon::from_resource(
            32512,
            Some(PhysicalSize::new(32, 32)),
        )?))
        .with_taskbar_icon(Some(Icon::from_resource(
            32512,
            Some(PhysicalSize::new(64, 64)),
        )?))
        .build(&events)?;
    fit_window(&main_window);
    let main_id = main_window.id();

    let builder = WebViewBuilder::new_with_web_context(&mut context)
        .with_https_scheme(true)
        .with_custom_protocol("isotopia".into(), |_, req| assets::serve(req))
        .with_url(assets::HOME)
        .with_navigation_handler(|url| assets::internal(&url))
        .with_new_window_req_handler(|_, _| NewWindowResponse::Deny)
        .with_download_started_handler(|url, path| assets::download_allowed(&url, path))
        .with_background_color((15, 23, 21, 255))
        .with_initialization_script("window.__ISOTOPIA_DESKTOP__ = true;")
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
    let builder = bridge::install_ipc(builder, events.create_proxy());
    #[cfg(feature = "smoke")]
    let builder = smoke::install(builder);
    let main_view = builder.build(&main_window).map_err(|e| {
        format!(
            "无法创建窗口。请更新 WebView2 运行时。\nCannot initialize WebView2 {version}.\n\n{e}"
        )
    })?;
    attach_events(&main_view, events.create_proxy())?;

    if let Some(ref s) = splash {
        s.set_progress(55, "Loading studio bundle…");
    }

    let ipc_proxy = events.create_proxy();
    #[cfg(feature = "smoke")]
    let smoke_deadline = Instant::now() + Duration::from_secs(25);
    let reveal_deadline = Instant::now() + SPLASH_FAILSAFE;
    let mut revealed = false;
    let mut splash_closing = false;
    let mut splash_drop_at: Option<Instant> = None;
    let mut last_window_state = current_window_state(&main_window);
    let mut render_recoveries: Vec<Instant> = Vec::new();

    let code = events.run_return(|event, _, flow| {
        let now = Instant::now();
        #[cfg(feature = "smoke")]
        if now >= smoke_deadline {
            *flow = ControlFlow::ExitWithCode(3);
            return;
        }

        if !revealed && now >= reveal_deadline {
            reveal_main(
                &main_window,
                &main_view,
                &splash,
                &mut revealed,
                &mut splash_closing,
                &mut splash_drop_at,
                &mut last_window_state,
            );
        }
        if splash_drop_at.is_some_and(|t| now >= t) {
            splash_drop_at = None;
            splash_id = None;
            splash = None;
        }

        match event {
            Event::WindowEvent {
                window_id,
                event: WindowEvent::CloseRequested,
                ..
            } => {
                if splash_id == Some(window_id) {
                    if !splash_closing {
                        *flow = ControlFlow::ExitWithCode(0);
                        return;
                    }
                } else if window_id == main_id {
                    *flow =
                        ControlFlow::ExitWithCode(if cfg!(feature = "smoke") { 2 } else { 0 });
                    return;
                }
            }
            Event::WindowEvent {
                window_id,
                event: WindowEvent::Resized(_) | WindowEvent::Moved(_),
                ..
            } if window_id == main_id => {
                let state = current_window_state(&main_window);
                if state != last_window_state {
                    last_window_state = state;
                    bridge::emit_window_state(&main_view, state.0, state.1);
                }
            }
            Event::UserEvent(HostEvent::AppProgress { percent, stage }) => {
                if !splash_closing
                    && let Some(ref s) = splash
                {
                    s.set_progress(percent, &stage);
                }
            }
            Event::UserEvent(HostEvent::AppReady) => {
                reveal_main(
                    &main_window,
                    &main_view,
                    &splash,
                    &mut revealed,
                    &mut splash_closing,
                    &mut splash_drop_at,
                    &mut last_window_state,
                );
            }
            Event::UserEvent(HostEvent::WindowDrag) => {
                let _ = main_window.drag_window();
            }
            Event::UserEvent(HostEvent::WindowMinimize) => {
                main_window.set_minimized(true);
            }
            Event::UserEvent(HostEvent::WindowToggleMaximize) => {
                main_window.set_maximized(!main_window.is_maximized());
                let state = current_window_state(&main_window);
                if state != last_window_state {
                    last_window_state = state;
                    bridge::emit_window_state(&main_view, state.0, state.1);
                }
            }
            Event::UserEvent(HostEvent::WindowClose) => {
                *flow = ControlFlow::ExitWithCode(0);
                return;
            }
            Event::UserEvent(HostEvent::WindowQueryState) => {
                let state = current_window_state(&main_window);
                last_window_state = state;
                bridge::emit_window_state(&main_view, state.0, state.1);
            }
            Event::UserEvent(HostEvent::KnotInfoFetch {
                request_id,
                knot_id,
            }) => {
                bridge::spawn_knotinfo_fetch(request_id, knot_id, ipc_proxy.clone());
            }
            Event::UserEvent(HostEvent::KnotInfoResult {
                request_id,
                knot_id,
                ok,
                html,
                error,
            }) => {
                bridge::emit_knotinfo_result(
                    &main_view,
                    &request_id,
                    &knot_id,
                    ok,
                    html.as_deref(),
                    error.as_deref(),
                );
            }
            Event::UserEvent(HostEvent::ExternalOpen { target, knot_id }) => {
                bridge::open_external(target, &knot_id);
            }
            Event::UserEvent(HostEvent::Fullscreen(enabled)) => {
                main_window.set_fullscreen(enabled.then_some(Fullscreen::Borderless(None)));
                let state = current_window_state(&main_window);
                if state != last_window_state {
                    last_window_state = state;
                    bridge::emit_window_state(&main_view, state.0, state.1);
                }
            }
            Event::UserEvent(HostEvent::RecoverRender(detail)) => {
                let now = Instant::now();
                render_recoveries.retain(|t| now.duration_since(*t) < Duration::from_secs(30));
                if render_recoveries.len() >= 3 {
                    eprintln!(
                        "WebView2 render process failed repeatedly ({detail}); aborting recovery."
                    );
                    *flow = ControlFlow::ExitWithCode(1);
                    return;
                }
                render_recoveries.push(now);
                eprintln!("Reloading WebView2 after render failure ({detail})...");
                if let Err(err) = main_view
                    .reload()
                    .or_else(|_| main_view.load_url(assets::HOME))
                {
                    eprintln!("WebView2 reload failed ({err}); exiting.");
                    *flow = ControlFlow::ExitWithCode(1);
                    return;
                }
                last_window_state = current_window_state(&main_window);
                bridge::emit_window_state(&main_view, last_window_state.0, last_window_state.1);
            }
            Event::UserEvent(HostEvent::Crashed) => {
                *flow = ControlFlow::ExitWithCode(1);
                return;
            }
            #[cfg(feature = "smoke")]
            Event::UserEvent(HostEvent::Probe(status)) => {
                println!("WebView2 {version} / {status:?}");
                *flow = ControlFlow::ExitWithCode(if status == smoke::Result::Failed {
                    4
                } else {
                    0
                });
                return;
            }
            _ => {}
        }

        #[cfg(feature = "smoke")]
        let mut next_wake = Some(smoke_deadline);
        #[cfg(not(feature = "smoke"))]
        let mut next_wake: Option<Instant> = None;
        if !revealed {
            next_wake = Some(next_wake.map_or(reveal_deadline, |t| t.min(reveal_deadline)));
        }
        if let Some(drop_at) = splash_drop_at {
            next_wake = Some(next_wake.map_or(drop_at, |t| t.min(drop_at)));
        }
        *flow = next_wake.map_or(ControlFlow::Wait, ControlFlow::WaitUntil);
    });

    drop(splash);
    drop(main_view);
    match code {
        0 => Ok(()),
        2 => Err("Window closed before smoke completed".into()),
        3 => Err("Smoke timed out waiting for the rendered surface".into()),
        4 => Err("Smoke reported an error".into()),
        _ => Err("WebView2 意外退出，请重新启动 Isotopia。\nWebView2 stopped unexpectedly. Reopen Isotopia.".into()),
    }
}
