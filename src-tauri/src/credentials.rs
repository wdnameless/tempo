//! API key storage.
//!
//! The key used to sit in `alarmer.json` next to the alarms, which meant the
//! app's own "export a backup" feature also exported the user's credentials —
//! and they travelled through any bug report that included the file. It now
//! lives in the OS credential store (Windows Credential Manager, Keychain,
//! Secret Service).
//!
//! Reading degrades rather than fails: a machine with no credential store still
//! runs the app, it just cannot remember the key between sessions.

use keyring::Entry;

const SERVICE: &str = "com.alarmer.smart";
const ACCOUNT: &str = "ai-api-key";

fn entry_for(account: &str) -> Result<Entry, String> {
    Entry::new(SERVICE, account).map_err(|e| format!("credential store unavailable: {e}"))
}

/// Stores the key under `account`, or clears it when `key` is empty.
///
/// Split out from the account name so a test can round-trip through the real
/// store without touching the credential the running application uses.
pub(crate) fn set_for(account: &str, key: &str) -> Result<(), String> {
    let entry = entry_for(account)?;
    if key.trim().is_empty() {
        // Deleting a missing entry is not an error worth surfacing.
        return match entry.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(e) => Err(format!("could not clear the saved key: {e}")),
        };
    }
    entry
        .set_password(key)
        .map_err(|e| format!("could not save the key: {e}"))
}

pub(crate) fn read_provider(account: &str) -> Result<Option<String>, String> {
    let entry = entry_for(account).map_err(|_| "provider_storage")?;
    match entry.get_password() {
        Ok(value) => Ok(Some(value)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(_) => Err("provider_storage".into()),
    }
}

fn get_for(account: &str) -> Option<String> {
    let entry = entry_for(account).ok()?;
    match entry.get_password() {
        Ok(key) if !key.trim().is_empty() => Some(key),
        _ => None,
    }
}

/// Stores the key, or clears it when `key` is empty.
pub fn set(key: &str) -> Result<(), String> {
    set_for(ACCOUNT, key)
}

/// Reads the stored key. `None` when nothing is stored or the store is absent.
pub fn get() -> Option<String> {
    get_for(ACCOUNT)
}

/// True when a key is available, without exposing it.
pub fn has() -> bool {
    get().is_some()
}

const GOOGLE_LIVE_ACCOUNT: &str = "google-live-key";
const LIVE_EXECUTOR_ACCOUNT: &str = "live-executor-key";
const LIVE_HINDSIGHT_ACCOUNT: &str = "live-hindsight-key";
const STT_CLOUD_ACCOUNT: &str = "stt-cloud-key";
const INTERVIEW_COACH_ACCOUNT: &str = "interview-coach-key";

/// Stores the Gemini Live API key, or clears it when `key` is empty.
pub fn set_live(key: &str) -> Result<(), String> {
    set_for(GOOGLE_LIVE_ACCOUNT, key)
}

/// Reads the stored Gemini Live API key. `None` when nothing is stored or the store is absent.
pub fn get_live() -> Option<String> {
    get_for(GOOGLE_LIVE_ACCOUNT)
}

/// Stores the optional dedicated Executor model API key (e.g. OpenRouter / OpenAI / custom),
/// or clears it when `key` is empty.
pub fn set_live_executor(key: &str) -> Result<(), String> {
    set_for(LIVE_EXECUTOR_ACCOUNT, key)
}

/// Reads the dedicated Executor model API key, if stored.
pub fn get_live_executor() -> Option<String> {
    get_for(LIVE_EXECUTOR_ACCOUNT)
}

/// True when a dedicated Executor model API key is stored.
pub fn has_live_executor() -> bool {
    get_live_executor().is_some()
}

/// Stores the optional Hindsight Memory API key, or clears it when `key` is empty.
pub fn set_live_hindsight(key: &str) -> Result<(), String> {
    set_for(LIVE_HINDSIGHT_ACCOUNT, key)
}

/// Reads the stored Hindsight Memory API key, if any.
pub fn get_live_hindsight() -> Option<String> {
    get_for(LIVE_HINDSIGHT_ACCOUNT)
}

/// True when a Hindsight Memory API key is stored.
pub fn has_live_hindsight() -> bool {
    get_live_hindsight().is_some()
}

/// Stores the dedicated Cloud (BYOK) STT API key, or clears it when `key` is empty.
pub fn set_stt_cloud(key: &str) -> Result<(), String> {
    set_for(STT_CLOUD_ACCOUNT, key)
}

/// Reads the dedicated Cloud (BYOK) STT API key, if stored.
pub fn get_stt_cloud() -> Option<String> {
    get_for(STT_CLOUD_ACCOUNT)
}

/// True when a dedicated Cloud (BYOK) STT API key is stored.
pub fn has_stt_cloud() -> bool {
    get_stt_cloud().is_some()
}

pub fn set_interview_coach(key: &str) -> Result<(), String> {
    set_for(INTERVIEW_COACH_ACCOUNT, key.trim())
}

pub fn get_interview_coach() -> Option<String> {
    get_for(INTERVIEW_COACH_ACCOUNT)
}

pub fn has_interview_coach() -> bool {
    get_interview_coach().is_some()
}

/// Validates that a preset key id contains only `[a-z0-9-]` to prevent injection into credential account names.
pub fn validate_key_id(id: &str) -> Result<(), String> {
    if id.is_empty() {
        return Err("preset key id cannot be empty".to_string());
    }
    if !id.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-') {
        return Err(format!("invalid key id '{id}': only [a-z0-9-] allowed"));
    }
    Ok(())
}

fn translate_account_for(id: &str) -> Result<String, String> {
    validate_key_id(id)?;
    Ok(format!("translate_key_{id}"))
}

/// Stores the API key for a translation preset, or clears it when `key` is empty.
pub fn translate_key_set(id: &str, key: &str) -> Result<(), String> {
    let account = translate_account_for(id)?;
    set_for(&account, key)
}

/// Reads the API key stored for a translation preset. `None` when absent or invalid id.
pub fn translate_key_get(id: &str) -> Option<String> {
    let account = translate_account_for(id).ok()?;
    get_for(&account)
}

/// True when an API key is available for a translation preset, without exposing it.
pub fn translate_key_has(id: &str) -> bool {
    translate_key_get(id).is_some()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Each test uses its own account name: the store is machine-wide and the
    /// suite runs in parallel, so sharing one name let a clearing test wipe the
    /// entry another test was asserting on — and both of them fought over the
    /// credential the running application actually uses.
    fn scratch_account() -> String {
        format!("ai-api-key-test-{}", std::process::id())
    }

    /// Round-trips through the real credential store when the platform has one.
    #[test]
    fn set_get_and_clear_round_trip() {
        let account = scratch_account();

        if set_for(&account, "sk-alarmer-test-key").is_err() {
            // No credential store on this machine; the app is designed to run
            // without one, so there is nothing to assert.
            return;
        }

        assert_eq!(get_for(&account).as_deref(), Some("sk-alarmer-test-key"));

        set_for(&account, "").expect("clearing must succeed");
        assert_eq!(get_for(&account), None);
    }

    #[test]
    fn an_empty_key_is_never_stored_as_a_real_value() {
        let account = format!("{}-empty", scratch_account());

        if set_for(&account, "").is_err() {
            return;
        }
        assert_ne!(get_for(&account).as_deref(), Some(""));

        // Leave no trace in the user's credential store.
        let _ = set_for(&account, "");
    }

    /// The application's own credential is never touched by the suite.
    #[test]
    fn the_suite_does_not_write_the_application_account() {
        let before = get();
        let account = format!("{}-isolation", scratch_account());

        if set_for(&account, "sk-isolation-probe").is_err() {
            return;
        }
        let _ = set_for(&account, "");

        assert_eq!(get(), before, "the application's key must be left alone");
    }

    #[test]
    fn translate_key_id_sanitization_accepts_valid() {
        assert!(validate_key_id("default").is_ok());
        assert!(validate_key_id("openai-4o").is_ok());
        assert!(validate_key_id("engine-123").is_ok());
        assert!(validate_key_id("a-b-c").is_ok());
    }

    #[test]
    fn translate_key_id_sanitization_rejects_invalid_and_injections() {
        assert!(validate_key_id("").is_err());
        assert!(validate_key_id("UPPERCASE").is_err());
        assert!(validate_key_id("key_underscore").is_err());
        assert!(validate_key_id("key with space").is_err());
        assert!(validate_key_id("../traversal").is_err());
        assert!(validate_key_id("key:colon").is_err());
        assert!(validate_key_id("key/slash").is_err());
        assert!(validate_key_id("key\0null").is_err());
        assert!(validate_key_id("русский").is_err());
    }

    #[test]
    fn translate_key_set_rejects_invalid_id() {
        assert!(translate_key_set("INVALID_ID", "secret").is_err());
        assert!(translate_key_set("../bad", "secret").is_err());
        assert_eq!(translate_key_get("INVALID_ID"), None);
        assert!(!translate_key_has("INVALID_ID"));
    }

    #[test]
    fn translate_key_round_trip() {
        let id = format!("test-{}", std::process::id());
        if translate_key_set(&id, "secret-test-key").is_err() {
            return;
        }
        assert!(translate_key_has(&id));
        assert_eq!(translate_key_get(&id).as_deref(), Some("secret-test-key"));

        translate_key_set(&id, "").expect("clearing must succeed");
        assert!(!translate_key_has(&id));
        assert_eq!(translate_key_get(&id), None);
    }
}
