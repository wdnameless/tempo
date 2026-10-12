# Domain Context

## Ubiquitous Language
- **Screenshot**: A captured raster image of a screen region, monitor, window, or full desktop, plus its annotation scene.
- **Capture source**: What gets captured: `region | monitor(id) | window(id) | fullscreen`. NOT the overlay UI.
- **Capture overlay**: The fullscreen dimmed selection UI (drag a rectangle, pick monitor/window). NOT the annotation editor.
- **Annotation scene**: Ordered vector strokes (pen/marker/arrow/shapes/text/pixelate/crop) rendered over the screenshot. NOT the exported PNG bytes.
- **Annotate editor**: The toolbar + canvas UI that edits an annotation scene over a captured screenshot. NOT the capture overlay.
- **Export**: Copy-to-clipboard or save-to-file of the flattened (screenshot + scene) PNG. NOT autosave or history.
- **NOT history/gallery**: This slice has no screenshot library; deferred explicitly.

## Domain Invariants
- Every export flattens the current screenshot + annotation scene to PNG; the scene is never exported separately.
- Capture always precedes annotation; the editor never opens without a backing screenshot.
- No GPL-licensed code enters the tree; Flameshot is a UX reference only (clean-room rule).

## Architectural Decision Records (ADRs)
### ADR-001: xcap for cross-platform capture
- **Context**: Existing capture seams are Windows-only (GDI/WGC); R14 demands macOS/Linux day one.
- **Decision**: New `screenshot::capture` module on `xcap` (Apache-2.0); existing ocr.rs/screen.rs paths stay untouched for OCR/recording.
- **Consequences**: One capture backend for screenshots; Wayland window-capture gap documented as degraded mode.
### ADR-002: canvas.ts as annotation engine
- **Context**: Excalidraw is heavy; R03 demands lightweight.
- **Decision**: Extend `src/services/canvas.ts` (arrow/line/pixelate/crop) instead of embedding Excalidraw.
- **Consequences**: Small bundle delta; no Excalidraw feature parity needed.
