// The stroke shapes (BrushSettings, Dab, ...) are the native contract's
// (magerie-stroke.d.ts) and BrushDefinition is node-types' (#926 A3); brush/
// re-exports them for its callers.
import type { BrushBlendMode, BrushPreviewBackdrop, BrushRenderingMode, RotationMode, CurvePoint, DynamicsMapping, BrushDynamics, DeviceClass, BrushSettings, Dab, WetDabTerms, DabCallback } from "../magerie"
import type { BrushDefinition } from "../node-types"
import type { BrushOverride } from "../settings"
export type { BrushBlendMode, BrushPreviewBackdrop, BrushRenderingMode, RotationMode, CurvePoint, DynamicsMapping, BrushDynamics, DeviceClass, BrushSettings, Dab, WetDabTerms, DabCallback } from "../magerie"
export type { BrushDefinition } from "../node-types"

/** The subset of magerie.gpu the brush uses. */
export type BrushGPU = Pick<
    NonNullable<typeof magerie.gpu>,
    | "createBlankTexture"
    | "clearTexture"
    | "brushStamp"
    | "brushStampTextured"
    | "brushStampBatch"
    | "brushStampTexturedBatch"
    | "brushSmudge"
    | "readbackTexture"
    | "copyTexture"
    | "applyWetEdges"
    | "applyBurntEdges"
    | "blurTexture"
    | "blendTextures"
    | "blendTexturesMasked"
    | "blendTexturesRegion"
    | "blitTexture"
    | "releaseTexture"
    | "hasTexture"
    | "loadImageFromFile"
>

/** Each normalized 0-1. tilt: 0 upright, 1 flat, gated by the brush's
 *  tiltAngle. */
export type DynamicsSource = "pressure" | "velocity" | "strokePosition" | "tilt"

export type DynamicsTarget = "size" | "opacity" | "flow"

/** Rows sharing a target multiply. Evaluated by dynamics.ts. */
export interface DynamicsRow extends DynamicsMapping {
    source: DynamicsSource
    target: DynamicsTarget
}

/** Brush settings as a live source (#912): readers call get() when they use
 *  them, a view that shows them subscribes. get() returns the same object
 *  until the settings change, so it is a valid useSyncExternalStore
 *  snapshot. */
export interface BrushSettingsSource {
    get(): BrushSettings
    subscribe(listener: () => void): () => void
}

/** A native dab router (usePainting's NativeDabRouter). `handle()` is null
 *  while the stroke doesn't route natively. Given to
 *  `createStrokeCoordinator`, a native coordinator hands its dabs to the
 *  router in C++ instead of the DabCallback. */
export interface StrokeDabRouterSource {
    handle(): object | null
    syncContext(): void
}

/** From MAGERIE_STROKE_ENGINE and MAGERIE_STROKE_ROUTE. */
export interface StrokeEngineDefaults {
    /** The coordinator, router and QuickShape replay switches. */
    native: boolean
    routeB: boolean
}

/** What callers use. Satisfied by the JS `StrokeCoordinator` and the native
 *  facade (`NativeStrokeCoordinator`); `createStrokeCoordinator` picks. */
export interface StrokeCoordinatorLike {
    readonly deviceClass: DeviceClass
    readonly isActive: boolean
    readonly isSettling: boolean
    readonly catchupBufferLength: number
    suppressEndTaper(): void
    setCatchupEnabled(enabled: boolean): void
    setSettleEnabled(enabled: boolean): void
    beginStroke(x: number, y: number, pressure: number, settings: BrushSettings, strokeId?: string, time?: number, tiltX?: number, tiltY?: number, deviceClass?: DeviceClass): void
    strokeTo(x: number, y: number, pressure: number, time?: number, tiltX?: number, tiltY?: number, sampleTime?: number): void
    endStroke(): void
    tickCatchup(nowMs: number): void
    settleTick(nowMs: number): boolean
    finishSettle(): void
}

export interface WritableBrushSettingsSource extends BrushSettingsSource {
    /** The same object again is a no-op; anything else tells every
     *  subscriber. */
    set(settings: BrushSettings): void
}

export interface BundledBrushAsset {
        label: string
    /** Repo-relative path, resolved by resolveShape/GrainTextureForNative's
     *  candidate ladder (dev CWD, test host, installed bundle). */
    path: string
}

/** [x0,y0,x1,y1,...] loops, implicitly closed; the dab quad spans
 *  [-0.5, 0.5]. */
export type ShapeOutline = Float32Array[]

/** A tip's footprint as shares of the dab quad. */
export interface ShapeFootprint {
    /** At least half opaque: the line a textured tip visibly lays (the
     *  kernel takes its raw alpha). */
    core: number
    /** Faintly there too (REACH_LEVEL): the core plus any halo or soft spread. */
    reach: number
}

export interface NodeLike {
    id: string
    type: string
    params?: Record<string, unknown>
    subgraph?: unknown
}

/** Which end of the range a `[` / `]` press ran into. */
export type BrushSizeLimit = "min" | "max"

/** Numbered so a repeat at the same end is a new event. */
export interface BrushSizeLimitHit {
    limit: BrushSizeLimit
    seq: number
}

export interface BrushPreferences {
    favorites: string[]
    /** Most recent first. */
    recents: string[]
    overrides: Record<string, BrushOverride>
    addFavorite: (presetId: string) => void
    removeFavorite: (presetId: string) => void
    isFavorite: (presetId: string) => boolean
    recordRecent: (presetId: string) => void
    saveOverride: (presetId: string, override: BrushOverride) => void
    getOverride: (presetId: string) => BrushOverride | undefined
}
