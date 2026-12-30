# Utils

Shared utility classes used across the codebase.

## Files

| File | Purpose |
|------|---------|
| `types.ts` | Shape file: every public type of the module. `ChangePhase` (`"live" \| "commit"`), `SuiteGlobal`, the colour spaces (`RGB` / `RGBA` / `HSL` / `HSV` / `OKLCH` / `OKLAB`), the caret-key, cursor-claim, field-math, fuzzy-match, pointer, press-time, read-retry and word-nav types |
| `PathBuilder.ts` | `PathBuilder` fluent API for SVG path data strings + edge helpers `createBezierEdge`, `createDirectedBezierEdge` |
| `color.ts` | The one colour module: HSV / HSL / RGB (0-1, hue wraps, optional `out` for per-pixel loops), `parseHex` (`#rgb` / `#rgba` / `#rrggbb` / `#rrggbbaa`, null on junk) and render-facing `hexToRgba` / `hexToRgb` (junk is black), `rgbToHex`, OKLCH / OKLAB (`srgbToOklch`, `oklchToSrgb`), gamma (`srgbToLinear` / `linearToSrgb`), `clampRgb`. Callers scale to degrees or 0-255 at the call site |
| `readRetry.ts` | `createReadRetry` / `ReadRetry` / `READ_RETRY_WAITS_MS`: the one retry policy for reads that can fail for a while and then work (#901). A failure is never an answer: `failed(key, wake)` arms a wait of 250 ms, 1 s, then 4 s, each ending in a wake for the first three in a row; `due` gates the next ask, `waking` is the "still trying" cue, `succeeded` / `forget` drop the key. `createReadRetry(timers)` takes a `RetryTimers` pair for a test's manual clock (the pipeline passes it as `PipelineConfig.retryTimers`). Audio reads (`video/audioReads.ts`) and timeline filmstrips (`node-graph/video/videoFilmstrip.ts`) use it |
| `random.ts` | `mulberry32`: the one seeded RNG (floats in [0, 1), 32-bit integer seed), behind flood fills, Scatter / Splatter / Particles, Color Palette and the brush `Rng`. The sequence is saved-document behaviour (`tests/random-utils.test.tsx`) |
| `wordNav.ts` | Word navigation for every text editor: `wordLeft` / `wordRight` (Right: word end on macOS, next word start on Windows, `platformWordStop`), `wordRangeAt` (double-click), `wordStartBefore` (identifier being typed), `...InLines` forms for line-array editors. Used by EditorModel and StyledTextEdit (`tests/word-nav.test.tsx`). Here, not in `editor/`: `editor/` imports `components/`, so the reverse would be a cycle |
| `caretKeys.ts` | Caret-key vocabulary for the text editors' keymaps: `CaretCommand` / `CaretMove` / `CaretDelete`, `KeyChord`, `keymapPlatform`, `windowsCaretModifier` (Windows: Ctrl = word, Win key = line, Alt = unhandled) |
| `fieldMath.ts` | `parseFieldMath` / `FieldMath`, `resolveTypedNumber`, `shownNumber`: typed math in every number field (Figma's). `45*2` and `100+10` evaluate; a leading `+`, `*` or `/` steps from the shown value (`*2` doubles), a leading `-` is a negative; `Mixed+100` hands the step to each selected member. The opened text, unchanged, keeps the field's own parse. Both number shells (`NumberControl`, `NodeSliderRow`) commit through `resolveTypedNumber` (`tests/frame-field-math.test.tsx`) |
| `fuzzyMatch.ts` | `fuzzyMatch` / `FuzzyMatch`: fuzzy string matcher with scoring (used by the Omni menu) |
| `pointer.ts` | `localPointer`: a pointer event in the handler element's LAYOUT coordinates (inverts the full transform, board zoom included). Use it instead of `containerX/Y` wherever a position becomes a row, a time or a layout distance inside zoomable board UI |
| `pressTime.ts` | `pressTime` / `isDoublePress` / `PressTime`: a press's time for double-press timing, from the pointer event's OS `timestamp` (wall clock only as the fallback), so a busy main thread can't split a double press into two singles (#733). Use it for any double or triple click on a pointer event |
| `cursorClaims.ts` | `createCursorClaim` / `useCursorClaim`: the window cursor override, shared. Each asker (brush cursor, pan, Space, lasso transform, scroll) holds a claim in a tier (tool < mode < gesture) and sets or releases only its own; the highest tier's latest ask reaches native. The only caller of `magerie.setCursorOverride` (lint). States: `docs/cursor-states.md` |
| `suiteGlobals.ts` | `registerSuiteGlobal(name, { capture, restore, describe? })` (#922 M14): a module holding process-wide state a test can change registers it at module scope, beside the state. The test runner restores every registered global before each suite and fails a suite whose state a restore does not bring back (`js/tests/framework/suite-globals.ts`). `_suiteGlobalsForTests` (via `testing.ts`) is the runner's read |
| `windowFocus.ts` | `isWindowFocused` / `onWindowFocusChange`: the window's focus from native, its one listener fanned out (a playing Effect body pauses in the back; Voice Notes looks at the mic's permission again) |
| `platform.ts` | Platform predicates (`isWindowsPlatform`, `isMacOSPlatform`) + `getDevicePixelRatio` |

## PathBuilder

Builder pattern for SVG path `d` attributes with methods for all SVG path commands plus convenience shapes.

```typescript
import { PathBuilder, createBezierEdge } from "../utils"

// Fluent path construction
const d = new PathBuilder()
    .moveTo(0, 0)
    .lineTo(100, 0)
    .cubicTo(120, 0, 120, 20, 120, 40)
    .close()
    .toString()

// Convenience shapes
new PathBuilder().circle(50, 50, 20).toString()
new PathBuilder().roundRect(0, 0, 100, 50, 8).toString()

// Pre-built edge shapes for node graphs
const edge = createBezierEdge(x1, y1, x2, y2, 0.5)
```

## Shape File

`types.ts` holds every type `index.ts` exports (#926 A8, the L7 rule: a module's contract lives in its types.ts); the implementations import them from there.

## ChangePhase

A callback reporting in-flight and settled values in one call takes a trailing `phase: ChangePhase`: `"live"` mid-gesture (no undo entry), `"commit"` final (recorded). Optional: omitted = `"commit"`, so test `phase === "live"`. Two-callback components use `onChange` (live) + `onChangeEnd` (commit) instead (`Slider`, `HSVColorPicker`, `ColorPickerPanel`).

## Dependencies

`react` only (`cursorClaims`). No other module imports.

Only code two modules use lives here; code one module uses lives in that module (`scripts/check-single-consumer.mjs`, #926 A18).
