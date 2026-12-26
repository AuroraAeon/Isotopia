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

pub fn install(builder: WebViewBuilder<'_>) -> WebViewBuilder<'_> {
    builder
        .with_incognito(true)
        .with_initialization_script(include_str!("smoke.js"))
}

pub fn try_handle(body: &str, uri: &str, proxy: &EventLoopProxy<HostEvent>) -> bool {
    if !body.starts_with("isotopia-test:") {
        return false;
    }
    if !assets::internal(uri) {
        return true;
    }
    let result = match body {
        "isotopia-test:gpu" => Result::WebGl2,
        "isotopia-test:cpu" => Result::Software,
        "isotopia-test:error" => Result::Failed,
        _ => return true,
    };
    let _ = proxy.send_event(HostEvent::Probe(result));
    true
}
