use std::{ffi::c_void, ptr, thread};

use tao::event_loop::EventLoopProxy;
use windows_sys::{
    Win32::{
        Foundation::GetLastError,
        Networking::WinHttp::{
            INTERNET_DEFAULT_HTTPS_PORT, WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY,
            WINHTTP_FLAG_SECURE, WINHTTP_QUERY_FLAG_NUMBER, WINHTTP_QUERY_STATUS_CODE,
            WinHttpCloseHandle, WinHttpConnect, WinHttpOpen, WinHttpOpenRequest,
            WinHttpQueryDataAvailable, WinHttpQueryHeaders, WinHttpReadData,
            WinHttpReceiveResponse, WinHttpSendRequest, WinHttpSetTimeouts,
        },
        UI::{Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOWNORMAL},
    },
    w,
};
use wry::{WebView, WebViewBuilder};

use crate::{HostEvent, assets};

const MAX_IPC_BYTES: usize = 16 * 1024;
const MAX_KNOTINFO_BYTES: usize = 256 * 1024;
const WINHTTP_TIMEOUT_MS: i32 = 8_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ExternalTarget {
    Results,
    Diagram,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum HostCommand {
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
    ExternalOpen {
        target: ExternalTarget,
        knot_id: String,
    },
}

pub fn install_ipc(
    builder: WebViewBuilder<'_>,
    proxy: EventLoopProxy<HostEvent>,
) -> WebViewBuilder<'_> {
    builder.with_ipc_handler(move |req| {
        let body = req.body();
        let uri = req.uri().to_string();

        #[cfg(feature = "smoke")]
        if crate::smoke::try_handle(body, &uri, &proxy) {
            return;
        }

        if !assets::internal(&uri) || body.len() > MAX_IPC_BYTES {
            return;
        }

        let Some(cmd) = parse_command(body) else {
            return;
        };

        let event = match cmd {
            HostCommand::AppReady => HostEvent::AppReady,
            HostCommand::AppProgress { percent, stage } => HostEvent::AppProgress { percent, stage },
            HostCommand::WindowDrag => HostEvent::WindowDrag,
            HostCommand::WindowMinimize => HostEvent::WindowMinimize,
            HostCommand::WindowToggleMaximize => HostEvent::WindowToggleMaximize,
            HostCommand::WindowClose => HostEvent::WindowClose,
            HostCommand::WindowQueryState => HostEvent::WindowQueryState,
            HostCommand::KnotInfoFetch {
                request_id,
                knot_id,
            } => HostEvent::KnotInfoFetch {
                request_id,
                knot_id,
            },
            HostCommand::ExternalOpen { target, knot_id } => {
                HostEvent::ExternalOpen { target, knot_id }
            }
        };
        let _ = proxy.send_event(event);
    })
}

/// Validates knot identifiers against `^(?:0_1|[1-9]\d*_\d+)$`.
pub fn is_valid_knot_id(id: &str) -> bool {
    if id.is_empty() || id.len() > 32 {
        return false;
    }
    if id == "0_1" {
        return true;
    }
    let Some((crossings, index)) = id.split_once('_') else {
        return false;
    };
    if crossings.is_empty() || index.is_empty() {
        return false;
    }
    let crossings_bytes = crossings.as_bytes();
    if !(b'1'..=b'9').contains(&crossings_bytes[0]) {
        return false;
    }
    crossings_bytes[1..].iter().all(u8::is_ascii_digit)
        && index.as_bytes().iter().all(u8::is_ascii_digit)
}

pub fn build_knotinfo_results_path(knot_id: &str) -> Option<String> {
    if !is_valid_knot_id(knot_id) {
        return None;
    }
    Some(format!(
        "/results.php?searchmode=singleknot&submittype=singleknot&singleknot={knot_id}"
    ))
}

pub fn build_external_url(target: ExternalTarget, knot_id: &str) -> Option<String> {
    if !is_valid_knot_id(knot_id) {
        return None;
    }
    if target == ExternalTarget::Results || knot_id == "0_1" {
        Some(format!(
            "https://knotinfo.org/results.php?searchmode=singleknot&submittype=singleknot&singleknot={knot_id}"
        ))
    } else {
        Some(format!("https://knotinfo.org/diagram_display.php?{knot_id}"))
    }
}

pub fn open_external(target: ExternalTarget, knot_id: &str) {
    let Some(url) = build_external_url(target, knot_id) else {
        return;
    };
    let url_w: Vec<u16> = url.encode_utf16().chain([0]).collect();
    // SAFETY: `w!("open")` and `url_w` are NUL-terminated UTF-16 strings valid across the call.
    unsafe {
        ShellExecuteW(
            ptr::null_mut(),
            w!("open"),
            url_w.as_ptr(),
            ptr::null(),
            ptr::null(),
            SW_SHOWNORMAL,
        );
    }
}

pub fn spawn_knotinfo_fetch(
    request_id: String,
    knot_id: String,
    proxy: EventLoopProxy<HostEvent>,
) {
    thread::spawn(move || {
        let outcome = fetch_knotinfo_blocking(&knot_id);
        let event = match outcome {
            Ok(html) => HostEvent::KnotInfoResult {
                request_id,
                knot_id,
                ok: true,
                html: Some(html),
                error: None,
            },
            Err(err) => HostEvent::KnotInfoResult {
                request_id,
                knot_id,
                ok: false,
                html: None,
                error: Some(err),
            },
        };
        let _ = proxy.send_event(event);
    });
}

struct WinHttpHandle(*mut c_void);

impl Drop for WinHttpHandle {
    fn drop(&mut self) {
        if !self.0.is_null() {
            // SAFETY: handle was returned by WinHTTP and has not yet been closed.
            unsafe {
                WinHttpCloseHandle(self.0);
            }
        }
    }
}

fn winhttp_err(step: &str) -> String {
    // SAFETY: `GetLastError` reads thread-local Win32 error state.
    let code = unsafe { GetLastError() };
    format!("{step} failed (Win32 error {code})")
}

pub fn fetch_knotinfo_blocking(knot_id: &str) -> Result<String, String> {
    let path = build_knotinfo_results_path(knot_id)
        .ok_or_else(|| "Invalid knot identifier".to_string())?;
    let path_w: Vec<u16> = path.encode_utf16().chain([0]).collect();

    // SAFETY: All pointers passed to WinHTTP are NUL-terminated UTF-16 strings or null,
    // handles are checked for null, and RAII `WinHttpHandle` closes them in reverse order.
    unsafe {
        let session = WinHttpHandle(WinHttpOpen(
            w!("Isotopia/0.4.2"),
            WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY,
            ptr::null(),
            ptr::null(),
            0,
        ));
        if session.0.is_null() {
            return Err(winhttp_err("WinHttpOpen"));
        }

        if WinHttpSetTimeouts(
            session.0,
            WINHTTP_TIMEOUT_MS,
            WINHTTP_TIMEOUT_MS,
            WINHTTP_TIMEOUT_MS,
            WINHTTP_TIMEOUT_MS,
        ) == 0
        {
            return Err(winhttp_err("WinHttpSetTimeouts"));
        }

        let connect = WinHttpHandle(WinHttpConnect(
            session.0,
            w!("knotinfo.org"),
            INTERNET_DEFAULT_HTTPS_PORT,
            0,
        ));
        if connect.0.is_null() {
            return Err(winhttp_err("WinHttpConnect"));
        }

        let request = WinHttpHandle(WinHttpOpenRequest(
            connect.0,
            w!("GET"),
            path_w.as_ptr(),
            ptr::null(),
            ptr::null(),
            ptr::null_mut(),
            WINHTTP_FLAG_SECURE,
        ));
        if request.0.is_null() {
            return Err(winhttp_err("WinHttpOpenRequest"));
        }

        if WinHttpSendRequest(request.0, ptr::null(), 0, ptr::null_mut(), 0, 0, 0) == 0 {
            return Err(winhttp_err("WinHttpSendRequest"));
        }

        if WinHttpReceiveResponse(request.0, ptr::null_mut()) == 0 {
            return Err(winhttp_err("WinHttpReceiveResponse"));
        }

        let mut status: u32 = 0;
        let mut status_len: u32 = std::mem::size_of::<u32>() as u32;
        if WinHttpQueryHeaders(
            request.0,
            WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER,
            ptr::null(),
            (&mut status as *mut u32).cast::<c_void>(),
            &mut status_len,
            ptr::null_mut(),
        ) == 0
        {
            return Err(winhttp_err("WinHttpQueryHeaders"));
        }

        if status != 200 {
            return Err(format!("KnotInfo returned HTTP {status}"));
        }

        let mut body = Vec::with_capacity(16 * 1024);
        loop {
            let mut available: u32 = 0;
            if WinHttpQueryDataAvailable(request.0, &mut available) == 0 {
                return Err(winhttp_err("WinHttpQueryDataAvailable"));
            }
            if available == 0 {
                break;
            }
            let remaining = MAX_KNOTINFO_BYTES.saturating_sub(body.len());
            if remaining == 0 {
                return Err("KnotInfo response exceeded 256 KiB limit".to_string());
            }
            let to_read = (available as usize).min(remaining).min(16 * 1024);
            let old_len = body.len();
            body.resize(old_len + to_read, 0);
            let mut read: u32 = 0;
            if WinHttpReadData(
                request.0,
                body[old_len..].as_mut_ptr().cast::<c_void>(),
                to_read as u32,
                &mut read,
            ) == 0
            {
                return Err(winhttp_err("WinHttpReadData"));
            }
            body.truncate(old_len + read as usize);
            if read == 0 {
                break;
            }
        }

        Ok(String::from_utf8_lossy(&body).into_owned())
    }
}

pub fn emit_window_state(view: &WebView, maximized: bool, fullscreen: bool) {
    let payload = format!(
        r#"{{"type":"window:state","maximized":{maximized},"fullscreen":{fullscreen}}}"#
    );
    emit_raw_json(view, &payload);
}

pub fn emit_knotinfo_result(
    view: &WebView,
    request_id: &str,
    knot_id: &str,
    ok: bool,
    html: Option<&str>,
    error: Option<&str>,
) {
    let mut payload = format!(
        r#"{{"type":"knotinfo:result","requestId":{},"knotId":{},"ok":{ok}"#,
        json_string(request_id),
        json_string(knot_id),
    );
    if let Some(html) = html {
        payload.push_str(r#","html":"#);
        payload.push_str(&json_string(html));
    }
    if let Some(err) = error {
        payload.push_str(r#","error":"#);
        payload.push_str(&json_string(err));
    }
    payload.push('}');
    emit_raw_json(view, &payload);
}

fn emit_raw_json(view: &WebView, json: &str) {
    let script = format!(
        "window.dispatchEvent(new CustomEvent('isotopia:host', {{ detail: {json} }}));"
    );
    let _ = view.evaluate_script(&script);
}

pub fn json_string(value: &str) -> String {
    let mut out = String::with_capacity(value.len() + 2);
    out.push('"');
    for ch in value.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            '\u{08}' => out.push_str("\\b"),
            '\u{0C}' => out.push_str("\\f"),
            '<' => out.push_str("\\u003c"),
            '>' => out.push_str("\\u003e"),
            '&' => out.push_str("\\u0026"),
            '\u{2028}' => out.push_str("\\u2028"),
            '\u{2029}' => out.push_str("\\u2029"),
            c if (c as u32) < 0x20 => {
                use std::fmt::Write;
                let _ = write!(out, "\\u{:04x}", c as u32);
            }
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

pub fn parse_command(raw: &str) -> Option<HostCommand> {
    let JsonValue::Object(fields) = parse_json(raw)? else {
        return None;
    };
    let kind = obj_str(&fields, "type")?;
    match kind {
        "app:ready" => Some(HostCommand::AppReady),
        "app:progress" => {
            let pct_num = obj_number(&fields, "percent")?;
            if !pct_num.is_finite() {
                return None;
            }
            let percent = pct_num.round().clamp(0.0, 100.0) as u8;
            let stage = obj_str(&fields, "stage")
                .unwrap_or("")
                .chars()
                .take(120)
                .collect();
            Some(HostCommand::AppProgress { percent, stage })
        }
        "window:drag" => Some(HostCommand::WindowDrag),
        "window:minimize" => Some(HostCommand::WindowMinimize),
        "window:toggleMaximize" => Some(HostCommand::WindowToggleMaximize),
        "window:close" => Some(HostCommand::WindowClose),
        "window:queryState" => Some(HostCommand::WindowQueryState),
        "knotinfo:fetch" => {
            let request_id = obj_str(&fields, "requestId")?;
            let knot_id = obj_str(&fields, "knotId")?;
            if request_id.is_empty()
                || request_id.len() > 128
                || !request_id.chars().all(|c| !c.is_control())
                || !is_valid_knot_id(knot_id)
            {
                return None;
            }
            Some(HostCommand::KnotInfoFetch {
                request_id: request_id.to_string(),
                knot_id: knot_id.to_string(),
            })
        }
        "external:open" => {
            let target = match obj_str(&fields, "target")? {
                "results" => ExternalTarget::Results,
                "diagram" => ExternalTarget::Diagram,
                _ => return None,
            };
            let knot_id = obj_str(&fields, "knotId")?;
            if !is_valid_knot_id(knot_id) {
                return None;
            }
            Some(HostCommand::ExternalOpen {
                target,
                knot_id: knot_id.to_string(),
            })
        }
        _ => None,
    }
}

fn obj_str<'a>(fields: &'a [(String, JsonValue)], key: &str) -> Option<&'a str> {
    fields.iter().find_map(|(k, v)| match v {
        JsonValue::String(s) if k == key => Some(s.as_str()),
        _ => None,
    })
}

fn obj_number(fields: &[(String, JsonValue)], key: &str) -> Option<f64> {
    fields.iter().find_map(|(k, v)| match v {
        JsonValue::Number(n) if k == key => Some(*n),
        _ => None,
    })
}

#[derive(Debug, PartialEq)]
enum JsonValue {
    Null,
    Bool(bool),
    Number(f64),
    String(String),
    Array(Vec<JsonValue>),
    Object(Vec<(String, JsonValue)>),
}

struct JsonParser<'a> {
    bytes: &'a [u8],
    pos: usize,
}

impl<'a> JsonParser<'a> {
    fn skip_ws(&mut self) {
        while self.pos < self.bytes.len() {
            match self.bytes[self.pos] {
                b' ' | b'\t' | b'\r' | b'\n' => self.pos += 1,
                _ => break,
            }
        }
    }

    fn peek(&self) -> Option<u8> {
        self.bytes.get(self.pos).copied()
    }

    fn next(&mut self) -> Option<u8> {
        let b = self.peek()?;
        self.pos += 1;
        Some(b)
    }

    fn parse_value(&mut self, depth: usize) -> Option<JsonValue> {
        if depth > 16 {
            return None;
        }
        self.skip_ws();
        match self.peek()? {
            b'{' => self.parse_object(depth + 1),
            b'[' => self.parse_array(depth + 1),
            b'"' => self.parse_string().map(JsonValue::String),
            b't' => self.consume(b"true").map(|()| JsonValue::Bool(true)),
            b'f' => self.consume(b"false").map(|()| JsonValue::Bool(false)),
            b'n' => self.consume(b"null").map(|()| JsonValue::Null),
            b'-' | b'0'..=b'9' => self.parse_number().map(JsonValue::Number),
            _ => None,
        }
    }

    fn consume(&mut self, lit: &[u8]) -> Option<()> {
        if self.bytes.get(self.pos..self.pos + lit.len()) == Some(lit) {
            self.pos += lit.len();
            Some(())
        } else {
            None
        }
    }

    fn parse_object(&mut self, depth: usize) -> Option<JsonValue> {
        if self.next()? != b'{' {
            return None;
        }
        self.skip_ws();
        let mut fields = Vec::new();
        if self.peek() == Some(b'}') {
            self.pos += 1;
            return Some(JsonValue::Object(fields));
        }
        loop {
            self.skip_ws();
            let key = self.parse_string()?;
            self.skip_ws();
            if self.next()? != b':' {
                return None;
            }
            let val = self.parse_value(depth)?;
            fields.push((key, val));
            self.skip_ws();
            match self.next()? {
                b',' => continue,
                b'}' => return Some(JsonValue::Object(fields)),
                _ => return None,
            }
        }
    }

    fn parse_array(&mut self, depth: usize) -> Option<JsonValue> {
        if self.next()? != b'[' {
            return None;
        }
        self.skip_ws();
        let mut items = Vec::new();
        if self.peek() == Some(b']') {
            self.pos += 1;
            return Some(JsonValue::Array(items));
        }
        loop {
            let val = self.parse_value(depth)?;
            items.push(val);
            self.skip_ws();
            match self.next()? {
                b',' => continue,
                b']' => return Some(JsonValue::Array(items)),
                _ => return None,
            }
        }
    }

    fn parse_string(&mut self) -> Option<String> {
        if self.next()? != b'"' {
            return None;
        }
        let mut out = String::new();
        while self.pos < self.bytes.len() {
            let b = self.bytes[self.pos];
            if b == b'"' {
                self.pos += 1;
                return Some(out);
            }
            if b == b'\\' {
                self.pos += 1;
                let esc = self.next()?;
                match esc {
                    b'"' => out.push('"'),
                    b'\\' => out.push('\\'),
                    b'/' => out.push('/'),
                    b'b' => out.push('\u{08}'),
                    b'f' => out.push('\u{0C}'),
                    b'n' => out.push('\n'),
                    b'r' => out.push('\r'),
                    b't' => out.push('\t'),
                    b'u' => {
                        let code = self.parse_hex4()?;
                        if (0xD800..=0xDBFF).contains(&code) {
                            if self.bytes.get(self.pos..self.pos + 2) != Some(b"\\u") {
                                return None;
                            }
                            self.pos += 2;
                            let low = self.parse_hex4()?;
                            if !(0xDC00..=0xDFFF).contains(&low) {
                                return None;
                            }
                            let combined =
                                0x10000 + (((code as u32 - 0xD800) << 10) | (low as u32 - 0xDC00));
                            out.push(char::from_u32(combined)?);
                        } else if (0xDC00..=0xDFFF).contains(&code) {
                            return None;
                        } else {
                            out.push(char::from_u32(code as u32)?);
                        }
                    }
                    _ => return None,
                }
            } else if b < 0x20 {
                return None;
            } else if b < 0x80 {
                self.pos += 1;
                out.push(b as char);
            } else {
                let rest = std::str::from_utf8(&self.bytes[self.pos..]).ok()?;
                let ch = rest.chars().next()?;
                self.pos += ch.len_utf8();
                out.push(ch);
            }
        }
        None
    }

    fn parse_hex4(&mut self) -> Option<u16> {
        let slice = self.bytes.get(self.pos..self.pos + 4)?;
        self.pos += 4;
        let s = std::str::from_utf8(slice).ok()?;
        u16::from_str_radix(s, 16).ok()
    }

    fn parse_number(&mut self) -> Option<f64> {
        let start = self.pos;
        if self.peek() == Some(b'-') {
            self.pos += 1;
        }
        match self.next()? {
            b'0' => {}
            b'1'..=b'9' => {
                while matches!(self.peek(), Some(b'0'..=b'9')) {
                    self.pos += 1;
                }
            }
            _ => return None,
        }
        if self.peek() == Some(b'.') {
            self.pos += 1;
            if !matches!(self.peek(), Some(b'0'..=b'9')) {
                return None;
            }
            while matches!(self.peek(), Some(b'0'..=b'9')) {
                self.pos += 1;
            }
        }
        if matches!(self.peek(), Some(b'e' | b'E')) {
            self.pos += 1;
            if matches!(self.peek(), Some(b'+' | b'-')) {
                self.pos += 1;
            }
            if !matches!(self.peek(), Some(b'0'..=b'9')) {
                return None;
            }
            while matches!(self.peek(), Some(b'0'..=b'9')) {
                self.pos += 1;
            }
        }
        let s = std::str::from_utf8(&self.bytes[start..self.pos]).ok()?;
        s.parse::<f64>().ok()
    }
}

fn parse_json(raw: &str) -> Option<JsonValue> {
    let mut parser = JsonParser {
        bytes: raw.as_bytes(),
        pos: 0,
    };
    let val = parser.parse_value(0)?;
    parser.skip_ws();
    if parser.pos == parser.bytes.len() {
        Some(val)
    } else {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_knot_ids() {
        for valid in ["0_1", "3_1", "4_1", "7_1", "9_35", "10_165", "12_1"] {
            assert!(is_valid_knot_id(valid), "expected valid: {valid}");
        }
        for invalid in [
            "",
            "0_0",
            "0_2",
            "01_1",
            "3",
            "3_",
            "_1",
            "3_1_2",
            "3_1a",
            "../3_1",
            "3_1&foo=1",
            "preset:Unknot",
            "https://evil.test",
        ] {
            assert!(!is_valid_knot_id(invalid), "expected invalid: {invalid}");
        }
    }

    #[test]
    fn constructs_knotinfo_urls_safely() {
        assert_eq!(
            build_knotinfo_results_path("9_35").as_deref(),
            Some("/results.php?searchmode=singleknot&submittype=singleknot&singleknot=9_35")
        );
        assert_eq!(build_knotinfo_results_path("bad_id"), None);

        assert_eq!(
            build_external_url(ExternalTarget::Results, "3_1").as_deref(),
            Some("https://knotinfo.org/results.php?searchmode=singleknot&submittype=singleknot&singleknot=3_1")
        );
        assert_eq!(
            build_external_url(ExternalTarget::Diagram, "9_35").as_deref(),
            Some("https://knotinfo.org/diagram_display.php?9_35")
        );
        // Unknot falls back to results.php even when diagram target is requested.
        assert_eq!(
            build_external_url(ExternalTarget::Diagram, "0_1").as_deref(),
            Some("https://knotinfo.org/results.php?searchmode=singleknot&submittype=singleknot&singleknot=0_1")
        );
        assert_eq!(build_external_url(ExternalTarget::Diagram, "3_1&x=1"), None);
    }

    #[test]
    fn parses_valid_ipc_commands() {
        assert_eq!(
            parse_command(r#"{"type":"app:ready"}"#),
            Some(HostCommand::AppReady)
        );
        assert_eq!(
            parse_command(r#"{"type":"app:progress","percent":85,"stage":"Seifert surface"}"#),
            Some(HostCommand::AppProgress {
                percent: 85,
                stage: "Seifert surface".to_string()
            })
        );
        assert_eq!(
            parse_command(r#"{"type":"window:drag"}"#),
            Some(HostCommand::WindowDrag)
        );
        assert_eq!(
            parse_command(r#"{"type":"window:minimize"}"#),
            Some(HostCommand::WindowMinimize)
        );
        assert_eq!(
            parse_command(r#"{"type":"window:toggleMaximize"}"#),
            Some(HostCommand::WindowToggleMaximize)
        );
        assert_eq!(
            parse_command(r#"{"type":"window:close"}"#),
            Some(HostCommand::WindowClose)
        );
        assert_eq!(
            parse_command(r#"{"type":"window:queryState"}"#),
            Some(HostCommand::WindowQueryState)
        );
        assert_eq!(
            parse_command(r#"{"type":"knotinfo:fetch","requestId":"req-1","knotId":"9_35"}"#),
            Some(HostCommand::KnotInfoFetch {
                request_id: "req-1".to_string(),
                knot_id: "9_35".to_string(),
            })
        );
        assert_eq!(
            parse_command(r#"{"type":"external:open","target":"diagram","knotId":"6_1"}"#),
            Some(HostCommand::ExternalOpen {
                target: ExternalTarget::Diagram,
                knot_id: "6_1".to_string(),
            })
        );
    }

    #[test]
    fn rejects_invalid_or_unknown_ipc_commands() {
        for bad in [
            "",
            "not json",
            "[]",
            r#"{"type":"unknown:cmd"}"#,
            r#"{"type":"app:progress","percent":"85","stage":"ok"}"#,
            r#"{"type":"knotinfo:fetch","requestId":"","knotId":"3_1"}"#,
            r#"{"type":"knotinfo:fetch","requestId":"r1","knotId":"3_1&evil=1"}"#,
            r#"{"type":"external:open","target":"shell","knotId":"3_1"}"#,
            r#"{"type":"external:open","target":"results","knotId":"0_0"}"#,
            r#"{"type":"app:ready"} trailing"#,
        ] {
            assert_eq!(parse_command(bad), None, "should reject: {bad}");
        }
    }

    #[test]
    fn escapes_json_strings_safely() {
        assert_eq!(
            json_string("a\"b\\c\n<script>&\u{2028}"),
            r#""a\"b\\c\n\u003cscript\u003e\u0026\u2028""#
        );
    }
}
