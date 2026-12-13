## ADDED Requirements

### Requirement: Verified operator
Tempo SHALL send named tool results and preserve tool availability on reconnect. It SHALL use explicit session permissions and recommend permitted alternatives on failure.

#### Scenario: Permission absent
- **WHEN** a model requests a screenshot without a grant
- **THEN** no frame leaves the machine and the model receives an actionable error

#### Scenario: Authorized action
- **WHEN** a user grants a single frame
- **THEN** only one frame is transmitted and continuous mode stays off

### Requirement: Background tasks
Tempo SHALL expose configured MCP tools and show progress and cancellation of Hermes and MCP work.

#### Scenario: Cancel
- **WHEN** a running job is cancelled
- **THEN** Tempo requests termination and reports the result without claiming success on failure

