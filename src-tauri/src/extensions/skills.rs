//! Modular Agent Skills (`SKILL.md` / `<slug>.md`) discovery, frontmatter parsing,
//! activation state, and bounded system-prompt composition.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use serde::{Deserialize, Serialize};

use super::plugins::sanitize_ident;

pub const DEFAULT_SKILLS_PROMPT_MAX_CHARS: usize = 3_200;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillRecord {
    pub id: String,
    pub name: String,
    pub description: String,
    pub path: String,
    pub enabled: bool,
    pub triggers: Vec<String>,
    pub instructions: String,
    pub updated_at_ms: u64,
}

#[derive(Debug, Default)]
struct ParsedFrontmatter {
    name: Option<String>,
    description: Option<String>,
    triggers: Vec<String>,
    enabled: Option<bool>,
    body: String,
}

fn parse_skill_markdown(raw: &str) -> ParsedFrontmatter {
    let trimmed = raw.trim_start_matches('\u{feff}');
    if !trimmed.starts_with("---") {
        return ParsedFrontmatter {
            body: trimmed.trim().to_string(),
            ..Default::default()
        };
    }

    let mut lines = trimmed.lines();
    let _first = lines.next(); // "---"
    let mut fm_lines = Vec::new();
    let mut found_end = false;
    let mut rest_lines = Vec::new();

    for line in lines {
        if !found_end && line.trim() == "---" {
            found_end = true;
            continue;
        }
        if !found_end {
            fm_lines.push(line);
        } else {
            rest_lines.push(line);
        }
    }

    if !found_end {
        return ParsedFrontmatter {
            body: trimmed.trim().to_string(),
            ..Default::default()
        };
    }

    let mut out = ParsedFrontmatter {
        body: rest_lines.join("\n").trim().to_string(),
        ..Default::default()
    };

    for line in fm_lines {
        let Some((k, v)) = line.split_once(':') else {
            continue;
        };
        let key = k.trim().to_ascii_lowercase();
        let val = v.trim().trim_matches('"').trim_matches('\'').trim();
        match key.as_str() {
            "name" | "title" if !val.is_empty() => out.name = Some(val.to_string()),
            "description" if !val.is_empty() => out.description = Some(val.to_string()),
            "enabled" => {
                out.enabled = match val.to_ascii_lowercase().as_str() {
                    "true" | "1" | "yes" => Some(true),
                    "false" | "0" | "no" => Some(false),
                    _ => None,
                };
            }
            "triggers" => {
                let cleaned = val.trim_matches(|c| c == '[' || c == ']');
                out.triggers = cleaned
                    .split(',')
                    .map(|s| s.trim().trim_matches('"').trim_matches('\'').to_string())
                    .filter(|s| !s.is_empty())
                    .collect();
            }
            _ => {}
        }
    }

    out
}

fn file_mtime_ms(path: &Path) -> u64 {
    std::fs::metadata(path)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// Discovers skills from `<skills_dir>/<slug>/SKILL.md` and `<skills_dir>/<slug>.md`.
pub fn discover_skills(
    skills_dir: &Path,
    enabled_map: &HashMap<String, bool>,
) -> Vec<SkillRecord> {
    let mut out = Vec::new();
    let Ok(entries) = std::fs::read_dir(skills_dir) else {
        return out;
    };

    for entry in entries.flatten() {
        let path = entry.path();
        let (slug, md_path) = if path.is_dir() {
            let candidate = path.join("SKILL.md");
            if !candidate.is_file() {
                continue;
            }
            let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
                continue;
            };
            (name.to_string(), candidate)
        } else if path.is_file()
            && path
                .extension()
                .and_then(|e| e.to_str())
                .is_some_and(|e| e.eq_ignore_ascii_case("md"))
        {
            let Some(stem) = path.file_stem().and_then(|n| n.to_str()) else {
                continue;
            };
            (stem.to_string(), path)
        } else {
            continue;
        };

        let Ok(raw) = std::fs::read_to_string(&md_path) else {
            continue;
        };
        let parsed = parse_skill_markdown(&raw);
        let name = parsed.name.unwrap_or_else(|| slug.clone());
        let description = parsed.description.unwrap_or_default();
        let default_enabled = parsed.enabled.unwrap_or(true);
        let enabled = enabled_map.get(&slug).copied().unwrap_or(default_enabled);

        out.push(SkillRecord {
            id: slug,
            name,
            description,
            path: md_path.to_string_lossy().to_string(),
            enabled,
            triggers: parsed.triggers,
            instructions: parsed.body,
            updated_at_ms: file_mtime_ms(&md_path),
        });
    }

    out.sort_by(|a, b| a.id.cmp(&b.id));
    out
}

/// Creates or overwrites `<skills_dir>/<id>/SKILL.md`.
pub fn save_skill(
    skills_dir: &Path,
    id: &str,
    name: &str,
    description: &str,
    triggers: &[String],
    instructions: &str,
) -> Result<PathBuf, String> {
    let clean_id = sanitize_ident(id)
        .ok_or_else(|| "Skill ID must use only ASCII letters, digits, '_' or '-'".to_string())?;
    let skill_dir = skills_dir.join(&clean_id);
    std::fs::create_dir_all(&skill_dir)
        .map_err(|e| format!("Failed to create skill directory: {e}"))?;

    let triggers_csv = triggers
        .iter()
        .map(|t| t.trim())
        .filter(|t| !t.is_empty())
        .collect::<Vec<_>>()
        .join(", ");
    let safe_name = name.trim().replace('\n', " ");
    let safe_desc = description.trim().replace('\n', " ");

    let content = format!(
        "---\nname: {safe_name}\ndescription: {safe_desc}\ntriggers: [{triggers_csv}]\nenabled: true\n---\n\n{}\n",
        instructions.trim()
    );
    let md_path = skill_dir.join("SKILL.md");
    std::fs::write(&md_path, content).map_err(|e| format!("Failed to write SKILL.md: {e}"))?;
    Ok(md_path)
}

/// Deletes a skill folder or markdown file from `skills_dir`.
pub fn delete_skill(skills_dir: &Path, id: &str) -> Result<(), String> {
    let clean_id = sanitize_ident(id)
        .ok_or_else(|| "Invalid skill id".to_string())?;
    let folder = skills_dir.join(&clean_id);
    if folder.is_dir() {
        std::fs::remove_dir_all(&folder)
            .map_err(|e| format!("Failed to delete skill folder: {e}"))?;
        return Ok(());
    }
    let flat = skills_dir.join(format!("{clean_id}.md"));
    if flat.is_file() {
        std::fs::remove_file(&flat).map_err(|e| format!("Failed to delete skill file: {e}"))?;
        return Ok(());
    }
    Err(format!("Skill '{clean_id}' not found"))
}

/// Builds a bounded Markdown block of active skills for injection into Gemini Live's system prompt.
pub fn render_active_skills_prompt(skills: &[SkillRecord], max_chars: usize) -> Option<String> {
    let active: Vec<&SkillRecord> = skills
        .iter()
        .filter(|s| s.enabled && !s.instructions.trim().is_empty())
        .collect();
    if active.is_empty() {
        return None;
    }

    let mut out = String::from("\nАктивные пользовательские скиллы (следуй их инструкциям при совпадении задачи):\n");
    for skill in active {
        let mut block = format!("### Skill: {} ({})\n", skill.name, skill.id);
        if !skill.description.is_empty() {
            block.push_str(&format!("Описание: {}\n", skill.description));
        }
        if !skill.triggers.is_empty() {
            block.push_str(&format!("Триггеры: {}\n", skill.triggers.join(", ")));
        }
        block.push_str(skill.instructions.trim());
        block.push_str("\n\n");

        if out.chars().count() + block.chars().count() > max_chars {
            let remaining = max_chars.saturating_sub(out.chars().count());
            if remaining > 40 {
                let clipped: String = block.chars().take(remaining.saturating_sub(4)).collect();
                out.push_str(&clipped);
                out.push_str("...\n");
            }
            break;
        }
        out.push_str(&block);
    }

    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn saves_discovers_toggles_and_renders_skills() {
        let dir = tempfile::tempdir().unwrap();
        save_skill(
            dir.path(),
            "code_reviewer",
            "Code Reviewer",
            "Reviews diffs strictly",
            &["review".into(), "diff".into()],
            "Always check edge cases and tests first.",
        )
        .unwrap();

        let skills = discover_skills(dir.path(), &HashMap::new());
        assert_eq!(skills.len(), 1);
        assert_eq!(skills[0].id, "code_reviewer");
        assert_eq!(skills[0].name, "Code Reviewer");
        assert_eq!(skills[0].triggers, vec!["review", "diff"]);
        assert!(skills[0].enabled);

        let prompt = render_active_skills_prompt(&skills, 1000).unwrap();
        assert!(prompt.contains("Code Reviewer"));
        assert!(prompt.contains("Always check edge cases"));

        // Disable via map -> excluded from prompt
        let mut disabled = HashMap::new();
        disabled.insert("code_reviewer".to_string(), false);
        let skills_off = discover_skills(dir.path(), &disabled);
        assert!(!skills_off[0].enabled);
        assert!(render_active_skills_prompt(&skills_off, 1000).is_none());

        delete_skill(dir.path(), "code_reviewer").unwrap();
        assert!(discover_skills(dir.path(), &HashMap::new()).is_empty());
    }
}
