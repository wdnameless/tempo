use crate::credentials;
use serde::{Deserialize, Serialize};
use std::sync::Mutex;

const INDEX: &str = "custom-ai-provider-ids";
const LIMIT: usize = 24;
static WRITE: Mutex<()> = Mutex::new(());

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Profile {
    pub id: String,
    pub name: String,
    pub base_url: String,
    pub model: String,
}

#[derive(Serialize, Deserialize)]
struct Stored {
    profile: Profile,
    key: String,
}

pub fn validate_url(raw: &str) -> Result<String, String> {
    let invalid = || "provider_url_invalid".to_string();
    let input = raw.trim();
    if input.len() > 512 || input.contains(['\\', '\n', '\r', '\t']) {
        return Err(invalid());
    }
    let url = reqwest::Url::parse(input).map_err(|_| invalid())?;
    if url.host_str().is_none() || !url.username().is_empty() || url.password().is_some()
        || url.query().is_some() || url.fragment().is_some()
        || !(url.scheme() == "https" || (url.scheme() == "http" && matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"))))
    {
        return Err(invalid());
    }
    Ok(url.as_str().trim_end_matches('/').to_owned())
}

pub fn validate_model(model: &str) -> Result<(), String> {
    if model.trim().is_empty() || model.trim().eq_ignore_ascii_case("auto") || model.len() > 256 || model.contains(char::is_control) {
        return Err("provider_invalid".into());
    }
    Ok(())
}

fn account(id: &str) -> Result<String, String> {
    let parsed = uuid::Uuid::parse_str(id).map_err(|_| "provider_invalid")?;
    if parsed.to_string() != id { return Err("provider_invalid".into()); }
    Ok(format!("custom-ai-{id}"))
}

fn read(id: &str) -> Result<Stored, String> {
    let raw = credentials::read_provider(&account(id)?)?.ok_or("provider_not_found")?;
    let entry: Stored = serde_json::from_str(&raw).map_err(|_| "provider_storage")?;
    if entry.profile.id != id || entry.key.trim().is_empty() { return Err("provider_storage".into()); }
    Ok(entry)
}

pub fn resolve(id: &str) -> Result<(String, String), String> {
    let entry = read(id)?;
    Ok((validate_url(&entry.profile.base_url)?, entry.key))
}

fn ids() -> Result<Vec<String>, String> {
    match credentials::read_provider(INDEX)? {
        None => Ok(Vec::new()),
        Some(value) => serde_json::from_str(&value).map_err(|_| "provider_storage".into()),
    }
}

fn write_ids(ids: &[String]) -> Result<(), String> {
    let text = serde_json::to_string(ids).map_err(|_| "provider_storage")?;
    credentials::set_for(INDEX, &text).map_err(|_| "provider_storage".into())
}

#[tauri::command]
pub fn providers_list() -> Result<Vec<Profile>, String> {
    let _guard = WRITE.lock().map_err(|_| "provider_storage")?;
    ids()?.iter().map(|id| read(id).map(|s| s.profile)).collect()
}

fn prepare(mut profile: Profile, key: String, previous: Option<Stored>) -> Result<Stored, String> {
    profile.name = profile.name.trim().to_owned();
    profile.model = profile.model.trim().to_owned();
    profile.base_url = validate_url(&profile.base_url)?;
    if profile.name.is_empty() || profile.name.len() > 120 || profile.name.contains(char::is_control) {
        return Err("provider_invalid".into());
    }
    validate_model(&profile.model)?;
    let key = if key.trim().is_empty() {
        previous.filter(|s| s.profile.base_url == profile.base_url).ok_or("provider_key_required")?.key
    } else {
        key.trim().to_owned()
    };
    if key.contains(char::is_control) { return Err("provider_invalid".into()); }
    Ok(Stored { profile, key })
}

#[tauri::command]
pub fn provider_save(mut profile: Profile, key: String) -> Result<Profile, String> {
    let _guard = WRITE.lock().map_err(|_| "provider_storage")?;
    let mut list = ids()?;
    let create = profile.id.is_empty();
    let previous = if create {
        if list.len() >= LIMIT { return Err("provider_limit".into()); }
        profile.id = uuid::Uuid::new_v4().to_string();
        None
    } else {
        if !list.contains(&profile.id) { return Err("provider_not_found".into()); }
        Some(read(&profile.id)?)
    };
    let entry = prepare(profile, key, previous)?;
    let target = account(&entry.profile.id)?;
    let raw = serde_json::to_string(&entry).map_err(|_| "provider_storage")?;
    credentials::set_for(&target, &raw).map_err(|_| "provider_storage")?;
    if create {
        list.push(entry.profile.id.clone());
        if let Err(error) = write_ids(&list) {
            let _ = credentials::set_for(&target, "");
            return Err(error);
        }
    }
    Ok(entry.profile)
}

#[tauri::command]
pub fn provider_delete(id: String) -> Result<(), String> {
    let _guard = WRITE.lock().map_err(|_| "provider_storage")?;
    let mut list = ids()?;
    let index = list.iter().position(|v| v == &id).ok_or("provider_not_found")?;
    let target = account(&id)?;
    list.remove(index);
    write_ids(&list)?;
    if credentials::set_for(&target, "").is_err() {
        list.insert(index, id);
        write_ids(&list)?;
        return Err("provider_storage".into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn remote_http_and_embedded_secrets_are_rejected() {
        for url in ["http://example.org/v1", "http://localhost.example.com/v1", "https://user:pass@example.org/v1", "https://host/v1?key=x", "file:///a", "https://host/v1#x"] {
            assert!(validate_url(url).is_err());
        }
        assert_eq!(validate_url("http://127.0.0.1:8081/v1/").unwrap(), "http://127.0.0.1:8081/v1");
        assert_eq!(validate_url("https://EXAMPLE.com/api/v1/").unwrap(), "https://example.com/api/v1");
    }

    #[test]
    fn key_is_bound_to_full_endpoint_and_not_serialized_with_metadata() {
        let mut profile = Profile { name: "Local".into(), id: String::new(), model: "auto:chat".into(), base_url: "https://host/v1".into() };
        let saved = prepare(profile.clone(), "test-credential".into(), None).unwrap();
        assert!(!serde_json::to_string(&saved.profile).unwrap().contains("test-credential"));
        let saved = prepare(profile.clone(), String::new(), Some(saved)).unwrap();
        assert_eq!(saved.key, "test-credential");
        profile.base_url.push_str("/other");
        assert!(prepare(profile, String::new(), Some(saved)).is_err());
        assert!(validate_model(" auto ").is_err());
        assert!(account("ai-api-key").is_err());
    }
}
