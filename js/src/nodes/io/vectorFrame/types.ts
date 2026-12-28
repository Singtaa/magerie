// nodes/io/vectorFrame: the module's public types (#926 A8).

import type { EllipseArc } from "../../../vector"
import type { VectorRasterGradientSpec } from "../../../pipeline"

/**
 * Injected (transient, engine-only) into the pipeline params by the
 * graph→pipeline sync. Anchors are FRAME-LOCAL, so execute() draws them in the
 * frame's WxH space. A subset of VectorPath, kept local so the executor needs
 * no graph-model dependency.
 */
export interface FrameMemberAnchor { x: number; y: number; inDx: number; inDy: number; outDx: number; outDy: number }
export interface FrameMember {
    /** Keys the member to its state overrides. */
    id?: string
    anchors: FrameMemberAnchor[]
    closed: boolean
    /** A path's rest rotation (VectorPath.rotation): radians about the centre
     *  of its base anchors' box, composed UNDER the state TRS. */
    rotation?: number
    /** An ellipse's arc (VectorPath.arc): an arc key's pose is made from it. */
    arc?: EllipseArc
    image?: {
        rect: { x: number; y: number; width: number; height: number }
        /** Radians about the rect centre, composed UNDER the state TRS. */
        rotation?: number
        /** Mirrored in its own x, under `rotation`. */
        flipX?: boolean
        assetRef?: string
        sourceNodeId?: string
    }
    /** Rigid TRS + opacity only (no glyph-level morphing). */
    text?: {
        x: number
        y: number
        content: string
        fontFamily: string
        fontSize: number
        color: string
        fontWeight?: number
        italic?: boolean
        align?: "left" | "center" | "right"
        maxWidth?: number
        /** Degrees about the block's top-left, composed UNDER the state TRS. */
        rotation?: number
        /** Mirrored in its own x about the origin, under `rotation`. */
        flipX?: boolean
    }
    /** Frame-local bbox centre: the enter/exit preset pivot. */
    pivot?: { x: number; y: number }
    /** The BASE bbox a gradient spans, so a trim or morph does not slide the
     *  ramp. */
    bounds?: { x: number; y: number; width: number; height: number }
    /** 0..1, absent = 1. State opacity arrives via the resolved render state. */
    opacity?: number
    style: {
        fill: string
        fillRule?: "nonzero" | "evenodd"
        stroke: string
        strokeWidth: number
        strokeCap?: "butt" | "round" | "square"
        strokeJoin?: "miter" | "round" | "bevel"
        strokeDasharray?: number[]
        /** Line-end heads (#847), in the stroke's paint. */
        startMarker?: "arrow" | "triangle" | "dot"
        endMarker?: "arrow" | "triangle" | "dot"
        /** Present = the colour beside it is a FLATTENED stand-in and the native
         *  raster draws the ramp. The sync resolves `VectorPaint` into this so
         *  the executor needs no graph-model dependency. The canvas2d fallback
         *  paints the flat colour. */
        fillGradient?: VectorRasterGradientSpec
        strokeGradient?: VectorRasterGradientSpec
    }
    /** From the member's ancestor groups, outermost first. Adjacent members
     *  sharing `maskGroupId` composite into one texture, clipped together. */
    masks?: FrameMemberMask[]
    maskGroupId?: string
    /** Canvas composite op; absent or "source-over" = normal. Resolved from
     *  `blendMode` by the sync (no graph-model dependency here).
     *
     *  Anything else makes the member its OWN paint segment: it has to see the
     *  frame underneath, which a batched run cannot give it. */
    blendComposite?: string
    /** Ancestor groups, outermost first (#993): the chain this member draws
     *  through. Absent when every group in the Frame is a folder. */
    groups?: FrameMemberGroup[]
}

/** One ancestor group: its rest transform (Frame-local) and its own masks'
 *  ids. */
export interface FrameMemberGroup {
    id: string
    transform?: { pivot: { x: number; y: number }; translate: { x: number; y: number }; scale: { x: number; y: number }; rotation: number; opacity: number }
    masks?: string[]
}

/** graph-model's `VectorMask` with frame-local anchors. */
export interface FrameMemberMask {
    id: string
    anchors: FrameMemberAnchor[]
    closed: boolean
    mode: "add" | "subtract" | "intersect" | "lighten" | "darken" | "difference"
    inverted?: boolean
    opacity?: number
}
