import type { BrushSettings, Dab, DabCallback, DeviceClass, DynamicsRow, WetDabTerms } from "./types"
import { OneEuroFilter2D, centripetalCR, knotInterval, smoothingFactor, positionFilterParams } from "./interpolation"
import { resolveMultiplier, buildDynamicsRows, evalMapping, VELOCITY_REFERENCE_DIAM_PER_SEC, tiltSignal, heightTiltPress, tiltOvalRotation, flowSizeFactor } from "./dynamics"
import { buildCurveLUT, sampleCurveLUT } from "./curve"
import { applyWetMix, isWetStroke, resolveWetMix } from "./wetMix"
import { Rng } from "./Rng"
import { hashStrokeId, generateStrokeId } from "./version"
import { RouteBStroke, isStrokeRouteB, catchupRefires, settleRefires } from "./routeB"
import type { RouteBFire } from "./routeB"

/** Taper zone length, in brush diameters, at taper length 1. */
const TAPER_LENGTH_SCALE = 6

/** taperPressure 0..1 maps the taper ramp exponent 1 (linear) .. 1 + this. */
const TAPER_PRESSURE_CURVE_RANGE = 3

/**
 * Taper a mouse substitutes for an untapered brush: a mouse reports a flat 1.0
 * pressure, so without it every stroke ends blunt. Applies only to mouse
 * strokes on stateless dab paths with no authored taper; auto-preview replay
 * passes "pen" so previews show only the authored taper.
 */
const MOUSE_TAPER_START_LENGTH = 0.12
const MOUSE_TAPER_END_LENGTH = 0.25
const MOUSE_TAPER_SIZE = 0.6
const MOUSE_TAPER_TIP = 0.15

/**
 * Pressure a mouse stroke's opacity and flow resolve at on a height-grain
 * brush (#861 follow-up). There the dab opacity is the grain cut, so the
 * mouse's flat 1.0 was the hard-press crush on every dab: solid, no tooth. A
 * mouse cannot press lightly, so it draws the grain at a mid press instead;
 * its size keeps the full 1.0.
 */
const MOUSE_GRAIN_PRESSURE = 0.5

/**
 * Lift speed (diameters/sec) at which the geometric END taper reaches full
 * strength. A paused lift stays blunt, so the lift re-stamp matches the
 * full-width live tail and nothing snaps. The start taper is not gated.
 */
const TAPER_END_GATE_REFERENCE_DIAM_PER_SEC = 80

/**
 * Minimum dab spacing as a fraction of the diameter. Without it a near-zero
 * `spacing` or effective size stamps thousands of dabs per stroke.
 */
const MIN_SPACING_FRACTION = 0.03

// catchupDabs keeps every dab of the stroke; once the converged prefix passes
// this, it is spliced off so the buffer stays the size of the tip zone.
const CATCHUP_PRUNE_THRESHOLD = 512

/**
 * Speed is distance/dt per input sample, and the live dt is a jittery frame
 * delta: a sub-frame gap spikes the ratio and the squared velocity row paints
 * a thin chunk. So dt is floored (below a 120 Hz frame, so real frames are
 * never clamped) and the speed is low-passed with a dt-aware factor, which
 * behaves the same at 60 and 120 Hz.
 */
const VELOCITY_MIN_DT = 0.006
const VELOCITY_CUTOFF = 5

/**
 * Cap on the falling-edge pressure EMA: alpha = 1 - pressureSmoothing * this.
 * Capped so the lift-off ramp is de-jittered, never flattened.
 */
const PRESSURE_FALLING_SMOOTHING_MAX = 0.7

/**
 * Width catch-up: a dab's rendered size lags its target and converges, so the
 * leading edge is a point that fills in behind. A pause converges the tail to
 * uniform; a flick + lift freezes the thin tip into a taper. This IS the live
 * end taper: End Length sets the convergence time (this at length 1), and
 * Size + Tip set the tip floor, 1 - size * (1 - tip).
 */
const WIDTH_CATCHUP_MAX_MS = 150

/**
 * A stroke that travels less than this is a tap. A tap has no length to taper
 * over, and a strong taper would floor its only dab to nothing, so the lift
 * re-fires it at full size, envelope-free.
 */
const DOT_STROKE_MAX_TRAVEL_DIAMETERS = 0.25
const DOT_STROKE_MIN_TRAVEL_PX = 2

type DabRecord = { x: number; y: number; pressure: number; baseSize: number; baseOpacity: number; rotation: number; roundness: number; flow: number; cumDist: number; velocity: number; wet?: WetDabTerms }

/**
 * Turns input samples into dabs, in world coordinates: 1-Euro position
 * smoothing, centripetal Catmull-Rom interpolation, dynamics and spacing.
 * Fires `onDab` synchronously per dab; the callback routes it to nodes.
 */
export class StrokeCoordinator {
    private onDab: DabCallback

    private _isActive: boolean = false
    private currentSettings: BrushSettings | null = null

    // "pen" is the class with no reshaping, so programmatic callers (tests,
    // auto-preview, MCP) that pass nothing never get the mouse taper.
    private currentDeviceClass: DeviceClass = "pen"
    // A mouse stroke on a height-grain brush (MOUSE_GRAIN_PRESSURE).
    private mouseGrainPressure: boolean = false
    private tiltPress: number = 0
    private tiltRoundness: number = 0
    private dynamicsRows: DynamicsRow[] = []
    // Resolved once per stroke: taperEnvelope runs per dab.
    private taperConst: { none: boolean; startLen: number; endLen: number; tip: number; curve: number; tSize: number; tOpacity: number } =
        { none: true, startLen: 0, endLen: 0, tip: 0, curve: 1, tSize: 0, tOpacity: 0 }
    private distanceCarry: number = 0

    // Catmull-Rom window (centripetal). The live pass renders cr1->cr2, one
    // sample behind; endStroke flushes cr2->cr3. Only position is splined.
    private cr0x: number = 0; private cr0y: number = 0; private cr0p: number = 0
    private cr1x: number = 0; private cr1y: number = 0; private cr1p: number = 0
    private cr2x: number = 0; private cr2y: number = 0; private cr2p: number = 0
    private cr3x: number = 0; private cr3y: number = 0; private cr3p: number = 0
    // Interpolated per dab so a long, sparse segment ramps instead of banding.
    private cr0v: number = 0; private cr1v: number = 0; private cr2v: number = 0; private cr3v: number = 0
    // Birth time (ms) per window point, interpolated per dab so the lift
    // freeze sees each dab's true age.
    private cr0t: number = 0; private cr1t: number = 0; private cr2t: number = 0; private cr3t: number = 0
    private strokePointCount: number = 0

    private lastDabX: number = 0
    private lastDabY: number = 0

    private cumulativeDistance: number = 0

    // Speed from consecutive smoothed input samples (seconds, world units/sec),
    // carried to every dab of the segment.
    private lastVelX: number = 0
    private lastVelY: number = 0
    private lastVelTime: number = -1
    private currentVelocity: number = 0
    // -1 = no sample yet.
    private prevSmoothedPressure: number = -1

    // Tilt is low-frequency, so it is carried flat per sample, not
    // interpolated. 0,0 = upright, which leaves the tilt effects inert.
    private currentTiltX: number = 0
    private currentTiltY: number = 0

    // null = identity, so brushes without a curve stay byte-identical.
    private pressureLUT: Float32Array | null = null

    // One 2D filter with a shared cutoff, so x and y can't desync on curves.
    // Pressure is not filtered (see applySmoothing).
    private filterXY: OneEuroFilter2D | null = null

    // Seeded from the stroke id, so replay reproduces every random draw.
    private rng: Rng = new Rng(0)

    private strokeRotationOffset: number = 0

    // Pre-taper dabs, kept only when needsBufferRender, for the lift re-stamp.
    private dabBuffer: Array<{
        x: number; y: number; pressure: number
        baseSize: number; baseOpacity: number
        rotation: number; roundness: number; flow: number; cumDist: number; velocity: number; wet?: WetDabTerms
    }> = []

    // The geometric end taper (no catch-up: replay and auto-preview) can only
    // be measured once the stroke's end is known, so those strokes are
    // re-stamped once at lift.
    private needsBufferRender: boolean = false

    // 0..1, set at lift from the lift speed.
    private endTaperGate: number = 1

    // Lets the caller clear the stroke layer before the lift re-stamp.
    private onBeforeRestamp?: () => void

    // Set when QuickShape has replaced the freehand ink: nothing buffered
    // describes the layer any more, so nothing may be re-stamped at lift.
    private endTaperSuppressed: boolean = false

    // Only the live coordinator has a per-frame tick to grow dabs; replay and
    // auto-preview stamp full.
    private catchupEnabled: boolean = false
    private catchupActive: boolean = false
    private catchupMs: number = 0
    private catchupFloor: number = 1
    private catchupOpacityFloor: number = 1
    private catchupCurve: number = 1
    // Replay passes timestamps; live uses the clock, so a pause still counts
    // when the tablet stops sending samples.
    private timeExplicit: boolean = false

    /** The one clock dab births, the catch-up, the settle and the lift age
     *  against. One on purpose: `bornMs` and `tickCatchup`'s `nowMs` are
     *  subtracted, so a second clock turns the taper into a needle. A
     *  deterministic driver (the demo recorder's virtual frame clock) passes
     *  its own, or the tip width at any frame depends on render load. */
    private clock: () => number = Date.now
    private catchupDabs: Array<{
        record: { x: number; y: number; pressure: number; baseSize: number; baseOpacity: number; rotation: number; roundness: number; flow: number; cumDist: number; velocity: number; wet?: WetDabTerms }
        env: { sizeMul: number; opacityMul: number }
        bornMs: number
        converged: boolean
    }> = []
    private catchupFirstUnconverged = 0

    // Post-lift settle: the catch-up keeps aging, each dab capped at its
    // frozen final target, so the taper completes at its own speed instead of
    // in one frame. Snapshotted at lift so endStroke's clears and a new
    // beginStroke can't disturb it. Grow-only, and the final ink equals
    // freezeCatchup's.
    private settleEnabled = false
    private settleState: {
        dabs: Array<{
            record: { x: number; y: number; pressure: number; baseSize: number; baseOpacity: number; rotation: number; roundness: number; flow: number; cumDist: number; velocity: number; wet?: WetDabTerms }
            env: { sizeMul: number; opacityMul: number }
            bornMs: number
            targetSizeFrac: number
            targetOpacityFrac: number
            done: boolean
        }>
        floorSize: number
        floorOpacity: number
        ms: number
        curve: number
        /** Carried past the lift: the settle re-fires on the stroke's grid. */
        routeB: RouteBStroke<RouteBFire<DabRecord>> | null
    } | null = null

    // Route B (#770): catch-up timing as a function of the input, so every
    // display paints the same stream. null = frame-driven.
    private routeB: RouteBStroke<RouteBFire<DabRecord>> | null = null
    private readonly routeBFire = (item: RouteBFire<DabRecord>): void => {
        this.fireDab(item.record, item.env, item.final)
    }

    constructor(onDab: DabCallback, onBeforeRestamp?: () => void, clock?: () => number) {
        this.onDab = onDab
        this.onBeforeRestamp = onBeforeRestamp
        if (clock) this.clock = clock
    }

    get deviceClass(): DeviceClass {
        return this.currentDeviceClass
    }

    get isActive(): boolean {
        return this._isActive
    }

    /** Suppress every lift-time re-stamp: end taper, catch-up freeze, and the
     *  final lift-off flush. QuickShape calls it after snapping; anything
     *  replayed at lift would ink over the committed shape. */
    suppressEndTaper(): void {
        // Route B: what was already produced still lands first.
        if (this._isActive && !this.endTaperSuppressed) this.routeB?.schedule.drain(this.routeBFire)
        this.endTaperSuppressed = true
    }

    setCatchupEnabled(enabled: boolean): void {
        this.catchupEnabled = enabled
    }

    /** Only meaningful with catch-up enabled. */
    setSettleEnabled(enabled: boolean): void {
        this.settleEnabled = enabled
    }

    /** While true, keep calling settleTick, and do not commit stroke layers. */
    get isSettling(): boolean {
        return this.settleState !== null
    }

    /** Test affordance: must stay bounded to the tip zone, not the stroke. */
    get catchupBufferLength(): number {
        return this.catchupDabs.length
    }

    /** `time` (seconds) drives the smoothing filter; pass recorded sample
     *  times to make replay deterministic. Omitted = the stroke clock. */
    beginStroke(x: number, y: number, pressure: number, settings: BrushSettings, strokeId?: string, time?: number, tiltX: number = 0, tiltY: number = 0, deviceClass: DeviceClass = "pen"): void {
        if (this._isActive) return

        this._isActive = true
        this.currentSettings = settings
        this.currentDeviceClass = deviceClass
        this.mouseGrainPressure = deviceClass === "mouse" && settings.grainApply === "height"
        this.tiltPress = heightTiltPress(settings)
        this.tiltRoundness = Math.max(0, Math.min(1, settings.tiltRoundness ?? 0))
        this.dynamicsRows = buildDynamicsRows(settings)
        // Smudge, clone and pull read the canvas per dab, so re-firing a
        // growing dab would re-smudge / re-clone / re-deposit every tick. They
        // skip the catch-up and paint uniform width (native exempts them from
        // batching for the same reason).
        const statefulDabs = settings.blendMode === "smudge"
            || settings.blendMode === "clone" || isWetStroke(settings)
        // The Pixel brush's canvas joins its dabs in stroke order
        // (PixelStepper), so none may fire twice or out of order: no catch-up,
        // no synthetic taper, no lift re-stamp.
        const pixelDabs = settings.pixelShape !== undefined
        // Heal is excluded too: spot heal drives untyped strokes through here.
        const syntheticMouseTaper = deviceClass === "mouse" && !statefulDabs && !pixelDabs
            && settings.blendMode !== "heal"
            && (settings.taperStartLength ?? 0) <= 0 && (settings.taperEndLength ?? 0) <= 0
            && (settings.taperSize ?? 0) <= 0 && (settings.taperOpacity ?? 0) <= 0
        const effTaper = syntheticMouseTaper
            ? { startLength: MOUSE_TAPER_START_LENGTH, endLength: MOUSE_TAPER_END_LENGTH, size: MOUSE_TAPER_SIZE, opacity: 0, pressureShape: 0, tip: MOUSE_TAPER_TIP }
            : { startLength: settings.taperStartLength ?? 0, endLength: settings.taperEndLength ?? 0, size: settings.taperSize ?? 0, opacity: settings.taperOpacity ?? 0, pressureShape: settings.taperPressure ?? 0, tip: settings.taperTip ?? 0 }
        {
            const diameter = settings.size * 2
            const startLen = effTaper.startLength * diameter * TAPER_LENGTH_SCALE
            const endLen = effTaper.endLength * diameter * TAPER_LENGTH_SCALE
            this.taperConst = {
                none: startLen <= 0 && endLen <= 0,
                startLen,
                endLen,
                tip: effTaper.tip,
                curve: 1 + effTaper.pressureShape * TAPER_PRESSURE_CURVE_RANGE,
                tSize: effTaper.size,
                tOpacity: effTaper.opacity,
            }
        }
        this.pressureLUT = buildCurveLUT(settings.pressureCurve)
        this.currentTiltX = tiltX
        this.currentTiltY = tiltY
        this.rng = new Rng(hashStrokeId(strokeId ?? generateStrokeId()))
        // Guarded so brushes without it draw no rng here, keeping the
        // stroke's rng sequence identical.
        const rotRandomized = settings.rotationRandomized ?? 0
        this.strokeRotationOffset = rotRandomized > 0
            ? this.rng.next() * Math.PI * 2 * rotRandomized
            : 0
        this.dabBuffer = []
        this.catchupDabs = []
        this.endTaperSuppressed = false
        // The end taper is never measured live: against the moving cursor it
        // drew a shrinking halo around the tip.
        this.timeExplicit = time !== undefined
        const tEndLen = effTaper.endLength
        const tSize = effTaper.size
        const tOpacity = effTaper.opacity
        const tTip = effTaper.tip
        this.catchupMs = tEndLen * WIDTH_CATCHUP_MAX_MS
        this.catchupFloor = Math.max(0, Math.min(1, 1 - tSize * (1 - tTip)))
        this.catchupOpacityFloor = Math.max(0, Math.min(1, 1 - tOpacity * (1 - tTip)))
        this.catchupCurve = 1 + effTaper.pressureShape * TAPER_PRESSURE_CURVE_RANGE
        // Either channel engages it: an opacity-only taper has size floor 1.
        this.catchupActive = this.catchupEnabled && this.catchupMs > 0
            && !statefulDabs && !pixelDabs
            && (this.catchupFloor < 1 || this.catchupOpacityFloor < 1)
        this.catchupFirstUnconverged = 0
        this.needsBufferRender = (tEndLen > 0) && !this.catchupEnabled && !pixelDabs

        const smoothing = settings.smoothing ?? 0
        if (smoothing > 0) {
            const { minCutoff, beta } = positionFilterParams(smoothing)
            const now = time ?? this.clock() / 1000
            this.filterXY = new OneEuroFilter2D(minCutoff, beta)
            this.filterXY.reset(x, y, now)
        } else {
            this.filterXY = null
        }

        this.cr0x = x; this.cr0y = y; this.cr0p = pressure
        this.cr1x = x; this.cr1y = y; this.cr1p = pressure
        this.cr2x = x; this.cr2y = y; this.cr2p = pressure
        this.cr3x = x; this.cr3y = y; this.cr3p = pressure
        this.cr0v = 0; this.cr1v = 0; this.cr2v = 0; this.cr3v = 0
        const beginMs = time !== undefined ? time * 1000 : this.clock()
        this.routeB = isStrokeRouteB() && this.catchupActive && time === undefined ? new RouteBStroke<RouteBFire<DabRecord>>(beginMs) : null
        this.cr0t = beginMs; this.cr1t = beginMs; this.cr2t = beginMs; this.cr3t = beginMs
        this.strokePointCount = 1

        this.lastDabX = x
        this.lastDabY = y
        this.cumulativeDistance = 0

        this.lastVelX = x
        this.lastVelY = y
        this.lastVelTime = time ?? this.clock() / 1000
        this.currentVelocity = 0
        this.prevSmoothedPressure = pressure

        this.emitDab(x, y, pressure, 0, beginMs)

        // So strokeTo doesn't stamp the start position again.
        this.distanceCarry = this.getSpacingForPressure(pressure)

        // Route B: the carry above puts every later birth after T0.
        this.routeB?.schedule.run(beginMs, true, null, this.routeBFire)
    }

    /** `time` (seconds): as beginStroke, and it switches the stroke to replay
     *  semantics. `sampleTime` (seconds, stroke clock) is when the input
     *  sample was taken, for smoothing and speed only. The live path drains
     *  queued samples once per frame, so without it they all share one "now"
     *  and smoothing depends on device rate vs refresh rate (#767). `time`
     *  wins when both are given. */
    strokeTo(x: number, y: number, pressure: number, time?: number, tiltX?: number, tiltY?: number, sampleTime?: number): void {
        if (!this._isActive) return
        this.timeExplicit = time !== undefined
        // Route B: the pause barrier runs before this sample touches any
        // state, so the paused segment renders as it would on the frame clock.
        const routeBBorn = this.routeB ? this.routeBSample(sampleTime) : 0
        if (tiltX !== undefined) this.currentTiltX = tiltX
        if (tiltY !== undefined) this.currentTiltY = tiltY

        const smoothed = this.applySmoothing(x, y, pressure, time ?? sampleTime)
        x = smoothed.x
        y = smoothed.y
        pressure = smoothed.pressure

        this.updateVelocity(x, y, time ?? sampleTime)

        this.cr0x = this.cr1x; this.cr0y = this.cr1y; this.cr0p = this.cr1p
        this.cr1x = this.cr2x; this.cr1y = this.cr2y; this.cr1p = this.cr2p
        this.cr2x = this.cr3x; this.cr2y = this.cr3y; this.cr2p = this.cr3p
        this.cr3x = x; this.cr3y = y; this.cr3p = pressure
        this.cr0v = this.cr1v; this.cr1v = this.cr2v; this.cr2v = this.cr3v
        this.cr3v = this.currentVelocity
        this.cr0t = this.cr1t; this.cr1t = this.cr2t; this.cr2t = this.cr3t
        this.cr3t = time !== undefined ? time * 1000 : this.routeB ? routeBBorn : this.clock()
        this.strokePointCount++

        if (this.strokePointCount >= 3 && !this.routeB?.takeSkipRender()) {
            this.interpolateCatmullRom(
                this.cr0x, this.cr0y, this.cr0p,
                this.cr1x, this.cr1y, this.cr1p,
                this.cr2x, this.cr2y, this.cr2p,
                this.cr3x, this.cr3y, this.cr3p,
                this.cr1v, this.cr2v,
                this.cr1t, this.cr2t,
            )
        }
    }

    endStroke(): void {
        if (!this._isActive) return

        // The live pass stops one segment short, and that last segment carries
        // the lift-off pressure ramp; without it the tail ends at full width.
        // distanceCarry continues from the live pass, so there is no double
        // dab at cr2. Skipped after a QuickShape snap, which would otherwise
        // ink the abandoned lift-off over the shape.
        if (!this.endTaperSuppressed && this.strokePointCount >= 2 && !this.routeB?.pendingRendered) {
            this.flushLiftOff()
        }
        // Route B: the lift is a barrier; input is complete.
        if (this.routeB && !this.endTaperSuppressed) {
            const tb = this.clock()
            this.routeB.schedule.run(tb, true, (_k, g) => this.routeBEvaluate(g), this.routeBFire)
            this.routeB.schedule.drain(this.routeBFire)
        }

        if (this.catchupActive) {
            // Replay never settles: its births are on the stroke clock, not
            // settleTick's.
            if (this.settleEnabled && !this.timeExplicit) this.beginSettle()
            else this.freezeCatchup()
        } else if (this.needsBufferRender) {
            this.renderResolved()
        }

        this._isActive = false
        this.distanceCarry = 0
        this.strokePointCount = 0
        this.currentSettings = null
        this.dabBuffer = []
        this.catchupDabs = []
        this.needsBufferRender = false
        this.routeB = null
    }

    /** The final segment cr2->cr3, with cr3 as its own trailing neighbour.
     *  The lift's flush, and route B's pause barrier. */
    private flushLiftOff(): void {
        this.interpolateCatmullRom(
            this.cr1x, this.cr1y, this.cr1p,
            this.cr2x, this.cr2y, this.cr2p,
            this.cr3x, this.cr3y, this.cr3p,
            this.cr3x, this.cr3y, this.cr3p,
            this.cr2v, this.cr3v,
            this.cr2t, this.cr3t,
        )
    }

    /** Route B, one sample: its birth time, the pause barrier if it is due,
     *  and the paused point re-timed to it. */
    private routeBSample(sampleTime: number | undefined): number {
        const rb = this.routeB!
        const born = rb.sampleBorn(sampleTime, this.clock())
        if (rb.pauseDueBySample(this.cr3t, born)) this.routeBPause()
        if (rb.takeResume()) this.cr3t = born
        return born
    }

    /** Route B's pause barrier: the pending segment, lift-clamped. */
    private routeBPause(): void {
        const rendered = this.strokePointCount >= 2
        if (rendered && !this.endTaperSuppressed) this.flushLiftOff()
        this.routeB!.markPaused(rendered)
    }

    /** Route B, one frame: the pause barrier if due, then up to the horizon. */
    private routeBFrame(nowMs: number): void {
        const rb = this.routeB!
        if (rb.pauseDueByClock(this.cr3t, nowMs)) this.routeBPause()
        const h = rb.horizon(nowMs, this.cr2t)
        rb.schedule.run(h.limit, h.inclusive, (_k, g) => this.routeBEvaluate(g), this.routeBFire)
        rb.ran(h.limit)
    }

    private routeBEvaluate(g: number): Array<RouteBFire<DabRecord>> {
        const from = this.skipConverged()
        return catchupRefires(this.catchupDabs, from, g, this.catchupMs,
            age => this.catchupFrac(age, this.catchupFloor), age => this.catchupFrac(age, this.catchupOpacityFloor))
    }

    /** Returns the first unconverged index (dabs converge in birth order),
     *  pruning the converged prefix once it is long. Converged dabs are never
     *  needed again: freezeCatchup reads dabs[0] only as the taper start. */
    private skipConverged(): number {
        let i = this.catchupFirstUnconverged
        while (i < this.catchupDabs.length && this.catchupDabs[i].converged) i++
        if (i > CATCHUP_PRUNE_THRESHOLD) {
            this.catchupDabs = this.catchupDabs.slice(i)
            i = 0
        }
        this.catchupFirstUnconverged = i
        return i
    }

    /** Re-stamps every unconverged dab at its current size, from the paint
     *  timer, so the tail fills in while the pen is still. Max-alpha keeps the
     *  larger stamp, so dabs grow in place without clearing the layer. The
     *  caller batches it: one stamp and one composite however many dabs. */
    tickCatchup(nowMs: number): void {
        if (!this._isActive || !this.catchupActive || this.endTaperSuppressed || this.catchupDabs.length === 0) return
        if (this.routeB) { this.routeBFrame(nowMs); return }
        let i = this.skipConverged()
        const dabs = this.catchupDabs
        // No per-tick cap: a capped backlog let the thin tail spread along
        // fast strokes. catchupMs bounds the unconverged set.
        for (; i < dabs.length; i++) {
            const item = dabs[i]
            if (item.converged) continue
            const age = nowMs - item.bornMs
            // A converged dab never fires again, so its convergence fire is
            // the final one, the one that deposits.
            this.fireDab(item.record, {
                sizeMul: item.env.sizeMul * this.catchupFrac(age, this.catchupFloor),
                opacityMul: item.env.opacityMul * this.catchupFrac(age, this.catchupOpacityFloor),
            }, age >= this.catchupMs)
            // Keyed on time, not on size frac reaching 1: an opacity-only
            // taper's size frac is 1 from the start.
            if (age >= this.catchupMs) item.converged = true
        }
    }

    /** `floor` .. 1 over catchupMs, shaped by catchupCurve (1 = linear). The
     *  same kernel as taperEnvelope, so start and end tapers match. */
    private catchupFrac(ageMs: number, floor: number): number {
        if (this.catchupMs <= 0) return 1
        const t = Math.min(1, Math.max(0, ageMs / this.catchupMs))
        return evalMapping({ min: floor, max: 1, curve: this.catchupCurve }, t)
    }

    /** Resolves the catch-up at lift. The tail is ramped by DISTANCE from the
     *  tip over the distance travelled in the last catchupMs (from each dab's
     *  birth time): a fast flick covers little time but much distance, and a
     *  time ramp would band it. A paused lift travelled ~nothing, so it ends
     *  uniform.
     *
     *  Grow-only. Converged dabs are skipped: a grain brush keeps the first
     *  grain sample in overlaps, so re-stamping the body re-rolls the pattern
     *  and the whole stroke snaps. Every other dab is re-fired, because on a
     *  fast flick even the body may not have grown yet; skipping on
     *  `frac >= 1` instead would leave it thin. */
    private freezeCatchup(): void {
        const dabs = this.catchupDabs
        if (dabs.length === 0 || this.endTaperSuppressed) return
        const liftMs = this.timeExplicit ? this.cr3t : this.clock()
        const totalDist = dabs[dabs.length - 1].record.cumDist
        // A tap: re-fire everything, converged included, at full size.
        // Grain-safe: the dabs share one spot and rotation.
        const diameter = Math.max(1e-3, (this.currentSettings?.size ?? 0) * 2)
        if (totalDist < Math.max(DOT_STROKE_MIN_TRAVEL_PX, diameter * DOT_STROKE_MAX_TRAVEL_DIAMETERS)) {
            for (const item of dabs) {
                // A converged dab already deposited.
                this.fireDab(item.record, { sizeMul: 1, opacityMul: 1 }, !item.converged)
            }
            return
        }
        // Taper start = the newest dab already older than catchupMs.
        let taperStartDist = dabs[0].record.cumDist
        for (let i = dabs.length - 1; i >= 0; i--) {
            if (liftMs - dabs[i].bornMs >= this.catchupMs) { taperStartDist = dabs[i].record.cumDist; break }
        }
        const taperLen = Math.max(1e-3, totalDist - taperStartDist)
        for (const item of dabs) {
            if (item.converged) continue
            const tDist = Math.min(1, (totalDist - item.record.cumDist) / taperLen)
            const ageEquivMs = tDist * this.catchupMs
            this.fireDab(item.record, {
                sizeMul: item.env.sizeMul * this.catchupFrac(ageEquivMs, this.catchupFloor),
                opacityMul: item.env.opacityMul * this.catchupFrac(ageEquivMs, this.catchupOpacityFloor),
            })
        }
    }

    /** freezeCatchup's targets, reached over the following frames by
     *  settleTick instead of in one. Same guards and same tap case; the final
     *  ink is identical (stroke-coordinator-settle.test). Dabs near the tip
     *  are usually past their target already and finish on the first tick;
     *  what visibly settles is a fast flick's un-grown body. */
    private beginSettle(): void {
        const dabs = this.catchupDabs
        if (dabs.length === 0 || this.endTaperSuppressed) return
        const liftMs = this.timeExplicit ? this.cr3t : this.clock()
        const totalDist = dabs[dabs.length - 1].record.cumDist
        // A tap must appear as a full dab immediately.
        const diameter = Math.max(1e-3, (this.currentSettings?.size ?? 0) * 2)
        if (totalDist < Math.max(DOT_STROKE_MIN_TRAVEL_PX, diameter * DOT_STROKE_MAX_TRAVEL_DIAMETERS)) {
            for (const item of dabs) {
                // A converged dab already deposited.
                this.fireDab(item.record, { sizeMul: 1, opacityMul: 1 }, !item.converged)
            }
            return
        }
        let taperStartDist = dabs[0].record.cumDist
        for (let i = dabs.length - 1; i >= 0; i--) {
            if (liftMs - dabs[i].bornMs >= this.catchupMs) { taperStartDist = dabs[i].record.cumDist; break }
        }
        const taperLen = Math.max(1e-3, totalDist - taperStartDist)
        const settleDabs: NonNullable<typeof this.settleState>["dabs"] = []
        for (const item of dabs) {
            if (item.converged) continue
            const tDist = Math.min(1, (totalDist - item.record.cumDist) / taperLen)
            const ageEquivMs = tDist * this.catchupMs
            settleDabs.push({
                record: item.record,
                env: item.env,
                bornMs: item.bornMs,
                targetSizeFrac: this.catchupFrac(ageEquivMs, this.catchupFloor),
                targetOpacityFrac: this.catchupFrac(ageEquivMs, this.catchupOpacityFloor),
                done: false,
            })
        }
        if (settleDabs.length === 0) return
        // endStroke clears these fields right after this returns.
        this.settleState = {
            dabs: settleDabs,
            floorSize: this.catchupFloor,
            floorOpacity: this.catchupOpacityFloor,
            ms: this.catchupMs,
            curve: this.catchupCurve,
            routeB: this.routeB,
        }
    }

    /** One settle frame: each unfinished dab at min(aging fraction, target).
     *  Returns true while more remains. Batch it like tickCatchup. */
    settleTick(nowMs: number): boolean {
        const s = this.settleState
        if (!s) return false
        if (s.routeB) {
            s.routeB.schedule.run(nowMs, true, (_k, g) => settleRefires(s.dabs, g, age => this.settleFrac(age, s.floorSize, s), age => this.settleFrac(age, s.floorOpacity, s)), this.routeBFire)
            const more = s.routeB.schedule.pending > 0 || s.dabs.some(d => !d.done)
            if (!more) this.settleState = null
            return more
        }
        let remaining = false
        for (const item of s.dabs) {
            if (item.done) continue
            const age = nowMs - item.bornMs
            const liveSize = this.settleFrac(age, s.floorSize, s)
            const liveOpacity = this.settleFrac(age, s.floorOpacity, s)
            // The crossing fire is the dab's last, so it deposits.
            const crossing = liveSize >= item.targetSizeFrac && liveOpacity >= item.targetOpacityFrac
            this.fireDab(item.record, {
                sizeMul: item.env.sizeMul * Math.min(liveSize, item.targetSizeFrac),
                opacityMul: item.env.opacityMul * Math.min(liveOpacity, item.targetOpacityFrac),
            }, crossing)
            if (crossing) {
                item.done = true
            } else {
                remaining = true
            }
        }
        if (!remaining) this.settleState = null
        return remaining
    }

    /** Jumps an in-flight settle to its final state. Idempotent; call before
     *  anything that needs the stroke resolved now: commit, a new stroke,
     *  undo/redo, teardown. */
    finishSettle(): void {
        const s = this.settleState
        if (!s) return
        this.settleState = null
        s.routeB?.schedule.drain(this.routeBFire)
        for (const item of s.dabs) {
            if (item.done) continue
            this.fireDab(item.record, {
                sizeMul: item.env.sizeMul * item.targetSizeFrac,
                opacityMul: item.env.opacityMul * item.targetOpacityFrac,
            })
        }
    }

    /** catchupFrac over the snapshotted settle params. */
    private settleFrac(ageMs: number, floor: number, s: NonNullable<typeof this.settleState>): number {
        if (s.ms <= 0) return 1
        const t = Math.min(1, Math.max(0, ageMs / s.ms))
        return evalMapping({ min: floor, max: 1, curve: s.curve }, t)
    }

    private applySmoothing(x: number, y: number, pressure: number, time?: number): { x: number; y: number; pressure: number } {
        let outX = x, outY = y
        if (this.filterXY) {
            const now = time ?? this.clock() / 1000
            const p = this.filterXY.filter(x, y, now)
            outX = p.x; outY = p.y
        }
        // Pressure stays raw on the way up: filtering it flattened a flick's
        // lift-off ramp (0.27 came out 0.63) and killed the taper. The opt-in
        // smoothing only touches FALLING pressure, to de-jitter a noisy lift.
        let outP = pressure
        const ps = this.currentSettings?.pressureSmoothing ?? 0
        if (ps > 0 && this.prevSmoothedPressure >= 0 && pressure < this.prevSmoothedPressure) {
            const alpha = 1 - Math.min(0.85, ps * PRESSURE_FALLING_SMOOTHING_MAX)
            outP = alpha * pressure + (1 - alpha) * this.prevSmoothedPressure
        }
        this.prevSmoothedPressure = outP
        return { x: outX, y: outY, pressure: outP }
    }

    /** See VELOCITY_MIN_DT. */
    private updateVelocity(x: number, y: number, time?: number): void {
        const now = time ?? this.clock() / 1000
        const dt = Math.max(VELOCITY_MIN_DT, now - this.lastVelTime)
        const dx = x - this.lastVelX
        const dy = y - this.lastVelY
        const rawSpeed = Math.sqrt(dx * dx + dy * dy) / dt
        const a = smoothingFactor(dt, VELOCITY_CUTOFF)
        this.currentVelocity = a * rawSpeed + (1 - a) * this.currentVelocity
        this.lastVelX = x
        this.lastVelY = y
        this.lastVelTime = now
    }

    /** Geometric taper multipliers at `dist` from the stroke start. Pass
     *  Infinity for totalLen while drawing: only the start zone applies until
     *  the end is known. The end zone is scaled by the lift speed gate. Start
     *  and end take the min, so a short stroke tapers to one spindle instead
     *  of thinning twice. */
    private taperEnvelope(dist: number, totalLen: number): { sizeMul: number; opacityMul: number } {
        const { none, startLen, endLen, tip, curve, tSize, tOpacity } = this.taperConst
        if (none) return { sizeMul: 1, opacityMul: 1 }
        let sizeMul = 1
        let opacityMul = 1
        if (startLen > 0 && dist < startLen) {
            const ramp = evalMapping({ min: tip, max: 1, curve }, dist / startLen)
            sizeMul = Math.min(sizeMul, 1 - tSize * (1 - ramp))
            opacityMul = Math.min(opacityMul, 1 - tOpacity * (1 - ramp))
        }
        if (endLen > 0 && this.endTaperGate > 0 && Number.isFinite(totalLen)) {
            const distFromEnd = totalLen - dist
            if (distFromEnd < endLen) {
                const ramp = evalMapping({ min: tip, max: 1, curve }, Math.max(0, distFromEnd) / endLen)
                const g = this.endTaperGate
                sizeMul = Math.min(sizeMul, 1 - g * tSize * (1 - ramp))
                opacityMul = Math.min(opacityMul, 1 - g * tOpacity * (1 - ramp))
            }
        }
        return { sizeMul, opacityMul }
    }

    /** `final` false marks a catch-up growth fire: the same dab fires again
     *  larger, so once-per-dab effects (the buildup deposit) wait for its
     *  last fire. Pass false unless this is provably the dab's last fire. */
    private fireDab(d: {
        x: number; y: number; pressure: number
        baseSize: number; baseOpacity: number
        rotation: number; roundness: number; flow: number; cumDist: number; velocity: number; wet?: WetDabTerms
    }, env: { sizeMul: number; opacityMul: number }, final: boolean = true): void {
        this.onDab({
            x: d.x,
            y: d.y,
            pressure: d.pressure,
            size: d.baseSize * env.sizeMul,
            dabOpacity: d.baseOpacity * env.opacityMul,
            rotation: d.rotation,
            // Oval dabs only: a round dab crosses the boundary as before.
            ...(d.roundness !== 1 ? { roundness: d.roundness } : undefined),
            flow: d.flow,
            velocity: d.velocity,
            tiltX: this.currentTiltX,
            tiltY: this.currentTiltY,
            final,
            wet: d.wet,
        })
    }

    /** Re-stamps the buffered stroke with the final envelope. The stroke
     *  layer is cleared first, so this replaces the live ink. */
    private renderResolved(): void {
        if (this.endTaperSuppressed || this.dabBuffer.length === 0) return
        const totalLen = this.dabBuffer[this.dabBuffer.length - 1].cumDist
        // currentVelocity, not the last buffered dab's: that dab lags a
        // segment and can't see the lift.
        const diameter = Math.max(1e-3, this.currentSettings!.size * 2)
        this.endTaperGate = Math.max(0, Math.min(1,
            (this.currentVelocity / diameter) / TAPER_END_GATE_REFERENCE_DIAM_PER_SEC))
        this.onBeforeRestamp?.()
        for (const d of this.dabBuffer) {
            this.fireDab(d, this.taperEnvelope(d.cumDist, totalLen))
        }
    }

    private emitDab(x: number, y: number, pressure: number, velocity: number, bornMs: number): void {
        const s = this.currentSettings!

        // Speed in diameters/sec, so a velocity dynamic is size, zoom and
        // replay invariant.
        const diameter = Math.max(1e-3, s.size * 2)
        const speedNorm = Math.min(1, (velocity / diameter) / VELOCITY_REFERENCE_DIAM_PER_SEC)
        const shapedPressure = this.shapePressure(pressure)
        const altitude = Math.min(1, Math.hypot(this.currentTiltX, this.currentTiltY))
        const hasTilt = altitude > 1e-4
        const azimuth = hasTilt ? Math.atan2(this.currentTiltY, this.currentTiltX) : 0
        const tiltSig = tiltSignal(this.currentTiltX, this.currentTiltY, s.tiltAngle ?? 0)
        const inputs = { pressure: shapedPressure, velocity: speedNorm, tilt: tiltSig }
        const size = s.size * resolveMultiplier(this.dynamicsRows, "size", inputs)
        // Opacity and flow make the dab opacity, the grain cut in height mode.
        const cutInputs = this.mouseGrainPressure || this.tiltPress > 0
            ? { ...inputs, pressure: (this.mouseGrainPressure ? this.shapePressure(MOUSE_GRAIN_PRESSURE) : shapedPressure) * (1 - this.tiltPress * tiltSig) }
            : inputs
        const dynOpacity = Math.max(0, Math.min(1, resolveMultiplier(this.dynamicsRows, "opacity", cutInputs)))
        // flowSizeFactor is 1 for a brush that sets no flowSizeGain.
        const flow = Math.max(0, Math.min(1, resolveMultiplier(this.dynamicsRows, "flow", cutInputs) * flowSizeFactor(s)))

        const distDx = x - this.lastDabX
        const distDy = y - this.lastDabY
        this.cumulativeDistance += Math.sqrt(distDx * distDx + distDy * distDy)

        const hasMotion = distDx * distDx + distDy * distDy > 0.01
        // Tilt roundness: an oval along the lean, turned from the dab's own
        // rotation to the azimuth by the tilt signal.
        const oval = this.tiltRoundness > 0 && tiltSig > 0
        const roundness = oval ? 1 - this.tiltRoundness * tiltSig : 1
        const ownRotation = this.computeDabRotation(distDx, distDy, hasMotion, azimuth, hasTilt)
        const rotation = oval ? tiltOvalRotation(ownRotation, azimuth, tiltSig) : ownRotation

        let dabX = x, dabY = y
        const tangentDx = x - this.lastDabX
        const tangentDy = y - this.lastDabY
        const tangentLen = Math.sqrt(tangentDx * tangentDx + tangentDy * tangentDy)
        const hasTangent = tangentLen > 0.01
        const dirX = hasTangent ? tangentDx / tangentLen : 0
        const dirY = hasTangent ? tangentDy / tangentLen : 0
        const perpX = -dirY
        const perpY = dirX

        const primary = this.applyDabOffset(dabX, dabY, size, dirX, dirY, perpX, perpY, hasTangent)
        dabX = primary.x
        dabY = primary.y

        let op = dynOpacity
        const fo = s.fallOff ?? 0
        if (fo > 0 && this.cumulativeDistance > 0) {
            // fallOff 1 fades over ~10 diameters, 0.1 over ~100.
            const fadeLength = s.size * 2 * 10 / Math.max(fo, 0.01)
            const fadeFactor = Math.max(0, 1 - this.cumulativeDistance / fadeLength)
            op *= fadeFactor
        }

        // A wet stroke hands native its per-dab terms and leaves the opacity
        // alone, so full dilution still pulls; a dry one folds them in.
        let wet: WetDabTerms | undefined
        if (isWetStroke(s)) {
            wet = resolveWetMix(s, this.cumulativeDistance, this.rng)
        } else {
            op = applyWetMix(op, s, this.cumulativeDistance, this.rng)
        }

        this.lastDabX = x
        this.lastDabY = y

        const baseOpacity = op * flow

        const env = this.taperEnvelope(this.cumulativeDistance, Infinity)

        this.fireStamp({
            x: dabX, y: dabY, pressure,
            baseSize: size,
            baseOpacity,
            rotation, roundness, flow,
            cumDist: this.cumulativeDistance,
            velocity,
            wet,
        }, env, bornMs)

        // Count > 1 lays extra stamps here, each with its own rotation and
        // offset. Count 1 draws no extra rng, so existing brushes are unchanged.
        const baseCount = Math.max(1, Math.min(16, Math.round(s.count ?? 1)))
        if (baseCount > 1) {
            const cJitter = Math.max(0, Math.min(1, s.countJitter ?? 0))
            let actualCount = baseCount
            if (cJitter > 0) {
                const minCount = Math.max(1, Math.round(baseCount * (1 - cJitter)))
                actualCount = minCount + Math.floor(this.rng.next() * (baseCount - minCount + 1))
            }
            for (let i = 1; i < actualCount; i++) {
                const own = this.computeDabRotation(distDx, distDy, hasMotion, azimuth, hasTilt)
                const r = oval ? tiltOvalRotation(own, azimuth, tiltSig) : own
                const off = this.applyDabOffset(x, y, size, dirX, dirY, perpX, perpY, hasTangent)
                this.fireStamp({
                    x: off.x, y: off.y, pressure,
                    baseSize: size,
                    baseOpacity,
                    rotation: r, roundness, flow,
                    cumDist: this.cumulativeDistance,
                    velocity,
                    wet,
                }, env, bornMs)
            }
        }
    }

    /**
     * base + heading (follow) + tilt azimuth (follow tilt) + stroke offset
     * + scatter. Without the newer fields, the defaults derive from
     * `rotationMode` and reproduce its rng draws exactly: "random" draws one,
     * the others none. The azimuth draws no rng.
     */
    private computeDabRotation(distDx: number, distDy: number, hasMotion: boolean, azimuth: number, hasTilt: boolean): number {
        const s = this.currentSettings!
        const mode = s.rotationMode ?? "random"
        const follow = s.rotationFollowStroke ?? (mode === "followStroke")
        const rotScatter = s.rotationScatter ?? (mode === "random" ? 1 : 0)
        let rot = s.rotation ?? 0
        if (follow && hasMotion) rot += Math.atan2(distDy, distDx)
        if ((s.rotationFollowTilt ?? false) && hasTilt) rot += azimuth
        rot += this.strokeRotationOffset
        if (rotScatter > 0) rot += this.rng.next() * Math.PI * 2 * rotScatter
        return rot
    }

    /** Shared by the primary stamp and every Count stamp, so all draw rng in
     *  the same order: lateral, then linear. */
    private applyDabOffset(
        x: number, y: number, size: number,
        dirX: number, dirY: number, perpX: number, perpY: number, hasTangent: boolean,
    ): { x: number; y: number } {
        const s = this.currentSettings!
        let dabX = x, dabY = y

        const jitterLat = s.jitterLateral ?? 0
        if (jitterLat > 0 && hasTangent) {
            const offset = (this.rng.next() * 2 - 1) * jitterLat * size
            dabX += perpX * offset
            dabY += perpY * offset
        }

        const jitterLin = s.jitterLinear ?? 0
        if (jitterLin > 0 && hasTangent) {
            const offset = (this.rng.next() * 2 - 1) * jitterLin * size
            dabX += dirX * offset
            dabY += dirY * offset
        }

        return { x: dabX, y: dabY }
    }

    /** Stamps one dab: under-rendered and buffered for the catch-up, or full. */
    private fireStamp(
        record: { x: number; y: number; pressure: number; baseSize: number; baseOpacity: number; rotation: number; roundness: number; flow: number; cumDist: number; velocity: number; wet?: WetDabTerms },
        env: { sizeMul: number; opacityMul: number },
        bornMs: number,
    ): void {
        if (this.catchupActive) {
            // Not final: tickCatchup, freezeCatchup or the settle fires it
            // again. (A QuickShape snap orphans those fires, but it discards
            // the freehand ink too.)
            const growth = {
                sizeMul: env.sizeMul * this.catchupFrac(0, this.catchupFloor),
                opacityMul: env.opacityMul * this.catchupFrac(0, this.catchupOpacityFloor),
            }
            // Route B: the birth fires at its own key, in order with the
            // grid's re-fires.
            if (this.routeB) this.routeB.schedule.birth(bornMs, { record, env: growth, final: false })
            else this.fireDab(record, growth, false)
            this.catchupDabs.push({ record, env, bornMs, converged: false })
        } else {
            this.fireDab(record, env)
        }

        if (this.needsBufferRender) {
            this.dabBuffer.push(record)
        }
    }

    private shapePressure(pressure: number): number {
        return this.pressureLUT ? sampleCurveLUT(this.pressureLUT, pressure) : pressure
    }

    private getSpacingForPressure(pressure: number): number {
        const s = this.currentSettings!
        // Shaped pressure, so density tracks the dab size emitDab will use.
        const effectiveSize = s.dynamics?.size ? s.size * evalMapping(s.dynamics.size, this.shapePressure(pressure)) : s.size
        // Relative to the CURRENT diameter, not the base: a base-relative
        // floor spaced the small tip dabs into visible segments. 0.5 px
        // backstops pressure -> 0.
        const minSpacing = Math.max(0.5, effectiveSize * 2 * MIN_SPACING_FRACTION)
        let spacing = Math.max(minSpacing, effectiveSize * 2 * s.spacing)
        const jitter = s.spacingJitter ?? 0
        if (jitter > 0) {
            spacing *= 1 + (this.rng.next() * 2 - 1) * jitter
            spacing = Math.max(minSpacing, spacing)
        }
        return spacing
    }

    private interpolateLinear(x0: number, y0: number, p0: number, x1: number, y1: number, p1: number, v0: number, v1: number, born0: number, born1: number): void {
        const dx = x1 - x0
        const dy = y1 - y0
        const segmentLength = Math.sqrt(dx * dx + dy * dy)
        if (segmentLength < 0.001) return

        let traveled = this.distanceCarry

        while (traveled < segmentLength) {
            const t = traveled / segmentLength
            const dabX = x0 + dx * t
            const dabY = y0 + dy * t
            const dabP = p0 + (p1 - p0) * t
            const dabV = v0 + (v1 - v0) * t
            const dabBorn = born0 + (born1 - born0) * t
            this.emitDab(dabX, dabY, dabP, dabV, dabBorn)
            traveled += this.getSpacingForPressure(dabP)
        }

        this.distanceCarry = traveled - segmentLength
    }

    private interpolateCatmullRom(
        p0x: number, p0y: number, p0p: number,
        p1x: number, p1y: number, p1p: number,
        p2x: number, p2y: number, p2p: number,
        p3x: number, p3y: number, p3p: number,
        v1: number, v2: number,
        born1: number, born2: number,
    ): void {
        const t0 = 0
        const t1 = knotInterval(t0, p0x, p0y, p1x, p1y)
        const t2 = knotInterval(t1, p1x, p1y, p2x, p2y)
        const t3 = knotInterval(t2, p2x, p2y, p3x, p3y)

        let arcLen = 0
        let prevSx = p1x, prevSy = p1y
        for (let i = 1; i <= 4; i++) {
            const st = i / 4
            const s = centripetalCR(st, p0x, p0y, p0p, p1x, p1y, p1p, p2x, p2y, p2p, p3x, p3y, p3p, t0, t1, t2, t3)
            arcLen += Math.sqrt((s.x - prevSx) ** 2 + (s.y - prevSy) ** 2)
            prevSx = s.x; prevSy = s.y
        }

        const avgSpacing = this.getSpacingForPressure((p1p + p2p) / 2)
        const steps = Math.max(4, Math.ceil(arcLen / (avgSpacing * 0.25)))

        let prevX = p1x, prevY = p1y, prevP = p1p, prevV = v1, prevBorn = born1

        for (let i = 1; i <= steps; i++) {
            const u = i / steps
            const pt = centripetalCR(u, p0x, p0y, p0p, p1x, p1y, p1p, p2x, p2y, p2p, p3x, p3y, p3p, t0, t1, t2, t3)
            // Position follows the spline; pressure, velocity and birth ramp
            // linearly. A splined raw pressure overshoots on a fast flick and
            // stamps oversized dabs.
            const pAtU = p1p + (p2p - p1p) * u
            const vAtU = v1 + (v2 - v1) * u
            const bornAtU = born1 + (born2 - born1) * u

            this.interpolateLinear(prevX, prevY, prevP, pt.x, pt.y, pAtU, prevV, vAtU, prevBorn, bornAtU)

            prevX = pt.x
            prevY = pt.y
            prevP = pAtU
            prevV = vAtU
            prevBorn = bornAtU
        }
    }
}
