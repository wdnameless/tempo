//! Strict URL/link & local path opening guard + curated web site fallback.
//!
//! Ported from Freefall `src/freefall/open_links.py` and `src/freefall/open_sites.py`.
//! Blocks Windows UNC/network shares (`\\server\share`, `//server/share` — prevents
//! NTLM hash leaks), Win32 device paths (`\\?\`, `\\.\`), executable/script extensions
//! (including trailing-dot Windows tricks like `setup.exe.`), embedded credentials
//! (`@` in URL authority), unsafe `mailto:` query parameters, and code/file extensions
//! mistaken for web TLDs (`.py`, `.rs`, `.sh`, `.zip`, `.mov`).

/// Executable / script / shortcut extensions blocked from casual `open` path launches.
const BLOCKED_EXTENSIONS: &[&str] = &[
    "exe", "bat", "cmd", "com", "ps1", "psm1", "psd1", "lnk", "msi", "msp", "vbs", "vbe",
    "js", "jse", "wsf", "wsh", "hta", "scr", "pif", "reg", "url", "cpl", "msc", "jar",
    "inf", "scf", "appref-ms", "diagcab", "msix", "appx",
];

/// File-like extensions that happen to look like valid IANA TLDs (`.py`, `.rs`, `.sh`, `.ai`, `.zip`, `.mov`).
const FILE_LIKE_TLDS: &[&str] = &[
    "py", "rs", "sh", "zip", "mov", "tf", "pl", "ml", "md", "cc", "io", "ai", "go", "ts",
    "js", "so", "gg", "to", "pm", "fm", "am", "im", "ms", "ps", "as", "cs", "bs", "vc",
];

/// Code / file-manager apps where bare `main.py` or `logo.ai` is a filename, not a domain.
const FILE_APPS: &[&str] = &[
    "code",
    "cursor",
    "windsurf",
    "explorer",
    "idea64",
    "pycharm64",
    "webstorm64",
    "zed",
    "sublime_text",
    "notepad++",
    "notepad",
    "windowsterminal",
    "powershell",
    "pwsh",
    "cmd",
];

/// Curated well-known sites opened as fallback when no local desktop app matches.
const CURATED_SITES: &[(&[&str], &str)] = &[
    (&["youtube", "ютуб", "ютьюб"], "https://www.youtube.com/"),
    (&["github", "гитхаб"], "https://github.com/"),
    (&["gmail", "джимейл", "почта гугл"], "https://mail.google.com/"),
    (&["google drive", "гугл диск"], "https://drive.google.com/"),
    (&["google docs", "гугл докс"], "https://docs.google.com/"),
    (&["google sheets", "гугл таблицы"], "https://sheets.google.com/"),
    (&["google calendar", "гугл календарь"], "https://calendar.google.com/"),
    (&["google maps", "гугл карты"], "https://maps.google.com/"),
    (&["google", "гугл"], "https://www.google.com/"),
    (&["wikipedia", "википедия", "вики"], "https://www.wikipedia.org/"),
    (&["reddit", "реддит"], "https://www.reddit.com/"),
    (&["chatgpt", "чатгпт"], "https://chatgpt.com/"),
    (&["claude", "клод"], "https://claude.ai/"),
    (&["perplexity"], "https://www.perplexity.ai/"),
    (&["hacker news", "hn"], "https://news.ycombinator.com/"),
    (&["x", "twitter", "твиттер"], "https://x.com/"),
    (&["yandex", "яндекс"], "https://ya.ru/"),
    (&["yandex music", "яндекс музыка"], "https://music.yandex.ru/"),
    (&["twitch", "твич"], "https://www.twitch.tv/"),
    (&["netflix", "нетфликс"], "https://www.netflix.com/"),
    (&["figma", "фигма"], "https://www.figma.com/"),
    (&["notion", "ноушн"], "https://www.notion.so/"),
    (&["linear"], "https://linear.app/"),
];

/// Validates a URL or local path target before opening it via ShellExecute/browser.
/// Returns `Ok(())` when safe, or `Err(reason)` explaining the exact refusal.
pub fn validate_open_target(raw: &str) -> Result<(), &'static str> {
    let target = raw.trim();
    if target.is_empty() {
        return Err("empty_open_target");
    }
    if target.len() > 2048 {
        return Err("open_target_too_long");
    }
    if target.chars().any(|c| c.is_control()) {
        return Err("open_target_control_chars");
    }
    // Block UNC network shares & Win32 device paths (NTLM credential leak vector)
    if target.starts_with(r"\\") || target.starts_with("//") {
        return Err("blocked_unc_or_device_path");
    }
    let lower = target.to_ascii_lowercase();
    if lower.starts_with("file://") {
        let rest = &target[7..];
        if rest.starts_with("//") || (!rest.starts_with('/') && !rest.is_empty()) {
            return Err("blocked_remote_file_uri");
        }
    }
    if lower.starts_with("http://") || lower.starts_with("https://") {
        return validate_http_url(target);
    }
    if lower.starts_with("mailto:") {
        return validate_mailto_url(target);
    }
    // Local file path: block dangerous executable/script extensions (including trailing dots/spaces)
    if target.contains('\\') || target.contains('/') || target.starts_with('~') {
        if has_blocked_executable_extension(target) {
            return Err("blocked_executable_path");
        }
    }
    Ok(())
}

fn validate_http_url(url: &str) -> Result<(), &'static str> {
    let Some(scheme_idx) = url.find("://") else {
        return Err("invalid_url");
    };
    let rest = &url[scheme_idx + 3..];
    let auth_end = rest.find(['/', '?', '#']).unwrap_or(rest.len());
    let authority = &rest[..auth_end];
    if authority.is_empty() {
        return Err("empty_url_host");
    }
    if authority.contains('@') {
        return Err("blocked_url_userinfo");
    }
    if authority.contains('%') {
        return Err("blocked_encoded_url_host");
    }
    Ok(())
}

fn validate_mailto_url(url: &str) -> Result<(), &'static str> {
    let rest = &url[7..];
    let (addr, query) = match rest.split_once('?') {
        Some((a, q)) => (a, Some(q)),
        None => (rest, None),
    };
    if addr.is_empty() || !addr.contains('@') || addr.contains(char::is_whitespace) {
        return Err("invalid_mailto_address");
    }
    if let Some(q) = query {
        for pair in q.split('&') {
            if pair.is_empty() {
                continue;
            }
            let key = pair
                .split_once('=')
                .map(|(k, _)| k)
                .unwrap_or(pair)
                .to_ascii_lowercase();
            // Only safe mailto query headers allowed (blocks attachment/cli injection)
            if !matches!(key.as_str(), "subject" | "body" | "cc" | "bcc") {
                return Err("blocked_mailto_param");
            }
        }
    }
    Ok(())
}

/// Checks if a path has a blocked executable extension (handles Windows trailing dots/spaces).
pub fn has_blocked_executable_extension(path: &str) -> bool {
    let cleaned = path.trim_end_matches(['.', ' ', '\t']);
    let leaf = cleaned.rsplit(['\\', '/']).next().unwrap_or(cleaned);
    let Some((_, ext)) = leaf.rsplit_once('.') else {
        return false;
    };
    let ext_low = ext.to_ascii_lowercase();
    BLOCKED_EXTENSIONS.contains(&ext_low.as_str())
}

/// Looks up a curated well-known site URL for a spoken site name (EN + RU).
pub fn lookup_curated_site(name: &str) -> Option<&'static str> {
    let low = name.trim().to_lowercase();
    for &(aliases, url) in CURATED_SITES {
        if aliases.iter().any(|&a| a == low) {
            return Some(url);
        }
    }
    None
}

/// Returns true if `candidate` looks like a domain that should be opened as `https://...`,
/// taking care NOT to turn source filenames (`main.py`, `app.rs`, `logo.ai`) into URLs
/// when the active app is an editor/IDE/file manager.
pub fn bare_domain_to_https(candidate: &str, active_process: Option<&str>) -> Option<String> {
    let s = candidate.trim();
    if s.is_empty()
        || s.contains(char::is_whitespace)
        || s.contains("://")
        || s.contains('\\')
        || s.starts_with('/')
        || s.contains('@')
        || s.contains('%')
    {
        return None;
    }
    let host = s.split(['/', '?', '#']).next()?;
    let (left, tld) = host.rsplit_once('.')?;
    if left.is_empty()
        || tld.len() < 2
        || tld.len() > 12
        || !tld.bytes().all(|b| b.is_ascii_alphabetic())
        || !left
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'.'))
    {
        return None;
    }
    let tld_low = tld.to_ascii_lowercase();
    let in_file_app = active_process.is_some_and(|p| {
        let stem = p
            .rsplit(['\\', '/'])
            .next()
            .unwrap_or(p)
            .to_ascii_lowercase();
        let stem = stem.strip_suffix(".exe").unwrap_or(&stem);
        FILE_APPS.contains(&stem)
    });
    if in_file_app && FILE_LIKE_TLDS.contains(&tld_low.as_str()) {
        return None;
    }
    let url = format!("https://{s}");
    validate_open_target(&url).ok()?;
    Some(url)
}

/// Builds a direct safe search URL for zero-LLM fast voice commands (`search youtube/google/github/wikipedia`).
pub fn build_search_url(engine: &str, query: &str) -> Option<String> {
    let q = query.trim();
    if q.is_empty() || q.len() > 240 {
        return None;
    }
    let encoded: String = percent_encoding::utf8_percent_encode(
        q,
        percent_encoding::NON_ALPHANUMERIC,
    )
    .to_string();
    let url = match engine.trim().to_lowercase().as_str() {
        "google" | "гугл" | "гугле" => format!("https://www.google.com/search?q={encoded}"),
        "youtube" | "ютуб" | "ютубе" | "ютьюб" => {
            format!("https://www.youtube.com/results?search_query={encoded}")
        }
        "github" | "гитхаб" | "гитхабе" => format!("https://github.com/search?q={encoded}"),
        "wikipedia" | "википедия" | "википедии" | "вики" => {
            format!("https://en.wikipedia.org/w/index.php?search={encoded}")
        }
        "yandex" | "яндекс" | "яндексе" => format!("https://ya.ru/search/?text={encoded}"),
        _ => return None,
    };
    validate_open_target(&url).ok()?;
    Some(url)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn blocks_unc_device_executables_and_bad_urls() {
        assert_eq!(
            validate_open_target(r"\\evil-server\share\doc.pdf"),
            Err("blocked_unc_or_device_path")
        );
        assert_eq!(
            validate_open_target("//evil-server/share"),
            Err("blocked_unc_or_device_path")
        );
        assert_eq!(
            validate_open_target(r"\\?\C:\Windows\System32\cmd.exe"),
            Err("blocked_unc_or_device_path")
        );
        assert_eq!(
            validate_open_target(r"C:\Users\me\Downloads\setup.exe."),
            Err("blocked_executable_path")
        );
        assert_eq!(
            validate_open_target(r"C:\Users\me\script.ps1"),
            Err("blocked_executable_path")
        );
        assert_eq!(
            validate_open_target("https://user:pass@example.com/"),
            Err("blocked_url_userinfo")
        );
        assert_eq!(
            validate_open_target("mailto:bob@example.com?attach=C:\\secrets.txt"),
            Err("blocked_mailto_param")
        );
        assert_eq!(
            validate_open_target("mailto:bob@example.com?subject=Hi&body=Test"),
            Ok(())
        );
        assert_eq!(validate_open_target("https://github.com/openai"), Ok(()));
    }

    #[test]
    fn avoids_turning_code_files_into_urls_inside_ides() {
        assert_eq!(bare_domain_to_https("main.py", Some("Code.exe")), None);
        assert_eq!(bare_domain_to_https("lib.rs", Some("cursor.exe")), None);
        assert_eq!(
            bare_domain_to_https("github.com", Some("Code.exe")).as_deref(),
            Some("https://github.com")
        );
    }

    #[test]
    fn resolves_curated_sites_and_search_urls() {
        assert_eq!(lookup_curated_site("ютуб"), Some("https://www.youtube.com/"));
        assert_eq!(lookup_curated_site("GitHub"), Some("https://github.com/"));
        let u = build_search_url("youtube", "rust async").unwrap();
        assert!(u.starts_with("https://www.youtube.com/results?search_query="));
    }
}
