# Route B timing (#770)

The stroke engine's re-fire timing, made a function of the input alone, so the same hand commits the same dab stream on every display (30, 60, 120, 144, 240 Hz, any vsync phase). Design and decisions: docs/native-stroke-engine.md § "Route B timing". The default since #770 P2 (`setStrokeRouteB`, starting from `STROKE_ROUTE_B_DEFAULT` in `../strokeEngineDefault.ts`); `MAGERIE_STROKE_ENGINE=js` keeps today's timing (route A) with the JS engine for one release, and `MAGERIE_STROKE_ROUTE=a|b` sets the timing alone (to bisect a report).

## What it owns

- `RefireSchedule`: one queue of births (key = the dab's sample time) and release slices, plus the 60 Hz grid. At `G(k) = t0 + (k * 1000) / 60` the owner evaluates `R(k)`, the re-fires of every still-growing dab born before `G(k)`, newest first; the schedule cuts it into 12 slices (slice `j` holds items `ceil(j * n / 12)` up to `ceil((j + 1) * n / 12)`, so slice 0 is never empty) keyed at `S(12k + j)`, `S(m) = t0 + (m * 1000) / 720`. Equal keys run slices, then births, then in emission order.
- `RouteBStroke`: one stroke's timing state. The input watermark (the newest sample's time; the frame clock minus `L` once the input is quiet for `L`), the cap (births are complete only strictly below the start of the oldest Catmull-Rom segment still waiting for its trailing neighbour), and the pause barrier (a quiet input renders the pending segment with the lift's endpoint clamp; the paused point is re-timed to the next sample's time).

It knows nothing about dabs: `StrokeCoordinator` hands it births, evaluates `R(k)` on request, and fires what comes out. The coordinator's barriers: the lift and a cancel (every event up to the lift, then the rest of the queue, then the freeze or the settle), the QuickShape snap (the queue runs, then the catch-up stops), and the settle (the same grid and release over the settling dabs).

## Dependencies

`../strokeEngineDefault.ts` for the switch's starting value (it reads `MAGERIE_STROKE_ENGINE` once, at import). Otherwise plain TypeScript, no native calls.

## Usage

```ts
import { setStrokeRouteB } from "../brush"
setStrokeRouteB(false)  // today's timing for strokes begun from now on (route B applies only while the catch-up is active)
```

Tests: `js/tests/stroke-route-b.test.tsx` (the release and the rate identity in JS); the dab-stream oracle's `js-routeb` engine (`js/tests/dab-oracle.test.tsx`) holds the full app path.
