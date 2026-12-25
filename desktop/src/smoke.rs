//! Compiled only with the opt-in "smoke" feature. The app cannot submit code,
//! arguments, file paths or commands. Only the three fixed statuses are accepted.
use super::{HostEvent, assets};
use tao::event_loop::EventLoopProxy;
use wry::WebViewBuilder;

#[derive(Debug, PartialEq)]
pub enum Result {
    WebGl2,
    Software,
    Failed,
}

pub fn install(
    builder: WebViewBuilder<'_>,
    proxy: EventLoopProxy<HostEvent>,
) -> WebViewBuilder<'_> {
    builder
        .with_incognito(true)
        .with_ipc_handler(move |req| {
            if !assets::internal(&req.uri().to_string()) {
                return;
            }
            let result = match req.body().as_str() {
                "isotopia-test:gpu" => Result::WebGl2,
                "isotopia-test:cpu" => Result::Software,
                "isotopia-test:error" => Result::Failed,
                _ => return,
            };
            let _ = proxy.send_event(HostEvent::Probe(result));
        })
        .with_initialization_script(include_str!("smoke.js"))
}
