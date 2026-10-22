# Spec: weakspot-qa-ui

## ADDED Requirements

### Requirement: fatal DB error screen

App startup SHALL render a fatal error screen with message and retry instead of a black screen when database initialization fails.

#### Scenario: DB init fails

- WHEN database initialization rejects
- THEN the user sees an error message and a retry button that reloads the app.

#### Scenario: back-to-list escape

- WHEN the notes sidebar is hidden on a narrow viewport and no note is selected
- THEN an empty state offers a button back to the notes list.

### Requirement: flagship Dashboard and AI chat

Dashboard and AIChatDrawer SHALL share one flagship visual language (tokens, spacing, empty states).

#### Scenario: shared tokens

- WHEN Dashboard and AI drawer render
- THEN both use only CSS-variable tokens from index.css (no hardcoded colors).

### Requirement: live smoke coverage

The repo SHALL have CDP smoke scenarios for alarm→event→stats and dialogue→draft→alarms.

#### Scenario: alarm round-trip

- WHEN a once-alarm +1min is created via automation
- THEN fired event appears and StatsView reflects it.

## MODIFIED Requirements

### Requirement: accessible speech toggle

The speech toggle SHALL be a single control with label linked via htmlFor/id (no nested interactive label).

#### Scenario: single toggle

- WHEN the user clicks the speech toggle label or switch
- THEN exactly one state change happens and the control passes a11y nesting rules.

### Requirement: responsive player layout

PlayerView SHALL collapse side panels below 1100px instead of squeezing the content into a slit.

#### Scenario: narrow window

- WHEN the window is narrower than 1100px or the AI drawer is open
- THEN side panels collapse into tabs and playback controls stay usable.

### Requirement: dashboard note navigation

Dashboard note clicks SHALL navigate with the note id payload.

#### Scenario: open specific note

- WHEN the user clicks a dashboard note item
- THEN the notes view opens that exact note.

### Requirement: single theme source

Touched files SHALL use CSS-variable tokens as the only theme source (ThemeColors bridge and hardcoded styles removed from touched files).

#### Scenario: no hardcoded colors

- WHEN flagship or fixed files render
- THEN no hardcoded color utilities remain in them.
