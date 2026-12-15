//! Bounded, document-scoped rendezvous. There is deliberately no HTTP client
//! here. The owner application must supply every response through its ABI.
use super::{response_bytes, AppHandle, Emitter, Manager, State};
use base64::Engine;
use std::collections::HashMap;
use std::sync::{atomic::{AtomicU32, Ordering}, Mutex};
use tokio::{sync::oneshot, time::{timeout, Duration}};

const LIMIT: usize = 32 * 1024 * 1024;
type Answer = (u16, String, Vec<u8>);
#[derive(Default)]
pub(crate) struct Router {
    next: AtomicU32,
    pending: Mutex<HashMap<(String, u32), oneshot::Sender<Answer>>>,
}

impl Router {
    pub(crate) fn remove(&self, token: &str) {
        self.pending.lock().unwrap().retain(|(key, _), _| key != token);
    }
}

#[derive(Clone, serde::Serialize)]
struct Request<'a> {
    token: &'a str,
    id: u32,
    route: &'a str,
    destination: &'a str,
}

fn header<'a>(headers: &'a str, name: &str) -> Option<&'a str> {
    headers.split("\r\n").skip(1).take_while(|line| !line.is_empty())
        .filter_map(|line| line.split_once(':'))
        .find(|(key, _)| key.eq_ignore_ascii_case(name)).map(|(_, v)| v.trim())
}

fn destination(headers: &str) -> Option<&str> {
    if header(headers, "Sec-Fetch-Site") != Some("same-origin")
        || header(headers, "Service-Worker").is_some() {
        return None;
    }
    match header(headers, "Sec-Fetch-Dest")? {
        v @ ("script" | "style" | "image" | "font" | "audio" | "video" |
             "track" | "worker" | "sharedworker" | "audioworklet" | "paintworklet") => Some(v),
        _ => None,
    }
}

pub(crate) async fn resource(app: &AppHandle, token: &str, path: &str, headers: &str)
    -> Option<Vec<u8>> {
    let route = path.strip_prefix(&format!("/__wasmos__/{token}/r/"))?;
    if route.len() > 16384 || !(route.starts_with("https/") || route.starts_with("http/")) {
        return None;
    }
    let destination = destination(headers)?;
    let jobs = app.state::<Router>();
    let id = jobs.next.fetch_add(1, Ordering::Relaxed);
    let (tx, rx) = oneshot::channel();
    let key = (token.to_owned(), id);
    {
        let mut pending = jobs.pending.lock().ok()?;
        if pending.len() >= 256 { return None; }
        pending.insert(key.clone(), tx);
    }
    let queued = app.emit_to("main", "wasmos-render-resource",
        Request { token, id, route, destination }).is_ok();
    let answer = if queued {
        timeout(Duration::from_secs(45), rx).await.ok().and_then(Result::ok)
    } else { None };
    jobs.pending.lock().ok()?.remove(&key);
    let (status, mime, data) = answer?;
    Some(response_bytes(&format!("{status} Routed"), &mime, &data, &[
        ("Content-Security-Policy", "default-src 'none'; connect-src 'self'; script-src 'self' blob: 'wasm-unsafe-eval'; worker-src 'self' blob:; frame-ancestors 'none'"),
    ], false))
}

fn decode(status: u16, mime: String, data: String) -> Result<Answer, String> {
    if !(200..=599).contains(&status) || mime.len() > 128 || !mime.contains('/') ||
        !mime.bytes().all(|b| b.is_ascii_alphanumeric() || b".+-_/".contains(&b)) ||
        data.len() > LIMIT.div_ceil(3) * 4 { return Err("invalid resource".into()); }
    let bytes = base64::engine::general_purpose::STANDARD.decode(data)
        .map_err(|_| "invalid resource encoding")?;
    if bytes.len() > LIMIT { return Err("oversized resource".into()); }
    Ok((status, mime, bytes))
}

#[tauri::command]
pub(crate) fn renderer_resource_reply(jobs: State<'_, Router>, token: String, id: u32,
    status: u16, mime: String, data: String) -> Result<(), String> {
    let tx = jobs.pending.lock().unwrap().remove(&(token, id)).ok_or("expired request")?;
    tx.send(decode(status, mime, data)?).map_err(|_| "closed request".into())
}

#[test]
fn subresources_only() {
    let base = "GET / HTTP/1.1\r\nSec-Fetch-Site: same-origin\r\nsec-fetch-dest: ";
    assert_eq!(destination(&format!("{base}script\r\n\r\n")), Some("script"));
    for dest in ["iframe", "empty", "document", "serviceworker", "style\r\nService-Worker: script"] {
        assert!(destination(&format!("{base}{dest}\r\n\r\n")).is_none());
    }
    assert!(destination("GET / HTTP/1.1\r\nSec-Fetch-Dest: style\r\n").is_none());
    assert!(decode(200, "text/css\r\nx:y".into(), "".into()).is_err());
    assert_eq!(decode(200, "text/css".into(), "YQ==".into()).unwrap().2, b"a");
}
