//! Local-only Chrome DevTools Protocol (CDP) bridge for DOM-accurate browser control.
//!
//! Connects ONLY to loopback `127.0.0.1` (`--remote-debugging-port=9222` on Chrome/Edge/Arc).
//! Enables zero-misclick tab listing, CSS/ARIA clicking, form filling (with password-input
//! refusal), and structured interactive DOM inspection without fragile OCR or blind pixels.

use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio_tungstenite::tungstenite::Message;

pub const DEFAULT_CDP_PORT: u16 = 9222;
const CDP_HTTP_TIMEOUT: Duration = Duration::from_secs(2);
const CDP_WS_TIMEOUT: Duration = Duration::from_secs(5);

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CdpTab {
    pub id: String,
    pub title: String,
    pub url: String,
    #[serde(rename = "type", default)]
    pub kind: String,
    #[serde(rename = "webSocketDebuggerUrl", default)]
    pub ws_url: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CdpAction {
    ReadDom { max_elements: usize },
    Click { selector: String },
    Fill { selector: String, text: String },
    Navigate { url: String },
}

/// Validates that a CDP WebSocket URL points strictly to local loopback.
pub fn validate_loopback_ws_url(url: &str) -> Result<(), &'static str> {
    let rest = url
        .strip_prefix("ws://")
        .ok_or("cdp_ws_must_use_ws_scheme")?;
    let host_port = rest.split('/').next().unwrap_or("");
    let host = host_port.split(':').next().unwrap_or("");
    if host == "127.0.0.1" || host == "localhost" {
        Ok(())
    } else {
        Err("cdp_non_loopback_rejected")
    }
}

/// Validates navigation targets (only http/https — never javascript:/file:/data:).
pub fn validate_navigate_url(url: &str) -> Result<(), &'static str> {
    let lower = url.trim().to_ascii_lowercase();
    if lower.starts_with("https://") || lower.starts_with("http://") {
        Ok(())
    } else {
        Err("cdp_unsafe_url_scheme")
    }
}

/// Builds a safe, injection-free JavaScript snippet for CDP `Runtime.evaluate`.
pub fn build_cdp_js(action: &CdpAction) -> Result<String, String> {
    match action {
        CdpAction::ReadDom { max_elements } => {
            let cap = (*max_elements).clamp(5, 80);
            Ok(format!(
                "(() => {{ \
                  const buildSel = (el) => {{ \
                    if (el.id) return '#' + CSS.escape(el.id); \
                    const tag = el.tagName.toLowerCase(); \
                    for (const attr of ['data-testid', 'aria-label', 'name', 'placeholder', 'title']) {{ \
                      const val = el.getAttribute(attr); \
                      if (val) {{ \
                        const cand = tag + '[' + attr + '=' + JSON.stringify(val) + ']'; \
                        if (document.querySelectorAll(cand).length === 1) return cand; \
                      }} \
                    }} \
                    const parts = []; \
                    let cur = el; \
                    while (cur && cur.nodeType === 1 && cur !== document.body && parts.length < 5) {{ \
                      let seg = cur.tagName.toLowerCase(); \
                      if (cur.id) {{ parts.unshift('#' + CSS.escape(cur.id)); break; }} \
                      let nth = 1, sib = cur.previousElementSibling; \
                      while (sib) {{ if (sib.tagName === cur.tagName) nth++; sib = sib.previousElementSibling; }} \
                      seg += ':nth-of-type(' + nth + ')'; \
                      parts.unshift(seg); \
                      cur = cur.parentElement; \
                    }} \
                    return parts.join(' > '); \
                  }}; \
                  const els = Array.from(document.querySelectorAll('a,button,input,textarea,select,[contenteditable=\"true\"],[role=\"button\"],[role=\"tab\"],[role=\"textbox\"],[role=\"menuitem\"]')); \
                  const out = []; \
                  for (const el of els) {{ \
                    if (out.length >= {cap}) break; \
                    const r = el.getBoundingClientRect(); \
                    if (r.width <= 0 || r.height <= 0) continue; \
                    const isPwd = el.tagName === 'INPUT' && (el.type || '').toLowerCase() === 'password'; \
                    out.push({{ \
                      tag: el.tagName.toLowerCase(), \
                      role: el.getAttribute('role') || '', \
                      id: el.id || '', \
                      name: el.getAttribute('name') || '', \
                      ariaLabel: el.getAttribute('aria-label') || '', \
                      text: (el.innerText || el.value || '').trim().slice(0, 80), \
                      placeholder: el.getAttribute('placeholder') || '', \
                      isPassword: isPwd, \
                      selector: buildSel(el) \
                    }}); \
                  }} \
                  return JSON.stringify({{ title: document.title, url: location.href, count: out.length, elements: out }}); \
                }})()"
            ))
        }
        CdpAction::Click { selector } => {
            let sel = selector.trim();
            if sel.is_empty() {
                return Err("cdp_empty_selector".into());
            }
            let sel_json = serde_json::to_string(sel).map_err(|e| e.to_string())?;
            Ok(format!(
                "(() => {{ \
                  const el = document.querySelector({sel_json}); \
                  if (!el) return JSON.stringify({{ ok: false, error: 'element_not_found' }}); \
                  el.scrollIntoView({{ block: 'center', inline: 'center' }}); \
                  el.focus?.(); \
                  el.click(); \
                  return JSON.stringify({{ ok: true, tag: el.tagName.toLowerCase(), text: (el.innerText || '').trim().slice(0, 80) }}); \
                }})()"
            ))
        }
        CdpAction::Fill { selector, text } => {
            let sel = selector.trim();
            if sel.is_empty() {
                return Err("cdp_empty_selector".into());
            }
            let sel_json = serde_json::to_string(sel).map_err(|e| e.to_string())?;
            let text_json = serde_json::to_string(text).map_err(|e| e.to_string())?;
            Ok(format!(
                "(() => {{ \
                  const el = document.querySelector({sel_json}); \
                  if (!el) return JSON.stringify({{ ok: false, error: 'element_not_found' }}); \
                  if (el.tagName === 'INPUT' && (el.type || '').toLowerCase() === 'password') {{ \
                    return JSON.stringify({{ ok: false, error: 'password_field_blocked' }}); \
                  }} \
                  el.scrollIntoView({{ block: 'center', inline: 'center' }}); \
                  el.focus(); \
                  if (el.isContentEditable) {{ \
                    el.textContent = {text_json}; \
                    el.dispatchEvent(new InputEvent('input', {{ bubbles: true, inputType: 'insertReplacementText', data: {text_json} }})); \
                    return JSON.stringify({{ ok: true, verified: (el.textContent || '') === {text_json} }}); \
                  }} \
                  const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype; \
                  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set; \
                  if (setter) setter.call(el, {text_json}); else el.value = {text_json}; \
                  el.dispatchEvent(new InputEvent('input', {{ bubbles: true, inputType: 'insertReplacementText', data: {text_json} }})); \
                  el.dispatchEvent(new Event('change', {{ bubbles: true }})); \
                  return JSON.stringify({{ ok: true, verified: el.value === {text_json} }}); \
                }})()"
            ))
        }
        CdpAction::Navigate { url } => {
            validate_navigate_url(url)?;
            Ok(String::new())
        }
    }
}

/// Lists open page tabs from a local Chrome/Edge remote-debugging instance on `127.0.0.1:{port}`.
pub async fn list_tabs(port: u16) -> Result<Vec<CdpTab>, String> {
    let url = format!("http://127.0.0.1:{port}/json/list");
    let client = reqwest::Client::builder()
        .timeout(CDP_HTTP_TIMEOUT)
        .build()
        .map_err(|e| format!("cdp_http_client_failed: {e}"))?;
    let resp = client
        .get(&url)
        .send()
        .await
        .map_err(|_| format!("cdp_not_available: start browser with --remote-debugging-port={port}"))?;
    if !resp.status().is_success() {
        return Err(format!("cdp_http_status_{}", resp.status().as_u16()));
    }
    let all: Vec<CdpTab> = resp
        .json()
        .await
        .map_err(|e| format!("cdp_invalid_tab_list: {e}"))?;
    Ok(all
        .into_iter()
        .filter(|t| t.kind == "page" && t.ws_url.is_some())
        .collect())
}

/// Executes a single DOM/page action on the selected (or first) CDP page tab.
pub async fn execute_cdp_action(
    port: u16,
    tab_id: Option<&str>,
    action: CdpAction,
) -> Result<Value, String> {
    let tabs = list_tabs(port).await?;
    let tab = match tab_id.map(str::trim).filter(|s| !s.is_empty()) {
        Some(id) => tabs.into_iter().find(|t| t.id == id),
        None => tabs.into_iter().next(),
    }
    .ok_or_else(|| "cdp_no_matching_tab".to_string())?;

    let ws_url = tab.ws_url.as_deref().ok_or("cdp_missing_ws_url")?;
    validate_loopback_ws_url(ws_url)?;

    let (method, params) = match &action {
        CdpAction::Navigate { url } => {
            validate_navigate_url(url)?;
            ("Page.navigate", json!({ "url": url.trim() }))
        }
        _ => {
            let expr = build_cdp_js(&action)?;
            (
                "Runtime.evaluate",
                json!({
                    "expression": expr,
                    "returnByValue": true,
                    "awaitPromise": false
                }),
            )
        }
    };

    let connect = tokio_tungstenite::connect_async(ws_url);
    let (mut ws, _) = tokio::time::timeout(CDP_WS_TIMEOUT, connect)
        .await
        .map_err(|_| "cdp_ws_connect_timeout".to_string())?
        .map_err(|e| format!("cdp_ws_connect_failed: {e}"))?;

    let req = json!({ "id": 1, "method": method, "params": params });
    ws.send(Message::Text(req.to_string().into()))
        .await
        .map_err(|e| format!("cdp_ws_send_failed: {e}"))?;

    let reply = tokio::time::timeout(CDP_WS_TIMEOUT, async {
        while let Some(msg) = ws.next().await {
            if let Ok(Message::Text(txt)) = msg {
                if let Ok(v) = serde_json::from_str::<Value>(&txt) {
                    if v.get("id").and_then(Value::as_u64) == Some(1) {
                        return Ok(v);
                    }
                }
            }
        }
        Err("cdp_ws_closed".to_string())
    })
    .await
    .map_err(|_| "cdp_ws_reply_timeout".to_string())??;

    let _ = ws.close(None).await;

    if let Some(err) = reply.get("error") {
        return Err(format!("cdp_rpc_error: {err}"));
    }
    if let Some(val_str) = reply
        .pointer("/result/result/value")
        .and_then(Value::as_str)
    {
        if let Ok(parsed) = serde_json::from_str::<Value>(val_str) {
            return Ok(parsed);
        }
    }
    Ok(json!({ "ok": true, "tabId": tab.id, "title": tab.title, "result": reply.get("result") }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn loopback_and_url_validators_block_remote_hosts_and_javascript_schemes() {
        assert!(validate_loopback_ws_url("ws://127.0.0.1:9222/devtools/page/ABC").is_ok());
        assert!(validate_loopback_ws_url("ws://localhost:9222/devtools/page/ABC").is_ok());
        assert!(validate_loopback_ws_url("ws://192.168.1.5:9222/devtools/page/ABC").is_err());
        assert!(validate_loopback_ws_url("wss://127.0.0.1:9222/devtools/page/ABC").is_err());

        assert!(validate_navigate_url("https://github.com/walidboulanouar/freefall").is_ok());
        assert!(validate_navigate_url("http://127.0.0.1:3000").is_ok());
        assert!(validate_navigate_url("javascript:alert(1)").is_err());
        assert!(validate_navigate_url("file:///C:/Windows/win.ini").is_err());
    }

    #[test]
    fn build_cdp_js_escapes_inputs_and_guards_password_fields() {
        let js = build_cdp_js(&CdpAction::Fill {
            selector: "input[name=\"email\"]".into(),
            text: "a'b\"c\\d".into(),
        })
        .unwrap();
        assert!(js.contains("password_field_blocked"));
        assert!(js.contains("verified:"));
        assert!(build_cdp_js(&CdpAction::Click { selector: "   ".into() }).is_err());
    }
}
