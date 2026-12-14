# Spec: live-dev-router

## Requirements

### Requirement: Structured voice-to-prompt development task dispatch
`dev_start_task` MUST compose a structured engineering prompt containing tier, goal, context, constraints, and acceptance criteria, and MUST launch a Paseo/OMP session without truncating multi-line UTF-8 text on Windows.

#### Scenario: Guarded dev_start_task in Ask mode
- WHEN Gemini Live calls `dev_start_task` while `access_level == Ask` and `auto_approve == false`
- THEN Tempo MUST stage a `live://confirm` card with `kind: "dev_task"` containing the formatted prompt preview and MUST launch Paseo only after user approval.

### Requirement: Background Paseo session monitoring and cancellation
Running Paseo sessions started or followed up via Live MUST emit `live://job` events with `kind: "paseo"`, report completion back to the model for spoken narration, and support cancellation via `live_cancel_job`.

#### Scenario: User cancels running OMP job from Live panel
- WHEN `live_cancel_job` is called for a tracked `LiveJobKind::Paseo` id
- THEN Tempo MUST invoke `paseo stop <id>`, remove it from `open_paseo_runs`, and emit `LiveJobStatus::Cancelled`.
