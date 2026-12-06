# Delta — hotkeys-removal

## Modified Requirements

### Requirement: REQ-NO-HARDCODED-GLOBALS
The app SHALL NOT register timer, translate, OCR, screenshot, live-voice,
or pill shortcuts globally. Only the user-configured PTT binding (plus the
non-registered Esc observer) may hold OS hotkeys.

#### Scenario: game-keys-free
- WHEN the app runs (pill visible or not)
- THEN RegisterHotKey probes for Esc, Ctrl+Q/S/I, Alt+S/R, PrintScreen,
  Ctrl+Alt+Space, Ctrl+\, Ctrl+Shift+D all report FREE.

### Requirement: REQ-PTT-SAFE-DEFAULT
The default transcribe binding SHALL be a modified chord no common app or
game uses; bare (modifierless) transcribe accelerators SHALL be rejected,
and stored bare configs SHALL fall back to the default.

#### Scenario: safe-default
- WHEN fresh profile starts
- THEN the OS probe reports the default PTT HELD and Ctrl+S FREE.

### Requirement: REQ-KILL-SWITCH
A persisted master toggle SHALL suspend/resume all global hotkeys and apply
at startup; suspended state SHALL hold zero OS registrations.

#### Scenario: kill-switch
- WHEN the user turns global hotkeys off
- THEN every probe (incl. PTT) reports FREE; turning on re-holds PTT only.
