# Spec: clean-core-ui

## Requirements

### Requirement: Clean 5-item core sidebar with configurable optional modules
By default, the sidebar MUST display only the 5 core sections (`live`, `stt`, `dashboard`, `day`, `settings`), while optional modules (`calendar`, `notes`, `recordings`, `player`, `stats`, `translate`, `interview`) MUST be toggleable in Settings and persisted across reloads.

#### Scenario: Enabling an optional module in Settings
- WHEN the user toggles `calendar` ON in Settings -> Sidebar Modules
- THEN the Calendar section MUST immediately appear in the sidebar and persist via `StoreService`.

### Requirement: First-class Live Operator hub screen
The `live` screen MUST allow starting and stopping a Gemini Live session directly from the main canvas without opening `AIChatDrawer`, surfacing start errors with retry and embedding `LiveVoicePanel`.
