## ADDED Requirements

### Requirement: Widget controls always fit inside the widget
Every control on the widget MUST stay inside its bounds at any widget size: nothing is clipped, cut off or
rendered outside the container, and the controls reflow instead of overflowing (R01, R06).

#### Scenario: Default size
- **WHEN** the widget is at its default size
- **THEN** every button is fully inside the widget's rectangle, measured, with no part outside an edge.

#### Scenario: Narrowest allowed size
- **WHEN** the widget is resized to its minimum width
- **THEN** the controls wrap onto additional rows rather than overflowing, and no button escapes the frame.

#### Scenario: Widest allowed size
- **WHEN** the widget is resized to its maximum
- **THEN** the controls stay inside, and the extra space is used rather than leaving the buttons stranded at one edge.

### Requirement: Widget controls are icons with tooltips
Each widget control MUST be an icon with an accessible name and a hover tooltip in the plugin's language, so
its purpose is clear without a text label (R02).

#### Scenario: Hovering a control
- **WHEN** the user hovers a widget button
- **THEN** a tooltip names the action, and the same name is exposed as the button's accessible label.

#### Scenario: Every action still reachable
- **WHEN** the widget is shown
- **THEN** start/pause, skip, reset, alarms, statistics, settings and the schedule switch are each present as
  an icon button, and each performs the same action it did before.

### Requirement: The widget opens the plugin settings
The widget MUST offer a settings control that opens this plugin's settings directly, without going through
the plugin list (R03).

#### Scenario: Pressing settings
- **WHEN** the user presses the settings control on the widget
- **THEN** the settings pane opens with this plugin's tab active, showing the settings tabs added earlier.

### Requirement: The widget can be resized from any side and corner
The widget MUST be resizable by dragging any of its sides and corners, MUST enforce a minimum and a maximum
size, and MUST keep working when it is at either bound (R04, R06).

#### Scenario: Dragging a corner
- **WHEN** the user drags a corner
- **THEN** both dimensions change, the opposite corner stays put, and the widget remains fully on screen.

#### Scenario: Dragging a side
- **WHEN** the user drags a side
- **THEN** only that dimension changes, and the other stays as it was.

#### Scenario: Dragging past the minimum
- **WHEN** the user drags far beyond the minimum size
- **THEN** the widget stops at the minimum, with all controls still legible and inside the frame.

#### Scenario: Dragging past the maximum
- **WHEN** the user drags far beyond the maximum size
- **THEN** the widget stops at the maximum instead of covering the screen.

### Requirement: The widget size survives a restart
The chosen size MUST be stored in the plugin's own data file and restored on the next start, while a widget
that was never resized keeps its default size (R05).

#### Scenario: Restart after resizing
- **WHEN** the user resizes the widget, restarts Obsidian and looks at the widget
- **THEN** the widget has the size the user chose.

#### Scenario: First run
- **WHEN** the plugin loads a data file that has no stored size
- **THEN** the widget uses its default size and does not error.

### Requirement: The whole schedule can be switched off at once
The plugin MUST offer one control that switches every alarm's ringing off at once and back on, available from
both the widget and the alarms panel, showing the same state in both places (R07, R09, R11).

#### Scenario: Switching off
- **WHEN** the user switches the schedule off
- **THEN** no alarm rings — neither a scheduled nor a deferred one — and both the widget and the panel show
  that the schedule is off.

#### Scenario: Switching back on
- **WHEN** the user switches the schedule back on
- **THEN** ringing resumes and each alarm rings exactly according to its own enabled state, which is unchanged
  from before the switch.

#### Scenario: Per-alarm switches are preserved
- **WHEN** the schedule is switched off and on again
- **THEN** the set of individually enabled alarms is identical to the set before, field for field.

#### Scenario: State survives a restart
- **WHEN** the schedule is switched off and Obsidian is restarted
- **THEN** it is still off, and the widget and panel still say so.

#### Scenario: Other work continues
- **WHEN** the schedule is off
- **THEN** the pomodoro clock, marking a training done, the statistics and the journal all still work.

### Requirement: Nothing from before regresses
The ring screen, deferral, the alarm editor, import and export, custom sounds, the statistics screen, the
journal and the settings tabs MUST behave exactly as they did before this change (R12, R13).

#### Scenario: Ring and deferral
- **WHEN** a ring is deferred
- **THEN** it behaves as before, provided the schedule is on.

#### Scenario: Theme
- **WHEN** the theme switches between light and dark
- **THEN** the widget, its icons and its tooltips remain legible, using theme colours only.
