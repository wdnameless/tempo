# Delta — live-security

## Modified Requirements

### Requirement: REQ-LIVE-STOP
`LiveManager::stop()` SHALL terminate the session task and all pumps and reset
vision/state, making stop idempotent and leak-free.

#### Scenario: stop-then-observe
- WHEN stop is called on an active Continuous-vision session
- THEN no video/audio frames are sent afterwards AND a new start begins clean.

### Requirement: REQ-CONFIRM-GATE
While a destructive-action confirmation is pending, GUI automation tools
(os_click/move/scroll/press_keys/type_text) SHALL be rejected with
`confirm_pending` and SHALL NOT execute.

#### Scenario: model-cannot-self-approve
- WHEN the model calls os_shell (pending Confirm) then os_click on Approve
- THEN the click is rejected AND the command does not run without human approve.

### Requirement: REQ-KEY-NORMALIZE
Terminal guard and key executor SHALL share one normalization: LCTRL, RCTRL,
CONTROL, CTRL denote the same modifier.

#### Scenario: ctrl-alias
- WHEN PressKeys ["LCTRL","J"] targets a terminal window
- THEN the action class is Confirm.
