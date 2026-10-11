//! Reference module: Wiktionary definitions, Wikipedia summaries,
//! Wikimedia Commons image search, and offline CSV glossary lookup.

use serde::{Deserialize, Serialize};
use std::time::Duration;

pub const REFERENCE_TIMEOUT: Duration = Duration::from_secs(15);
const HTTP_USER_AGENT: &str = "TempoTranslator/0.23 (desktop app; https://github.com/tempo)";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Definition {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub wiktionary: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub wikipedia: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RefImage {
    pub thumb_url: String,
    pub page_url: String,
    pub license: String,
    pub title: String,
}


#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RefError {
    Empty(String),
    Offline(String),
    Timeout,
}

impl std::fmt::Display for RefError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Empty(details) => write!(f, "empty: {details}"),
            Self::Offline(details) => write!(f, "offline: {details}"),
            Self::Timeout => write!(f, "timeout: reference request exceeded 15s limit"),
        }
    }
}

impl std::error::Error for RefError {}

/// Builds Wikipedia REST summary URL for a term and language.
pub fn build_wikipedia_summary_url(term: &str, lang: &str) -> String {
    let clean_lang = normalize_lang(lang);
    let encoded = percent_encoding::utf8_percent_encode(term.trim(), percent_encoding::NON_ALPHANUMERIC);
    format!("https://{clean_lang}.wikipedia.org/api/rest_v1/page/summary/{encoded}")
}

/// Builds Wiktionary REST definition URL for a term and language.
pub fn build_wiktionary_def_url(term: &str, lang: &str) -> String {
    let clean_lang = normalize_lang(lang);
    let encoded = percent_encoding::utf8_percent_encode(term.trim(), percent_encoding::NON_ALPHANUMERIC);
    format!("https://{clean_lang}.wiktionary.org/api/rest_v1/page/definition/{encoded}")
}

/// Builds Wikimedia Commons search API URL for image previews.
pub fn build_commons_search_url(term: &str, limit: usize) -> String {
    let encoded = percent_encoding::utf8_percent_encode(term.trim(), percent_encoding::NON_ALPHANUMERIC);
    format!(
        "https://commons.wikimedia.org/w/api.php?action=query&generator=search&gsrsearch={encoded}&gsrlimit={limit}&gsrnamespace=6&prop=imageinfo&iiprop=url|extmetadata&iiurlwidth=320&format=json&formatversion=2"
    )
}

fn normalize_lang(lang: &str) -> &str {
    let trimmed = lang.trim();
    if trimmed.is_empty() || trimmed.eq_ignore_ascii_case("auto") {
        "en"
    } else {
        trimmed
    }
}

fn make_http_client() -> Result<reqwest::Client, RefError> {
    reqwest::Client::builder()
        .timeout(REFERENCE_TIMEOUT)
        .user_agent(HTTP_USER_AGENT)
        .build()
        .map_err(|e| RefError::Offline(format!("failed to initialize HTTP client: {e}")))
}

fn map_reqwest_error(err: reqwest::Error) -> RefError {
    if err.is_timeout() {
        RefError::Timeout
    } else {
        RefError::Offline(err.to_string())
    }
}

async fn get_json(client: &reqwest::Client, url: &str) -> Result<Option<serde_json::Value>, RefError> {
    let resp = match client.get(url).send().await {
        Ok(r) => r,
        Err(e) => return Err(map_reqwest_error(e)),
    };

    if resp.status() == reqwest::StatusCode::NOT_FOUND || !resp.status().is_success() {
        return Ok(None);
    }

    match resp.json::<serde_json::Value>().await {
        Ok(v) => Ok(Some(v)),
        Err(_) => Ok(None),
    }
}

async fn fetch_json_with_en_fallback<F>(
    client: &reqwest::Client,
    term: &str,
    lang: &str,
    url_builder: F,
) -> Result<Option<serde_json::Value>, RefError>
where
    F: Fn(&str, &str) -> String,
{
    let url = url_builder(term, lang);
    if let Some(val) = get_json(client, &url).await? {
        return Ok(Some(val));
    }

    let clean_lang = normalize_lang(lang);
    if clean_lang != "en" {
        let en_url = url_builder(term, "en");
        if let Some(val) = get_json(client, &en_url).await? {
            return Ok(Some(val));
        }
    }

    Ok(None)
}

/// Cleans raw HTML tags and converts basic HTML entities to plain text.
pub fn strip_html_tags(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut in_tag = false;

    for ch in input.chars() {
        if ch == '<' {
            in_tag = true;
        } else if ch == '>' {
            in_tag = false;
        } else if !in_tag {
            out.push(ch);
        }
    }

    out.replace("&quot;", "\"")
        .replace("&#039;", "'")
        .replace("&apos;", "'")
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&nbsp;", " ")
        .replace("&#160;", " ")
        .trim()
        .to_string()
}

/// Parses Wiktionary REST JSON payload into a clean human-readable definition string.
pub fn parse_wiktionary_definitions(val: &serde_json::Value) -> Option<String> {
    let mut parts: Vec<String> = Vec::new();

    let process_entry_list = |list: &Vec<serde_json::Value>, out: &mut Vec<String>| {
        for entry in list {
            let pos = entry.get("partOfSpeech").and_then(|v| v.as_str()).unwrap_or("");
            if let Some(defs) = entry.get("definitions").and_then(|v| v.as_array()) {
                let mut def_lines = Vec::new();
                for d in defs {
                    let raw = if let Some(s) = d.as_str() {
                        s
                    } else if let Some(s) = d.get("definition").and_then(|v| v.as_str()) {
                        s
                    } else {
                        continue;
                    };
                    let cleaned = strip_html_tags(raw);
                    if !cleaned.is_empty() {
                        def_lines.push(cleaned);
                    }
                }

                if !def_lines.is_empty() {
                    let header = if !pos.is_empty() {
                        format!("[{pos}]")
                    } else {
                        String::new()
                    };

                    let body = def_lines
                        .iter()
                        .enumerate()
                        .map(|(i, line)| format!("{}. {}", i + 1, line))
                        .collect::<Vec<_>>()
                        .join("\n");

                    if header.is_empty() {
                        out.push(body);
                    } else {
                        out.push(format!("{header}\n{body}"));
                    }
                }
            }
        }
    };

    if let Some(map) = val.as_object() {
        for (_, val_item) in map {
            if let Some(list) = val_item.as_array() {
                process_entry_list(list, &mut parts);
            }
        }
    } else if let Some(list) = val.as_array() {
        process_entry_list(list, &mut parts);
    }

    if parts.is_empty() {
        None
    } else {
        Some(parts.join("\n\n"))
    }
}

/// Fetches definition from Wiktionary REST API.
async fn fetch_wiktionary(client: &reqwest::Client, term: &str, lang: &str) -> Result<Option<String>, RefError> {
    let opt_val = fetch_json_with_en_fallback(client, term, lang, build_wiktionary_def_url).await?;
    Ok(opt_val.as_ref().and_then(parse_wiktionary_definitions))
}

/// Fetches Wikipedia summary (first paragraph) from Wikipedia REST API.
async fn fetch_wikipedia_summary(client: &reqwest::Client, term: &str, lang: &str) -> Result<Option<String>, RefError> {
    let opt_val = fetch_json_with_en_fallback(client, term, lang, build_wikipedia_summary_url).await?;
    let val = match opt_val {
        Some(v) => v,
        None => return Ok(None),
    };

    if let Some(ext) = val.get("extract").and_then(|v| v.as_str()).map(str::trim) {
        if !ext.is_empty() {
            return Ok(Some(ext.to_string()));
        }
    }

    if let Some(d) = val.get("description").and_then(|v| v.as_str()).map(str::trim) {
        if !d.is_empty() {
            return Ok(Some(d.to_string()));
        }
    }

    Ok(None)
}

/// Looks up definition and summary from Wiktionary and Wikipedia.
pub async fn define(term: &str, lang: &str) -> Result<Definition, RefError> {
    let clean_term = term.trim();
    if clean_term.is_empty() {
        return Err(RefError::Empty("term cannot be empty".to_string()));
    }

    let client = make_http_client()?;
    let (wiki_res, wikt_res) = tokio::join!(
        fetch_wikipedia_summary(&client, clean_term, lang),
        fetch_wiktionary(&client, clean_term, lang)
    );

    if let (Err(e1), Err(_)) = (&wiki_res, &wikt_res) {
        return Err(e1.clone());
    }

    let wikipedia = wiki_res.unwrap_or(None);
    let wiktionary = wikt_res.unwrap_or(None);

    Ok(Definition {
        wiktionary,
        wikipedia,
    })
}

/// Searches Wikimedia Commons for images related to `term`, returning up to 12 previews.
pub async fn commons_images(term: &str) -> Result<Vec<RefImage>, RefError> {
    let clean_term = term.trim();
    if clean_term.is_empty() {
        return Ok(Vec::new());
    }

    let client = make_http_client()?;
    let url = build_commons_search_url(clean_term, 12);
    let val = match get_json(&client, &url).await? {
        Some(v) => v,
        None => return Ok(Vec::new()),
    };

    let mut images = Vec::new();
    if let Some(pages) = val.pointer("/query/pages").and_then(|v| v.as_array()) {
        for page in pages.iter().take(12) {
            let raw_title = page.get("title").and_then(|v| v.as_str()).unwrap_or("");
            let clean_title = raw_title.strip_prefix("File:").unwrap_or(raw_title).trim().to_string();

            if let Some(info_arr) = page.get("imageinfo").and_then(|v| v.as_array()) {
                if let Some(info) = info_arr.first() {
                    let thumb_url = info
                        .get("thumburl")
                        .and_then(|v| v.as_str())
                        .or_else(|| info.get("url").and_then(|v| v.as_str()))
                        .unwrap_or("")
                        .to_string();

                    if thumb_url.is_empty() {
                        continue;
                    }

                    let page_url = info
                        .get("descriptionurl")
                        .and_then(|v| v.as_str())
                        .map(str::to_string)
                        .unwrap_or_else(|| {
                            format!(
                                "https://commons.wikimedia.org/wiki/{}",
                                percent_encoding::utf8_percent_encode(
                                    raw_title,
                                    percent_encoding::NON_ALPHANUMERIC
                                )
                            )
                        });

                    let license = info
                        .pointer("/extmetadata/LicenseShortName/value")
                        .and_then(|v| v.as_str())
                        .or_else(|| info.pointer("/extmetadata/UsageTerms/value").and_then(|v| v.as_str()))
                        .or_else(|| info.pointer("/extmetadata/License/value").and_then(|v| v.as_str()))
                        .unwrap_or("Unknown")
                        .trim()
                        .to_string();

                    images.push(RefImage {
                        thumb_url,
                        page_url,
                        license,
                        title: clean_title,
                    });
                }
            }
        }
    }

    Ok(images)
}

/// Hand-rolled RFC-4180-compliant CSV content parser handling quotes,
/// escaped quotes, commas, and newlines without external crates.
pub fn parse_csv_content(content: &str) -> Vec<Vec<String>> {
    let mut rows: Vec<Vec<String>> = Vec::new();
    let mut current_row: Vec<String> = Vec::new();
    let mut current_field = String::new();
    let mut in_quotes = false;
    let mut chars = content.chars().peekable();

    let push_field_and_end_row = |f: &mut String, r: &mut Vec<String>, out: &mut Vec<Vec<String>>| {
        r.push(std::mem::take(f));
        if !is_row_empty(r) {
            out.push(std::mem::take(r));
        } else {
            r.clear();
        }
    };

    while let Some(ch) = chars.next() {
        if in_quotes {
            if ch == '"' {
                if chars.peek() == Some(&'"') {
                    chars.next();
                    current_field.push('"');
                } else {
                    in_quotes = false;
                }
            } else {
                current_field.push(ch);
            }
        } else {
            match ch {
                '"' => in_quotes = true,
                ',' => current_row.push(std::mem::take(&mut current_field)),
                '\r' => {
                    if chars.peek() == Some(&'\n') {
                        chars.next();
                    }
                    push_field_and_end_row(&mut current_field, &mut current_row, &mut rows);
                }
                '\n' => {
                    push_field_and_end_row(&mut current_field, &mut current_row, &mut rows);
                }
                _ => current_field.push(ch),
            }
        }
    }

    if !current_field.is_empty() || !current_row.is_empty() {
        push_field_and_end_row(&mut current_field, &mut current_row, &mut rows);
    }

    rows
}

fn is_row_empty(row: &[String]) -> bool {
    row.is_empty() || (row.len() == 1 && row[0].trim().is_empty())
}

/// Looks up `term` in an in-memory CSV string by matching column `term_col`
/// and returning column `def_col`.
pub fn lookup_in_csv_content(
    content: &str,
    term_col: usize,
    def_col: usize,
    term: &str,
) -> Option<String> {
    let clean_term = term.trim();
    if clean_term.is_empty() {
        return None;
    }

    let rows = parse_csv_content(content);
    for row in rows {
        if let (Some(t_val), Some(d_val)) = (row.get(term_col), row.get(def_col)) {
            if t_val.trim().eq_ignore_ascii_case(clean_term) {
                return Some(d_val.trim().to_string());
            }
        }
    }

    None
}

/// Offline CSV glossary lookup from local file path without network access.
pub fn glossary_lookup(
    path: &str,
    term_col: usize,
    def_col: usize,
    term: &str,
) -> Option<String> {
    let clean_path = path.trim();
    let clean_term = term.trim();
    if clean_path.is_empty() || clean_term.is_empty() {
        return None;
    }

    let content = std::fs::read_to_string(clean_path).ok()?;
    lookup_in_csv_content(&content, term_col, def_col, clean_term)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_url_builders() {
        let wiki_url = build_wikipedia_summary_url("apple pie", "en");
        assert_eq!(
            wiki_url,
            "https://en.wikipedia.org/api/rest_v1/page/summary/apple%20pie"
        );

        let wiki_auto = build_wikipedia_summary_url("компьютер", "auto");
        assert!(wiki_auto.starts_with("https://en.wikipedia.org/api/rest_v1/page/summary/"));

        let wikt_url = build_wiktionary_def_url("cat", "ru");
        assert_eq!(
            wikt_url,
            "https://ru.wiktionary.org/api/rest_v1/page/definition/cat"
        );

        let commons_url = build_commons_search_url("golden retriever", 12);
        assert!(commons_url.contains("gsrsearch=golden%20retriever"));
        assert!(commons_url.contains("gsrlimit=12"));
    }

    #[test]
    fn test_strip_html_tags() {
        let raw = "<p>A <i>feline</i> animal &amp; pet.</p>";
        let cleaned = strip_html_tags(raw);
        assert_eq!(cleaned, "A feline animal & pet.");
    }

    #[test]
    fn test_csv_parse_basic() {
        let csv = "apple,яблоко\nbanana,банан";
        let rows = parse_csv_content(csv);
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0], vec!["apple", "яблоко"]);
        assert_eq!(rows[1], vec!["banana", "банан"]);
    }

    #[test]
    fn test_csv_parse_quotes_and_commas() {
        let csv = "\"apple, red\",\"яблоко, красное\"\n\"banana\",\"банан\"";
        let rows = parse_csv_content(csv);
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0], vec!["apple, red", "яблоко, красное"]);
        assert_eq!(rows[1], vec!["banana", "банан"]);
    }

    #[test]
    fn test_csv_parse_escaped_quotes() {
        let csv = "\"quote \"\"inner\"\" text\",\"значение с \"\"кавычками\"\"\"";
        let rows = parse_csv_content(csv);
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0][0], "quote \"inner\" text");
        assert_eq!(rows[0][1], "значение с \"кавычками\"");
    }

    #[test]
    fn test_csv_parse_empty_lines() {
        let csv = "\n\napple,яблоко\r\n\r\nbanana,банан\n\n";
        let rows = parse_csv_content(csv);
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0][0], "apple");
        assert_eq!(rows[1][0], "banana");
    }

    #[test]
    fn test_glossary_lookup_in_content() {
        let csv = "Term,Definition,Notes\n\"cat, domestic\",\"Кошка домашняя\",animal\ndog,Собака,animal\n";

        // Case-insensitive match on term column 0, def column 1
        let res = lookup_in_csv_content(csv, 0, 1, "Cat, Domestic");
        assert_eq!(res, Some("Кошка домашняя".to_string()));

        let res2 = lookup_in_csv_content(csv, 0, 1, "DOG");
        assert_eq!(res2, Some("Собака".to_string()));

        // Out of bounds column
        let oob = lookup_in_csv_content(csv, 10, 1, "dog");
        assert_eq!(oob, None);

        // Term not found
        let nf = lookup_in_csv_content(csv, 0, 1, "elephant");
        assert_eq!(nf, None);

        // Empty term
        let empty = lookup_in_csv_content(csv, 0, 1, "   ");
        assert_eq!(empty, None);
    }
}
