// The shared timeline's key band: a column of rows' keys drawn natively by
// KeyBandElement from typed arrays. Each row's arrays upload when that row's
// arrays change (by identity), so a new key re-uploads one row.

import React, { useLayoutEffect, useRef } from "react"
import type { ViewStyle, StyleProp } from "../styles"
import type { SharedValue } from "../animation"
import type { KeyBandElement } from "../magerie"
import { useColors } from "../theme"
import type { TimelineBandAction, TimelineRowKeys, TimelineRowSpec } from "./types"

export interface KeyBandProps {
    rows: TimelineRowSpec[]
    /** Track rows' keys by row id; a row with none here draws none. */
    keys: Record<string, TimelineRowKeys | undefined>
    /** The frames at the left and right edges, and the playhead: numbers, or shared values moved natively. */
    first: number | SharedValue<number>
    last: number | SharedValue<number>
    playhead: number | SharedValue<number>
    rowHeight?: number
    scrollY?: number
    /** Frames map inside this inset on both sides (px), so an end key draws whole. */
    padX?: number
    onAction?: (action: TimelineBandAction) => void
    style?: StyleProp<ViewStyle>
    testID?: string
}

/** Key flag bits (TimelineRowKeys.flags). */
export const KeyFlag = { Selected: 1, Locked: 2, Derived: 4 } as const

const EMPTY = { frames: new Float32Array(0), eases: new Uint8Array(0), flags: new Uint8Array(0) }

/** `#rrggbb` at an alpha; any other colour as it is. */
function withAlpha(color: string, alpha: number): string {
    if (/^#[0-9a-fA-F]{6}$/.test(color)) return color + Math.round(alpha * 255).toString(16).padStart(2, "0")
    return color
}

export function KeyBand({ rows, keys, first, last, playhead, rowHeight = 22, scrollY = 0, padX = 0, onAction, style, testID }: KeyBandProps) {
    const colors = useColors()
    const ref = useRef<KeyBandElement | null>(null)
    const uploaded = useRef(new Map<string, TimelineRowKeys>())

    // After the rows (props apply before layout effects): each track row whose arrays changed.
    useLayoutEffect(() => {
        const band = ref.current
        if (!band) return
        const seen = new Set<string>()
        // Row ids are unique: keys go to the first row of an id, so a group and
        // its track sharing one ("head") leave the track, and the group's union, empty.
        const ids = new Set<string>()
        for (const row of rows) {
            if (ids.has(row.id)) console.warn(`[timeline] row id "${row.id}" is used twice: ids must be unique (keys go to the first)`)
            ids.add(row.id)
        }
        for (const row of rows) {
            if (row.kind !== "track") continue
            seen.add(row.id)
            const k = keys[row.id] ?? EMPTY
            if (uploaded.current.get(row.id) === k) continue
            band.setKeys(row.id, k.frames, k.eases, k.flags)
            uploaded.current.set(row.id, k)
        }
        for (const id of [...uploaded.current.keys()]) if (!seen.has(id)) uploaded.current.delete(id)
    }, [rows, keys])

    const num = (v: number | SharedValue<number>) => (typeof v === "number" ? v : 0)
    const id = (v: number | SharedValue<number>) => (typeof v === "number" ? -1 : v.id)
    return (
        <magerie-keyband
            ref={ref}
            rows={rows}
            view={[num(first), num(last), num(playhead)]}
            viewIds={[id(first), id(last), id(playhead)]}
            rowLayout={[rowHeight, scrollY, padX]}
            colors={[colors.text, colors.accent, colors.textSecondary, colors.backgroundSecondary, colors.accent, colors.border, withAlpha(colors.accent, 0.18)]}
            onAction={onAction ?? null}
            style={style}
            testID={testID}
        />
    )
}
