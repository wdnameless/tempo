//! Document translation module for TXT, MD, SRT, VTT, DOCX, and PDF.

use std::fs;
use std::future::Future;
use std::io::{Cursor, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use crate::translate::{
    translate_with_provider, Endpoint, ProviderOptions, TranslateError, TranslateRequest,
};

pub const CUE_SEP: &str = "\n<<<TEMPO_CUE_SEP>>>\n";
pub const RUN_SEP: &str = "\n<<<TEMPO_RUN_SEP>>>\n";

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DocError {
    Empty(String),
    Offline(String),
    Auth,
    Timeout,
    Model(String),
    Cancelled,
}

impl std::fmt::Display for DocError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            DocError::Empty(msg) => write!(f, "empty: {msg}"),
            DocError::Offline(msg) => write!(f, "offline: {msg}"),
            DocError::Auth => write!(f, "auth: authentication failed"),
            DocError::Timeout => write!(f, "timeout: request timed out"),
            DocError::Model(msg) => write!(f, "model: {msg}"),
            DocError::Cancelled => write!(f, "cancelled: job was cancelled"),
        }
    }
}

impl std::error::Error for DocError {}

pub fn map_translate_error(err: TranslateError) -> DocError {
    match err {
        TranslateError::Empty => DocError::Empty("empty text".into()),
        TranslateError::Offline(msg) => DocError::Offline(msg),
        TranslateError::Auth => DocError::Auth,
        TranslateError::Timeout => DocError::Timeout,
        TranslateError::Model(msg) => DocError::Model(msg),
    }
}

#[derive(Clone)]
pub struct JobHandle {
    pub job_id: String,
    pub cancel_flag: Arc<AtomicBool>,
    pub progress_callback: Option<Arc<dyn Fn(usize, usize) + Send + Sync>>,
}

impl JobHandle {
    pub fn new(job_id: String) -> Self {
        Self {
            job_id,
            cancel_flag: Arc::new(AtomicBool::new(false)),
            progress_callback: None,
        }
    }

    pub fn with_progress(
        job_id: String,
        cancel_flag: Arc<AtomicBool>,
        callback: impl Fn(usize, usize) + Send + Sync + 'static,
    ) -> Self {
        Self {
            job_id,
            cancel_flag,
            progress_callback: Some(Arc::new(callback)),
        }
    }

    pub fn is_cancelled(&self) -> bool {
        self.cancel_flag.load(Ordering::SeqCst)
    }

    pub fn cancel(&self) {
        self.cancel_flag.store(true, Ordering::SeqCst);
    }

    pub fn report_progress(&self, done: usize, total: usize) {
        if let Some(cb) = &self.progress_callback {
            cb(done, total);
        }
    }
}

/// Splits text into chunks of at most `max_chars`, prioritizing sentence boundaries (.!?…).
pub fn chunk_text(text: &str, max_chars: usize) -> Vec<String> {
    let trimmed = text.trim();
    if trimmed.is_empty() || max_chars == 0 {
        return Vec::new();
    }
    if text.chars().count() <= max_chars {
        return vec![text.to_string()];
    }

    let mut chunks = Vec::new();
    let mut remaining = text;

    while !remaining.trim().is_empty() {
        let char_count = remaining.chars().count();
        if char_count <= max_chars {
            chunks.push(remaining.to_string());
            break;
        }

        let max_byte_idx = remaining
            .char_indices()
            .nth(max_chars)
            .map(|(i, _)| i)
            .unwrap_or(remaining.len());

        let candidate_slice = &remaining[..max_byte_idx];

        // 1. Try finding sentence boundary: [.!?…]\s+ in candidate_slice
        let mut best_split: Option<usize> = None;
        let mut chars_iter = candidate_slice.char_indices().peekable();
        while let Some((idx, ch)) = chars_iter.next() {
            if ch == '.' || ch == '!' || ch == '?' || ch == '…' {
                let next_is_space = chars_iter
                    .peek()
                    .map(|&(_, next_ch)| next_ch.is_whitespace())
                    .unwrap_or(false);
                if next_is_space {
                    let mut split_point = idx + ch.len_utf8();
                    while let Some(&(sp_idx, sp_ch)) = chars_iter.peek() {
                        if sp_ch.is_whitespace() {
                            chars_iter.next();
                            split_point = sp_idx + sp_ch.len_utf8();
                        } else {
                            break;
                        }
                    }
                    best_split = Some(split_point);
                }
            }
        }

        // 2. If no sentence boundary, fallback to word boundary (whitespace)
        if best_split.is_none() {
            if let Some((sp_idx, sp_ch)) = candidate_slice
                .char_indices()
                .rfind(|&(_, ch)| ch.is_whitespace())
            {
                best_split = Some(sp_idx + sp_ch.len_utf8());
            }
        }

        // 3. Fallback: hard split at character boundary
        let split_idx = best_split.unwrap_or(max_byte_idx);
        let chunk = &remaining[..split_idx];
        if !chunk.is_empty() {
            chunks.push(chunk.to_string());
        }
        remaining = &remaining[split_idx..];
    }

    chunks
}

pub fn batch_lengths(lengths: &[usize], max_chars: usize) -> Vec<Vec<usize>> {
    let mut batches = Vec::new();
    let mut current_batch = Vec::new();
    let mut current_chars = 0;

    for (idx, &len) in lengths.iter().enumerate() {
        if current_chars + len > max_chars && !current_batch.is_empty() {
            batches.push(current_batch);
            current_batch = Vec::new();
            current_chars = 0;
        }
        current_batch.push(idx);
        current_chars += len;
    }
    if !current_batch.is_empty() {
        batches.push(current_batch);
    }
    batches
}

async fn translate_indexed_texts(
    texts: &[String],
    source: &str,
    target: &str,
    endpoint: &Endpoint,
    provider_opts: &ProviderOptions,
    job: &JobHandle,
    sep: &str,
) -> Result<Vec<String>, DocError> {
    let lengths: Vec<usize> = texts.iter().map(|t| t.chars().count()).collect();
    let batches = batch_lengths(&lengths, 4000);
    let total = batches.len();
    let mut results = texts.to_vec();

    for (b_idx, batch) in batches.into_iter().enumerate() {
        if job.is_cancelled() {
            return Err(DocError::Cancelled);
        }
        let batch_texts: Vec<String> = batch.iter().map(|&i| texts[i].clone()).collect();
        let translated = translate_batch_items(
            &batch_texts,
            sep,
            source,
            target,
            endpoint,
            provider_opts,
            job,
        )
        .await?;
        for (idx, trans) in batch.into_iter().zip(translated) {
            results[idx] = trans;
        }
        job.report_progress(b_idx + 1, total);
    }

    Ok(results)
}

// ======================== Subtitles (SRT / VTT) ========================

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SrtCue {
    pub index: String,
    pub timing: String,
    pub text: String,
}

fn extract_nonempty_lines(block: &str) -> Vec<&str> {
    block
        .lines()
        .map(|l| l.trim())
        .filter(|l| !l.is_empty())
        .collect()
}

pub fn parse_srt(input: &str) -> Vec<SrtCue> {
    let mut cues = Vec::new();
    let normalized = input.replace("\r\n", "\n").replace('\r', "\n");

    for block in normalized.split("\n\n") {
        let lines = extract_nonempty_lines(block);
        if lines.is_empty() {
            continue;
        }

        if lines.len() >= 2 && lines[1].contains("-->") {
            let index = lines[0].to_string();
            let timing = lines[1].to_string();
            let text = lines[2..].join("\n");
            cues.push(SrtCue { index, timing, text });
        } else if lines[0].contains("-->") {
            let index = (cues.len() + 1).to_string();
            let timing = lines[0].to_string();
            let text = lines[1..].join("\n");
            cues.push(SrtCue { index, timing, text });
        }
    }

    cues
}

pub fn serialize_srt(cues: &[SrtCue]) -> String {
    let mut out = String::new();
    for cue in cues {
        out.push_str(&cue.index);
        out.push('\n');
        out.push_str(&cue.timing);
        out.push('\n');
        out.push_str(&cue.text);
        out.push_str("\n\n");
    }
    out
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VttCue {
    pub id: Option<String>,
    pub timing: String,
    pub text: String,
}

pub fn parse_vtt(input: &str) -> (String, Vec<VttCue>) {
    let normalized = input.replace("\r\n", "\n").replace('\r', "\n");
    let mut cues = Vec::new();
    let mut header = String::from("WEBVTT");

    let blocks: Vec<&str> = normalized.split("\n\n").collect();
    let mut start_idx = 0;

    if let Some(first) = blocks.first() {
        if first.trim().starts_with("WEBVTT") {
            header = first.trim().to_string();
            start_idx = 1;
        }
    }

    for &block in &blocks[start_idx..] {
        let lines = extract_nonempty_lines(block);
        if lines.is_empty() || lines[0].starts_with("NOTE") {
            continue;
        }

        if lines.len() >= 2 && lines[1].contains("-->") {
            let id = Some(lines[0].to_string());
            let timing = lines[1].to_string();
            let text = lines[2..].join("\n");
            cues.push(VttCue { id, timing, text });
        } else if lines[0].contains("-->") {
            let id = None;
            let timing = lines[0].to_string();
            let text = lines[1..].join("\n");
            cues.push(VttCue { id, timing, text });
        }
    }

    (header, cues)
}

pub fn serialize_vtt(header: &str, cues: &[VttCue]) -> String {
    let mut out = String::new();
    out.push_str(header);
    out.push_str("\n\n");
    for cue in cues {
        if let Some(id) = &cue.id {
            out.push_str(id);
            out.push('\n');
        }
        out.push_str(&cue.timing);
        out.push('\n');
        out.push_str(&cue.text);
        out.push_str("\n\n");
    }
    out
}

// ======================== DOCX XML Parsing ========================

pub fn xml_escape(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&apos;")
}

pub fn xml_unescape(s: &str) -> String {
    s.replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&apos;", "'")
}

pub struct XmlRunSpan {
    pub open_end: usize,
    pub close_start: usize,
    pub close_end: usize,
    pub inner: String,
}

pub fn find_xml_runs(xml: &str) -> Vec<XmlRunSpan> {
    let mut spans = Vec::new();
    let mut search_from = 0;
    while let Some(open_rel) = xml[search_from..].find("<w:t") {
        let open_start = search_from + open_rel;
        let after_tag = open_start + 4;
        if after_tag < xml.len() {
            let next_byte = xml.as_bytes()[after_tag];
            if next_byte != b'>' && !next_byte.is_ascii_whitespace() {
                search_from = after_tag;
                continue;
            }
        }
        if let Some(open_end_rel) = xml[open_start..].find('>') {
            let open_end = open_start + open_end_rel + 1;
            if xml[open_start..open_end].ends_with("/>") {
                search_from = open_end;
                continue;
            }
            if let Some(close_rel) = xml[open_end..].find("</w:t>") {
                let close_start = open_end + close_rel;
                let close_end = close_start + 6;
                let text_raw = &xml[open_end..close_start];
                spans.push(XmlRunSpan {
                    open_end,
                    close_start,
                    close_end,
                    inner: xml_unescape(text_raw),
                });
                search_from = close_end;
            } else {
                break;
            }
        } else {
            break;
        }
    }
    spans
}

pub fn extract_docx_xml_runs(xml: &str) -> Vec<String> {
    find_xml_runs(xml).into_iter().map(|s| s.inner).collect()
}

pub fn replace_docx_xml_runs(xml: &str, translated_runs: &[String]) -> String {
    let spans = find_xml_runs(xml);
    let mut out = String::with_capacity(xml.len());
    let mut cursor = 0;

    for (i, span) in spans.iter().enumerate() {
        out.push_str(&xml[cursor..span.open_end]);
        if i < translated_runs.len() {
            out.push_str(&xml_escape(&translated_runs[i]));
        } else {
            out.push_str(&xml[span.open_end..span.close_start]);
        }
        out.push_str("</w:t>");
        cursor = span.close_end;
    }
    out.push_str(&xml[cursor..]);
    out
}

pub async fn process_docx_bytes<F, Fut>(bytes: &[u8], mut translate_fn: F) -> Result<Vec<u8>, DocError>
where
    F: FnMut(&[String]) -> Fut,
    Fut: Future<Output = Result<Vec<String>, DocError>>,
{
    let reader = Cursor::new(bytes);
    let mut archive = zip::ZipArchive::new(reader)
        .map_err(|e| DocError::Model(format!("invalid docx zip: {e}")))?;

    let out_bytes = Cursor::new(Vec::new());
    let mut writer = zip::ZipWriter::new(out_bytes);

    let doc_xml_name = "word/document.xml";
    let mut doc_xml_content = None;

    let count = archive.len();
    let mut entries = Vec::with_capacity(count);

    for i in 0..count {
        let mut file = archive
            .by_index(i)
            .map_err(|e| DocError::Model(format!("failed to read zip entry: {e}")))?;
        let name = file.name().to_string();
        let mut buf = Vec::new();
        file.read_to_end(&mut buf)
            .map_err(|e| DocError::Model(format!("failed to read zip data: {e}")))?;
        entries.push((name, buf));
    }

    for (name, data) in &entries {
        if name == doc_xml_name {
            let xml_str = String::from_utf8(data.clone())
                .map_err(|e| DocError::Model(format!("document.xml is not utf-8: {e}")))?;
            let runs = extract_docx_xml_runs(&xml_str);
            if runs.is_empty() {
                return Err(DocError::Empty("document has no text runs".into()));
            }
            let translated = translate_fn(&runs).await?;
            let new_xml = replace_docx_xml_runs(&xml_str, &translated);
            doc_xml_content = Some(new_xml.into_bytes());
            break;
        }
    }

    let modified_doc_bytes = doc_xml_content
        .ok_or_else(|| DocError::Model("docx missing word/document.xml".into()))?;

    for (name, data) in entries {
        let options = zip::write::SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Deflated);
        writer
            .start_file(name.clone(), options)
            .map_err(|e| DocError::Model(format!("failed to write zip entry: {e}")))?;

        if name == doc_xml_name {
            writer
                .write_all(&modified_doc_bytes)
                .map_err(|e| DocError::Model(format!("failed to write document.xml: {e}")))?;
        } else {
            writer
                .write_all(&data)
                .map_err(|e| DocError::Model(format!("failed to write zip data: {e}")))?;
        }
    }

    let finished = writer
        .finish()
        .map_err(|e| DocError::Model(format!("failed to finish docx zip: {e}")))?;

    Ok(finished.into_inner())
}

// ======================== Helpers ========================

fn is_valid_lang_code(s: &str) -> bool {
    let parts: Vec<&str> = s.split('-').collect();
    match parts.as_slice() {
        [primary] => {
            (2..=3).contains(&primary.len()) && primary.chars().all(|c| c.is_ascii_alphabetic())
        }
        [primary, region] => {
            (2..=3).contains(&primary.len())
                && primary.chars().all(|c| c.is_ascii_alphabetic())
                && (2..=4).contains(&region.len())
                && region.chars().all(|c| c.is_ascii_alphabetic())
        }
        _ => false,
    }
}

pub fn resolve_output_path(input_path: &Path, target: &str) -> Result<PathBuf, DocError> {
    if !is_valid_lang_code(target) {
        return Err(DocError::Model(format!("invalid target language code: {target}")));
    }
    let stem = input_path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("document");
    let ext = input_path
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("");

    let new_name = if ext.is_empty() {
        format!("{stem}.{target}")
    } else {
        format!("{stem}.{target}.{ext}")
    };

    if let Some(parent) = input_path.parent() {
        Ok(parent.join(new_name))
    } else {
        Ok(PathBuf::from(new_name))
    }
}

async fn translate_single_chunk(
    text: &str,
    source: &str,
    target: &str,
    endpoint: &Endpoint,
    provider_opts: &ProviderOptions,
) -> Result<String, DocError> {
    if text.trim().is_empty() {
        return Ok(text.to_string());
    }
    let req = TranslateRequest {
        text: text.to_string(),
        source: source.to_string(),
        target: target.to_string(),
    };
    let res = translate_with_provider(req, endpoint, provider_opts)
        .await
        .map_err(map_translate_error)?;
    Ok(res.translated_text)
}

async fn translate_batch_items(
    items: &[String],
    sep: &str,
    source: &str,
    target: &str,
    endpoint: &Endpoint,
    provider_opts: &ProviderOptions,
    job: &JobHandle,
) -> Result<Vec<String>, DocError> {
    if items.is_empty() {
        return Ok(Vec::new());
    }
    if items.len() == 1 {
        if job.is_cancelled() {
            return Err(DocError::Cancelled);
        }
        let t = translate_single_chunk(&items[0], source, target, endpoint, provider_opts).await?;
        return Ok(vec![t]);
    }

    let combined = items.join(sep);
    if job.is_cancelled() {
        return Err(DocError::Cancelled);
    }
    let res = translate_single_chunk(&combined, source, target, endpoint, provider_opts).await?;
    let parts: Vec<&str> = res.split(sep.trim()).collect();
    if parts.len() == items.len() {
        Ok(parts.into_iter().map(|s| s.trim().to_string()).collect())
    } else {
        // Fallback: translate items individually
        let mut fallback = Vec::with_capacity(items.len());
        for it in items {
            if job.is_cancelled() {
                return Err(DocError::Cancelled);
            }
            fallback.push(
                translate_single_chunk(it, source, target, endpoint, provider_opts).await?,
            );
        }
        Ok(fallback)
    }
}

// ======================== Main Entry Point ========================

pub async fn translate_document(
    path: &str,
    source: &str,
    target: &str,
    job: JobHandle,
    endpoint: &Endpoint,
) -> Result<String, DocError> {
    translate_document_with_provider(path, source, target, job, endpoint, &ProviderOptions::default())
        .await
}

pub async fn translate_document_with_provider(
    path: &str,
    source: &str,
    target: &str,
    job: JobHandle,
    endpoint: &Endpoint,
    provider_opts: &ProviderOptions,
) -> Result<String, DocError> {
    let p = Path::new(path);
    if !p.exists() {
        return Err(DocError::Model(format!("file not found: {path}")));
    }

    let ext = p
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_lowercase();

    let out_path = resolve_output_path(p, target)?;

    match ext.as_str() {
        "txt" | "md" => {
            let content = fs::read_to_string(p)
                .map_err(|e| DocError::Model(format!("failed to read file: {e}")))?;
            if content.trim().is_empty() {
                return Err(DocError::Empty("document is empty".into()));
            }

            let chunks = chunk_text(&content, 4000);
            if chunks.is_empty() {
                return Err(DocError::Empty("document is empty".into()));
            }

            let total = chunks.len();
            let mut translated_chunks = Vec::with_capacity(total);

            for (i, ch) in chunks.iter().enumerate() {
                if job.is_cancelled() {
                    return Err(DocError::Cancelled);
                }
                let trans =
                    translate_single_chunk(ch, source, target, endpoint, provider_opts).await?;
                translated_chunks.push(trans);
                job.report_progress(i + 1, total);
            }

            let output_text = translated_chunks.join("");
            fs::write(&out_path, output_text)
                .map_err(|e| DocError::Model(format!("failed to write output: {e}")))?;

            Ok(out_path.to_string_lossy().into_owned())
        }

        "srt" => {
            let content = fs::read_to_string(p)
                .map_err(|e| DocError::Model(format!("failed to read file: {e}")))?;
            let mut cues = parse_srt(&content);
            if cues.is_empty() {
                return Err(DocError::Empty("no subtitles found".into()));
            }

            let texts: Vec<String> = cues.iter().map(|c| c.text.clone()).collect();
            let translated = translate_indexed_texts(
                &texts,
                source,
                target,
                endpoint,
                provider_opts,
                &job,
                CUE_SEP,
            )
            .await?;
            for (cue, trans) in cues.iter_mut().zip(translated) {
                cue.text = trans;
            }

            let out_text = serialize_srt(&cues);
            fs::write(&out_path, out_text)
                .map_err(|e| DocError::Model(format!("failed to write output: {e}")))?;

            Ok(out_path.to_string_lossy().into_owned())
        }

        "vtt" => {
            let content = fs::read_to_string(p)
                .map_err(|e| DocError::Model(format!("failed to read file: {e}")))?;
            let (header, mut cues) = parse_vtt(&content);
            if cues.is_empty() {
                return Err(DocError::Empty("no subtitles found".into()));
            }

            let texts: Vec<String> = cues.iter().map(|c| c.text.clone()).collect();
            let translated = translate_indexed_texts(
                &texts,
                source,
                target,
                endpoint,
                provider_opts,
                &job,
                CUE_SEP,
            )
            .await?;
            for (cue, trans) in cues.iter_mut().zip(translated) {
                cue.text = trans;
            }

            let out_text = serialize_vtt(&header, &cues);
            fs::write(&out_path, out_text)
                .map_err(|e| DocError::Model(format!("failed to write output: {e}")))?;

            Ok(out_path.to_string_lossy().into_owned())
        }

        "docx" => {
            let docx_bytes = fs::read(p)
                .map_err(|e| DocError::Model(format!("failed to read file: {e}")))?;

            let out_docx_bytes = process_docx_bytes(&docx_bytes, |runs| {
                let runs = runs.to_vec();
                let job = job.clone();
                async move {
                    let mut non_empty_indices = Vec::new();
                    for (i, r) in runs.iter().enumerate() {
                        if !r.trim().is_empty() {
                            non_empty_indices.push(i);
                        }
                    }

                    if non_empty_indices.is_empty() {
                        return Ok(runs);
                    }

                    let texts: Vec<String> = non_empty_indices.iter().map(|&i| runs[i].clone()).collect();
                    let translated = translate_indexed_texts(
                        &texts,
                        source,
                        target,
                        endpoint,
                        provider_opts,
                        &job,
                        RUN_SEP,
                    )
                    .await?;
                    let mut translated_runs = runs;
                    for (&idx, trans) in non_empty_indices.iter().zip(translated) {
                        translated_runs[idx] = trans;
                    }
                    Ok(translated_runs)
                }
            }).await?;

            fs::write(&out_path, out_docx_bytes)
                .map_err(|e| DocError::Model(format!("failed to write output: {e}")))?;

            Ok(out_path.to_string_lossy().into_owned())
        }

        "pdf" => Err(DocError::Model("pdf unsupported".into())),

        other => Err(DocError::Model(format!("unsupported file extension: {other}"))),
    }
}

// ======================== Unit Tests ========================

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_chunker_empty_input() {
        assert_eq!(chunk_text("", 4000), Vec::<String>::new());
        assert_eq!(chunk_text("   \n\t  ", 4000), Vec::<String>::new());
        assert_eq!(chunk_text("Hello", 0), Vec::<String>::new());
    }

    #[test]
    fn test_chunker_sentence_boundaries() {
        let input = "First sentence. Second sentence! Third sentence? Fourth sentence… End.";
        let chunks = chunk_text(input, 35);
        assert!(!chunks.is_empty());
        let ends_with_punct = chunks[0].ends_with(". ")
            || chunks[0].ends_with("! ")
            || chunks[0].ends_with("? ")
            || chunks[0].ends_with("… ")
            || chunks[0].ends_with('.')
            || chunks[0].ends_with('!')
            || chunks[0].ends_with('?')
            || chunks[0].ends_with('…');
        assert!(ends_with_punct, "Chunk did not end with punctuation: {:?}", chunks[0]);
        for ch in &chunks {
            assert!(ch.chars().count() <= 35, "Chunk exceeded cap: {ch}");
        }
        let joined = chunks.join("");
        assert_eq!(joined, input);
    }

    #[test]
    fn test_chunker_cap_size() {
        let mut long_text = String::new();
        for i in 0..100 {
            long_text.push_str(&format!("Sentence number {i} is here. "));
        }
        let chunks = chunk_text(&long_text, 200);
        assert!(!chunks.is_empty());
        for ch in &chunks {
            assert!(ch.chars().count() <= 200);
        }
        assert_eq!(chunks.join(""), long_text);
    }

    #[test]
    fn test_srt_roundtrip_preserves_timings() {
        let srt = "1\n00:00:01,000 --> 00:00:04,000\nHello world!\n\n2\n00:00:05,000 --> 00:00:08,000\nHow are you?\n\n";
        let mut cues = parse_srt(srt);
        assert_eq!(cues.len(), 2);
        assert_eq!(cues[0].timing, "00:00:01,000 --> 00:00:04,000");
        assert_eq!(cues[1].timing, "00:00:05,000 --> 00:00:08,000");

        cues[0].text = "Привет мир!".to_string();
        cues[1].text = "Как дела?".to_string();

        let serialized = serialize_srt(&cues);
        let reparsed = parse_srt(&serialized);

        assert_eq!(reparsed.len(), 2);
        assert_eq!(reparsed[0].timing, "00:00:01,000 --> 00:00:04,000");
        assert_eq!(reparsed[0].index, "1");
        assert_eq!(reparsed[0].text, "Привет мир!");
        assert_eq!(reparsed[1].timing, "00:00:05,000 --> 00:00:08,000");
        assert_eq!(reparsed[1].index, "2");
        assert_eq!(reparsed[1].text, "Как дела?");
    }

    #[test]
    fn test_vtt_roundtrip_preserves_timings() {
        let vtt = "WEBVTT\n\n1\n00:00:01.000 --> 00:00:04.000 position:10%\nHello world!\n\n00:00:05.000 --> 00:00:08.000\nHow are you?\n\n";
        let (header, mut cues) = parse_vtt(vtt);
        assert_eq!(header, "WEBVTT");
        assert_eq!(cues.len(), 2);
        assert_eq!(cues[0].id, Some("1".to_string()));
        assert_eq!(cues[0].timing, "00:00:01.000 --> 00:00:04.000 position:10%");
        assert_eq!(cues[1].timing, "00:00:05.000 --> 00:00:08.000");

        cues[0].text = "Привет мир!".to_string();
        cues[1].text = "Как дела?".to_string();

        let serialized = serialize_vtt(&header, &cues);
        let (re_header, reparsed) = parse_vtt(&serialized);

        assert_eq!(re_header, "WEBVTT");
        assert_eq!(reparsed.len(), 2);
        assert_eq!(reparsed[0].timing, "00:00:01.000 --> 00:00:04.000 position:10%");
        assert_eq!(reparsed[0].text, "Привет мир!");
        assert_eq!(reparsed[1].timing, "00:00:05.000 --> 00:00:08.000");
        assert_eq!(reparsed[1].text, "Как дела?");
    }

    #[test]
    fn test_docx_xml_runs_inline() {
        let xml = r#"<w:p><w:r><w:t>Hello &amp; welcome</w:t></w:r><w:r><w:t xml:space="preserve"> to Tempo!</w:t></w:r></w:p>"#;
        let runs = extract_docx_xml_runs(xml);
        assert_eq!(runs, vec!["Hello & welcome", " to Tempo!"]);

        let translated = vec!["Привет & добро пожаловать".to_string(), " в Tempo!".to_string()];
        let replaced = replace_docx_xml_runs(xml, &translated);

        assert!(replaced.contains("<w:t>Привет &amp; добро пожаловать</w:t>"));
        assert!(replaced.contains(r#"<w:t xml:space="preserve"> в Tempo!</w:t>"#));
        assert!(replaced.starts_with("<w:p><w:r>"));
        assert!(replaced.ends_with("</w:r></w:p>"));
    }

    #[test]
    fn test_docx_bytes_in_memory() {
        let mut buffer = Cursor::new(Vec::new());
        {
            let mut writer = zip::ZipWriter::new(&mut buffer);
            let options = zip::write::SimpleFileOptions::default()
                .compression_method(zip::CompressionMethod::Deflated);
            writer.start_file("word/document.xml", options).unwrap();
            writer.write_all(br#"<w:document><w:body><w:p><w:r><w:t>Hello World</w:t></w:r></w:p></w:body></w:document>"#).unwrap();
            writer.start_file("[Content_Types].xml", options).unwrap();
            writer.write_all(br#"<Types></Types>"#).unwrap();
            writer.finish().unwrap();
        }
        let original_bytes = buffer.into_inner();

        let processed = tokio::runtime::Runtime::new().unwrap().block_on(async {
            process_docx_bytes(&original_bytes, |runs| {
                let runs = runs.to_vec();
                async move {
                    Ok(runs.iter().map(|r| r.to_uppercase()).collect())
                }
            }).await
        }).unwrap();
        let mut archive = zip::ZipArchive::new(Cursor::new(processed)).unwrap();
        let mut doc_file = archive.by_name("word/document.xml").unwrap();
        let mut content = String::new();
        doc_file.read_to_string(&mut content).unwrap();

        assert!(content.contains("<w:t>HELLO WORLD</w:t>"));
    }

    #[test]
    fn test_resolve_output_path_validation() {
        let p = Path::new("docs/report.docx");
        assert_eq!(
            resolve_output_path(p, "ru").unwrap(),
            Path::new("docs/report.ru.docx")
        );
        assert_eq!(
            resolve_output_path(p, "zh-CN").unwrap(),
            Path::new("docs/report.zh-CN.docx")
        );
        assert_eq!(
            resolve_output_path(p, "pt-BR").unwrap(),
            Path::new("docs/report.pt-BR.docx")
        );
        assert_eq!(
            resolve_output_path(Path::new("simple"), "de").unwrap(),
            Path::new("simple.de")
        );

        assert!(resolve_output_path(p, "../evil").is_err());
        assert!(resolve_output_path(p, "").is_err());
        assert!(resolve_output_path(p, "toolongcode").is_err());
        assert!(resolve_output_path(p, "e").is_err());
        assert!(resolve_output_path(p, "en-123").is_err());
    }

    #[tokio::test]
    async fn test_cancellation_between_chunks() {
        let cancel_flag = Arc::new(AtomicBool::new(false));
        let flag_clone = cancel_flag.clone();
        let job = JobHandle::with_progress("job-1".to_string(), cancel_flag, move |done, _total| {
            if done >= 1 {
                flag_clone.store(true, Ordering::SeqCst);
            }
        });

        assert!(!job.is_cancelled());
        job.report_progress(1, 3);
        assert!(job.is_cancelled());

        let texts = vec!["chunk1".to_string(), "chunk2".to_string()];
        let endpoint = Endpoint {
            base_url: "http://127.0.0.1:9".to_string(),
            model: "dummy".to_string(),
            api_key: "dummy".to_string(),
        };
        let res = translate_indexed_texts(
            &texts,
            "en",
            "ru",
            &endpoint,
            &ProviderOptions::default(),
            &job,
            "\n",
        )
        .await;
        assert!(matches!(res, Err(DocError::Cancelled)));
    }
}
