use super::*;

const ID_PREFIX: &str = "id:";

const WRAPPER_TOKENS: &[&str] = &[
    "the",
    "a",
    "an",
    "field",
    "input",
    "textbox",
    "text",
    "box",
    "edit",
    "entry",
    "combobox",
    "combo",
    "поле",
    "поля",
    "ввода",
    "ввод",
    "текстовое",
    "текстовый",
    "текстовая",
    "текст",
    "строка",
    "окно",
];

fn tokenize(raw: &str) -> Vec<String> {
    raw.to_lowercase()
        .chars()
        .map(|c| if c.is_alphanumeric() { c } else { ' ' })
        .collect::<String>()
        .split_whitespace()
        .map(str::to_string)
        .collect()
}

fn strip_wrappers(mut tokens: Vec<String>) -> Vec<String> {
    while tokens
        .first()
        .is_some_and(|t| WRAPPER_TOKENS.contains(&t.as_str()))
    {
        tokens.remove(0);
    }
    while tokens
        .last()
        .is_some_and(|t| WRAPPER_TOKENS.contains(&t.as_str()))
    {
        tokens.pop();
    }
    tokens
}

fn normalize_label(raw: &str) -> String {
    let raw_tokens = tokenize(raw);
    if raw_tokens.is_empty() {
        return String::new();
    }
    let cleaned = strip_wrappers(raw_tokens.clone());
    if cleaned.is_empty() {
        raw_tokens.join(" ")
    } else {
        cleaned.join(" ")
    }
}

fn is_generic_query(raw_tokens: &[String]) -> bool {
    !raw_tokens.is_empty()
        && raw_tokens
            .iter()
            .all(|t| WRAPPER_TOKENS.contains(&t.as_str()))
}

fn is_field(c: &UiaControlNode) -> bool {
    c.is_editable || matches!(c.control_type.as_str(), "Edit" | "ComboBox" | "TextBox")
}

fn is_anonymous(c: &UiaControlNode) -> bool {
    c.name.trim().is_empty()
        && c.labeled_by.trim().is_empty()
        && c.help_text.trim().is_empty()
        && c.automation_id.trim().is_empty()
}

fn is_password_control(c: &UiaControlNode) -> bool {
    c.is_password || c.control_type.eq_ignore_ascii_case("PasswordEdit")
}

fn labels(c: &UiaControlNode) -> Vec<String> {
    [&c.name, &c.labeled_by, &c.help_text, &c.automation_id]
        .into_iter()
        .map(|s| normalize_label(s))
        .filter(|s| !s.is_empty())
        .collect()
}

fn prefix_id_query(raw: &str) -> Option<&str> {
    let trimmed = raw.trim();
    if trimmed.len() <= ID_PREFIX.len() {
        return None;
    }
    trimmed
        .get(..ID_PREFIX.len())
        .filter(|p| p.eq_ignore_ascii_case(ID_PREFIX))
        .map(|_| trimmed[ID_PREFIX.len()..].trim())
        .filter(|id| !id.is_empty())
}

fn exact_label_match(c: &UiaControlNode, needle: &str) -> bool {
    labels(c).iter().any(|l| l == needle)
}

fn token_label_match(c: &UiaControlNode, needle: &str) -> bool {
    let needle_tokens: Vec<&str> = needle.split_whitespace().collect();
    if needle_tokens.len() < 2 {
        return false;
    }
    labels(c).iter().any(|l| {
        let hay: Vec<&str> = l.split_whitespace().collect();
        needle_tokens
            .iter()
            .all(|nt| hay.iter().any(|ht| ht == nt || ht.starts_with(nt)))
    })
}

fn partial_label_match(c: &UiaControlNode, needle: &str) -> bool {
    if needle.chars().count() < 3 {
        return false;
    }
    labels(c).iter().any(|l| l.contains(needle))
}

fn contains_rect(outer: &UiaControlNode, inner: &UiaControlNode) -> bool {
    let outer_left = outer.x - outer.w / 2;
    let outer_right = outer.x + outer.w / 2;
    let outer_top = outer.y - outer.h / 2;
    let outer_bottom = outer.y + outer.h / 2;
    let inner_left = inner.x - inner.w / 2;
    let inner_right = inner.x + inner.w / 2;
    let inner_top = inner.y - inner.h / 2;
    let inner_bottom = inner.y + inner.h / 2;
    inner_left >= outer_left - 4
        && inner_right <= outer_right + 4
        && inner_top >= outer_top - 4
        && inner_bottom <= outer_bottom + 4
}

fn collapse_combo_wrappers(matches: Vec<&UiaControlNode>) -> Vec<&UiaControlNode> {
    if matches.len() <= 1 {
        return matches;
    }
    matches
        .iter()
        .copied()
        .filter(|c| {
            if c.control_type != "ComboBox" {
                return true;
            }
            !matches
                .iter()
                .any(|e| e.control_type == "Edit" && contains_rect(c, e))
        })
        .collect()
}

fn resolve_tier(
    matches: Vec<&UiaControlNode>,
) -> Result<Option<&UiaControlNode>, &'static str> {
    if matches.is_empty() {
        return Ok(None);
    }
    let narrowed = collapse_combo_wrappers(matches);
    if narrowed.len() == 1 {
        Ok(Some(narrowed[0]))
    } else {
        Err("field_ambiguous")
    }
}

fn validate(c: &UiaControlNode) -> Result<&UiaControlNode, &'static str> {
    if is_password_control(c) {
        return Err("password_field_protected");
    }
    if !c.is_enabled {
        return Err("field_disabled");
    }
    if !c.is_editable {
        return Err("field_read_only");
    }
    Ok(c)
}

pub(super) fn at_point(
    controls: &[UiaControlNode],
    x: i32,
    y: i32,
) -> Result<&UiaControlNode, &'static str> {
    let hits = controls
        .iter()
        .filter(|c| {
            is_field(c)
                && (c.phys_left..c.phys_right).contains(&x)
                && (c.phys_top..c.phys_bottom).contains(&y)
        })
        .collect();
    validate(resolve_tier(hits)?.ok_or("field_not_found")?)
}

pub(super) fn select<'a>(
    controls: &'a [UiaControlNode],
    target: &str,
) -> Result<&'a UiaControlNode, &'static str> {
    let fields: Vec<&UiaControlNode> = controls.iter().filter(|c| is_field(c)).collect();

    if let Some(id) = prefix_id_query(target) {
        let hits: Vec<&UiaControlNode> = fields
            .iter()
            .copied()
            .filter(|c| c.automation_id.trim() == id)
            .collect();
        return match resolve_tier(hits)? {
            Some(c) => validate(c),
            None => Err("field_not_found"),
        };
    }

    if matches!(
        target.trim().to_lowercase().as_str(),
        "focused" | "active field" | "активное поле" | "поле в фокусе"
    ) {
        let focused = fields
            .iter()
            .copied()
            .filter(|c| c.has_keyboard_focus)
            .collect();
        return validate(resolve_tier(focused)?.ok_or("field_not_found")?);
    }

    let raw_tokens = tokenize(target);
    if raw_tokens.is_empty() {
        return Err("field_not_found");
    }
    if is_generic_query(&raw_tokens) {
        let visible: Vec<_> = fields
            .iter()
            .copied()
            .filter(|c| c.w > 0 && c.h > 0)
            .collect();
        if let Some(focused) = resolve_tier(
            visible
                .iter()
                .copied()
                .filter(|c| c.has_keyboard_focus)
                .collect(),
        )? {
            return validate(focused);
        }
        let anonymous: Vec<_> = visible
            .iter()
            .copied()
            .filter(|c| is_anonymous(c))
            .collect();
        let candidates = if anonymous.is_empty() {
            visible
        } else {
            anonymous
        };
        return validate(resolve_tier(candidates)?.ok_or("field_not_found")?);
    }

    let needle = strip_wrappers(raw_tokens).join(" ");
    if needle.chars().count() < 2 {
        return Err("field_not_found");
    }

    for pred in [
        exact_label_match as fn(&UiaControlNode, &str) -> bool,
        token_label_match,
        partial_label_match,
    ] {
        let hits: Vec<&UiaControlNode> = fields
            .iter()
            .copied()
            .filter(|c| pred(c, &needle))
            .collect();
        if let Some(c) = resolve_tier(hits)? {
            return validate(c);
        }
    }
    Err("field_not_found")
}

pub(super) fn matches_query(c: &UiaControlNode, query: &str) -> bool {
    if !is_field(c) {
        return false;
    }
    if let Some(id) = prefix_id_query(query) {
        return c.automation_id.trim() == id;
    }
    let raw_tokens = tokenize(query);
    if raw_tokens.is_empty() {
        return false;
    }
    if is_generic_query(&raw_tokens) {
        return true;
    }
    let needle = strip_wrappers(raw_tokens).join(" ");
    if needle.chars().count() < 2 {
        return false;
    }
    c.automation_id.to_lowercase().starts_with(&needle)
        || exact_label_match(c, &needle)
        || token_label_match(c, &needle)
        || partial_label_match(c, &needle)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn node(name: &str, control_type: &str, automation_id: &str) -> UiaControlNode {
        UiaControlNode {
            name: name.into(),
            control_type: control_type.into(),
            automation_id: automation_id.into(),
            help_text: String::new(),
            labeled_by: String::new(),
            value: None,
            is_enabled: true,
            is_editable: matches!(control_type, "Edit" | "ComboBox"),
            is_password: false,
            x: 100,
            y: 100,
            w: 100,
            h: 20,
            phys_x: 100,
            phys_y: 100,
            phys_left: 50,
            phys_top: 90,
            phys_right: 150,
            phys_bottom: 110,
            has_keyboard_focus: false,
            activated_via_uia: false,
            control_state: None,
            dialog_context: None,
            in_modal_or_menu: false,
        }
    }

    #[test]
    fn point_must_resolve_to_one_writable_control() {
        let mut field = node("Search", "Edit", "text");
        let (x, y) = (field.phys_left + 1, field.phys_top + 1);
        assert!(at_point(std::slice::from_ref(&field), x, y).is_ok());
        assert_eq!(
            at_point(&[field.clone(), field.clone()], x, y).unwrap_err(),
            "field_ambiguous"
        );
        field.is_password = true;
        assert_eq!(
            at_point(&[field], x, y).unwrap_err(),
            "password_field_protected"
        );
        assert_eq!(
            at_point(&[node("Save", "Button", "button")], x, y).unwrap_err(),
            "field_not_found"
        );
    }

    #[test]
    fn select_matches_label_placeholder_and_wrappers() {
        let mut email = node("", "Edit", "emailInput");
        email.labeled_by = "Email".into();
        let mut search = node("Search", "Edit", "");
        search.help_text = "Search...".into();
        let mut address = node("Address line 1 (required)", "Edit", "");
        address.labeled_by = "Address line 1".into();
        let controls = vec![email, search, address];

        assert_eq!(
            select(&controls, "Email field").unwrap().automation_id,
            "emailInput"
        );
        assert_eq!(
            select(&controls, "поле Email").unwrap().automation_id,
            "emailInput"
        );
        assert_eq!(select(&controls, "Search").unwrap().help_text, "Search...");
        assert_eq!(
            select(&controls, "Address line 1").unwrap().name,
            "Address line 1 (required)"
        );
    }

    #[test]
    fn select_exact_id_prefix_wins_and_never_falls_back() {
        let controls = vec![
            node("Email", "Edit", "edit-1"),
            node("Name", "Edit", "edit-2"),
            node("Save", "Button", "btn-save"),
        ];
        assert_eq!(select(&controls, "id:edit-2").unwrap().name, "Name");
        assert_eq!(
            select(&controls, "id:btn-save").unwrap_err(),
            "field_not_found"
        );
        assert_eq!(
            select(&controls, "id:missing").unwrap_err(),
            "field_not_found"
        );
        assert_eq!(select(&controls, "Save").unwrap_err(), "field_not_found");
    }

    #[test]
    fn select_rejects_ambiguous_fields() {
        let controls = vec![
            node("Email", "Edit", "e1"),
            node("Email", "Edit", "e2"),
            node("Phone", "Edit", "p1"),
            node("Phone number", "Edit", "p2"),
        ];
        assert_eq!(select(&controls, "Email").unwrap_err(), "field_ambiguous");
        assert_eq!(select(&controls, "Phone").unwrap().automation_id, "p1");
        assert_eq!(select(&controls, "Phon").unwrap_err(), "field_ambiguous");
    }

    #[test]
    fn select_prefers_edit_inside_combobox_wrapper() {
        let mut outer = node("Search", "ComboBox", "outer");
        outer.w = 300;
        outer.h = 50;
        let mut inner = node("Search", "Edit", "inner");
        inner.w = 220;
        inner.h = 24;
        let controls = vec![outer, inner];
        assert_eq!(select(&controls, "Search").unwrap().automation_id, "inner");
    }

    #[test]
    fn select_reports_disabled_read_only_and_password() {
        let mut disabled = node("Email", "Edit", "e1");
        disabled.is_enabled = false;
        let mut read_only = node("Code", "Edit", "code");
        read_only.is_editable = false;
        let mut password = node("Password", "Edit", "pw");
        password.is_password = true;
        let controls = vec![disabled, read_only, password];

        assert_eq!(select(&controls, "Email").unwrap_err(), "field_disabled");
        assert_eq!(select(&controls, "Code").unwrap_err(), "field_read_only");
        assert_eq!(
            select(&controls, "Password").unwrap_err(),
            "password_field_protected"
        );
    }

    #[test]
    fn select_generic_aliases_only_for_single_anonymous_input() {
        let mut anon = node("", "Edit", "");
        anon.x = 200;
        let labeled = node("Email", "Edit", "e1");
        let controls = vec![anon.clone(), labeled.clone()];
        for q in ["input", "textbox", "поле ввода", "edit field"] {
            assert_eq!(select(&controls, q).unwrap().x, 200);
            assert!(matches_query(&anon, q));
            assert!(matches_query(&labeled, q));
        }

        let two_anon = vec![anon.clone(), node("", "Edit", "")];
        assert_eq!(
            select(&two_anon, "поле ввода").unwrap_err(),
            "field_ambiguous"
        );

        let only_labeled = vec![labeled];
        assert_eq!(select(&only_labeled, "input").unwrap().automation_id, "e1");
        let mut pair = vec![node("Search", "Edit", "q"), node("Email", "Edit", "mail")];
        assert_eq!(select(&pair, "input").unwrap_err(), "field_ambiguous");
        pair[1].has_keyboard_focus = true;
        assert_eq!(
            select(&pair, "активное поле").unwrap().automation_id,
            "mail"
        );
        assert_eq!(select(&pair, "input").unwrap().automation_id, "mail");
        assert_eq!(select(&pair, "Search").unwrap().automation_id, "q");
        assert_eq!(
            select(&only_labeled, "несуществующее").unwrap_err(),
            "field_not_found"
        );
    }

    #[test]
    fn matches_query_handles_ids_and_non_fields() {
        let edit = node("Password", "Edit", "pw1");
        let button = node("Password", "Button", "btn-password");
        assert!(matches_query(&edit, "id:pw1"));
        assert!(!matches_query(&edit, "id:pw2"));
        assert!(!matches_query(&button, "Password"));
        assert!(matches_query(&edit, "pw"));
    }
}
