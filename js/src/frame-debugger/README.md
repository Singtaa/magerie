# Frame Debugger

AI/LLM-friendly frame debugger that captures structured snapshots of the full stack: from React element tree down to Metal/DirectX draw calls.

## Purpose

Provides structured, compact text output for understanding UI state, detecting regressions, and debugging rendering issues. Designed for consumption by LLM agents, but also useful for humans via the interactive example (`./run.sh frame-debugger`).

## Architecture

The frame debugger sits at the intersection of three native C++ bindings:

```
React Component Tree
        |
        v
magerie.snapshotElementTree()  -->  ElementSnapshot tree
magerie.getRenderStats()       -->  GPU pipeline stats (draw calls, vertices, batches) + FPS
magerie.getFrameTiming()       -->  Layout/render timing (microseconds)
        |
        v
captureFrame()  -->  FrameSnapshot (tree + stats + timing + testId index)
        |
        v
diffFrames(a, b)          -->  FrameDiff (added/removed/changed/moved elements + GPU delta)
formatSnapshot(frame, lv)  -->  Compact text for LLM consumption
startRecording/stop        -->  Multi-frame Recording for interaction sequences
```

## Dependencies

- `magerie.snapshotElementTree(opts?)` (declared in `magerie-testing.d.ts`) - C++ binding that recursively walks the element tree, returning type, testId, rect, opacity, visibility, transform, and text content for each element. Supports `depth` limit and `testIdOnly` mode.
- `magerie.getRenderStats()`: C++ binding for per-frame GPU pipeline stats: draw calls by batch type (regular, SDF, gradient, textured), vertex/index counts, clip operations, and the current FPS (`fps`).
- `magerie.getFrameTiming()`: C++ binding for layout/render timing in microseconds.

## Usage

### Basic capture

```typescript
import { captureFrame, formatSnapshot } from "../frame-debugger"

const frame = captureFrame()
console.log(formatSnapshot(frame, "minimal"))
```

### Before/after diff

```typescript
import { captureFrame, diffFrames, formatDiff } from "../frame-debugger"

const before = captureFrame()
click("my-button")
const after = captureFrame()
const diff = diffFrames(before, after)
console.log(formatDiff(diff))
```

Output:
```
Diff #1->#2 | 1 changed, 1 moved
  MOVED: panel (+0, +24)
  CHANGED: counter text "0" -> "1"
GPU delta: +2 draw calls, +12 vertices
```

### Recording interaction sequences

```typescript
import { startRecording, stopRecording, captureRecordingFrame, formatRecording } from "../frame-debugger"

startRecording()
click("button-1")
captureRecordingFrame()
click("button-2")
captureRecordingFrame()
const recording = stopRecording()
console.log(formatRecording(recording))
```

### Test utility shorthand

```typescript
import { captureAndDiff } from "./framework/utils"

const diff = captureAndDiff(() => click("toggle-button"))
expect(diff.changed.length).toBeGreaterThan(0)
```

## Capture Options

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `depth` | `number` | unlimited | Max tree depth to capture |
| `testIdOnly` | `boolean` | `false` | Only include elements with testID (reduces noise) |

## Format Levels

| Level | Output |
|-------|--------|
| `minimal` | Header + GPU stats + testId elements with rects |
| `standard` | Adds text content, opacity, transforms |
| `full` | Complete tree dump including anonymous elements |

### Example: `minimal`

```
Frame #1 @ 1234ms | 42 elements (38 visible) | layout: 120us render: 450us | 60fps
GPU: 8 draw calls (3 regular, 2 sdf, 0 gradient, 3 textured) | 96 vertices | clips: 1
  counter (Text/textured) [100,50 80x20]
  toggle-btn (Box) [100,80 120x32]
```

### Example: `standard`

```
Frame #1 @ 1234ms | 42 elements (38 visible) | layout: 120us render: 450us | 60fps
GPU: 8 draw calls (3 regular, 2 sdf, 0 gradient, 3 textured) | 96 vertices | clips: 1
  counter (Text/textured) [100,50 80x20] "42"
  toggle-btn (Box) [100,80 120x32] opacity:0.8
```

### Example: `full`

Includes every element in the tree, even those without testIDs, indented by depth.

## Public API

| Export | Description |
|--------|-------------|
| `captureFrame(opts?)` | Snapshot UI state + render stats |
| `diffFrames(a, b)` | Structured diff between two snapshots |
| `startRecording(opts?)` | Begin recording frames (captures initial frame) |
| `captureRecordingFrame()` | Capture a frame during recording |
| `stopRecording()` | End recording (captures final frame), return `Recording` |
| `formatSnapshot(frame, level)` | Format snapshot as text |
| `formatDiff(diff, level)` | Format diff as text |
| `formatRecording(rec, level)` | Format recording as text |

## Types

All public types are in `types.ts` (the shape file):

- **`FrameSnapshot`**: Complete frame state: element tree, render stats, timing, testId index
- **`ElementSnapshot`**: Single element: type, testId, rect, opacity, visibility, hovered, pressed, style (fill, border, radius, text colour), paintIndex, transform, text, children
- **`ElementStyle`**: What an element paints (#922 M20): a box's `bg`, `border` and `radius`, a text's `fg`, colours as `#rrggbbaa`
- **`FrameDiff`**: Comparison result: added/removed/changed/moved elements, GPU delta, summary string
- **`ElementDiffEntry`** - Added/removed element: testId, type, rect
- **`PropertyChange`**: Single property change: testId, property name, from/to values. Properties: `text`, `opacity`, `visible`, `style.bg`, `style.fg`, `style.border`, `style.radius`, `hovered`, `pressed`, and `paintOrder` (the rank in draw order among elements both frames share, so a mount elsewhere reorders nothing)
- **`LayoutShift`**: Element that moved: testId, dx/dy/dw/dh
- **`Recording`**: Sequence of frames with start/end time and duration
- **`RenderStats`**: GPU stats: draw calls by batch type, vertices by batch type, clip operations
- **`CaptureOptions`**: Capture configuration: depth limit, testIdOnly filter
- **`FormatLevel`**: `"minimal" | "standard" | "full"`

## Files

| File | Purpose |
|------|---------|
| `types.ts` | Shape file: all public types |
| `capture.ts` | `captureFrame()`: snapshot current state |
| `diff.ts` | `diffFrames()`: compare two snapshots |
| `recorder.ts` | `startRecording/stopRecording/captureRecordingFrame` |
| `format.ts` | `formatSnapshot/formatDiff/formatRecording`: text output |

## Interactive Example

```bash
./run.sh frame-debugger
```

The example (`js/src/examples/tools/frame-debugger.tsx`) provides:
- Capture buttons (minimal/standard/full verbosity)
- Diff mode (capture before, interact, capture after)
- Raw stats/timing/tree views
- Recording controls (start/stop/capture frame)
- Mutable UI elements (counter, toggle panel, opacity slider) to generate interesting diffs
- Scrollable log output panel
