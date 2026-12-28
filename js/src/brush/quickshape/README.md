# QuickShape

Procreate-style hold-to-snap shape recognizer for freehand strokes, plus the replay side that turns a recognized shape back into dabs. The recognizer is a pure module: pass in `StrokePoint[]`, get a `RecognizedShape | null` back. The React layer integrates it via `node-graph/hooks/useQuickShape.ts` + `usePaintingQuickShape.ts`.

## Files

| File | Purpose |
|------|---------|
| `types.ts` | Shape file: `RecognizerOptions`, `DEFAULT_RECOGNIZER_OPTIONS`, `ReplayOptions`; re-exports `StrokePoint` and the `RecognizedShape` variants, which native replays and so live in the native contract (`magerie-stroke.d.ts`) |
| `recognizer.ts` | `recognize()` decision tree (below) |
| `resample.ts` | `resampleByArclength`, `smoothPoints`, `pathLength`, `bboxDiagonal` |
| `fit/` | Geometric fits (PCA, line, oriented box, ellipse, rect, Douglas-Peucker polygon); see `fit/README.md` |
| `shapePath.ts` | `shapeToPath`, `isClosedShape`, `pathArclength`, `spacingFor`: sample a recognized shape into a stroke path at the brush's dab spacing |
| `replay.ts` | `replayShape`: re-stamps the snapped path through the brush dynamics (`evalMapping`) so the snapped stroke keeps the freehand pressure envelope |
| `strokeReplay.ts` | `replayShapeForStroke`: `replayShape` for a live stroke, its random rotations seeded by the stroke id; native (`magerie.stroke.replayQuickShape`, #770) behind `setNativeQuickShapeReplay` |

## Usage

```typescript
import { recognize } from "../brush/quickshape"

const shape = recognize(strokePoints, { minConfidence: 0.6 })
if (shape) {
    // shape.type: "line" | "ellipse" | "circle" | "rect" | "quad" | ...
}
```

## Pipeline

1. Resample to N points uniformly by arclength (`targetSampleCount`, default 256). Bounds the work for long strokes.
2. Light moving-average smoothing (3-point window) to suppress sub-pixel jitter.
3. Try line fit via PCA / total-least-squares residual. High-confidence line short-circuits the rest.
4. Closed-stroke test: `dist(start, end) / bbox_diagonal <= closedDistanceThreshold`.
5. Closed strokes:
   - Score the points against the inscribed ellipse of the oriented bounding box. If aspect ratio ≥ `circleAspectThreshold`, classify as circle.
   - Run Douglas–Peucker corner detection. If 4 clean corners with internal angles consistent with a quadrilateral, classify as rect (right angles within tolerance) or general quad.
   - Higher-confidence winner wins.
6. Open strokes that aren't lines: Phase 2 (arc / polyline): currently returns null.

If best confidence < `minConfidence`, returns null. The integrating code interprets null as "stay freehand."

## Phase 1 vocabulary

`line`, `ellipse`, `circle`, `rect`, `square` (rect with aspect ≈ 1), `quad`.

## Phase 2 (declared in `types.ts`, not yet classified)

`arc`, `triangle`, `polyline`, `polygon`.

## Algorithm notes

- **Line:** PCA in 2D; max perpendicular residual / projected length is the unitless quality metric. Confidence 1 at zero residual, 0.5 at `lineResidualThreshold`, 0 at 2× threshold (hard reject).
- **Ellipse / rect:** Both inscribed in the same PCA-derived oriented bounding box. RMS radial residual (ellipse) or RMS edge-distance residual (rect, normalized by half-diagonal) drives confidence.
- **Quad:** Douglas–Peucker on the loop-closed point sequence; epsilon = 6% of bbox diagonal. 4 detected corners → classify by internal angle. All four within `rightAngleTolerance` of π/2 → rect (with the correct rotation extracted from the corner geometry, NOT the OBB axes: needed for non-axis-aligned rects). Otherwise general quad.

The decision tree is the PaleoSketch (Paulson & Hammond, 2008) lineage rather than a template matcher ($1/$P/$Q). For 6–8 primitives, geometric fits give us parameters the editing handles need (cx, cy, rx, ry, θ); template matching only gives nearest-template-id and would force a separate "now actually fit it" pass.

## Tuning

`DEFAULT_RECOGNIZER_OPTIONS` ships sensible defaults. The two most likely to need adjustment per-use-case:

- `minConfidence` (default 0.6): raise if false-positive snaps are reported, lower if users complain "it didn't snap when I wanted."
- `closedDistanceThreshold` (default 0.18): raise to be more tolerant of imperfect circle closures, lower to be stricter.

## Shape file

`types.ts`: all exported types (`StrokePoint`, `RecognizedShape` and variants, re-exported from `magerie-stroke.d.ts`; `RecognizerOptions`, `DEFAULT_RECOGNIZER_OPTIONS`).

## Dependencies

- Recognizer + `fit/`: none outside this module. No React, no GPU, no `magerie.*` API.
- `shapePath.ts` / `replay.ts`: `..` (brush) for `BrushSettings`, `Dab`, `DynamicsMapping`, `evalMapping`.
- `strokeReplay.ts`: `..` (brush) for `Rng` and `hashStrokeId`; the native replay (`src/core/stroke/QuickShapeReplay.h`).
