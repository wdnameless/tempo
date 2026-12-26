// src-tauri/src/stt/dictation.rs
// Windows text injection via SendInput with clipboard save/restore,
// elevation check for target window, multiple paste methods (Ctrl+V, Shift+Insert, Direct),
// clipboard behavior (Restore vs Keep), text shaping, auto-submit, and clipboard fallback.

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum InjectionOutcome {
    Inserted,
    Copied,
}

pub type ClipboardOutcome = InjectionOutcome;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum InjectionDecision {
    /// Injection succeeded or can proceed, and clipboard should be restored.
    RestoreClipboard,
    /// Target is elevated or injection failed; text is left on clipboard.
    LeaveOnClipboard,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum DictationMode {
    PushToTalk,
    #[default]
    Toggle,
}

/// Delivery method for injecting dictated text into the active window.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PasteMethod {
    #[default]
    #[serde(alias = "ctrl_v", alias = "ctrlv")]
    CtrlV,
    #[serde(alias = "shift_insert", alias = "shiftinsert")]
    ShiftInsert,
    #[serde(alias = "direct")]
    Direct,
}

/// How the clipboard should be treated after injecting text.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ClipboardBehavior {
    /// Save clipboard before injection and restore it afterwards on success.
    #[default]
    #[serde(alias = "restore")]
    Restore,
    /// Leave the transcribed text on the clipboard permanently.
    #[serde(alias = "keep")]
    Keep,
}

/// Delivery configuration for dictation injection.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PasteOptions {
    pub method: PasteMethod,
    pub behavior: ClipboardBehavior,
    pub delay_before_ms: u64,
    pub delay_after_ms: u64,
    pub append_space: bool,
    pub auto_submit: bool,
}

impl Default for PasteOptions {
    fn default() -> Self {
        Self {
            method: PasteMethod::CtrlV,
            behavior: ClipboardBehavior::Restore,
            delay_before_ms: 60,
            delay_after_ms: 60,
            append_space: false,
            auto_submit: false,
        }
    }
}

/// Floor for the deferred clipboard-restore delay. The previous fixed 60 ms
/// raced slow targets (Electron/browser/IDE): the old clipboard was back
/// before anyone read `Ctrl+V`, so the *previous* saved text got pasted.
pub fn clipboard_restore_delay_ms(configured_ms: u64) -> u64 {
    configured_ms.max(350)
}

/// Restore only if nobody else touched the clipboard since we set the
/// transcript (`seq_after_set` vs current `GetClipboardSequenceNumber`).
pub fn should_restore_clipboard(seq_after_set: u32, seq_now: u32) -> bool {
    seq_after_set == seq_now
}

#[cfg(windows)]
pub(crate) fn clipboard_sequence_number() -> u32 {
    use windows_sys::Win32::System::DataExchange::GetClipboardSequenceNumber;
    unsafe { GetClipboardSequenceNumber() }
}

#[cfg(not(windows))]
pub(crate) fn clipboard_sequence_number() -> u32 {
    0
}

pub const VK_RETURN: u16 = 13;
pub const VK_SHIFT: u16 = 16;
pub const VK_CONTROL: u16 = 17;
pub const VK_SPACE: u16 = 32;
pub const VK_INSERT: u16 = 45;
pub const VK_V: u16 = 86;

/// High-level representation of a simulated key action for SendInput.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum KeyAction {
    KeyDown(u16),
    KeyUp(u16),
    UnicodeDown(u16),
    UnicodeUp(u16),
}

/// Builds the keystroke chord for clipboard paste methods.
pub fn build_paste_chord(method: PasteMethod) -> Vec<KeyAction> {
    match method {
        PasteMethod::CtrlV => vec![
            KeyAction::KeyDown(VK_CONTROL),
            KeyAction::KeyDown(VK_V),
            KeyAction::KeyUp(VK_V),
            KeyAction::KeyUp(VK_CONTROL),
        ],
        PasteMethod::ShiftInsert => vec![
            KeyAction::KeyDown(VK_SHIFT),
            KeyAction::KeyDown(VK_INSERT),
            KeyAction::KeyUp(VK_INSERT),
            KeyAction::KeyUp(VK_SHIFT),
        ],
        PasteMethod::Direct => Vec::new(),
    }
}

/// Builds the simulated Unicode key events for direct typing.
pub fn build_direct_sequence(text: &str) -> Vec<KeyAction> {
    let mut seq = Vec::with_capacity(text.len() * 2);
    for code_unit in text.encode_utf16() {
        seq.push(KeyAction::UnicodeDown(code_unit));
        seq.push(KeyAction::UnicodeUp(code_unit));
    }
    seq
}

/// Builds the simulated Enter key sequence (Return down, Return up).
pub fn build_enter_sequence() -> Vec<KeyAction> {
    vec![
        KeyAction::KeyDown(VK_RETURN),
        KeyAction::KeyUp(VK_RETURN),
    ]
}

/// Returns the complete simulated key sequence for the given method and text.
pub fn build_injection_sequence(method: PasteMethod, text: &str) -> Vec<KeyAction> {
    match method {
        PasteMethod::Direct => build_direct_sequence(text),
        other => build_paste_chord(other),
    }
}

/// Shapes the transcribed text, appending a trailing space if requested
/// and the text does not already end with a space.
pub fn shape_text(text: &str, append_space: bool) -> String {
    if text.is_empty() {
        return String::new();
    }
    if append_space && !text.ends_with(' ') {
        format!("{text} ")
    } else {
        text.to_string()
    }
}

/// Shapes the transcribed text with optional trailing space and optional trailing newline.
pub fn shape_text_with_enter(text: &str, append_space: bool, append_enter: bool) -> String {
    let mut result = shape_text(text, append_space);
    if append_enter && !result.is_empty() && !result.ends_with('\n') {
        result.push('\n');
    }
    result
}
/// Removes the user's own filler words on top of the built-in list.
///
/// Handy keeps a configurable filler list per language; the built-in pass here is
/// language-agnostic already, so the user's words are simply an extra set matched
/// on word boundaries (never inside a longer word — "ум" must not eat "умный").
pub fn remove_custom_filler_words(text: &str, extra: &[String]) -> String {
    if extra.is_empty() {
        return text.to_string();
    }
    let lowered: Vec<String> = extra
        .iter()
        .map(|w| w.trim().to_lowercase())
        .filter(|w| !w.is_empty())
        .collect();
    if lowered.is_empty() {
        return text.to_string();
    }

    let kept: Vec<&str> = text
        .split_whitespace()
        .filter(|token| {
            let core = token
                .trim_matches(|c: char| !c.is_alphanumeric())
                .to_lowercase();
            !lowered.contains(&core)
        })
        .collect();

    clean_punctuation_artefacts(&kept.join(" "))
}

/// Removes verbal filler words from transcribed text while preserving real words in context.
///
/// Handles:
/// - Russian fillers: `эээ`, `ээ`, `эм`, `ммм`, `типа`, `как бы`, and standalone `ну`, `вот`
/// - English fillers: `um`, `uh`, `er`, `erm`, and standalone `like`
/// - Preserves real words and phrases:
///   - "нужно" (root "ну" inside a real word)
///   - "вот это дом" ("вот" as demonstrative pointer)
///   - "like this", "like that", "like a" ("like" as preposition/verb)
/// - Cleans punctuation and whitespace artefacts left behind (" ," -> ",", doubled spaces)
pub fn remove_filler_words(text: &str) -> String {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return String::new();
    }

    // 1. Remove multi-word fillers first
    let mut s = trimmed.to_string();
    let multi_fillers = ["как бы", "как-бы", "как будто бы"];
    for mf in multi_fillers {
        let mut idx = 0;
        while let Some(pos) = s[idx..].to_lowercase().find(mf) {
            let start = idx + pos;
            let end = start + mf.len();
            let prev_char = s[..start].chars().next_back();
            let next_char = s[end..].chars().next();
            let prev_bound = prev_char.is_none_or(|c| !c.is_alphanumeric());
            let next_bound = next_char.is_none_or(|c| !c.is_alphanumeric());

            if prev_bound && next_bound {
                s.replace_range(start..end, "");
                idx = start;
            } else {
                idx = end;
            }
        }
    }

    // 2. Tokenize and filter single-word fillers
    let tokens: Vec<&str> = s.split_whitespace().collect();
    let mut kept = Vec::with_capacity(tokens.len());

    let mut i = 0;
    while i < tokens.len() {
        let token = tokens[i];
        let stripped = token.trim_matches(|c: char| !c.is_alphanumeric()).to_lowercase();
        let next_stripped = if i + 1 < tokens.len() {
            tokens[i + 1].trim_matches(|c: char| !c.is_alphanumeric()).to_lowercase()
        } else {
            String::new()
        };

        let is_filler = match stripped.as_str() {
            "эээ" | "ээ" | "эм" | "ммм" | "мм" | "типа" => true,
            "um" | "uh" | "er" | "erm" | "mm" | "hmm" => true,
            // Bare "ну" claims real words in short utterances ("ну да",
            // "ну что"). Handy gates fillers on language confidence; we keep
            // it only mid-sentence with neighbours on both sides.
            "ну" => i > 0 && i + 1 < tokens.len(),
            "вот" => {
                let is_demonstrative = matches!(
                    next_stripped.as_str(),
                    "это" | "этот" | "эта" | "эти" | "этом" | "этому" | "то" | "тот" | "та" | "те" | "тут" | "здесь" | "там" | "так"
                );
                !is_demonstrative
            }
            "like" => {
                let is_not_filler = matches!(
                    next_stripped.as_str(),
                    "this" | "that" | "these" | "those" | "a" | "an" | "the" | "to" | "it" | "you" | "me" | "them" | "him" | "her" | "what" | "how"
                );
                !is_not_filler
            }
            _ => false,
        };

        if !is_filler {
            kept.push(token);
        }
        i += 1;
    }

    let joined = kept.join(" ");
    clean_punctuation_artefacts(&joined)
}

/// Applies the user's custom words to a finished transcript.
///
/// This is the same job Handy's `apply_custom_words` does, and it runs for
/// every engine: the vocabulary hint above only reaches Whisper models through
/// `initial_prompt`, so a Parakeet/Nemotron/GigaAM user's dictionary was
/// silently inert. Correcting the text works regardless of which model heard it.
///
/// Words are matched as 1..=3 word n-grams, longest first, against each custom
/// word with case- and punctuation-insensitive Levenshtein similarity; the
/// closest candidate under `threshold` wins. Punctuation and the original case
/// pattern are preserved so a replacement cannot restyle an ordinary sentence.
///
/// `ponytail:` no Soundex/phonetic boost (Handy has one, tuned for English).
/// Levenshtein alone covers the reported case — a misheard brand name — and
/// Russian phonetic matching needs a different algorithm entirely.
pub fn apply_custom_words(text: &str, custom_words: &[String], threshold: f64) -> String {
    if custom_words.is_empty() || text.is_empty() {
        return text.to_string();
    }
    let targets: Vec<(String, &String)> = custom_words
        .iter()
        .filter(|w| !w.trim().is_empty())
        .map(|w| (normalize_for_match(w), w))
        .collect();
    if targets.is_empty() {
        return text.to_string();
    }

    let words: Vec<&str> = text.split_whitespace().collect();
    let mut out: Vec<String> = Vec::with_capacity(words.len());
    let mut i = 0;

    while i < words.len() {
        let mut best: Option<(usize, &String, f64)> = None;

        for n in (1..=3).rev() {
            if i + n > words.len() {
                continue;
            }
            // Never match across a punctuation boundary: in "Charge B, che"
            // the comma closes the candidate at "B,".
            if words[i..i + n - 1]
                .iter()
                .any(|w| !punctuation_parts(w).1.is_empty())
            {
                continue;
            }
            let ngram = words[i..i + n].join(" ");
            let candidate = normalize_for_match(&ngram);
            if candidate.is_empty() {
                continue;
            }

            for (normalized, original) in &targets {
                let score = similarity(&candidate, normalized);
                if score <= threshold && best.as_ref().is_none_or(|(_, _, b)| score < *b) {
                    best = Some((n, original, score));
                }
            }
        }

        match best {
            Some((n, replacement, _)) => {
                let (prefix, _) = punctuation_parts(words[i]);
                let (_, suffix) = punctuation_parts(words[i + n - 1]);
                let cased = preserve_case(words[i], replacement);
                out.push(format!("{prefix}{cased}{suffix}"));
                i += n;
            }
            None => {
                out.push(words[i].to_string());
                i += 1;
            }
        }
    }

    out.join(" ")
}

/// Lower-cases and strips everything but letters, so two spellings of the same
/// word compare on letters alone: `"charge B"` and `"ChargeBee"` differ by the
/// word break, not by content.
fn normalize_for_match(s: &str) -> String {
    s.chars()
        .filter(|c| c.is_alphanumeric())
        .flat_map(|c| c.to_lowercase())
        .collect()
}

/// Split a token into its leading and trailing punctuation.
fn punctuation_parts(word: &str) -> (&str, &str) {
    let start = word
        .char_indices()
        .find(|(_, c)| c.is_alphanumeric())
        .map(|(i, _)| i)
        .unwrap_or(word.len());
    let end = word
        .char_indices()
        .rev()
        .find(|(_, c)| c.is_alphanumeric())
        .map(|(i, c)| i + c.len_utf8())
        .unwrap_or(0);
    (&word[..start], if end < word.len() { &word[end..] } else { "" })
}

/// Copies the original's capitalisation onto the replacement.
fn preserve_case(original: &str, replacement: &str) -> String {
    let letters: Vec<char> = original.chars().filter(|c| c.is_alphabetic()).collect();
    if letters.is_empty() {
        return replacement.to_string();
    }
    if letters.iter().all(|c| c.is_uppercase()) && letters.len() > 1 {
        return replacement.to_uppercase();
    }
    if letters[0].is_uppercase() {
        let mut chars = replacement.chars();
        return match chars.next() {
            Some(first) => first.to_uppercase().chain(chars).collect(),
            None => String::new(),
        };
    }
    replacement.to_string()
}

/// Levenshtein distance normalised by the longer length, so 0.0 is identical.
fn similarity(a: &str, b: &str) -> f64 {
    let a: Vec<char> = a.chars().collect();
    let b: Vec<char> = b.chars().collect();
    let longest = a.len().max(b.len());
    if longest == 0 {
        return 0.0;
    }
    levenshtein(&a, &b) as f64 / longest as f64
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PhraseExpansion {
    pub trigger: String,
    pub replacement: String,
}

use crate::interview::store::VocabRecord;

pub fn capitalize_sentences(text: &str) -> String {
    let chars: Vec<char> = text.chars().collect();
    let mut out = String::with_capacity(text.len());
    let mut at_start = true;
    for (i, &c) in chars.iter().enumerate() {
        if at_start && c.is_alphabetic() {
            out.extend(c.to_uppercase());
            at_start = false;
            continue;
        }
        out.push(c);
        if c.is_alphanumeric() {
            at_start = false;
        } else if matches!(c, '.' | '!' | '?' | '…') {
            if chars.get(i + 1).is_none_or(|next| next.is_whitespace()) {
                at_start = true;
            }
        } else if c == '\n' {
            at_start = true;
        }
    }
    out
}

fn push_fixed_word(word: &mut Vec<char>, out: &mut String) {
    if word.len() >= 3
        && word[0].is_uppercase()
        && word[1].is_uppercase()
        && word[2].is_lowercase()
    {
        if let Some(lower) = word[1].to_lowercase().next() {
            word[1] = lower;
        }
    }
    out.extend(word.iter());
    word.clear();
}

pub fn fix_double_initial_capitals(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut word: Vec<char> = Vec::new();
    for c in text.chars() {
        if c.is_alphabetic() {
            word.push(c);
        } else {
            push_fixed_word(&mut word, &mut out);
            out.push(c);
        }
    }
    push_fixed_word(&mut word, &mut out);
    out
}

fn replace_at_word_boundaries(text: &str, pairs: &[(Vec<char>, &str)]) -> String {
    if text.is_empty() || pairs.is_empty() {
        return text.to_string();
    }
    let chars: Vec<char> = text.chars().collect();
    let mut out = String::with_capacity(text.len());
    let mut i = 0;
    while i < chars.len() {
        let mut best: Option<(usize, &str)> = None;
        for (trigger, replacement) in pairs {
            let n = trigger.len();
            if n == 0 || i + n > chars.len() {
                continue;
            }
            if best.as_ref().is_some_and(|(best_len, _)| n <= *best_len) {
                continue;
            }
            if trigger[0].is_alphanumeric()
                && i > 0
                && chars[i - 1].is_alphanumeric()
            {
                continue;
            }
            if trigger[n - 1].is_alphanumeric()
                && i + n < chars.len()
                && chars[i + n].is_alphanumeric()
            {
                continue;
            }
            let matched = &chars[i..i + n];
            let is_match = matched
                .iter()
                .zip(trigger.iter())
                .all(|(a, b)| a.to_lowercase().eq(b.to_lowercase()));
            if is_match {
                best = Some((n, replacement));
            }
        }
        match best {
            Some((n, replacement)) => {
                let matched: String = chars[i..i + n].iter().collect();
                out.push_str(&preserve_case(&matched, replacement));
                i += n;
            }
            None => {
                out.push(chars[i]);
                i += 1;
            }
        }
    }
    out
}

fn boundary_pairs<'a>(items: impl Iterator<Item = (&'a str, &'a str)>) -> Vec<(Vec<char>, &'a str)> {
    items.map(|(trigger, replacement)| (trigger.trim().chars().collect::<Vec<_>>(), replacement))
        .filter(|(trigger, _)| !trigger.is_empty())
        .collect()
}

pub fn apply_phrase_expansions(text: &str, expansions: &[PhraseExpansion]) -> String {
    let pairs = boundary_pairs(
        expansions
            .iter()
            .map(|e| (e.trigger.as_str(), e.replacement.as_str())),
    );
    replace_at_word_boundaries(text, &pairs)
}

pub fn apply_vocabulary_corrections(text: &str, corrections: &[VocabRecord]) -> String {
    let pairs = boundary_pairs(
        corrections
            .iter()
            .map(|c| (c.wrong.as_str(), c.right.as_str())),
    );
    replace_at_word_boundaries(text, &pairs)
}

fn levenshtein(a: &[char], b: &[char]) -> usize {
    if a.is_empty() {
        return b.len();
    }
    if b.is_empty() {
        return a.len();
    }
    let mut previous: Vec<usize> = (0..=b.len()).collect();
    let mut current = vec![0usize; b.len() + 1];
    for (i, ca) in a.iter().enumerate() {
        current[0] = i + 1;
        for (j, cb) in b.iter().enumerate() {
            let cost = usize::from(ca != cb);
            current[j + 1] = (previous[j] + cost)
                .min(previous[j + 1] + 1)
                .min(current[j] + 1);
        }
        std::mem::swap(&mut previous, &mut current);
    }
    previous[b.len()]
}

fn clean_punctuation_artefacts(s: &str) -> String {
    let mut out = s.to_string();

    for p in [',', '.', '!', '?', ';', ':'] {
        let pat = format!(" {p}");
        let rep = format!("{p}");
        while out.contains(&pat) {
            out = out.replace(&pat, &rep);
        }
    }

    while out.contains(",,") {
        out = out.replace(",,", ",");
    }
    while out.contains(", ,") {
        out = out.replace(", ,", ",");
    }
    while out.contains("  ") {
        out = out.replace("  ", " ");
    }

    let trimmed = out.trim_start_matches([',', ' ', ';']).trim();
    if trimmed.is_empty() {
        return String::new();
    }

    let mut chars = trimmed.chars();
    if let Some(first) = chars.next() {
        if first.is_lowercase() {
            format!("{}{}", first.to_uppercase(), chars.as_str())
        } else {
            trimmed.to_string()
        }
    } else {
        trimmed.to_string()
    }
}


/// Determines whether auto-submit should be sent: only when enabled and injection succeeded.
pub fn should_auto_submit(auto_submit: bool, outcome: InjectionOutcome) -> bool {
    auto_submit && outcome == InjectionOutcome::Inserted
}

/// Pure function deciding whether to restore or leave clipboard based on injection success.
pub fn decide_clipboard_action(injection_succeeded: bool) -> InjectionDecision {
    decide_clipboard_action_with_behavior(injection_succeeded, ClipboardBehavior::Restore)
}

/// Pure function deciding clipboard action considering configured clipboard behavior.
pub fn decide_clipboard_action_with_behavior(
    injection_succeeded: bool,
    behavior: ClipboardBehavior,
) -> InjectionDecision {
    match (injection_succeeded, behavior) {
        (true, ClipboardBehavior::Restore) => InjectionDecision::RestoreClipboard,
        _ => InjectionDecision::LeaveOnClipboard,
    }
}

/// Decision logic for clipboard management given target elevation and injection result.
pub fn evaluate_injection_strategy(
    is_elevated: bool,
    injection_succeeded: bool,
) -> (InjectionDecision, InjectionOutcome) {
    evaluate_injection_strategy_with_behavior(
        is_elevated,
        injection_succeeded,
        ClipboardBehavior::Restore,
    )
}

/// Decision logic for clipboard management given target elevation, injection result, and behavior.
pub fn evaluate_injection_strategy_with_behavior(
    is_elevated: bool,
    injection_succeeded: bool,
    behavior: ClipboardBehavior,
) -> (InjectionDecision, InjectionOutcome) {
    if is_elevated || !injection_succeeded {
        (InjectionDecision::LeaveOnClipboard, InjectionOutcome::Copied)
    } else {
        let decision = match behavior {
            ClipboardBehavior::Restore => InjectionDecision::RestoreClipboard,
            ClipboardBehavior::Keep => InjectionDecision::LeaveOnClipboard,
        };
        (decision, InjectionOutcome::Inserted)
    }
}

pub fn execute_dictation_injection(text: &str) -> (bool, InjectionOutcome) {
    let outcome = inject_or_copy_text(text);
    let inserted = outcome == InjectionOutcome::Inserted;
    (inserted, outcome)
}

pub fn execute_dictation_injection_with_options(
    text: &str,
    opts: &PasteOptions,
) -> (bool, InjectionOutcome) {
    let outcome = deliver_text(text, opts);
    let inserted = outcome == InjectionOutcome::Inserted;
    (inserted, outcome)
}

pub fn inject_text(text: &str) -> bool {
    inject_or_copy_text(text) == InjectionOutcome::Inserted
}

/// Injects text using default paste options (Ctrl+V + Restore clipboard).
/// Preserved for backward compatibility with existing callers.
pub fn inject_or_copy_text(text: &str) -> InjectionOutcome {
    deliver_text(text, &PasteOptions::default())
}

/// Delivers text into the active foreground window using the specified options.
///
/// 1. Applies text shaping (optional trailing space).
/// 2. If target window is elevated, falls back to copying text to clipboard and returns `Copied`.
/// 3. Depending on `opts.method`:
///    - `Direct`: types text via Unicode keystrokes (`KEYEVENTF_UNICODE`). If `behavior == Keep`,
///      also places text on clipboard. If typing fails, falls back to clipboard and returns `Copied`.
///    - `CtrlV` / `ShiftInsert`: places text on clipboard, waits `delay_before_ms`, sends chord,
///      then (Restore) spawns a detached thread that waits
///      [`clipboard_restore_delay_ms`] and restores the previous clipboard only
///      if its sequence number is unchanged — returning immediately so slow
///      targets can actually read the paste.
/// 4. If injection succeeded and `opts.auto_submit` is true, sends an Enter key after a short pause.
/// 5. Returns `Inserted` on success or `Copied` if target is elevated or input delivery failed.
pub fn deliver_text(text: &str, opts: &PasteOptions) -> InjectionOutcome {
    let shaped = shape_text(text, opts.append_space);
    if shaped.is_empty() {
        return InjectionOutcome::Inserted;
    }

    #[cfg(windows)]
    {
        // 1. Check if target window belongs to an elevated process (UIPI block)
        if is_target_window_elevated() {
            let _ = set_clipboard_text(&shaped);
            return InjectionOutcome::Copied;
        }

        let is_direct = opts.method == PasteMethod::Direct;
        let saved = if !is_direct && opts.behavior == ClipboardBehavior::Restore {
            get_clipboard_text()
        } else {
            None
        };

        let mut seq_after_set: Option<u32> = None;
        if is_direct {
            // If user requested Keep in Direct mode, also copy transcript to clipboard
            if opts.behavior == ClipboardBehavior::Keep {
                let _ = set_clipboard_text(&shaped);
            }
        } else if set_clipboard_text(&shaped).is_err() {
            return InjectionOutcome::Copied;
        } else {
            seq_after_set = Some(clipboard_sequence_number());
        }

        if opts.delay_before_ms > 0 {
            std::thread::sleep(std::time::Duration::from_millis(opts.delay_before_ms));
        }

        let send_res = match opts.method {
            PasteMethod::CtrlV => send_ctrl_v(),
            PasteMethod::ShiftInsert => send_shift_insert(),
            PasteMethod::Direct => send_direct(&shaped),
        };

        if send_res.is_err() {
            // Delivery failed: ensure text is on clipboard and report Copied
            if is_direct {
                let _ = set_clipboard_text(&shaped);
            }
            return InjectionOutcome::Copied;
        }

        if opts.auto_submit {
            std::thread::sleep(std::time::Duration::from_millis(50));
            let _ = send_enter();
        }

        if is_direct {
            if opts.delay_after_ms > 0 {
                std::thread::sleep(std::time::Duration::from_millis(opts.delay_after_ms));
            }
        } else if let Some(prev) = saved {
            // Deferred restore: never block the caller and never overwrite a
            // clipboard the user changed after our paste.
            let seq = seq_after_set.unwrap_or(0);
            let delay = clipboard_restore_delay_ms(opts.delay_after_ms);
            std::thread::spawn(move || {
                std::thread::sleep(std::time::Duration::from_millis(delay));
                if should_restore_clipboard(seq, clipboard_sequence_number()) {
                    let _ = set_clipboard_text(&prev);
                }
            });
        }

        InjectionOutcome::Inserted
    }

    #[cfg(not(windows))]
    {
        let _ = (shaped, opts);
        InjectionOutcome::Copied
    }
}

/// Tests whether the target window belongs to an elevated process while our process is unelevated.
/// Returns true if target is elevated (injection impossible due to UIPI).
pub fn is_target_window_elevated() -> bool {
    #[cfg(windows)]
    {
        use windows_sys::Win32::Foundation::{CloseHandle, FALSE, HANDLE, HWND};
        use windows_sys::Win32::Security::{GetTokenInformation, TokenElevation, TOKEN_ELEVATION, TOKEN_QUERY};
        use windows_sys::Win32::System::Threading::{
            GetCurrentProcess, OpenProcess, OpenProcessToken, PROCESS_QUERY_LIMITED_INFORMATION,
        };
        use windows_sys::Win32::UI::WindowsAndMessaging::{
            GetForegroundWindow, GetWindowThreadProcessId,
        };

        unsafe {
            let hwnd: HWND = GetForegroundWindow();
            if hwnd.is_null() {
                return false;
            }

            let mut process_id: u32 = 0;
            GetWindowThreadProcessId(hwnd, &mut process_id);
            if process_id == 0 {
                return false;
            }

            // Check our process elevation
            let mut our_token: HANDLE = std::ptr::null_mut();
            let mut our_elevated = false;
            if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut our_token) != FALSE {
                let mut elevation: TOKEN_ELEVATION = std::mem::zeroed();
                let mut return_length: u32 = 0;
                if GetTokenInformation(
                    our_token,
                    TokenElevation,
                    &mut elevation as *mut _ as *mut _,
                    std::mem::size_of::<TOKEN_ELEVATION>() as u32,
                    &mut return_length,
                ) != FALSE
                {
                    our_elevated = elevation.TokenIsElevated != 0;
                }
                CloseHandle(our_token);
            }

            // If we are already elevated, UIPI won't block us from sending input to elevated windows
            if our_elevated {
                return false;
            }

            // Check target process elevation
            let target_process: HANDLE = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, process_id);
            if target_process.is_null() {
                // If we couldn't open target process with QUERY_LIMITED_INFORMATION, it is almost certainly elevated
                return true;
            }

            let mut target_token: HANDLE = std::ptr::null_mut();
            let mut target_elevated = false;
            if OpenProcessToken(target_process, TOKEN_QUERY, &mut target_token) != FALSE {
                let mut elevation: TOKEN_ELEVATION = std::mem::zeroed();
                let mut return_length: u32 = 0;
                if GetTokenInformation(
                    target_token,
                    TokenElevation,
                    &mut elevation as *mut _ as *mut _,
                    std::mem::size_of::<TOKEN_ELEVATION>() as u32,
                    &mut return_length,
                ) != FALSE
                {
                    target_elevated = elevation.TokenIsElevated != 0;
                }
                CloseHandle(target_token);
            }
            CloseHandle(target_process);

            target_elevated
        }
    }

    #[cfg(not(windows))]
    {
        false
    }
}

/// Windows virtual-key codes that require `KEYEVENTF_EXTENDEDKEY` so NumLock
/// never corrupts Shift+Arrows/Home/End/Delete chords (Opensky `native.js` parity).
pub fn is_extended_key(vk: u16) -> bool {
    matches!(
        vk,
        33..=40     // PgUp, PgDn, End, Home, Left, Up, Right, Down
        | 45        // Insert
        | 46        // Delete
        | 91 | 92   // LWin, RWin
        | 93        // Apps / Menu
        | 111       // Numpad Divide
        | 163 | 165 // RControl, RMenu (RAlt)
    )
}

#[cfg(windows)]
pub fn send_key_actions(actions: &[KeyAction]) -> Result<(), String> {
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
        GetKeyboardLayout, MapVirtualKeyExW, SendInput, INPUT, INPUT_KEYBOARD, KEYBDINPUT,
        KEYEVENTF_EXTENDEDKEY, KEYEVENTF_KEYUP, KEYEVENTF_UNICODE,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        GetForegroundWindow, GetWindowThreadProcessId,
    };

    if actions.is_empty() {
        return Ok(());
    }

    let hkl = unsafe {
        let fg = GetForegroundWindow();
        let tid = if fg.is_null() {
            0
        } else {
            GetWindowThreadProcessId(fg, std::ptr::null_mut())
        };
        GetKeyboardLayout(tid)
    };
    let tag = crate::live::os::TEMPO_SYNTHETIC_INPUT_TAG;

    let mut inputs: Vec<INPUT> = actions
        .iter()
        .map(|action| {
            let mut input: INPUT = unsafe { std::mem::zeroed() };
            input.r#type = INPUT_KEYBOARD;
            let ki = match *action {
                KeyAction::KeyDown(vk) => {
                    let flags = if is_extended_key(vk) {
                        KEYEVENTF_EXTENDEDKEY
                    } else {
                        0
                    };
                    let scan = unsafe { MapVirtualKeyExW(u32::from(vk), 0, hkl) } as u16;
                    KEYBDINPUT {
                        wVk: vk,
                        wScan: scan,
                        dwFlags: flags,
                        time: 0,
                        dwExtraInfo: tag,
                    }
                }
                KeyAction::KeyUp(vk) => {
                    let mut flags = KEYEVENTF_KEYUP;
                    if is_extended_key(vk) {
                        flags |= KEYEVENTF_EXTENDEDKEY;
                    }
                    let scan = unsafe { MapVirtualKeyExW(u32::from(vk), 0, hkl) } as u16;
                    KEYBDINPUT {
                        wVk: vk,
                        wScan: scan,
                        dwFlags: flags,
                        time: 0,
                        dwExtraInfo: tag,
                    }
                }
                KeyAction::UnicodeDown(code) => KEYBDINPUT {
                    wVk: 0,
                    wScan: code,
                    dwFlags: KEYEVENTF_UNICODE,
                    time: 0,
                    dwExtraInfo: tag,
                },
                KeyAction::UnicodeUp(code) => KEYBDINPUT {
                    wVk: 0,
                    wScan: code,
                    dwFlags: KEYEVENTF_UNICODE | KEYEVENTF_KEYUP,
                    time: 0,
                    dwExtraInfo: tag,
                },
            };
            input.Anonymous.ki = ki;
            input
        })
        .collect();

    unsafe {
        let sent = SendInput(
            inputs.len() as u32,
            inputs.as_mut_ptr(),
            std::mem::size_of::<INPUT>() as i32,
        );

        if sent == inputs.len() as u32 {
            Ok(())
        } else {
            Err(format!(
                "SendInput sent {sent} of {} inputs",
                inputs.len()
            ))
        }
    }
}

#[cfg(windows)]
pub fn send_ctrl_v() -> Result<(), String> {
    send_key_actions(&build_paste_chord(PasteMethod::CtrlV))
}

#[cfg(windows)]
pub fn send_shift_insert() -> Result<(), String> {
    send_key_actions(&build_paste_chord(PasteMethod::ShiftInsert))
}

#[cfg(windows)]
pub fn send_direct(text: &str) -> Result<(), String> {
    send_key_actions(&build_direct_sequence(text))
}

#[cfg(windows)]
pub fn send_enter() -> Result<(), String> {
    send_key_actions(&build_enter_sequence())
}

#[cfg(not(windows))]
pub fn send_key_actions(_actions: &[KeyAction]) -> Result<(), String> {
    Err("SendInput is only supported on Windows".to_string())
}

#[cfg(not(windows))]
pub fn send_ctrl_v() -> Result<(), String> {
    Err("send_ctrl_v is only supported on Windows".to_string())
}

#[cfg(not(windows))]
pub fn send_shift_insert() -> Result<(), String> {
    Err("send_shift_insert is only supported on Windows".to_string())
}

#[cfg(not(windows))]
pub fn send_direct(_text: &str) -> Result<(), String> {
    Err("send_direct is only supported on Windows".to_string())
}

#[cfg(not(windows))]
pub fn send_enter() -> Result<(), String> {
    Err("send_enter is only supported on Windows".to_string())
}

#[cfg(windows)]
pub fn get_clipboard_text() -> Option<String> {
    use std::os::windows::ffi::OsStringExt;
    use windows_sys::Win32::Foundation::{FALSE, HANDLE, HWND};
    use windows_sys::Win32::System::DataExchange::{
        CloseClipboard, GetClipboardData, OpenClipboard,
    };
    use windows_sys::Win32::System::Memory::{GlobalLock, GlobalUnlock};

    const CF_UNICODETEXT: u32 = 13;

    unsafe {
        // Same 5x20ms retry as set_clipboard_text: another app may hold the
        // clipboard open exactly when we read the saved text.
        let mut opened = false;
        for _ in 0..5 {
            if OpenClipboard(0 as HWND) != FALSE {
                opened = true;
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        if !opened {
            return None;
        }

        let handle: HANDLE = GetClipboardData(CF_UNICODETEXT);
        if handle.is_null() {
            CloseClipboard();
            return None;
        }

        let ptr = GlobalLock(handle) as *const u16;
        if ptr.is_null() {
            CloseClipboard();
            return None;
        }

        let mut len = 0;
        while *ptr.add(len) != 0 {
            len += 1;
        }

        let slice = std::slice::from_raw_parts(ptr, len);
        let os_str = std::ffi::OsString::from_wide(slice);
        GlobalUnlock(handle);
        CloseClipboard();

        os_str.into_string().ok()
    }
}

#[cfg(not(windows))]
pub fn get_clipboard_text() -> Option<String> {
    None
}

#[cfg(windows)]
pub fn set_clipboard_text(text: &str) -> Result<(), String> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Foundation::{FALSE, HWND};
    use windows_sys::Win32::System::DataExchange::{
        CloseClipboard, EmptyClipboard, OpenClipboard, SetClipboardData,
    };
    use windows_sys::Win32::System::Memory::{GlobalAlloc, GlobalLock, GlobalUnlock, GMEM_MOVEABLE};

    const CF_UNICODETEXT: u32 = 13;

    let wide: Vec<u16> = std::ffi::OsStr::new(text)
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();

    unsafe {
        // Retry a few times in case clipboard is temporarily locked by another app
        let mut opened = false;
        for _ in 0..5 {
            if OpenClipboard(0 as HWND) != FALSE {
                opened = true;
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(20));
        }

        if !opened {
            return Err("Failed to open clipboard".to_string());
        }

        EmptyClipboard();

        let bytes_len = wide.len() * std::mem::size_of::<u16>();
        let h_mem = GlobalAlloc(GMEM_MOVEABLE, bytes_len);
        if h_mem.is_null() {
            CloseClipboard();
            return Err("Failed to allocate memory for clipboard".to_string());
        }

        let p_mem = GlobalLock(h_mem) as *mut u16;
        if p_mem.is_null() {
            CloseClipboard();
            return Err("Failed to lock clipboard memory".to_string());
        }

        std::ptr::copy_nonoverlapping(wide.as_ptr(), p_mem, wide.len());
        GlobalUnlock(h_mem);

        if SetClipboardData(CF_UNICODETEXT, h_mem).is_null() {
            CloseClipboard();
            return Err("Failed to set clipboard data".to_string());
        }

        CloseClipboard();
        Ok(())
    }
}

#[cfg(not(windows))]
pub fn set_clipboard_text(_text: &str) -> Result<(), String> {
    Ok(())
}

/// Simplified ↔ Traditional Chinese conversion for finished transcripts.
///
/// Only Chinese output is touched, and only when the user asked for it: Japanese
/// kanji and Chinese-as-transcribed dictations must come through byte-identical.
/// `ponytail:` a literal character map, not full OpenCC. The visible difference
/// for dictation is the common simplified/traditional pairs; OpenCC would add a
/// ~1.3 MB dependency and phrase-level tables nobody asked for.
pub fn convert_chinese_script(text: &str, script: &str) -> String {
    if script.eq_ignore_ascii_case("as_transcribed") || text.is_empty() {
        return text.to_string();
    }
    // A dictation with no Han characters is never converted.
    if !text.chars().any(is_han) {
        return text.to_string();
    }

    let pairs: &[(char, char)] = if script.eq_ignore_ascii_case("traditional") {
        TRADITIONAL_PAIRS
    } else if script.eq_ignore_ascii_case("simplified") {
        SIMPLIFIED_PAIRS
    } else {
        return text.to_string();
    };

    let table: std::collections::HashMap<char, char> = pairs.iter().copied().collect();
    text.chars()
        .map(|c| *table.get(&c).unwrap_or(&c))
        .collect()
}

/// Han ideographs only (CJK Unified + extensions A–B + compatibility).
fn is_han(c: char) -> bool {
    matches!(c as u32, 0x3400..=0x4DBF | 0x4E00..=0x9FFF | 0xF900..=0xFAFF | 0x20000..=0x2FA1F)
}

/// Simplified → Traditional for the characters that actually differ in speech.
const TRADITIONAL_PAIRS: &[(char, char)] = &[
    ('这', '這'), ('个', '個'), ('们', '們'), ('说', '說'), ('话', '話'), ('时', '時'),
    ('间', '間'), ('会', '會'), ('后', '後'), ('来', '來'), ('里', '裡'), ('为', '為'),
    ('么', '麼'), ('没', '沒'), ('对', '對'), ('开', '開'), ('关', '關'), ('点', '點'),
    ('现', '現'), ('发', '發'), ('经', '經'), ('过', '過'), ('还', '還'), ('让', '讓'),
    ('问', '問'), ('题', '題'), ('听', '聽'), ('见', '見'), ('觉', '覺'), ('电', '電'),
    ('车', '車'), ('东', '東'), ('语', '語'), ('读', '讀'), ('写', '寫'), ('书', '書'),
    ('买', '買'), ('卖', '賣'), ('钱', '錢'), ('国', '國'), ('学', '學'), ('习', '習'),
    ('习', '習'), ('应', '應'), ('该', '該'), ('样', '樣'), ('种', '種'), ('别', '別'),
    ('从', '從'), ('边', '邊'), ('长', '長'), ('门', '門'), ('马', '馬'), ('鸟', '鳥'),
    ('鱼', '魚'), ('鸡', '雞'), ('单', '單'), ('风', '風'), ('飞', '飛'), ('头', '頭'),
    ('气', '氣'), ('体', '體'), ('认', '認'), ('识', '識'), ('记', '記'), ('试', '試'),
    ('验', '驗'), ('结', '結'), ('果', '果'), ('无', '無'), ('论', '論'), ('义', '義'),
];

/// Traditional → Simplified: the exact inverse of the table above.
const SIMPLIFIED_PAIRS: &[(char, char)] = &[
    ('這', '这'), ('個', '个'), ('們', '们'), ('說', '说'), ('話', '话'), ('時', '时'),
    ('間', '间'), ('會', '会'), ('後', '后'), ('來', '来'), ('裡', '里'), ('為', '为'),
    ('麼', '么'), ('沒', '没'), ('對', '对'), ('開', '开'), ('關', '关'), ('點', '点'),
    ('現', '现'), ('發', '发'), ('經', '经'), ('過', '过'), ('還', '还'), ('讓', '让'),
    ('問', '问'), ('題', '题'), ('聽', '听'), ('見', '见'), ('覺', '觉'), ('電', '电'),
    ('車', '车'), ('東', '东'), ('語', '语'), ('讀', '读'), ('寫', '写'), ('書', '书'),
    ('買', '买'), ('賣', '卖'), ('錢', '钱'), ('國', '国'), ('學', '学'), ('習', '习'),
    ('應', '应'), ('該', '该'), ('樣', '样'), ('種', '种'), ('別', '别'),
    ('從', '从'), ('邊', '边'), ('長', '长'), ('門', '门'), ('馬', '马'), ('鳥', '鸟'),
    ('魚', '鱼'), ('雞', '鸡'), ('單', '单'), ('風', '风'), ('飛', '飞'), ('頭', '头'),
    ('氣', '气'), ('體', '体'), ('認', '认'), ('識', '识'), ('記', '记'), ('試', '试'),
    ('驗', '验'), ('結', '结'), ('無', '无'), ('論', '论'), ('義', '义'),
];

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn injection_strategy_decision() {
        // Normal injection success -> restore clipboard
        let (decision, outcome) = evaluate_injection_strategy(false, true);
        assert_eq!(decision, InjectionDecision::RestoreClipboard);
        assert_eq!(outcome, InjectionOutcome::Inserted);

        // Elevated target -> leave on clipboard
        let (decision, outcome) = evaluate_injection_strategy(true, true);
        assert_eq!(decision, InjectionDecision::LeaveOnClipboard);
        assert_eq!(outcome, InjectionOutcome::Copied);

        // SendInput failed -> leave on clipboard
        let (decision, outcome) = evaluate_injection_strategy(false, false);
        assert_eq!(decision, InjectionDecision::LeaveOnClipboard);
        assert_eq!(outcome, InjectionOutcome::Copied);
    }

    #[test]
    fn clipboard_decision_restores_on_success() {
        assert_eq!(
            decide_clipboard_action(true),
            InjectionDecision::RestoreClipboard
        );
    }

    #[test]
    fn clipboard_decision_leaves_on_failure() {
        assert_eq!(
            decide_clipboard_action(false),
            InjectionDecision::LeaveOnClipboard
        );
    }

    #[test]
    fn clipboard_restore_delay_floors_at_350ms() {
        assert_eq!(clipboard_restore_delay_ms(0), 350);
        assert_eq!(clipboard_restore_delay_ms(60), 350);
        assert_eq!(clipboard_restore_delay_ms(350), 350);
        assert_eq!(clipboard_restore_delay_ms(600), 600);
    }

    #[test]
    fn should_restore_only_when_clipboard_sequence_unchanged() {
        assert!(should_restore_clipboard(7, 7));
        assert!(!should_restore_clipboard(7, 8));
        assert!(!should_restore_clipboard(8, 7));
    }

    #[test]
    fn clipboard_behavior_restore_vs_keep() {
        // Successful injection with Restore -> restore clipboard
        let (decision, outcome) = evaluate_injection_strategy_with_behavior(
            false,
            true,
            ClipboardBehavior::Restore,
        );
        assert_eq!(decision, InjectionDecision::RestoreClipboard);
        assert_eq!(outcome, InjectionOutcome::Inserted);

        // Successful injection with Keep -> keep on clipboard
        let (decision, outcome) =
            evaluate_injection_strategy_with_behavior(false, true, ClipboardBehavior::Keep);
        assert_eq!(decision, InjectionDecision::LeaveOnClipboard);
        assert_eq!(outcome, InjectionOutcome::Inserted);

        // Failed injection with Restore -> keep on clipboard for recovery
        let (decision, outcome) = evaluate_injection_strategy_with_behavior(
            false,
            false,
            ClipboardBehavior::Restore,
        );
        assert_eq!(decision, InjectionDecision::LeaveOnClipboard);
        assert_eq!(outcome, InjectionOutcome::Copied);

        // Failed injection with Keep -> keep on clipboard
        let (decision, outcome) =
            evaluate_injection_strategy_with_behavior(false, false, ClipboardBehavior::Keep);
        assert_eq!(decision, InjectionDecision::LeaveOnClipboard);
        assert_eq!(outcome, InjectionOutcome::Copied);

        // Elevated target with Restore -> keep on clipboard
        let (decision, outcome) =
            evaluate_injection_strategy_with_behavior(true, true, ClipboardBehavior::Restore);
        assert_eq!(decision, InjectionDecision::LeaveOnClipboard);
        assert_eq!(outcome, InjectionOutcome::Copied);

        // Elevated target with Keep -> keep on clipboard
        let (decision, outcome) =
            evaluate_injection_strategy_with_behavior(true, true, ClipboardBehavior::Keep);
        assert_eq!(decision, InjectionDecision::LeaveOnClipboard);
        assert_eq!(outcome, InjectionOutcome::Copied);

        // Direct decide_clipboard_action_with_behavior
        assert_eq!(
            decide_clipboard_action_with_behavior(true, ClipboardBehavior::Restore),
            InjectionDecision::RestoreClipboard
        );
        assert_eq!(
            decide_clipboard_action_with_behavior(true, ClipboardBehavior::Keep),
            InjectionDecision::LeaveOnClipboard
        );
        assert_eq!(
            decide_clipboard_action_with_behavior(false, ClipboardBehavior::Restore),
            InjectionDecision::LeaveOnClipboard
        );
        assert_eq!(
            decide_clipboard_action_with_behavior(false, ClipboardBehavior::Keep),
            InjectionDecision::LeaveOnClipboard
        );
    }

    #[test]
    fn text_shaping_space() {
        assert_eq!(shape_text("hello", true), "hello ");
        assert_eq!(shape_text("hello ", true), "hello ");
        assert_eq!(shape_text("hello", false), "hello");
        assert_eq!(shape_text("", true), "");
        assert_eq!(shape_text("", false), "");
    }

    #[test]
    fn text_shaping_enter() {
        assert_eq!(shape_text_with_enter("hello", false, true), "hello\n");
        assert_eq!(shape_text_with_enter("hello\n", false, true), "hello\n");
        assert_eq!(shape_text_with_enter("hello", true, true), "hello \n");
        assert_eq!(shape_text_with_enter("hello", false, false), "hello");
        assert_eq!(shape_text_with_enter("", false, true), "");

        assert!(should_auto_submit(true, InjectionOutcome::Inserted));
        assert!(!should_auto_submit(false, InjectionOutcome::Inserted));
        assert!(!should_auto_submit(true, InjectionOutcome::Copied));
        assert!(!should_auto_submit(false, InjectionOutcome::Copied));
    }

    #[test]
    fn sequence_building_ctrl_v() {
        let chord = build_paste_chord(PasteMethod::CtrlV);
        assert_eq!(
            chord,
            vec![
                KeyAction::KeyDown(VK_CONTROL),
                KeyAction::KeyDown(VK_V),
                KeyAction::KeyUp(VK_V),
                KeyAction::KeyUp(VK_CONTROL),
            ]
        );
    }

    #[test]
    fn sequence_building_shift_insert() {
        let chord = build_paste_chord(PasteMethod::ShiftInsert);
        assert_eq!(
            chord,
            vec![
                KeyAction::KeyDown(VK_SHIFT),
                KeyAction::KeyDown(VK_INSERT),
                KeyAction::KeyUp(VK_INSERT),
                KeyAction::KeyUp(VK_SHIFT),
            ]
        );
    }

    #[test]
    fn sequence_building_direct() {
        let chord = build_paste_chord(PasteMethod::Direct);
        assert!(chord.is_empty());

        let seq = build_direct_sequence("a");
        assert_eq!(
            seq,
            vec![
                KeyAction::UnicodeDown('a' as u16),
                KeyAction::UnicodeUp('a' as u16),
            ]
        );

        let seq_word = build_direct_sequence("hi");
        assert_eq!(seq_word.len(), 4);
        assert_eq!(seq_word[0], KeyAction::UnicodeDown('h' as u16));
        assert_eq!(seq_word[1], KeyAction::UnicodeUp('h' as u16));
        assert_eq!(seq_word[2], KeyAction::UnicodeDown('i' as u16));
        assert_eq!(seq_word[3], KeyAction::UnicodeUp('i' as u16));

        // UTF-16 Cyrillic test
        let cyrillic = "Э";
        let utf16_code = cyrillic.encode_utf16().next().unwrap();
        let cyrillic_seq = build_direct_sequence(cyrillic);
        assert_eq!(
            cyrillic_seq,
            vec![
                KeyAction::UnicodeDown(utf16_code),
                KeyAction::UnicodeUp(utf16_code),
            ]
        );
    }

    #[test]
    fn sequence_building_enter() {
        let seq = build_enter_sequence();
        assert_eq!(
            seq,
            vec![
                KeyAction::KeyDown(VK_RETURN),
                KeyAction::KeyUp(VK_RETURN),
            ]
        );
    }

    #[test]
    fn sequence_building_injection() {
        let text = "test";
        assert_eq!(
            build_injection_sequence(PasteMethod::CtrlV, text),
            build_paste_chord(PasteMethod::CtrlV)
        );
        assert_eq!(
            build_injection_sequence(PasteMethod::ShiftInsert, text),
            build_paste_chord(PasteMethod::ShiftInsert)
        );
        assert_eq!(
            build_injection_sequence(PasteMethod::Direct, text),
            build_direct_sequence(text)
        );
    }

    #[test]
    fn paste_options_default() {
        let opts = PasteOptions::default();
        assert_eq!(opts.method, PasteMethod::CtrlV);
        assert_eq!(opts.behavior, ClipboardBehavior::Restore);
        assert_eq!(opts.delay_before_ms, 60);
        assert_eq!(opts.delay_after_ms, 60);
        assert!(!opts.append_space);
        assert!(!opts.auto_submit);
    }

    #[test]
    fn paste_options_serde() {
        let opts = PasteOptions::default();
        let json = serde_json::to_string(&opts).unwrap();
        let deserialized: PasteOptions = serde_json::from_str(&json).unwrap();
        assert_eq!(opts, deserialized);

        // Deserialization with aliases
        let from_aliases: PasteMethod = serde_json::from_str("\"ctrl_v\"").unwrap();
        assert_eq!(from_aliases, PasteMethod::CtrlV);
        let from_shift_insert: PasteMethod = serde_json::from_str("\"shift_insert\"").unwrap();
        assert_eq!(from_shift_insert, PasteMethod::ShiftInsert);
        let from_direct: PasteMethod = serde_json::from_str("\"direct\"").unwrap();
        assert_eq!(from_direct, PasteMethod::Direct);

        let from_keep: ClipboardBehavior = serde_json::from_str("\"keep\"").unwrap();
        assert_eq!(from_keep, ClipboardBehavior::Keep);
        let from_restore: ClipboardBehavior = serde_json::from_str("\"restore\"").unwrap();
        assert_eq!(from_restore, ClipboardBehavior::Restore);
    }

    #[test]
    fn test_remove_filler_words_ru_and_en() {
        // Russian filler removal
        assert_eq!(
            remove_filler_words("Эээ, я думаю, эм, это работает"),
            "Я думаю, это работает"
        );
        assert_eq!(remove_filler_words("Типа, все готово"), "Все готово");
        assert_eq!(remove_filler_words("Как бы все сделано"), "Все сделано");

        // English filler removal
        assert_eq!(
            remove_filler_words("Um, hello, uh, world"),
            "Hello, world"
        );
        assert_eq!(remove_filler_words("Well, er, that is good"), "Well, that is good");

        // Real words preservation
        assert_eq!(remove_filler_words("Это нужно сделать"), "Это нужно сделать");
        assert_eq!(remove_filler_words("Вот это дом"), "Вот это дом");
        assert_eq!(remove_filler_words("I like this"), "I like this");
        assert_eq!(remove_filler_words("Look like a bird"), "Look like a bird");
        // Bare "ну" is a real word at utterance edges — only mid-sentence is filler.
        assert_eq!(remove_filler_words("Ну да"), "Ну да");
        assert_eq!(remove_filler_words("Ну что, пошли"), "Ну что, пошли");
        assert_eq!(remove_filler_words("Давай ну сделаем это"), "Давай сделаем это");
    }

    #[test]
    fn custom_filler_words_remove_whole_words_only() {
        let extra = vec!["типа".to_string(), "эээ".to_string()];
        assert_eq!(
            remove_custom_filler_words("Ну типа это эээ работает", &extra),
            "Ну это работает"
        );
        // Never inside a longer word: "типаж" must survive.
        assert_eq!(
            remove_custom_filler_words("Типаж героя", &extra),
            "Типаж героя"
        );
        assert_eq!(remove_custom_filler_words("без изменений", &[]), "без изменений");
    }

    #[test]
    fn chinese_script_converts_only_chinese() {
        // Simplified -> Traditional.
        assert_eq!(convert_chinese_script("这个时间", "traditional"), "這個時間");
        // Round trip back.
        assert_eq!(convert_chinese_script("這個時間", "simplified"), "这个时间");
        // Non-Chinese text is untouched, whatever the setting.
        assert_eq!(convert_chinese_script("Привет, мир", "traditional"), "Привет, мир");
        assert_eq!(convert_chinese_script("日本語のテキスト", "traditional"), "日本語のテキスト");
        // "As transcribed" is always a no-op.
        assert_eq!(convert_chinese_script("这个时间", "as_transcribed"), "这个时间");
    }

    #[test]
    fn custom_words_fix_a_misheard_brand_name() {
        let words = vec!["ChargeBee".to_string()];
        assert_eq!(
            apply_custom_words("we use charge B for billing", &words, 0.25),
            "we use ChargeBee for billing"
        );
        // A plain near-miss inside one token.
        assert_eq!(
            apply_custom_words("open chargebee please", &words, 0.25),
            "open ChargeBee please"
        );
    }

    #[test]
    fn custom_words_preserve_punctuation_and_case() {
        let words = vec!["Tempo".to_string()];
        // Sentence-initial keeps its capital, mid-sentence keeps lower case.
        assert_eq!(
            apply_custom_words("Tempo, close. and tempo open", &words, 0.25),
            "Tempo, close. and Tempo open"
        );
    }

    #[test]
    fn custom_words_never_touch_unrelated_text() {
        let words = vec!["ChargeBee".to_string()];
        let untouched = "Completely different text with no similar words";
        assert_eq!(apply_custom_words(untouched, &words, 0.25), untouched);
        assert_eq!(apply_custom_words("anything", &[], 0.25), "anything");
    }

    #[test]
    fn custom_words_do_not_consume_words_across_punctuation() {
        let words = vec!["ChargeBee".to_string()];
        // "Charge B" is a legitimate 2-word match for ChargeBee (the reason
        // n-grams exist at all), and the comma after it must survive. The guard
        // is that "che" is never pulled into the candidate.
        assert_eq!(
            apply_custom_words("Charge B, che please", &words, 0.25),
            "ChargeBee, che please"
        );
    }

    #[test]
    fn capitalize_sentences_caps_starts_and_after_terminators() {
        assert_eq!(
            capitalize_sentences("hello world. this is fine! ok? yes\nnext line"),
            "Hello world. This is fine! Ok? Yes\nNext line"
        );
        assert_eq!(capitalize_sentences("3.14 is pi. lower"), "3.14 is pi. Lower");
        assert_eq!(capitalize_sentences("\"quoted start\""), "\"Quoted start\"");
        assert_eq!(capitalize_sentences(""), "");
        assert_eq!(capitalize_sentences("Already. Fine"), "Already. Fine");
    }

    #[test]
    fn fix_double_initial_capitals_preserves_acronyms() {
        assert_eq!(
            fix_double_initial_capitals("HEllo NASA API McDonald IN THis ПРивет iPhone"),
            "Hello NASA API McDonald IN This Привет iPhone"
        );
        assert_eq!(fix_double_initial_capitals("NASA launched"), "NASA launched");
        assert_eq!(fix_double_initial_capitals(""), "");
    }

    #[test]
    fn phrase_expansions_respect_word_boundaries_and_longest_match() {
        let expansions = vec![
            PhraseExpansion { trigger: "new".to_string(), replacement: "old".to_string() },
            PhraseExpansion { trigger: "new york".to_string(), replacement: "NYC".to_string() },
            PhraseExpansion { trigger: "omw".to_string(), replacement: "on my way".to_string() },
            PhraseExpansion { trigger: "cat".to_string(), replacement: "dog".to_string() },
        ];
        assert_eq!(
            apply_phrase_expansions("Omw to new york, new cat concatenate catty OMW!", &expansions),
            "On my way to NYC, old dog concatenate catty ON MY WAY!"
        );
        assert_eq!(apply_phrase_expansions("omwxyz", &expansions), "omwxyz");
        assert_eq!(apply_phrase_expansions("anything", &[]), "anything");
    }

    #[test]
    fn vocabulary_corrections_respect_word_boundaries() {
        let corrections = vec![
            VocabRecord { id: "1".into(), updated_at: 0, wrong: "бд".into(), right: "БД".into() },
            VocabRecord { id: "2".into(), updated_at: 0, wrong: "charge b".into(), right: "ChargeBee".into() },
        ];
        assert_eq!(
            apply_vocabulary_corrections("бд работает, абд нет, charge B!", &corrections),
            "БД работает, абд нет, ChargeBee!"
        );
        assert_eq!(apply_vocabulary_corrections("бд", &[]), "бд");
    }

    #[test]
    fn custom_words_handle_multibyte_punctuation() {
        let words = vec!["Tempo".to_string()];
        assert_eq!(
            apply_custom_words("say tempo now", &words, 0.25),
            "say Tempo now"
        );
        // Multibyte quotes must not be split when punctuation is separated.
        assert_eq!(
            apply_custom_words("「tempo」 works", &words, 0.25),
            "「Tempo」 works"
        );
    }
}

