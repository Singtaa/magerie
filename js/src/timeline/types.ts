// The shared timeline's public types (docs/design/shared-timeline.md).

import type { ReactNode } from "react"
import type { KeyBandAction, KeyBandKeyRef, KeyBandRowSpec } from "../magerie"

export type TimelineKeyRef = KeyBandKeyRef
export type TimelineBandAction = KeyBandAction
export type TimelineRowSpec = KeyBandRowSpec

/** One track row's keys: three arrays of one length, sorted by frame. */
export interface TimelineRowKeys {
    frames: Float32Array
    /** 0 linear, 1 smooth, 2 hold. */
    eases: Uint8Array
    /** Bit 0 selected, bit 1 locked, bit 2 derived. */
    flags: Uint8Array
}

/** A row of the timeline: its band row plus what the rows column shows. */
export interface TimelineRow extends TimelineRowSpec {
    label: string
    /** on: a key at the playhead; off: keyable, none there; absent: no mark. */
    keyMark?: "on" | "off"
    /** A blocks row's blocks (the Scene's clips and effects). */
    blocks?: TimelineBlock[]
    /** A press on the name picks the row (the pick action). */
    pickable?: boolean
    /** The picked row (what a drag elsewhere keys): drawn highlighted. */
    picked?: boolean
    /** The row's own controls, between the name and the key mark (a layer's weight and mute). */
    accessory?: ReactNode
}

export interface TimelineBlock {
    from: number
    to: number
    label: string
    kind: "clip" | "effect"
    /** Frames inside the block marked by a line (a clip's release). */
    marks?: number[]
}

/** A named frame on the ruler. */
export interface TimelineFlag {
    name: string
    frame: number
}

export type TimelineTransport = "start" | "back" | "play" | "forward" | "loop"

/** Everything the timeline sends (docs/design/shared-timeline.md 4). */
export type TimelineAction =
    | TimelineBandAction
    | { type: "scrub"; frame: number; phase: "live" | "commit" }
    | { type: "fold"; row: string; folded: boolean }
    | { type: "key"; row: string }
    | { type: "pick"; row: string }
    | { type: "transport"; do: TimelineTransport }
