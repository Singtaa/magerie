// Lottie import (K-P2, #633) - shape file. See README.md.
//
// A Lottie / dotLottie file becomes a Frame's members (paths + groups) plus
// Keyframes tracks (docs/frame-keyframes-design.md § 6). Everything the v1
// channel set cannot hold is COUNTED in the stats and surfaced by the drop
// toast (the SVG importer's contract), and the Frame still lands.

import type { VectorPath, VectorGroup, VectorAnchor, VectorGroupTransform, VectorPathStyle } from "../graph-model"
import type { MemberKeyTracks } from "../node-types"
import type { EllipseArc } from "../vector"

export interface LottieImportOptions {
    /** Mints every path + group id (the caller owns id policy: generateGuid). */
    newId: () => string
    /** Owning frame node id. Undefined = wild board paths; groups and
     *  tracks are then dropped (VectorGroup and tracks require a frame). */
    frameId?: string
    /** Longest side allowed, Lottie px. Larger compositions are scaled down
     *  uniformly (geometry, stroke widths, track translates + pivots).
     *  Default 4096. */
    maxSide?: number
}

export interface LottieImportStats {
    layers: number
    /** Geometry shapes that became paths. */
    paths: number
    groups: number
    /** Animated property channels that became tracks. */
    keyedChannels: number
    /** Position keys with spatial tangents, replaced by sampled sub-keys. */
    sampledSpatial: number
    /** Paints replaced by a flat colour (gradient fills / strokes). */
    flattenedPaints: number
    /** Layer masks imported onto the layer's group (#637 P6a). */
    masks: number
    /** Paths that merged several contours under one paint (#637): what makes a
     *  letter's hole a hole rather than a second filled shape. */
    compoundPaths: number
    /** Unsupported features skipped, by name (mask, matte, trim, repeater,
     *  merge, roundCorners, text, image, effect, expression, timeRemap,
     *  animatedShape, animatedColor, animatedGroupTransform, skew). */
    skipped: Record<string, number>
}

export interface LottieImportResult {
    /** Composition size, Lottie px (after any maxSide scale). */
    width: number
    height: number
    fps: number
    /** Seconds, (op - ip) / fr. */
    duration: number
    /** World-space members with the composition's (0,0) at the world origin. */
    paths: VectorPath[]
    groups: VectorGroup[]
    /** Frame-local tracks (translate + pivot in the same px space as paths). */
    tracks: Record<string, MemberKeyTracks>
    stats: LottieImportStats
    /** True when something was dropped or approximated - the toast says so. */
    lossy: boolean
}

/** The raw animation JSON (bodymovin schema). Only the fields read here. */
export interface LottieAnimation {
    v?: string
    fr: number
    ip: number
    op: number
    w: number
    h: number
    nm?: string
    assets?: LottieAsset[]
    layers: LottieLayer[]
}

export interface LottieAsset {
    id: string
    layers?: LottieLayer[]
    /** Image assets (p / u / w / h) are skipped in v1. */
    p?: string
}

export interface LottieProperty<V = number | number[]> {
    a?: 0 | 1
    k: V | LottieKeyframe<V>[]
    /** Split position: x / y as separate properties. */
    s?: boolean
    x?: LottieProperty<number>
    y?: LottieProperty<number>
}

export interface LottieKeyframe<V = number | number[]> {
    t: number
    /** Exporters wrap scalar and bezier values in a one-element array. */
    s?: V | V[] | number[]
    /** Legacy end value (older exporters). */
    e?: V | V[] | number[]
    i?: { x: number | number[]; y: number | number[] }
    o?: { x: number | number[]; y: number | number[] }
    h?: 0 | 1
    /** Spatial tangents (position only). */
    ti?: number[]
    to?: number[]
}

export interface LottieTransform {
    a?: LottieProperty
    p?: LottieProperty
    s?: LottieProperty
    r?: LottieProperty<number>
    o?: LottieProperty<number>
    sk?: LottieProperty<number>
    sa?: LottieProperty<number>
}

export interface LottieLayer {
    ty: number
    ind?: number
    parent?: number
    nm?: string
    hd?: boolean
    ip: number
    op: number
    st?: number
    sr?: number
    ks: LottieTransform
    /** Shape layer. */
    shapes?: LottieShape[]
    /** Precomp / image asset reference. */
    refId?: string
    w?: number
    h?: number
    /** Time remap (precomp). */
    tm?: LottieProperty<number>
    /** Solid colour + size. */
    sc?: string
    sw?: number
    sh?: number
    masksProperties?: unknown[]
    tt?: number
    ef?: unknown[]
}

export interface LottieBezier {
    c?: boolean
    v: number[][]
    i: number[][]
    o: number[][]
}

export interface LottieShape {
    ty: string
    nm?: string
    hd?: boolean
    /** Group. */
    it?: LottieShape[]
    /** Path. */
    ks?: LottieProperty<LottieBezier>
    /** Rect / ellipse: position, size, roundness. */
    p?: LottieProperty
    s?: LottieProperty
    r?: LottieProperty<number> | number
    d?: number | LottieDash[]
    /** Trim end (tm), and the gradient END POINT (gf / gs) - a number there,
     *  a point here. `s` above is the gradient's start point. */
    e?: LottieProperty<number> | LottieProperty<number[]>
    /** Trim mode (tm): 1 = individually, 2 = simultaneously. */
    m?: number
    /** Polystar. */
    sy?: number
    pt?: LottieProperty<number>
    or?: LottieProperty<number>
    ir?: LottieProperty<number>
    os?: LottieProperty<number>
    is?: LottieProperty<number>
    /** Fill / stroke. */
    c?: LottieProperty<number[]>
    o?: LottieProperty<number>
    w?: LottieProperty<number>
    lc?: number
    lj?: number
    ml?: number
    /** Gradient. */
    g?: { p: number; k: LottieProperty<number[]> }
    t?: number
    /** Group transform. */
    a?: LottieProperty
    sk?: LottieProperty<number>
    /** Fill rule on fills (r above is roundness on rects). */
}

export interface LottieDash {
    n: "o" | "d" | "g"
    v: LottieProperty<number>
}

/** A member in FRAME-LOCAL world units (what computeFrameMembers yields). */
export interface LottieExportMember {
    id: string
    label?: string
    anchors: VectorAnchor[]
    closed: boolean
    style: VectorPathStyle
    /** Frame-local bbox centre. */
    pivot?: { x: number; y: number }
    /** Non-vector members are counted, not exported. */
    kind?: "path" | "image" | "text"
    /** 0..1, absent = 1: the rest opacity (#998), under the track's. */
    opacity?: number
    /** The Frame group it sits in (#993). */
    parentId?: string
    /** A path's rest rotation (VectorPath.rotation): radians about its
     *  anchors' box centre, under the track's transform. */
    rotation?: number
    /** An ellipse's arc (VectorPath.arc), which its arc keys pose. */
    arc?: EllipseArc
}

/**
 * A Frame group (#993). One with a rest transform, or a track in `tracks`
 * under its id that moves, exports as a precomp (#995); any other is a
 * folder and flattens.
 */
export interface LottieExportGroup {
    id: string
    parentId?: string
    name?: string
    /** The rest transform, Frame-local: M(x) = R S (x - pivot) + pivot + translate. */
    transform?: VectorGroupTransform
    /** The pivot a track with no stored pivot turns about (groupAnimationPivots). */
    pivot?: { x: number; y: number }
}

export interface LottieExportInput {
    name: string
    /** Frame world size + pixels per world unit (output size / world size). */
    width: number
    height: number
    pixelsPerUnit: number
    fps: number
    /** Seconds; 0 = a still (one frame). */
    duration: number
    members: LottieExportMember[]
    /** Keyframes mode: the tracks (frame-local world units). */
    tracks?: Record<string, MemberKeyTracks>
    /** The Frame's groups (#993); their tracks are in `tracks` under their ids. */
    groups?: LottieExportGroup[]
}

export interface LottieExportStats {
    layers: number
    keyedChannels: number
    /** Visibility toggles past the first on/off pair (no Lottie channel). */
    approximatedVisibility: number
    /** Gradients whose geometry does not round-trip EXACTLY (#639 A5): Lottie
     *  projects isotropically onto `e - s`, while the model's ramp is
     *  evaluated in the paint box's UNIT SQUARE and then stretched to it. The
     *  two agree on a square box, and on a linear ramp whose angle is a
     *  multiple of 90 degrees; everywhere else the exported file is a near
     *  miss rather than a copy. Named, not silent. */
    approximatedGradients: number
    /** Translucent groups of two or more members (#995). The precomp
     *  carries the group's opacity: Magerie and lottie-web's canvas renderer
     *  multiply it down, a player that composites the precomp blends the
     *  members as one where they overlap. */
    groupOpacity: number
    skipped: Record<string, number>
}

export interface LottieExportResult {
    anim: LottieAnimation
    stats: LottieExportStats
    lossy: boolean
}

export interface ZipEntry {
    name: string
    method: number
    compressedSize: number
    uncompressedSize: number
    dataOffset: number
}
