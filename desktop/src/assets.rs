use std::{borrow::Cow, path::Path};

use percent_encoding::percent_decode_str;
use wry::http::{Method, Request, Response, StatusCode, header};

include!(concat!(env!("OUT_DIR"), "/assets.rs"));

// Wry maps this protocol to HTTPS in the browser and reverses the mapping
// for the handler below. Nothing is bound to a network port.
pub const HOME: &str = "isotopia://localhost/";
pub const SPLASH: &str = "isotopia://localhost/__splash.html";

pub fn internal(url: &str) -> bool {
    let path = url.split(['?', '#']).next().unwrap_or_default();
    matches!(
        path,
        "https://isotopia.localhost/" | "https://isotopia.localhost/index.html"
    )
}

pub fn is_splash_url(url: &str) -> bool {
    let path = url.split(['?', '#']).next().unwrap_or_default();
    path == "https://isotopia.localhost/__splash.html"
}

pub fn download_allowed(url: &str, path: &Path) -> bool {
    url.strip_prefix("blob:https://isotopia.localhost/")
        .is_some_and(|id| !id.is_empty())
        && path
            .extension()
            .and_then(|ext| ext.to_str())
            .is_some_and(|ext| {
                matches!(
                    ext.to_ascii_lowercase().as_str(),
                    "png" | "jpeg" | "jpg" | "obj" | "json"
                )
            })
}

fn mime(path: &str) -> &'static str {
    match path.rsplit('.').next().unwrap_or_default() {
        "html" => "text/html; charset=utf-8",
        "js" | "mjs" => "text/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "json" => "application/json",
        "woff2" => "font/woff2",
        "woff" => "font/woff",
        "ttf" => "font/ttf",
        "svg" => "image/svg+xml",
        "ico" => "image/x-icon",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "wasm" => "application/wasm",
        "txt" => "text/plain; charset=utf-8",
        _ => "application/octet-stream",
    }
}

type Body = Cow<'static, [u8]>;

fn empty(status: StatusCode) -> Response<Body> {
    let mut res = Response::new(Cow::Borrowed(&[][..]));
    *res.status_mut() = status;
    res
}

pub fn serve(req: Request<Vec<u8>>) -> Response<Body> {
    if !matches!(*req.method(), Method::GET | Method::HEAD) {
        return empty(StatusCode::METHOD_NOT_ALLOWED);
    }
    let uri = req.uri();
    if uri.scheme_str() != Some("isotopia")
        || uri.authority().map(|a| a.as_str()) != Some("localhost")
    {
        return empty(StatusCode::FORBIDDEN);
    }
    // Lookup only by exact, embedded key. No request can reach the filesystem.
    let Ok(decoded) = percent_decode_str(uri.path()).decode_utf8() else {
        return empty(StatusCode::BAD_REQUEST);
    };
    let path = match decoded.as_ref() {
        "/" => "index.html",
        other => other.strip_prefix('/').unwrap_or_default(),
    };
    let data = if path == "__splash.html" {
        include_bytes!("splash.html").as_slice()
    } else {
        let Ok(index) = ASSETS.binary_search_by_key(&path, |r| r.0) else {
            return empty(StatusCode::NOT_FOUND);
        };
        ASSETS[index].1
    };
    let body = if req.method() == Method::HEAD {
        &[][..]
    } else {
        data
    };
    Response::builder()
        .header(header::CONTENT_TYPE, mime(path))
        .header(header::CONTENT_LENGTH, data.len())
        .header(header::CACHE_CONTROL, "no-store")
        .header("X-Content-Type-Options", "nosniff")
        .header("Content-Security-Policy", concat!(
            "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; ",
            "img-src 'self' data: blob:; font-src 'self' data:; worker-src 'self' blob: data:; ",
            "connect-src 'self' blob: data:; base-uri 'none'; frame-ancestors 'none'; form-action 'none'"
        ))
        .body(Cow::Borrowed(body))
        .unwrap_or_else(|_| empty(StatusCode::INTERNAL_SERVER_ERROR))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn get(uri: &str) -> Response<Body> {
        serve(Request::get(uri).body(Vec::new()).unwrap())
    }

    #[test]
    fn distribution_is_complete() {
        assert!(ASSETS.windows(2).all(|pair| pair[0].0 < pair[1].0));
        let root = get(HOME);
        let html = std::str::from_utf8(root.body()).unwrap();
        assert!(html.contains("type=\"module\""));
        assert_eq!(get(&format!("{HOME}index.html?v=1")).body(), root.body());
        for attr in ["src=\"", "href=\""] {
            for item in html.split(attr).skip(1) {
                let path = item.split('"').next().unwrap();
                if path.starts_with("data:") {
                    continue;
                }
                let path = path.trim_start_matches("./").trim_start_matches('/');
                assert_eq!(
                    get(&format!("{HOME}{path}")).status(),
                    StatusCode::OK,
                    "{path}"
                );
            }
        }
        for (name, data) in ASSETS {
            let res = get(&format!("{HOME}{name}"));
            assert_eq!(res.status(), StatusCode::OK);
            assert_eq!(res.body().as_ref(), *data);
            assert_eq!(res.headers()[header::CONTENT_TYPE], mime(name));
            assert_eq!(res.headers()[header::CACHE_CONTROL], "no-store");
        }
        assert_eq!(mime("worker.js"), "text/javascript; charset=utf-8");
        assert_eq!(mime("font.woff2"), "font/woff2");
        assert_eq!(mime("icon.svg"), "image/svg+xml");
    }

    #[test]
    fn rejects_unknown_requests() {
        assert_eq!(
            get("isotopia://localhost:99/index.html").status(),
            StatusCode::FORBIDDEN
        );
        assert_eq!(
            get("isotopia://bad.invalid/").status(),
            StatusCode::FORBIDDEN
        );
        assert_eq!(
            get("https://localhost/index.html").status(),
            StatusCode::FORBIDDEN
        );
        for path in [
            "not-an-asset",
            "%2e%2e/Cargo.toml",
            "../index.html",
            "%00",
            "%5Cindex.html",
            "/index.html",
        ] {
            assert_eq!(
                get(&format!("{HOME}{path}")).status(),
                StatusCode::NOT_FOUND
            );
        }
        assert_eq!(get(&format!("{HOME}%ff")).status(), StatusCode::BAD_REQUEST);
        assert_eq!(
            serve(Request::post(HOME).body(Vec::new()).unwrap()).status(),
            StatusCode::METHOD_NOT_ALLOWED
        );
        let head = serve(Request::head(HOME).body(Vec::new()).unwrap());
        assert_eq!(head.status(), StatusCode::OK);
        assert!(head.body().is_empty());
        assert_eq!(
            head.headers()[header::CONTENT_LENGTH],
            get(HOME).body().len().to_string()
        );
    }

    #[test]
    fn top_level_and_download_policy() {
        assert!(internal("https://isotopia.localhost/"));
        assert!(internal("https://isotopia.localhost/index.html#view"));
        for url in [
            "https://isotopia.localhost.example/",
            "http://isotopia.localhost/",
            "https://isotopia.localhost@elsewhere/",
            "file:///C:/",
            "javascript:void(0)",
            "about:blank",
        ] {
            assert!(!internal(url));
            assert!(!download_allowed(
                &format!("blob:{url}id"),
                Path::new("image.png")
            ));
        }
        let blob = "blob:https://isotopia.localhost/8ba1b58c-f9f2-48da-93db-c2400de56f90";
        for name in [
            "knôt.png",
            "8.JPEG",
            "8.jpg",
            "结.obj",
            "练习.json",
            "isotopia-4_1-moves.json",
        ] {
            assert!(download_allowed(blob, Path::new(name)));
        }
        for name in ["script.cmd", "image.jpg.exe", "missing", "text.html"] {
            assert!(!download_allowed(blob, Path::new(name)));
        }
    }

    #[test]
    fn splash_asset_and_url_policy() {
        let res = get(SPLASH);
        assert_eq!(res.status(), StatusCode::OK);
        assert_eq!(res.headers()[header::CONTENT_TYPE], "text/html; charset=utf-8");
        assert_eq!(res.headers()[header::CACHE_CONTROL], "no-store");
        let html = std::str::from_utf8(res.body()).unwrap();
        assert!(html.contains("Isotopia"));
        assert!(html.contains("v0.4.2"));
        assert!(is_splash_url("https://isotopia.localhost/__splash.html"));
        assert!(is_splash_url("https://isotopia.localhost/__splash.html?t=1#ready"));
        assert!(!is_splash_url("https://isotopia.localhost/"));
        assert!(!is_splash_url("https://isotopia.localhost/index.html"));
        assert!(!is_splash_url("https://evil.example/__splash.html"));
        assert!(!internal("https://isotopia.localhost/__splash.html"));

        let head = serve(Request::head(SPLASH).body(Vec::new()).unwrap());
        assert_eq!(head.status(), StatusCode::OK);
        assert!(head.body().is_empty());
        assert_eq!(
            head.headers()[header::CONTENT_LENGTH],
            res.body().len().to_string()
        );
    }
}
