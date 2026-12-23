//! Skydive-style Ambient Intent & Addressing Filter for TEMPO Live Agent.
//!
//! Keeps the microphone continuously listening while filtering out:
//! - vocal hesitations / fillers ("эээ", "ммм", "ну...", "um", "uh", "hmm"),
//! - Whisper / ASR noise hallucinations ("[музыка]", "[смех]", "субтитры"),
//! - self-talk / mumbling / thinking aloud ("так-так-так", "где же эта кнопка"),
//! - side-talk addressed to other people in the room or on a call.
//!
//! Operates across three layers:
//! 1. Local deterministic classifier (`classify_utterance`) for $0 instant Local STT gating
//!    and Gemini Live interim/final noise detection.
//! 2. Gemini Live system directive + `live_stay_silent` SILENT-scheduled tool so the live
//!    model hears full room context without speaking when not addressed.
//! 3. Output marker guard (`is_silent_marker`) catching text silence tokens if the model
//!    emits `[SILENT]` / `<silent>` instead of invoking `live_stay_silent`.

use serde::{Deserialize, Serialize};

/// Active dialogue grace window after the agent's last reply: natural follow-ups
/// within this window do not require repeating the wake word.
pub const ACTIVE_DIALOGUE_WINDOW_SECS: u64 = 25;

/// Default wake words recognized in `Smart` (boost) and `WakeWord` (strict) modes.
pub const DEFAULT_WAKE_WORDS: &str = "Темпо, Tempo";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum AmbientFilterMode {
    /// Respond to every utterance without semantic filtering.
    Off,
    /// Skydive-style ambient listening: ignore hesitations, mumbling, thinking aloud,
    /// and side-talk; respond to questions, commands, wake words, and active dialogue.
    #[default]
    Smart,
    /// Strict wake-word mode: require wake word to open a dialogue, then stay attentive
    /// during the active dialogue window (`ACTIVE_DIALOGUE_WINDOW_SECS`).
    WakeWord,
}

impl AmbientFilterMode {
    pub fn parse(raw: &str) -> Result<Self, String> {
        match raw.trim().to_lowercase().as_str() {
            "off" | "none" | "disabled" => Ok(Self::Off),
            "smart" | "ambient" | "skydive" => Ok(Self::Smart),
            "wake_word" | "wakeword" | "wake" | "strict" => Ok(Self::WakeWord),
            other => Err(format!("unknown_ambient_filter_mode: {other}")),
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Off => "off",
            Self::Smart => "smart",
            Self::WakeWord => "wake_word",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FilterCategory {
    Hesitation,
    BackgroundNoise,
    Mumbling,
    ThinkingAloud,
    SideTalk,
    MissingWakeWord,
}

impl FilterCategory {
    pub fn parse_reason(raw: &str) -> Self {
        match raw.trim().to_lowercase().as_str() {
            "hesitation" | "filler" => Self::Hesitation,
            "background_noise" | "noise" => Self::BackgroundNoise,
            "mumbling" | "mumble" => Self::Mumbling,
            "thinking_aloud" | "self_talk" => Self::ThinkingAloud,
            "side_talk" | "other_person" | "not_addressed" => Self::SideTalk,
            "missing_wake_word" | "no_wake_word" => Self::MissingWakeWord,
            _ => Self::SideTalk,
        }
    }

    pub fn label_ru(self) -> &'static str {
        match self {
            Self::Hesitation => "хезитация / мычание",
            Self::BackgroundNoise => "фоновый шум",
            Self::Mumbling => "бубнёж",
            Self::ThinkingAloud => "мысли вслух",
            Self::SideTalk => "разговор не с агентом",
            Self::MissingWakeWord => "нет обращения по имени",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AmbientDecision {
    Respond {
        reason: &'static str,
        /// True when `Smart` mode did not see a strong command/question/wake-word signal,
        /// so an optional fast Micro-Judge may still veto room side-talk.
        ambiguous: bool,
    },
    Ignore {
        category: FilterCategory,
    },
}

/// Parses comma/semicolon-separated wake words into lowercase trimmed tokens.
pub fn parse_wake_words(raw: &str) -> Vec<String> {
    let source = if raw.trim().is_empty() {
        DEFAULT_WAKE_WORDS
    } else {
        raw
    };
    source
        .split([',', ';', '\n'])
        .map(|s| s.trim().to_lowercase())
        .filter(|s| s.chars().count() >= 2)
        .collect()
}

/// Collapses runs of 3+ identical characters (`эээээ` -> `ээ`, `хмммм` -> `хм`)
/// so stretched vocal hesitations normalize deterministically.
fn collapse_stretched_chars(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut prev: Option<char> = None;
    let mut run: usize = 0;
    for ch in s.chars() {
        if Some(ch) == prev {
            run += 1;
            if run <= 2 {
                out.push(ch);
            }
        } else {
            prev = Some(ch);
            run = 1;
            out.push(ch);
        }
    }
    out
}

/// Strips non-alphanumeric punctuation into spaces and normalizes whitespace.
fn normalize_words(raw: &str) -> Vec<String> {
    let lower = raw.to_lowercase();
    let cleaned: String = lower
        .chars()
        .map(|c| {
            if c.is_alphanumeric() || c == '\'' || c == 'ё' {
                c
            } else {
                ' '
            }
        })
        .collect();
    cleaned
        .split_whitespace()
        .map(|w| w.replace('ё', "е"))
        .filter(|w| !w.is_empty())
        .collect()
}

/// Returns true for ASR / Whisper bracketed noise tags and empty hallucinations.
pub fn is_asr_noise_hallucination(raw: &str) -> bool {
    let t = raw.trim();
    if t.is_empty() {
        return true;
    }
    let lower = t.to_lowercase();
    if (lower.starts_with('[') && lower.ends_with(']'))
        || (lower.starts_with('(') && lower.ends_with(')'))
        || (lower.starts_with('*') && lower.ends_with('*'))
    {
        return true;
    }
    // Pure punctuation / ellipsis / symbols
    if !lower.chars().any(|c| c.is_alphanumeric()) {
        return true;
    }
    const HALLUCINATIONS: &[&str] = &[
        "субтитры сделал",
        "редактор субтитров",
        "продолжение следует",
        "подписывайтесь на канал",
        "спасибо за просмотр",
        "thank you for watching",
        "thanks for watching",
        "please subscribe",
        "blank_audio",
        "inaudible",
        "music",
        "applause",
        "laughter",
    ];
    HALLUCINATIONS.iter().any(|h| lower.contains(h))
}

/// Returns true if a single normalized token is a pure vocal hesitation / filler.
fn is_filler_token(token: &str) -> bool {
    let collapsed = collapse_stretched_chars(token);
    // Single-letter vowel/consonant mumble ("э", "а", "м", "о", "у", "и", "н")
    if collapsed.chars().count() == 1 {
        return true;
    }
    // Pure repetition of one letter ("ээ", "аа", "мм", "оо", "уу", "хх", "шш", "фф")
    let mut chars = collapsed.chars();
    if let Some(first) = chars.next() {
        if chars.all(|c| c == first) {
            return true;
        }
    }
    const FILLERS: &[&str] = &[
        // Russian hesitations & vocal fillers
        "э", "ээ", "эм", "эмм", "а", "аа", "ам", "м", "мм", "мда", "мдаа", "хм", "хмм", "гм",
        "гмм", "угу", "ага", "ну", "нуу", "так", "таак", "типа", "короче", "блин", "ой", "ай",
        "ах", "ох", "эх", "ух", "фух", "тсс", "пф", "пфф", "че", "чтож", "вообщем", "впрочем",
        "значит", "ладно", "ладненько", "понятно", "ясненько", "кстати", "допустим",
        // English hesitations & vocal fillers
        "um", "umm", "uh", "uhh", "er", "err", "erm", "hm", "hmm", "mhm", "mm", "ah", "ahh",
        "oh", "ohh", "ooh", "ugh", "huh", "meh", "well", "like", "so", "anyway", "alright",
        "okay", "ok", "yeah", "yep", "nah", "nope", "whoa", "oops", "phew",
    ];
    FILLERS.contains(&collapsed.as_str())
}

/// True when the entire utterance consists solely of hesitations/fillers (<= 4 words).
pub fn is_pure_hesitation(raw: &str) -> bool {
    let words = normalize_words(raw);
    if words.is_empty() {
        return true;
    }
    words.len() <= 4 && words.iter().all(|w| is_filler_token(w))
}

/// Returns true if the text contains any configured wake word (with Russian inflections
/// like "темпо", "темпа", "темп" handled cleanly via exact token match).
pub fn contains_wake_word(raw: &str, wake_words: &str) -> bool {
    let words = normalize_words(raw);
    if words.is_empty() {
        return false;
    }
    let joined = words.join(" ");
    for wake in parse_wake_words(wake_words) {
        let norm_wake = wake.replace('ё', "е");
        if norm_wake.contains(' ') {
            if joined.contains(&norm_wake) {
                return true;
            }
        } else if words.iter().any(|w| w == &norm_wake) {
            return true;
        }
    }
    false
}

/// Detects unmistakable self-talk / thinking-aloud phrases when the user is
/// narrating their own actions rather than asking the assistant.
fn is_thinking_aloud(joined: &str, word_count: usize) -> bool {
    if word_count > 10 {
        return false;
    }
    const SELF_TALK_PHRASES: &[&str] = &[
        "так так",
        "так так так",
        "где же тут",
        "где же эта",
        "где же этот",
        "где же оно",
        "куда я дел",
        "куда оно делось",
        "сейчас посмотрю",
        "щас посмотрю",
        "дай посмотрю",
        "давай посмотрим",
        "секунду сейчас",
        "подожди ка",
        "ладно попробую",
        "ладно посмотрим",
        "что ж такое",
        "че за фигня",
        "блин не туда",
        "ой не туда",
        "не то нажал",
        "сам сделаю",
        "сейчас открою",
        "let me see",
        "let me check",
        "where did i put",
        "hold on let me",
        "wait a sec",
        "never mind",
        "oops wrong",
    ];
    SELF_TALK_PHRASES.iter().any(|p| joined.contains(p))
}

/// Detects unmistakable side-talk (phone calls, meetings, speaking to someone else in room).
fn is_side_talk(joined: &str) -> bool {
    const SIDE_TALK_PHRASES: &[&str] = &[
        "алло да",
        "алло привет",
        "алло слушаю",
        "да алло",
        "перезвоню позже",
        "я на созвоне",
        "коллеги слышно",
        "ребята слышно",
        "меня слышно",
        "я сейчас подойду",
        "минутку я сейчас",
        "извини я был на мьюте",
        "can you hear me guys",
        "sorry i was muted",
        "hey guys",
        "call you back",
    ];
    SIDE_TALK_PHRASES.iter().any(|p| joined.contains(p))
}

/// True when the utterance has an explicit directive, question, or session control intent.
fn has_direct_intent_signal(raw: &str, words: &[String]) -> bool {
    if raw.contains('?') {
        return true;
    }
    let Some(first) = words.first().map(String::as_str) else {
        return false;
    };
    const DIRECT_STARTERS: &[&str] = &[
        // Session control
        "стоп", "остановись", "хватит", "пауза", "подожди", "продолжай", "отмена", "отмени",
        "stop", "pause", "cancel", "continue", "resume",
        // Direct imperatives / assistant verbs (RU)
        "открой", "закрой", "найди", "поищи", "создай", "запиши", "сохрани", "удали", "скажи",
        "расскажи", "объясни", "помоги", "подскажи", "переведи", "поставь", "включи", "выключи",
        "сделай", "проверь", "покажи", "нажми", "кликни", "напиши", "запусти", "сверни",
        "разверни", "прочитай", "читай", "посчитай", "сравни", "напомни", "посмотри", "отправь",
        "слушай", "слышишь", "можешь", "умеешь",
        // Question words (RU)
        "что", "как", "почему", "зачем", "где", "когда", "сколько", "кто", "какой", "какая",
        "какие", "чем", "куда", "откуда",
        // Direct imperatives & questions (EN)
        "open", "close", "find", "search", "create", "save", "delete", "tell", "explain", "help",
        "translate", "set", "turn", "make", "check", "show", "click", "type", "write", "run",
        "launch", "minimize", "maximize", "read", "compare", "remind", "look", "send", "hey",
        "what", "how", "why", "where", "when", "who", "which", "can", "could", "would", "please",
    ];
    if DIRECT_STARTERS.contains(&first) {
        return true;
    }
    // Also allow a single leading filler followed by a direct starter ("ну открой хром", "эй покажи экран")
    if words.len() >= 2 && (is_filler_token(first) || first == "эй" || first == "а") {
        if let Some(second) = words.get(1).map(String::as_str) {
            if DIRECT_STARTERS.contains(&second) {
                return true;
            }
        }
    }
    false
}

/// Classifies a transcribed user utterance under the configured ambient filter mode.
pub fn classify_utterance(
    raw: &str,
    mode: AmbientFilterMode,
    wake_words: &str,
    in_active_dialogue: bool,
) -> AmbientDecision {
    if is_asr_noise_hallucination(raw) {
        return AmbientDecision::Ignore {
            category: FilterCategory::BackgroundNoise,
        };
    }
    if mode == AmbientFilterMode::Off {
        return AmbientDecision::Respond {
            reason: "filter_off",
            ambiguous: false,
        };
    }

    let has_wake = contains_wake_word(raw, wake_words);
    if has_wake {
        return AmbientDecision::Respond {
            reason: "wake_word",
            ambiguous: false,
        };
    }

    if is_pure_hesitation(raw) {
        return AmbientDecision::Ignore {
            category: FilterCategory::Hesitation,
        };
    }

    let words = normalize_words(raw);
    let joined = words.join(" ");

    if is_side_talk(&joined) {
        return AmbientDecision::Ignore {
            category: FilterCategory::SideTalk,
        };
    }

    if mode == AmbientFilterMode::WakeWord {
        if in_active_dialogue && !is_thinking_aloud(&joined, words.len()) {
            return AmbientDecision::Respond {
                reason: "active_dialogue_followup",
                ambiguous: false,
            };
        }
        return AmbientDecision::Ignore {
            category: FilterCategory::MissingWakeWord,
        };
    }

    // Smart mode (Skydive-style ambient listening)
    if is_thinking_aloud(&joined, words.len()) {
        return AmbientDecision::Ignore {
            category: FilterCategory::ThinkingAloud,
        };
    }

    if has_direct_intent_signal(raw, &words) {
        return AmbientDecision::Respond {
            reason: "direct_intent",
            ambiguous: false,
        };
    }

    if in_active_dialogue {
        // Short confirmations ("да", "нет", "второй", "делай") make sense during an active turn
        return AmbientDecision::Respond {
            reason: "active_dialogue",
            ambiguous: false,
        };
    }

    // Single isolated non-command word outside an active dialogue is almost always
    // background speech, mumbling, or reading aloud ("кнопка", "файлы", "прикол").
    if words.len() == 1 {
        let w = words[0].as_str();
        const GREETINGS: &[&str] = &["привет", "здравствуй", "здравствуйте", "hello", "hi"];
        if GREETINGS.contains(&w) {
            return AmbientDecision::Respond {
                reason: "greeting",
                ambiguous: false,
            };
        }
        return AmbientDecision::Ignore {
            category: FilterCategory::Mumbling,
        };
    }

    // Multi-word statement outside active dialogue without wake word or direct verb/question:
    // mark ambiguous so Local STT Micro-Judge (if enabled) can double-check, while still
    // letting natural statements through when Micro-Judge is off.
    AmbientDecision::Respond {
        reason: "natural_statement",
        ambiguous: true,
    }
}

/// Detects explicit silence tokens in model text output (belt-and-suspenders fallback
/// if a model prints `[SILENT]` / `<silent>` instead of calling `live_stay_silent`).
pub fn is_silent_marker(raw: &str) -> bool {
    let norm = raw.trim().to_lowercase();
    if norm.is_empty() {
        return false;
    }
    matches!(
        norm.as_str(),
        "[silent]"
            | "<silent>"
            | "(silent)"
            | "[silence]"
            | "<silence>"
            | "[молчу]"
            | "(молчу)"
            | "[тишина]"
            | "no_response"
            | "[no_response]"
    )
}

/// Builds the Skydive-style Ambient Intent Filter instruction appended to Gemini Live's
/// system prompt. Returns `None` when `mode == AmbientFilterMode::Off`.
pub fn build_ambient_prompt_directive(
    mode: AmbientFilterMode,
    wake_words: &str,
) -> Option<String> {
    let wakes = parse_wake_words(wake_words);
    let wake_display = if wakes.is_empty() {
        DEFAULT_WAKE_WORDS.to_string()
    } else {
        wakes.join(", ")
    };
    match mode {
        AmbientFilterMode::Off => None,
        AmbientFilterMode::Smart => Some(format!(
            "\n\nФИЛЬТР СМЫСЛОВ И АДРЕСАЦИИ (AMBIENT LISTENING — КАК В SKYDIVE): Ты постоянно слышишь микрофон, но отвечаешь ТОЛЬКО когда пользователь осознанно обращается к тебе (вопрос, задача, команда, продолжение вашего текущего диалога или обращение по имени: {wake_display}). Если ты слышишь: 1) мычание, вздохи, кашель, затянутые паузы или слова-паразиты («эээ», «ммм», «ааа», «ну…», «хм», «так…», «блин», «um», «uh», «hmm»); 2) бубнёж себе под нос, мысли вслух или чтение текста с экрана без запроса к тебе («так-так», «где же эта кнопка», «сейчас посмотрю»); 3) разговор пользователя с другим человеком в комнате / по телефону / на созвоне; 4) фоновые голоса из видео, музыки или шум — НЕ ПРОИЗНОСИ НИ СЛОВА ГОЛОСОМ и НЕ пиши «хорошо, я молчу»! Вместо ответа немедленно и бесшумно вызови инструмент `live_stay_silent(reason=...)` (hesitation | mumbling | thinking_aloud | side_talk | background_noise) и продолжай слушать."
        )),
        AmbientFilterMode::WakeWord => Some(format!(
            "\n\nСТРОГИЙ РЕЖИМ ОБРАЩЕНИЯ (WAKE WORD): Отвечай ТОЛЬКО если пользователь явно обратился к тебе по имени ({wake_display}) ИЛИ продолжает только что начатый с тобой диалог (в течение 20–25 секунд после твоего прошлого ответа), либо сказал команду остановки («стоп», «хватит»). На любую другую речь, бубнёж, мычание, мысли вслух или разговоры с другими людьми — НЕ отвечай голосом; молча вызови `live_stay_silent(reason=\"missing_wake_word\")` и продолжай слушать."
        )),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_modes_and_aliases() {
        assert_eq!(AmbientFilterMode::parse("off").unwrap(), AmbientFilterMode::Off);
        assert_eq!(AmbientFilterMode::parse("smart").unwrap(), AmbientFilterMode::Smart);
        assert_eq!(AmbientFilterMode::parse("skydive").unwrap(), AmbientFilterMode::Smart);
        assert_eq!(AmbientFilterMode::parse("wake_word").unwrap(), AmbientFilterMode::WakeWord);
        assert_eq!(AmbientFilterMode::parse("strict").unwrap(), AmbientFilterMode::WakeWord);
        assert!(AmbientFilterMode::parse("bogus").is_err());
    }

    #[test]
    fn ignores_hesitations_stretched_mumbling_and_asr_noise() {
        for sample in [
            "ээээ...",
            "ммм",
            "Ну... эээ... так",
            "хммм",
            "uhhhh",
            "hmm okay well",
            "[музыка]",
            "(тишина)",
            "Субтитры сделал DimaTorzok",
            "...",
        ] {
            let d = classify_utterance(sample, AmbientFilterMode::Smart, DEFAULT_WAKE_WORDS, false);
            assert!(
                matches!(d, AmbientDecision::Ignore { .. }),
                "expected Ignore for '{sample}', got {d:?}"
            );
        }
    }

    #[test]
    fn ignores_self_talk_and_side_talk_in_smart_mode() {
        for sample in [
            "так-так-так, где же эта кнопка",
            "сейчас посмотрю что там",
            "алло, привет, да слушаю",
            "ребята, слышно меня?",
            "кнопка",
        ] {
            let d = classify_utterance(sample, AmbientFilterMode::Smart, DEFAULT_WAKE_WORDS, false);
            assert!(
                matches!(d, AmbientDecision::Ignore { .. }),
                "expected Ignore for '{sample}', got {d:?}"
            );
        }
    }

    #[test]
    fn responds_to_commands_questions_and_wake_word_even_with_leading_filler() {
        for sample in [
            "эм, Темпо, открой хром",
            "ну открой настройки",
            "Сколько сейчас времени?",
            "Расскажи про архитектуру Rust",
            "Tempo check git status",
            "стоп",
            "Привет",
        ] {
            let d = classify_utterance(sample, AmbientFilterMode::Smart, DEFAULT_WAKE_WORDS, false);
            assert!(
                matches!(d, AmbientDecision::Respond { ambiguous: false, .. }),
                "expected confident Respond for '{sample}', got {d:?}"
            );
        }
    }

    #[test]
    fn wake_word_mode_requires_name_outside_dialogue_but_allows_followups() {
        let idle = classify_utterance("открой хром", AmbientFilterMode::WakeWord, DEFAULT_WAKE_WORDS, false);
        assert_eq!(
            idle,
            AmbientDecision::Ignore {
                category: FilterCategory::MissingWakeWord
            }
        );

        let named = classify_utterance("Темпо открой хром", AmbientFilterMode::WakeWord, DEFAULT_WAKE_WORDS, false);
        assert!(matches!(named, AmbientDecision::Respond { reason: "wake_word", .. }));

        let followup = classify_utterance("да, вторую вкладку", AmbientFilterMode::WakeWord, DEFAULT_WAKE_WORDS, true);
        assert!(matches!(
            followup,
            AmbientDecision::Respond {
                reason: "active_dialogue_followup",
                ..
            }
        ));

        // Pure hesitation is still ignored even inside active dialogue!
        let filler_in_dialogue = classify_utterance("эээ ммм", AmbientFilterMode::WakeWord, DEFAULT_WAKE_WORDS, true);
        assert_eq!(
            filler_in_dialogue,
            AmbientDecision::Ignore {
                category: FilterCategory::Hesitation
            }
        );
    }

    #[test]
    fn silent_marker_detection_matches_only_exact_markers() {
        assert!(is_silent_marker("[SILENT]"));
        assert!(is_silent_marker("  <silent> "));
        assert!(is_silent_marker("[молчу]"));
        assert!(!is_silent_marker("Я сейчас проверю файл"));
    }

    #[test]
    fn prompt_directive_reflects_mode_and_wake_words() {
        assert!(build_ambient_prompt_directive(AmbientFilterMode::Off, DEFAULT_WAKE_WORDS).is_none());
        let smart = build_ambient_prompt_directive(AmbientFilterMode::Smart, "Джарвис, Tempo").unwrap();
        assert!(smart.contains("live_stay_silent"));
        assert!(smart.contains("джарвис, tempo"));
        let wake = build_ambient_prompt_directive(AmbientFilterMode::WakeWord, "Темпо").unwrap();
        assert!(wake.contains("missing_wake_word"));
    }
}
