//! Inbound and outbound webhook engine for Tempo extensions.
//!
//! - Outbound: signed HTTP POST delivery (`X-Tempo-Event`, optional SHA-256 signature)
//!   with strict http/https scheme validation and bounded response bodies.
//! - Inbound: localhost-only (`127.0.0.1`) HTTP listener with dynamic free-port
//!   fallback, token verification (`X-Tempo-Token` or `Authorization: Bearer`),
//!   64 KiB body cap, bounded 50-event ring buffer, UI event broadcast, and optional
//!   live-context injection into an active Gemini Live session.

use std::collections::VecDeque;
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use tokio::task::JoinHandle;

pub const MAX_INBOUND_BODY_BYTES: usize = 65_536;
pub const MAX_WEBHOOK_LOG_ITEMS: usize = 50;
pub const DEFAULT_WEBHOOK_PORT: u16 = 47_821;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OutboundWebhook {
    pub id: String,
    pub name: String,
    pub url: String,
    #[serde(default)]
    pub secret: Option<String>,
    #[serde(default)]
    pub events: Vec<String>,
    #[serde(default = "default_true")]
    pub enabled: bool,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WebhookEventRecord {
    pub id: String,
    pub hook_id: String,
    pub received_at_ms: u64,
    pub payload: Value,
    pub injected_to_live: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InboundWebhookStatus {
    pub running: bool,
    pub url: Option<String>,
    pub port: Option<u16>,
    pub token: String,
    pub inject_to_live: bool,
    pub recent_events: Vec<WebhookEventRecord>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OutboundWebhookResult {
    pub ok: bool,
    pub status: u16,
    pub body: String,
    pub error: Option<String>,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// Computes a deterministic SHA-256 signature header (`sha256=<hex>`) over `secret + "." + body`.
pub fn sign_payload(secret: &str, body: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(secret.as_bytes());
    hasher.update(b".");
    hasher.update(body);
    let digest = hasher.finalize();
    let hex: String = digest.iter().map(|b| format!("{b:02x}")).collect();
    format!("sha256={hex}")
}

/// Sends an outbound JSON webhook via HTTP POST with optional signing and strict timeouts.
pub async fn send_outbound_webhook(
    url: &str,
    event: &str,
    payload: &Value,
    secret: Option<&str>,
    timeout_ms: u64,
) -> OutboundWebhookResult {
    let trimmed = url.trim();
    if !trimmed.starts_with("http://") && !trimmed.starts_with("https://") {
        return OutboundWebhookResult {
            ok: false,
            status: 0,
            body: String::new(),
            error: Some("invalid_webhook_url: must start with http:// or https://".into()),
        };
    }

    let envelope = serde_json::json!({
        "event": event,
        "timestampMs": now_ms(),
        "payload": payload,
    });
    let body_bytes = serde_json::to_vec(&envelope).unwrap_or_default();

    let client = match reqwest::Client::builder()
        .timeout(Duration::from_millis(timeout_ms.clamp(1_000, 30_000)))
        .build()
    {
        Ok(c) => c,
        Err(e) => {
            return OutboundWebhookResult {
                ok: false,
                status: 0,
                body: String::new(),
                error: Some(format!("http_client_error: {e}")),
            };
        }
    };

    let mut req = client
        .post(trimmed)
        .header("Content-Type", "application/json")
        .header("User-Agent", "Tempo-Webhook/1.0")
        .header("X-Tempo-Event", event);

    if let Some(sec) = secret.map(|s| s.trim()).filter(|s| !s.is_empty()) {
        req = req.header("X-Tempo-Signature", sign_payload(sec, &body_bytes));
    }

    match req.body(body_bytes).send().await {
        Ok(resp) => {
            let status = resp.status().as_u16();
            let ok = resp.status().is_success();
            let text = resp.text().await.unwrap_or_default();
            let bounded: String = text.chars().take(4096).collect();
            OutboundWebhookResult {
                ok,
                status,
                body: bounded,
                error: if ok {
                    None
                } else {
                    Some(format!("Webhook returned HTTP {status}"))
                },
            }
        }
        Err(e) => OutboundWebhookResult {
            ok: false,
            status: 0,
            body: String::new(),
            error: Some(format!("webhook_request_failed: {e}")),
        },
    }
}

pub struct InboundWebhookServer {
    pub token: String,
    pub inject_to_live: Arc<std::sync::atomic::AtomicBool>,
    pub recent: Arc<Mutex<VecDeque<WebhookEventRecord>>>,
    port: Arc<Mutex<Option<u16>>>,
    task: Mutex<Option<JoinHandle<()>>>,
}

impl InboundWebhookServer {
    pub fn new(token: String, inject_to_live: bool) -> Self {
        Self {
            token,
            inject_to_live: Arc::new(std::sync::atomic::AtomicBool::new(inject_to_live)),
            recent: Arc::new(Mutex::new(VecDeque::with_capacity(MAX_WEBHOOK_LOG_ITEMS))),
            port: Arc::new(Mutex::new(None)),
            task: Mutex::new(None),
        }
    }

    pub fn status(&self) -> InboundWebhookStatus {
        let port = *self.port.lock().unwrap_or_else(|e| e.into_inner());
        let running = port.is_some()
            && self
                .task
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .as_ref()
                .is_some_and(|h| !h.is_finished());
        let recent_events = self
            .recent
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .iter()
            .cloned()
            .collect();

        InboundWebhookStatus {
            running,
            url: port.filter(|_| running).map(|p| format!("http://127.0.0.1:{p}/webhook")),
            port: port.filter(|_| running),
            token: self.token.clone(),
            inject_to_live: self.inject_to_live.load(std::sync::atomic::Ordering::SeqCst),
            recent_events,
        }
    }

    /// Starts the localhost-only HTTP webhook listener. Dynamically picks a free
    /// ephemeral port if `preferred_port` is occupied (never crashes on port conflict).
    pub async fn start<F>(&self, preferred_port: Option<u16>, on_event: F) -> Result<InboundWebhookStatus, String>
    where
        F: Fn(WebhookEventRecord) + Send + Sync + 'static,
    {
        self.stop();

        let target = preferred_port.unwrap_or(DEFAULT_WEBHOOK_PORT);
        let listener = match TcpListener::bind(("127.0.0.1", target)).await {
            Ok(l) => l,
            Err(_) => TcpListener::bind(("127.0.0.1", 0))
                .await
                .map_err(|e| format!("Failed to bind local webhook listener: {e}"))?,
        };
        let bound_port = listener
            .local_addr()
            .map_err(|e| format!("Failed to read bound address: {e}"))?
            .port();

        *self.port.lock().unwrap_or_else(|e| e.into_inner()) = Some(bound_port);

        let expected_token = self.token.clone();
        let inject_flag = Arc::clone(&self.inject_to_live);
        let recent_buf = Arc::clone(&self.recent);
        let on_event = Arc::new(on_event);

        let handle = tokio::spawn(async move {
            loop {
                let Ok((mut stream, _)) = listener.accept().await else {
                    break;
                };
                let token_clone = expected_token.clone();
                let inject_clone = Arc::clone(&inject_flag);
                let recent_clone = Arc::clone(&recent_buf);
                let cb = Arc::clone(&on_event);

                tokio::spawn(async move {
                    let mut buf = Vec::with_capacity(4096);
                    let mut tmp = [0u8; 2048];
                    let read_deadline = tokio::time::sleep(Duration::from_secs(3));
                    tokio::pin!(read_deadline);

                    let mut expected_total: Option<usize> = None;
                    loop {
                        tokio::select! {
                            _ = &mut read_deadline => break,
                            res = stream.read(&mut tmp) => {
                                match res {
                                    Ok(0) => break,
                                    Ok(n) => {
                                        buf.extend_from_slice(&tmp[..n]);
                                        if buf.len() > MAX_INBOUND_BODY_BYTES + 8192 {
                                            let _ = write_http(&mut stream, 413, r#"{"ok":false,"error":"payload_too_large"}"#).await;
                                            return;
                                        }
                                        if expected_total.is_none() {
                                            if let Some(pos) = find_header_end(&buf) {
                                                let cl = parse_content_length(&buf[..pos]);
                                                expected_total = Some(pos + 4 + cl);
                                            }
                                        }
                                        if let Some(total) = expected_total {
                                            if buf.len() >= total {
                                                break;
                                            }
                                        }
                                    }
                                    Err(_) => return,
                                }
                            }
                        }
                    }

                    let Some(header_end) = find_header_end(&buf) else {
                        let _ = write_http(&mut stream, 400, r#"{"ok":false,"error":"malformed_http"}"#).await;
                        return;
                    };

                    let header_str = String::from_utf8_lossy(&buf[..header_end]);
                    let mut lines = header_str.lines();
                    let req_line = lines.next().unwrap_or("");
                    let mut parts = req_line.split_whitespace();
                    let method = parts.next().unwrap_or("");
                    let path = parts.next().unwrap_or("/");

                    if method == "GET" && path == "/health" {
                        let _ = write_http(&mut stream, 200, r#"{"ok":true,"service":"tempo-webhooks"}"#).await;
                        return;
                    }

                    if method != "POST" || (!path.starts_with("/webhook")) {
                        let _ = write_http(&mut stream, 404, r#"{"ok":false,"error":"not_found"}"#).await;
                        return;
                    }

                    // Validate secret token
                    let mut authorized = false;
                    for line in lines {
                        if let Some((k, v)) = line.split_once(':') {
                            let kl = k.trim().to_ascii_lowercase();
                            let vt = v.trim();
                            if kl == "x-tempo-token" && vt == token_clone {
                                authorized = true;
                                break;
                            }
                            if kl == "authorization" {
                                if let Some(bearer) = vt.strip_prefix("Bearer ").or_else(|| vt.strip_prefix("bearer ")) {
                                    if bearer.trim() == token_clone {
                                        authorized = true;
                                        break;
                                    }
                                }
                            }
                        }
                    }

                    if !authorized {
                        let _ = write_http(&mut stream, 401, r#"{"ok":false,"error":"unauthorized"}"#).await;
                        return;
                    }

                    let body_bytes = &buf[(header_end + 4).min(buf.len())..];
                    let payload: Value = serde_json::from_slice(body_bytes).unwrap_or_else(|_| {
                        Value::String(String::from_utf8_lossy(body_bytes).to_string())
                    });

                    let hook_id = path
                        .trim_start_matches("/webhook")
                        .trim_start_matches('/')
                        .split('?')
                        .next()
                        .filter(|s| !s.is_empty())
                        .unwrap_or("default")
                        .to_string();

                    let record = WebhookEventRecord {
                        id: format!("wh-{}", uuid::Uuid::new_v4()),
                        hook_id,
                        received_at_ms: now_ms(),
                        payload,
                        injected_to_live: inject_clone.load(std::sync::atomic::Ordering::SeqCst),
                    };

                    {
                        let mut guard = recent_clone.lock().unwrap_or_else(|e| e.into_inner());
                        if guard.len() >= MAX_WEBHOOK_LOG_ITEMS {
                            guard.pop_back();
                        }
                        guard.push_front(record.clone());
                    }

                    cb(record.clone());

                    let ack = serde_json::json!({
                        "ok": true,
                        "id": record.id,
                        "hookId": record.hook_id,
                    });
                    let _ = write_http(&mut stream, 200, &ack.to_string()).await;
                });
            }
        });

        *self.task.lock().unwrap_or_else(|e| e.into_inner()) = Some(handle);
        Ok(self.status())
    }

    pub fn stop(&self) {
        if let Some(handle) = self.task.lock().unwrap_or_else(|e| e.into_inner()).take() {
            handle.abort();
        }
        *self.port.lock().unwrap_or_else(|e| e.into_inner()) = None;
    }
}

fn find_header_end(buf: &[u8]) -> Option<usize> {
    buf.windows(4).position(|w| w == b"\r\n\r\n")
}

fn parse_content_length(headers: &[u8]) -> usize {
    let text = String::from_utf8_lossy(headers);
    for line in text.lines() {
        if let Some((k, v)) = line.split_once(':') {
            if k.trim().eq_ignore_ascii_case("content-length") {
                if let Ok(len) = v.trim().parse::<usize>() {
                    return len.min(MAX_INBOUND_BODY_BYTES);
                }
            }
        }
    }
    0
}

async fn write_http(stream: &mut tokio::net::TcpStream, status: u16, json_body: &str) -> std::io::Result<()> {
    let reason = match status {
        200 => "OK",
        400 => "Bad Request",
        401 => "Unauthorized",
        404 => "Not Found",
        413 => "Payload Too Large",
        _ => "Error",
    };
    let resp = format!(
        "HTTP/1.1 {status} {reason}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{json_body}",
        json_body.len()
    );
    stream.write_all(resp.as_bytes()).await?;
    stream.flush().await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn inbound_webhook_verifies_token_and_records_event() {
        let srv = InboundWebhookServer::new("secret-123".into(), true);
        let received = Arc::new(Mutex::new(Vec::new()));
        let rec_clone = Arc::clone(&received);

        let st = srv
            .start(Some(0), move |ev| {
                rec_clone.lock().unwrap().push(ev);
            })
            .await
            .unwrap();
        assert!(st.running);
        let url = st.url.clone().unwrap();

        let client = reqwest::Client::new();
        // Missing token -> 401
        let unauth = client
            .post(format!("{url}/deploy"))
            .json(&serde_json::json!({ "status": "ok" }))
            .send()
            .await
            .unwrap();
        assert_eq!(unauth.status().as_u16(), 401);

        // Valid token -> 200 & captured in ring buffer
        let ok_resp = client
            .post(format!("{url}/deploy"))
            .header("X-Tempo-Token", "secret-123")
            .json(&serde_json::json!({ "status": "deployed", "env": "prod" }))
            .send()
            .await
            .unwrap();
        assert_eq!(ok_resp.status().as_u16(), 200);

        tokio::time::sleep(Duration::from_millis(40)).await;
        assert_eq!(received.lock().unwrap().len(), 1);
        assert_eq!(received.lock().unwrap()[0].hook_id, "deploy");
        assert_eq!(srv.status().recent_events.len(), 1);

        srv.stop();
        assert!(!srv.status().running);
    }

    #[tokio::test]
    async fn outbound_webhook_delivers_signed_post_payload() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            let (mut stream, _) = listener.accept().await.unwrap();
            let mut buf = vec![0u8; 4096];
            let n = stream.read(&mut buf).await.unwrap();
            let req = String::from_utf8_lossy(&buf[..n]).to_string();
            let _ = write_http(&mut stream, 200, r#"{"received":true}"#).await;
            req
        });

        let res = send_outbound_webhook(
            &format!("http://{addr}/hook"),
            "task.done",
            &serde_json::json!({ "id": 42 }),
            Some("my-secret"),
            5000,
        )
        .await;
        assert!(res.ok);
        assert_eq!(res.status, 200);
        let raw_req = server.await.unwrap();
        assert!(raw_req.to_ascii_lowercase().contains("x-tempo-event: task.done"));
        assert!(raw_req.to_ascii_lowercase().contains("x-tempo-signature: sha256="));
    }
}
