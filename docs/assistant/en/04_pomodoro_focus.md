# Pomodoro and Focus Mode

## What this section does
- Dual mode: Pomodoro interval timer and stopwatch.
- Phases: Focus (10–120 min, default 25), Short Rest (1–30 min, default 5), Long Rest (5–60 min, default 15).
- Long rest triggers automatically after 4 completed focus intervals.
- Rust background clock keeps running when navigating between views.
- Controls: start, pause, reset, skip phase, extend (+5 min).
- Focus ambient sounds: white noise, brown noise, rain, cafe.

## Typical tasks
1. Start focus session: click start button in Pomodoro mode.
2. Customize duration: adjust focus, short rest, and long rest in timer settings.
3. Ambient sound: pick focus audio (rain, brown noise, cafe) and set volume.
4. Extend session: click "+5 min" to add time to current phase.
5. Switch to stopwatch: change mode toggle from Pomodoro to Stopwatch.

## Hotkeys
- Managed via UI buttons or assistant chat commands.

## Limitations
- Durations are clamped (focus 10–120 min, rests 1–30 and 5–60 min).
- Ambient sounds use WebAudio and play while the app window is open.
