// magerie.stroke.Coordinator (src/core/stroke/StrokeCoordinator.h) behind the
// JS class's surface. The facade keeps the parts that must stay JS to be
// byte-exact: the stroke
// id's Rng seed (hashStrokeId reads UTF-16 code units; generateStrokeId runs
// exactly when the JS engine would run it: only when no id is given, and only
// when the stroke actually begins) and the default clock (Date.now, JS's own).
// Everything else is passed through untouched: the settings object as given,
// and `undefined` wherever the JS engine distinguishes it.

import type { BrushSettings, DabCallback, DeviceClass, StrokeCoordinatorLike, StrokeDabRouterSource } from "./types"
import type { MagerieStrokeCoordinator, MagerieStrokeDabSink } from "../magerie-stroke-coordinator"
import { StrokeCoordinator } from "./StrokeCoordinator"
import { hashStrokeId, generateStrokeId } from "./version"
import { isStrokeRouteB } from "./routeB"
import { NATIVE_STROKE_ENGINE_DEFAULT } from "./strokeEngineDefault"
import { registerSuiteGlobal } from "../utils"

let nativeCoordinator = NATIVE_STROKE_ENGINE_DEFAULT

/** Read at construction, so an in-flight stroke keeps its engine. */
export function setNativeStrokeCoordinator(on: boolean): void {
    nativeCoordinator = on
}

registerSuiteGlobal("native stroke coordinator", {
    capture: () => nativeCoordinator,
    restore: startup => { nativeCoordinator = startup },
})

export function isNativeStrokeCoordinator(): boolean {
    return nativeCoordinator
}

export function hasNativeStrokeCoordinator(): boolean {
    return typeof magerie.stroke?.Coordinator === "function"
}

/** With `router` routing the stroke, the native coordinator hands its dabs
 *  to the router in C++ (no JS per dab) instead of `onDab`. */
export function createStrokeCoordinator(onDab: DabCallback, onBeforeRestamp?: () => void, clock?: () => number, router?: StrokeDabRouterSource): StrokeCoordinatorLike {
    if (nativeCoordinator && hasNativeStrokeCoordinator()) {
        const handle = router?.handle()
        return handle ? new NativeStrokeCoordinator(handle, onBeforeRestamp, clock, () => router!.syncContext()) : new NativeStrokeCoordinator(onDab, onBeforeRestamp, clock)
    }
    return new StrokeCoordinator(onDab, onBeforeRestamp, clock)
}

export class NativeStrokeCoordinator implements StrokeCoordinatorLike {
    private readonly native: MagerieStrokeCoordinator
    private readonly syncContext: (() => void) | undefined

    /** `sink`: a DabCallback, or a native router handle that keeps dabs in
     *  C++. With a router, `syncContext` runs before every entry point that
     *  can emit, so the router sees the current context first. */
    constructor(sink: MagerieStrokeDabSink, onBeforeRestamp?: () => void, clock?: () => number, syncContext?: () => void) {
        const Coordinator = magerie.stroke?.Coordinator
        if (!Coordinator) throw new Error("NativeStrokeCoordinator: magerie.stroke.Coordinator is not in this build")
        this.native = new Coordinator(sink, onBeforeRestamp, clock ?? Date.now)
        this.syncContext = typeof sink === "function" ? undefined : syncContext
    }

    get deviceClass(): DeviceClass {
        return this.native.deviceClass
    }

    get isActive(): boolean {
        return this.native.isActive
    }

    get isSettling(): boolean {
        return this.native.isSettling
    }

    get catchupBufferLength(): number {
        return this.native.catchupBufferLength
    }

    suppressEndTaper(): void {
        this.syncContext?.()  // emits under route B (it drains the release queue)
        this.native.suppressEndTaper()
    }

    setCatchupEnabled(enabled: boolean): void {
        this.native.setCatchupEnabled(enabled)
    }

    setSettleEnabled(enabled: boolean): void {
        this.native.setSettleEnabled(enabled)
    }

    beginStroke(x: number, y: number, pressure: number, settings: BrushSettings, strokeId?: string, time?: number, tiltX: number = 0, tiltY: number = 0, deviceClass: DeviceClass = "pen"): void {
        // JS returns before drawing a stroke id when a stroke is in flight.
        if (this.native.isActive) return
        this.syncContext?.()
        this.native.beginStroke(x, y, pressure, settings, hashStrokeId(strokeId ?? generateStrokeId()), time, tiltX, tiltY, deviceClass, isStrokeRouteB())
    }

    strokeTo(x: number, y: number, pressure: number, time?: number, tiltX?: number, tiltY?: number, sampleTime?: number): void {
        this.syncContext?.()
        this.native.strokeTo(x, y, pressure, time, tiltX, tiltY, sampleTime)
    }

    endStroke(): void {
        this.syncContext?.()
        this.native.endStroke()
    }

    tickCatchup(nowMs: number): void {
        this.syncContext?.()
        this.native.tickCatchup(nowMs)
    }

    settleTick(nowMs: number): boolean {
        this.syncContext?.()
        return this.native.settleTick(nowMs)
    }

    finishSettle(): void {
        this.syncContext?.()
        this.native.finishSettle()
    }
}
