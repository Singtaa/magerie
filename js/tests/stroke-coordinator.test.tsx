// StrokeCoordinator Unit Tests
// Tests for dab production pipeline: spacing, dynamics, Catmull-Rom interpolation, lifecycle

import { describe, test, expect, beforeEach } from "./framework"
import { coordinatorOn, forEachStrokeEngine } from "./test-helpers"
import type { BrushSettings, Dab, DabCallback, StrokeCoordinatorLike } from "../src/brush/types"

// Helpers

function createDabCollector(): { dabs: Dab[]; callback: DabCallback } {
    const dabs: Dab[] = []
    return {
        dabs,
        callback: (dab: Dab) => { dabs.push({ ...dab }) },
    }
}

const DEFAULT_SETTINGS: BrushSettings = {
    size: 20,
    color: { r: 1, g: 0, b: 0 },
    opacity: 1.0,
    spacing: 0.25,
    blendMode: "normal",
}

// Tests

forEachStrokeEngine("StrokeCoordinator", (engine) => {
    let collector: ReturnType<typeof createDabCollector>
    let coordinator: StrokeCoordinatorLike

    beforeEach(() => {
        collector = createDabCollector()
        coordinator = coordinatorOn(engine, collector.callback)
    })

    // Basic Dab Production

    describe("Basic Dab Production", () => {
        test("beginStroke emits first dab at start position", () => {
            coordinator.beginStroke(100, 100, 0.5, DEFAULT_SETTINGS)

            expect(collector.dabs.length).toBe(1)
            expect(collector.dabs[0].x).toBe(100)
            expect(collector.dabs[0].y).toBe(100)
            expect(collector.dabs[0].pressure).toBe(0.5)
        })

        test("strokeTo emits dabs along path", () => {
            coordinator.beginStroke(0, 0, 1.0, DEFAULT_SETTINGS)
            const initialCount = collector.dabs.length

            // Move far enough to produce dabs (spacing = 20 * 2 * 0.25 = 10px)
            coordinator.strokeTo(100, 0, 1.0)
            coordinator.strokeTo(200, 0, 1.0)
            coordinator.strokeTo(300, 0, 1.0)

            expect(collector.dabs.length).toBeGreaterThan(initialCount)
        })

        test("dabs are spaced by brush size * spacing * 2", () => {
            // size=20, spacing=0.25, diameter=40, spacing distance = 40*0.25 = 10px
            const settings: BrushSettings = {
                ...DEFAULT_SETTINGS,
                size: 20,
                spacing: 0.25,
            }
            coordinator.beginStroke(0, 0, 1.0, settings)

            // Move along a long straight line with many strokeTo calls to build up CR points
            coordinator.strokeTo(50, 0, 1.0)
            coordinator.strokeTo(100, 0, 1.0)
            coordinator.strokeTo(200, 0, 1.0)
            coordinator.strokeTo(400, 0, 1.0)
            coordinator.endStroke()

            // Expected spacing: size * 2 * spacing = 20 * 2 * 0.25 = 10px
            const expectedSpacing = 10

            // Check spacing between consecutive dabs (skip first dab at origin)
            // Due to CR interpolation, not all dabs are on x-axis exactly, but for a straight line they should be close
            let spacingErrors = 0
            for (let i = 2; i < collector.dabs.length; i++) {
                const prev = collector.dabs[i - 1]
                const curr = collector.dabs[i]
                const dist = Math.sqrt((curr.x - prev.x) ** 2 + (curr.y - prev.y) ** 2)
                // Allow 50% tolerance for CR interpolation artifacts on straight lines
                if (Math.abs(dist - expectedSpacing) > expectedSpacing * 0.5) {
                    spacingErrors++
                }
            }
            // Most dabs should be correctly spaced
            const totalPairs = collector.dabs.length - 2
            expect(spacingErrors / totalPairs).toBeLessThan(0.3)
        })
    })

    // Dynamics

    describe("Dynamics", () => {
        test("pressure affects dab size when dynamics.size configured", () => {
            const settings: BrushSettings = {
                ...DEFAULT_SETTINGS,
                size: 20,
                dynamics: {
                    size: { min: 0.2, max: 1.0, curve: 1 },
                },
            }

            coordinator.beginStroke(100, 100, 0.5, settings)

            const dab = collector.dabs[0]
            // With pressure=0.5, linear curve: multiplier = 0.2 + (1.0-0.2)*0.5 = 0.6
            // Expected size = 20 * 0.6 = 12
            expect(dab.size).toBeGreaterThan(DEFAULT_SETTINGS.size * 0.2)
            expect(dab.size).toBeLessThan(DEFAULT_SETTINGS.size * 1.0)
            // More precisely:
            const expectedSize = 20 * (0.2 + 0.8 * 0.5)
            expect(Math.abs(dab.size - expectedSize)).toBeLessThan(0.01)
        })

        test("pressure affects dab opacity when dynamics.opacity configured", () => {
            const settings: BrushSettings = {
                ...DEFAULT_SETTINGS,
                dynamics: {
                    opacity: { min: 0.1, max: 1.0, curve: 1 },
                },
            }

            coordinator.beginStroke(100, 100, 0.5, settings)

            const dab = collector.dabs[0]
            // With pressure=0.5, linear curve: multiplier = 0.1 + 0.9*0.5 = 0.55
            // dabOpacity = 1.0 * 0.55 = 0.55
            const expectedOpacity = 0.1 + 0.9 * 0.5
            expect(Math.abs(dab.dabOpacity - expectedOpacity)).toBeLessThan(0.01)
        })

        test("no dynamics = base values passed through", () => {
            coordinator.beginStroke(100, 100, 0.5, DEFAULT_SETTINGS)

            const dab = collector.dabs[0]
            expect(dab.size).toBe(DEFAULT_SETTINGS.size)
            expect(dab.dabOpacity).toBe(1.0)
        })
    })

    // Shape: additive rotation + Count multi-stamp (#248)

    describe("Shape rotation + Count", () => {
        test("legacy random mode is bit-identical to rotationScatter=1", () => {
            // The additive model with rotationScatter=1 must reproduce the old
            // `rng.next()*2π` exactly — same seed, same dab rotations.
            const legacy = createDabCollector()
            const c1 = coordinatorOn(engine, legacy.callback)
            c1.beginStroke(100, 100, 1.0, { ...DEFAULT_SETTINGS, rotationMode: "random" }, "seed-A")
            c1.strokeTo(300, 100, 1.0)

            const additive = createDabCollector()
            const c2 = coordinatorOn(engine, additive.callback)
            c2.beginStroke(100, 100, 1.0, { ...DEFAULT_SETTINGS, rotationScatter: 1 }, "seed-A")
            c2.strokeTo(300, 100, 1.0)

            expect(additive.dabs.length).toBe(legacy.dabs.length)
            for (let i = 0; i < legacy.dabs.length; i++) {
                expect(additive.dabs[i].rotation).toBe(legacy.dabs[i].rotation)
            }
        })

        test("rotationScatter=0 + base rotation = every dab at the fixed angle", () => {
            coordinator.beginStroke(100, 100, 1.0, {
                ...DEFAULT_SETTINGS, rotationScatter: 0, rotation: 0.5,
            })
            coordinator.strokeTo(300, 100, 1.0)
            for (const dab of collector.dabs) {
                expect(Math.abs(dab.rotation - 0.5)).toBeLessThan(1e-9)
            }
        })

        test("followStroke aligns dabs with the stroke heading", () => {
            // Vertical downward stroke → heading π/2. Feed several points to warm
            // up Catmull-Rom (needs 3+) so moving dabs are produced; the moving
            // dabs after the first carry the heading.
            coordinator.beginStroke(100, 100, 1.0, {
                ...DEFAULT_SETTINGS, rotationScatter: 0, rotationFollowStroke: true, spacing: 0.1,
            })
            coordinator.strokeTo(100, 200, 1.0)
            coordinator.strokeTo(100, 300, 1.0)
            coordinator.strokeTo(100, 400, 1.0)
            coordinator.endStroke()
            // Skip the first dab (no tangent yet); the rest move downward → π/2.
            const laterDabs = collector.dabs.filter((_, i) => i > 0)
            expect(laterDabs.length).toBeGreaterThan(0)
            for (const dab of laterDabs) {
                expect(Math.abs(dab.rotation - Math.PI / 2)).toBeLessThan(0.3)
            }
        })

        test("count > 1 multiplies the dab output at each step", () => {
            const single = createDabCollector()
            const cs = coordinatorOn(engine, single.callback)
            cs.beginStroke(100, 100, 1.0, { ...DEFAULT_SETTINGS }, "seed-C")
            cs.strokeTo(300, 100, 1.0)

            const multi = createDabCollector()
            const cm = coordinatorOn(engine, multi.callback)
            cm.beginStroke(100, 100, 1.0, { ...DEFAULT_SETTINGS, count: 3 }, "seed-C")
            cm.strokeTo(300, 100, 1.0)

            // 3 stamps per step (no jitter) → exactly 3x the dabs.
            expect(multi.dabs.length).toBe(single.dabs.length * 3)
        })

        test("count=1 is unchanged from no count field (bit-identical)", () => {
            const base = createDabCollector()
            const cb = coordinatorOn(engine, base.callback)
            cb.beginStroke(100, 100, 1.0, { ...DEFAULT_SETTINGS }, "seed-D")
            cb.strokeTo(300, 100, 1.0)

            const explicit = createDabCollector()
            const ce = coordinatorOn(engine, explicit.callback)
            ce.beginStroke(100, 100, 1.0, { ...DEFAULT_SETTINGS, count: 1 }, "seed-D")
            ce.strokeTo(300, 100, 1.0)

            expect(explicit.dabs.length).toBe(base.dabs.length)
            for (let i = 0; i < base.dabs.length; i++) {
                expect(explicit.dabs[i].x).toBe(base.dabs[i].x)
                expect(explicit.dabs[i].rotation).toBe(base.dabs[i].rotation)
            }
        })
    })

    // Catmull-Rom Interpolation

    describe("Catmull-Rom Interpolation", () => {
        test("produces smooth curve after 3+ points", () => {
            // Quarter circle path
            const radius = 200
            coordinator.beginStroke(radius, 0, 1.0, DEFAULT_SETTINGS)

            // Feed points along a quarter circle
            const numPoints = 8
            for (let i = 1; i <= numPoints; i++) {
                const angle = (Math.PI / 2) * (i / numPoints)
                const px = radius * Math.cos(angle)
                const py = radius * Math.sin(angle)
                coordinator.strokeTo(px, py, 1.0)
            }
            coordinator.endStroke()

            // Find dabs that are NOT on straight lines between consecutive input points
            // If CR interpolation works, intermediate dabs should deviate from linear segments
            // Check that at least some dabs are close to the actual circle arc
            let onCircleCount = 0
            for (let i = 1; i < collector.dabs.length; i++) {
                const dab = collector.dabs[i]
                const dist = Math.sqrt(dab.x * dab.x + dab.y * dab.y)
                // Within 15% of the radius = on the circle arc
                if (Math.abs(dist - radius) < radius * 0.15) {
                    onCircleCount++
                }
            }
            // A good portion of dabs should lie close to the circle arc
            expect(onCircleCount).toBeGreaterThan(collector.dabs.length * 0.3)
        })

        test("short strokes with 1-2 points still produce dabs", () => {
            coordinator.beginStroke(50, 50, 1.0, DEFAULT_SETTINGS)
            coordinator.endStroke()

            // At least the initial dab from beginStroke
            expect(collector.dabs.length).toBeGreaterThanOrEqual(1)
            expect(collector.dabs[0].x).toBe(50)
            expect(collector.dabs[0].y).toBe(50)
        })
    })

    // Stroke Lifecycle

    describe("Stroke Lifecycle", () => {
        test("isActive is true during stroke, false before and after", () => {
            expect(coordinator.isActive).toBe(false)

            coordinator.beginStroke(0, 0, 1.0, DEFAULT_SETTINGS)
            expect(coordinator.isActive).toBe(true)

            coordinator.strokeTo(50, 0, 1.0)
            expect(coordinator.isActive).toBe(true)

            coordinator.endStroke()
            expect(coordinator.isActive).toBe(false)
        })

        test("beginStroke while active is no-op", () => {
            coordinator.beginStroke(10, 10, 1.0, DEFAULT_SETTINGS)
            const dabCountAfterFirst = collector.dabs.length

            // Second beginStroke should be ignored
            coordinator.beginStroke(200, 200, 1.0, DEFAULT_SETTINGS)

            // No additional dab from the second beginStroke
            expect(collector.dabs.length).toBe(dabCountAfterFirst)
            // The first dab should still be at (10, 10)
            expect(collector.dabs[0].x).toBe(10)
            expect(collector.dabs[0].y).toBe(10)
        })

        test("strokeTo when not active is no-op", () => {
            coordinator.strokeTo(100, 100, 1.0)

            expect(collector.dabs.length).toBe(0)
        })
    })

    // endStroke Flush

    describe("endStroke Flush", () => {
        test("endStroke flushes the final CR segment (renders the lift-off, #248)", () => {
            coordinator.beginStroke(0, 0, 1.0, DEFAULT_SETTINGS)
            coordinator.strokeTo(30, 0, 1.0)
            coordinator.strokeTo(60, 0, 1.0)
            coordinator.strokeTo(90, 0, 1.0)

            const dabsBeforeEnd = collector.dabs.length
            const lastXBeforeEnd = collector.dabs[collector.dabs.length - 1].x

            coordinator.endStroke()

            // The CR pipeline lags one segment, so the final input samples (the
            // lift-off, which carries the pressure ramp) were never rendered.
            // endStroke now flushes cr2->cr3, emitting dabs that extend the
            // stroke toward the last input point so pressure can taper the true
            // tip. (#248 "render the lift-off".)
            expect(collector.dabs.length).toBeGreaterThan(dabsBeforeEnd)
            const lastX = collector.dabs[collector.dabs.length - 1].x
            expect(lastX).toBeGreaterThan(lastXBeforeEnd)
            expect(lastX).toBeLessThanOrEqual(91) // clamped to the end, no overshoot
        })
    })

    // Width catch-up freeze (#248/#276)

    describe("Width catch-up freeze", () => {
        // Taper brush that activates the width catch-up: End Length -> catchupMs
        // (0.4 * 150 = 60ms), Size 0.9 / Tip 0 -> catchupFloor 0.1 (tip = 10% of
        // full). No start taper, so env.sizeMul is 1 and the only size variation
        // is the catch-up itself.
        const TAPER_SETTINGS: BrushSettings = {
            ...DEFAULT_SETTINGS,
            size: 20,
            spacing: 0.05,
            taperStartLength: 0,
            taperEndLength: 0.4,
            taperSize: 0.9,
            taperTip: 0,
            taperPressure: 0,
        }

        function maxSizeInXRange(dabs: Dab[], lo: number, hi: number): number {
            let m = 0
            for (const d of dabs) if (d.x >= lo && d.x < hi && d.size > m) m = d.size
            return m
        }

        test("fast flick with no live ticks fills the body to full at lift (no skinny start)", () => {
            // A flick faster than catchupMs (60ms) where the ~33ms paint timer
            // never fired tickCatchup: every dab is emitted at the floor and NONE
            // converges live. At lift, freezeCatchup must GROW the whole stroke
            // along the distance ramp - full at the start, tapering to the tip.
            // The old `frac >= 1` skip left the un-ticked body skipped (skinny
            // start, then a thick jump where the tail re-stamp began); keying the
            // skip on `item.converged` re-stamps the un-grown body to full.
            coordinator.setCatchupEnabled(true)
            coordinator.beginStroke(0, 0, 1.0, TAPER_SETTINGS, "flick", 0)
            const steps = 10
            for (let i = 1; i <= steps; i++) {
                // 5ms/step -> 50ms total < 60ms catchupMs, so nothing converges.
                coordinator.strokeTo((400 * i) / steps, 0, 1.0, i * 0.005)
            }
            // Deliberately DO NOT call tickCatchup (the timer never fired).
            coordinator.endStroke()

            const full = TAPER_SETTINGS.size  // 20; floor = catchupFloor 0.1 -> 2
            // Start region grew to ~full. With the bug it sat at the floor (~2)
            // because the un-ticked body dabs were skipped.
            const startMax = maxSizeInXRange(collector.dabs, 0, 60)
            expect(startMax).toBeGreaterThan(full * 0.7)
            // Tail tapers: the tip region is well below the start.
            const tipMax = maxSizeInXRange(collector.dabs, 360, 401)
            expect(tipMax).toBeGreaterThan(0)
            expect(tipMax).toBeLessThan(startMax * 0.6)
        })

        test("a tap stamps a full dot - not the floored (invisible) envelope (#248)", () => {
            // Worst case: strong taper on BOTH ends (Nikko Rull class - start
            // lead-in 0.2, taperSize 1.0, tip 0 -> every floor is 0). A tap =
            // begin + lift with no travel and no tick. The live dab fires at
            // floor 0 (nothing on canvas); pre-fix the freeze re-floored it, so
            // the tap painted literally nothing. The dot rule re-fires it at
            // full, envelope-free.
            coordinator.setCatchupEnabled(true)
            coordinator.beginStroke(50, 50, 1.0,
                { ...TAPER_SETTINGS, taperStartLength: 0.2, taperSize: 1.0 }, "tap", 0)
            coordinator.endStroke()
            expect(maxSizeInXRange(collector.dabs, 0, 100)).toBe(20)
        })

        test("press-hold-lift stamps a full dot even after live ticks converged it (#248)", () => {
            // Holding past catchupMs lets tickCatchup converge the dab - but its
            // growth TARGET was the floored envelope (0 for taperSize 1 + start
            // lead-in), so pre-fix the converged-skip kept the dot invisible
            // forever. The dot rule re-fires converged dabs too.
            coordinator.setCatchupEnabled(true)
            coordinator.beginStroke(50, 50, 1.0,
                { ...TAPER_SETTINGS, taperStartLength: 0.2, taperSize: 1.0 }, "hold", 0)
            coordinator.tickCatchup(100) // > 60ms catchupMs -> converges at the floored target
            coordinator.endStroke()
            expect(maxSizeInXRange(collector.dabs, 0, 100)).toBe(20)
        })

        test("taperOpacity fades the stroke end via the catch-up (opacity-only taper) (#248)", () => {
            // Opacity-only taper: taperSize 0 (size floor 1), taperOpacity 1,
            // tip 0 (opacity floor 0). Size must stay full everywhere; opacity
            // ramps down toward the tip at lift. Pre-fix the catch-up grew size
            // only, so the panel's Opacity did nothing on the stroke end (Wet
            // Acrylic bakes taperOpacity 1.0 + taperStartLength 0 = fully dead).
            const maxOpacityInXRange = (dabs: Dab[], lo: number, hi: number): number => {
                let m = 0
                for (const d of dabs) if (d.x >= lo && d.x < hi && d.dabOpacity > m) m = d.dabOpacity
                return m
            }
            coordinator.setCatchupEnabled(true)
            coordinator.beginStroke(0, 0, 1.0,
                { ...TAPER_SETTINGS, taperSize: 0, taperOpacity: 1.0 }, "optaper", 0)
            for (let i = 1; i <= 10; i++) coordinator.strokeTo((400 * i) / 10, 0, 1.0, i * 0.005)
            coordinator.endStroke()
            // Size: full everywhere - no size taper configured.
            expect(maxSizeInXRange(collector.dabs, 0, 60)).toBe(20)
            expect(maxSizeInXRange(collector.dabs, 360, 401)).toBe(20)
            // Opacity: body reaches full, tip zone stays faded (the freeze ramp
            // spans the whole 400px stroke here, so x=380+ sits at frac <= 0.05).
            expect(maxOpacityInXRange(collector.dabs, 0, 40)).toBeGreaterThan(0.9)
            expect(maxOpacityInXRange(collector.dabs, 380, 401)).toBeLessThan(0.5)
        })

        test("catch-up is inert when the brush has no taper (uniform full width)", () => {
            // Same fast input, but Taper off (DEFAULT_SETTINGS): catchupActive is
            // false, so every dab stamps at full immediately - no freeze, no taper.
            coordinator.setCatchupEnabled(true)
            coordinator.beginStroke(0, 0, 1.0, { ...DEFAULT_SETTINGS, size: 20, spacing: 0.05 }, "flat", 0)
            for (let i = 1; i <= 10; i++) coordinator.strokeTo((400 * i) / 10, 0, 1.0, i * 0.005)
            coordinator.endStroke()
            // Uniform: start and tip are both ~full.
            expect(maxSizeInXRange(collector.dabs, 0, 60)).toBe(20)
            expect(maxSizeInXRange(collector.dabs, 360, 401)).toBe(20)
        })

        test("catch-up is inert for smudge strokes - stateful dabs must not re-fire (#295)", () => {
            // Tapered preset + smudge blendMode (the smudge TOOL's recall
            // override produces exactly this combo). The catch-up tick
            // re-fires buffered dabs while they grow, but smudge samples
            // around the PREVIOUS dab, so re-fired historical dabs would
            // re-smudge every 33ms. The gate trades the end taper for
            // correctness: uniform full width, every dab fired exactly once.
            coordinator.setCatchupEnabled(true)
            coordinator.beginStroke(0, 0, 1.0, { ...TAPER_SETTINGS, blendMode: "smudge" }, "smudge-flick", 0)
            for (let i = 1; i <= 10; i++) coordinator.strokeTo((400 * i) / 10, 0, 1.0, i * 0.005)
            const dabsBeforeTick = collector.dabs.length
            coordinator.tickCatchup(100)   // would re-stamp the tip zone if active
            expect(collector.dabs.length).toBe(dabsBeforeTick)
            coordinator.endStroke()
            // Uniform: start and tip both ~full, no floored tip.
            expect(maxSizeInXRange(collector.dabs, 0, 60)).toBe(20)
            expect(maxSizeInXRange(collector.dabs, 360, 401)).toBe(20)
        })

        test("catch-up is inert for pull strokes (per-dab canvas deposit) (#295)", () => {
            coordinator.setCatchupEnabled(true)
            coordinator.beginStroke(0, 0, 1.0, { ...TAPER_SETTINGS, pull: 0.5 }, "pull-flick", 0)
            for (let i = 1; i <= 10; i++) coordinator.strokeTo((400 * i) / 10, 0, 1.0, i * 0.005)
            const dabsBeforeTick = collector.dabs.length
            coordinator.tickCatchup(100)
            expect(collector.dabs.length).toBe(dabsBeforeTick)
            coordinator.endStroke()
            expect(maxSizeInXRange(collector.dabs, 0, 60)).toBe(20)
            expect(maxSizeInXRange(collector.dabs, 360, 401)).toBe(20)
        })

        test("tickCatchup restamps the entire unconverged tip-zone, not a capped slice (#39)", () => {
            // Emit far more than the old 120/tick cap of unconverged dabs, all
            // within catchupMs (60ms) so none converge, then run ONE tick. With
            // the cap removed (the caller batches the restamps, so the whole
            // tip-zone is cheap), it must restamp ALL of them - the old cap left
            // a spreading backlog that was the confirmed perf root cause.
            coordinator.setCatchupEnabled(true)
            coordinator.beginStroke(0, 0, 1.0, TAPER_SETTINGS, "uncap", 0)
            // spacing = size(20) * 2 * spacing(0.05) = 2px. 800px over 50ms
            // (< 60ms catchupMs) -> ~400 unconverged dabs, none converged yet.
            const steps = 40
            for (let i = 1; i <= steps; i++) {
                coordinator.strokeTo((800 * i) / steps, 0, 1.0, (i * 0.05) / steps)
            }
            collector.dabs.length = 0  // ignore live emits; count only this tick's restamps
            coordinator.tickCatchup(50)  // 50ms < 60ms catchupMs -> nothing converges -> restamp all
            expect(collector.dabs.length).toBeGreaterThan(120)  // the old cap was 120
        })

        test("a long stroke prunes the converged prefix so the buffer stays bounded (#39)", () => {
            // Drive a long stroke with ticks so early dabs age past catchupMs and
            // converge. The buffer must prune the converged prefix instead of
            // holding every dab of the stroke (the old behavior; peakBuf ~= total
            // dabs, ~15000 on device). Bounded ~= prune threshold + tip-zone.
            coordinator.setCatchupEnabled(true)
            coordinator.beginStroke(0, 0, 1.0, TAPER_SETTINGS, "long", 0)
            const steps = 150  // ~10 dabs/step (20px/step, 2px spacing) -> ~1500 dabs
            for (let i = 1; i <= steps; i++) {
                const tSec = i * 0.008  // 8ms/step -> 1200ms total; dabs age past 60ms
                coordinator.strokeTo(20 * i, 0, 1.0, tSec)
                coordinator.tickCatchup(tSec * 1000)  // converge aged dabs + prune the prefix
            }
            // ~1500 dabs emitted; without pruning the buffer would hold them all.
            expect(coordinator.catchupBufferLength).toBeLessThan(1000)
        })

        test("pruning does not corrupt the lift taper (long stroke: body full, tail tapers) (#39)", () => {
            // A stroke long enough to trigger the buffer prune (>512 converged),
            // then lift. freezeCatchup must still produce a correct taper: the
            // body (long since converged to full) at full size, the tip tapering
            // down. If the prune of the converged prefix broke freezeCatchup's
            // taper-start math, the tail would go uniform or mis-sized.
            coordinator.setCatchupEnabled(true)
            coordinator.beginStroke(0, 0, 1.0, TAPER_SETTINGS, "long-freeze", 0)
            const steps = 150
            for (let i = 1; i <= steps; i++) {
                const tSec = i * 0.008  // 8ms/step -> 1200ms; dabs age past 60ms + prune fires
                coordinator.strokeTo(20 * i, 0, 1.0, tSec)
                coordinator.tickCatchup(tSec * 1000)
            }
            coordinator.endStroke()  // freezeCatchup finalizes the (pruned) tail
            const bodyMax = maxSizeInXRange(collector.dabs, 200, 800)
            // The very tip (last ~30px of the ~150px taper zone) is near the
            // tip floor; a wider window would catch the taper's full-width start.
            const tipMax = maxSizeInXRange(collector.dabs, 2970, 3001)
            expect(bodyMax).toBeGreaterThan(20 * 0.7)  // body grew to ~full (size 20)
            expect(tipMax).toBeGreaterThan(0)
            expect(tipMax).toBeLessThan(bodyMax * 0.6)  // tip tapers below the body
        })
    })

    // Rotation

    describe("Rotation", () => {
        test("fixed rotation uses settings value", () => {
            const settings: BrushSettings = {
                ...DEFAULT_SETTINGS,
                rotationMode: "fixed",
                rotation: 1.23,
            }
            coordinator.beginStroke(100, 100, 1.0, settings)

            expect(collector.dabs.length).toBe(1)
            expect(collector.dabs[0].rotation).toBe(1.23)
        })

        test("followStroke rotation tracks tangent angle", () => {
            const settings: BrushSettings = {
                ...DEFAULT_SETTINGS,
                rotationMode: "followStroke",
                spacing: 0.1,
            }
            coordinator.beginStroke(0, 0, 1.0, settings)

            // Move right along x-axis
            coordinator.strokeTo(100, 0, 1.0)
            coordinator.strokeTo(200, 0, 1.0)
            coordinator.strokeTo(300, 0, 1.0)
            coordinator.endStroke()

            // Dabs after the first should have rotation ~0 (moving right = atan2(0, dx) = 0)
            // Skip the first dab (no tangent yet)
            const laterDabs = collector.dabs.filter((_, i) => i > 0)
            for (const dab of laterDabs) {
                // rotation should be close to 0 for rightward stroke
                expect(Math.abs(dab.rotation)).toBeLessThan(0.3)
            }
        })

        test("random rotation varies between dabs", () => {
            const settings: BrushSettings = {
                ...DEFAULT_SETTINGS,
                rotationMode: "random",
                spacing: 0.1,
            }
            coordinator.beginStroke(0, 0, 1.0, settings)
            coordinator.strokeTo(100, 0, 1.0)
            coordinator.strokeTo(200, 0, 1.0)
            coordinator.strokeTo(300, 0, 1.0)
            coordinator.endStroke()

            // With random rotation, not all dabs should have the same rotation
            const rotations = collector.dabs.map(d => d.rotation)
            const uniqueRotations = new Set(rotations.map(r => r.toFixed(2)))
            // At least 2 different rotations among all dabs
            expect(uniqueRotations.size).toBeGreaterThan(1)
        })

        test("default rotation is random when no rotation settings", () => {
            // Default rotationMode changed from "fixed" to "random"
            coordinator.beginStroke(100, 100, 1.0, DEFAULT_SETTINGS)
            // Just verify a rotation value exists (random, so any value is valid)
            expect(typeof collector.dabs[0].rotation).toBe("number")
        })
    })

    // Lateral jitter (positional perpendicular offset)

    describe("Lateral jitter", () => {
        test("jitterLateral offsets dabs perpendicular to stroke", () => {
            const settings: BrushSettings = {
                ...DEFAULT_SETTINGS,
                jitterLateral: 0.5,
                spacing: 0.1,
            }
            coordinator.beginStroke(0, 0, 1.0, settings)
            coordinator.strokeTo(100, 0, 1.0)
            coordinator.strokeTo(200, 0, 1.0)
            coordinator.strokeTo(300, 0, 1.0)
            coordinator.endStroke()

            // For a horizontal stroke, lateral jitter should offset dabs in y direction
            // Some dabs should have non-zero y values
            const laterDabs = collector.dabs.filter((_, i) => i > 0)
            const yOffsets = laterDabs.map(d => Math.abs(d.y))
            const hasNonZeroY = yOffsets.some(y => y > 0.1)
            expect(hasNonZeroY).toBe(true)
        })

        test("no lateral offset when jitterLateral is 0", () => {
            coordinator.beginStroke(0, 0, 1.0, DEFAULT_SETTINGS)
            coordinator.strokeTo(100, 0, 1.0)
            coordinator.strokeTo(200, 0, 1.0)
            coordinator.strokeTo(300, 0, 1.0)
            coordinator.endStroke()

            // All dabs should be on the x-axis (y very close to 0)
            for (const dab of collector.dabs) {
                expect(Math.abs(dab.y)).toBeLessThan(1)
            }
        })
    })

    // Edge Cases

    describe("Edge Cases", () => {
        test("coincident points don't crash", () => {
            coordinator.beginStroke(50, 50, 1.0, DEFAULT_SETTINGS)
            coordinator.strokeTo(50, 50, 1.0)
            coordinator.strokeTo(50, 50, 1.0)
            coordinator.strokeTo(50, 50, 1.0)
            coordinator.strokeTo(50, 50, 1.0)
            coordinator.endStroke()

            // Should not crash, and all dab positions should be valid (no NaN)
            for (const dab of collector.dabs) {
                expect(isNaN(dab.x)).toBe(false)
                expect(isNaN(dab.y)).toBe(false)
                expect(isNaN(dab.size)).toBe(false)
                expect(isNaN(dab.dabOpacity)).toBe(false)
            }
        })

        test("very long stroke produces many dabs", () => {
            coordinator.beginStroke(0, 0, 1.0, DEFAULT_SETTINGS)

            // Feed several points to build up CR window
            coordinator.strokeTo(250, 0, 1.0)
            coordinator.strokeTo(500, 0, 1.0)
            coordinator.strokeTo(750, 0, 1.0)
            coordinator.strokeTo(1000, 0, 1.0)
            coordinator.endStroke()

            // With spacing = 10px over 1000px, expect ~100 dabs
            // Allow some tolerance for CR interpolation
            expect(collector.dabs.length).toBeGreaterThan(50)
        })
    })
})
