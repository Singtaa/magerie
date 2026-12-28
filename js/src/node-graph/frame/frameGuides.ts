// A Frame's ruler guides (VectorFrameParams.guides): Frame-local lines stored
// on the Frame, one param write per edit. Pure.

import type { GraphNode } from "../../graph-model"
import type { FrameGuide } from "../../node-types"
import { frameSnapPrefs } from "./frameSnapPrefs"

export const GUIDE_COLOR = "#d42b1f" // eslint-disable-line magerie/no-raw-hex-colors -- guide colour is theme-independent, as in Figma

/** Where a guide lands: whole Frame units when the Frame snaps to them. */
export function landGuideAt(frame: GraphNode, at: number): number {
    return frameSnapPrefs(frame).pixels ? Math.round(at) : at
}

/** The well-formed guides in a Frame's params, in order. */
export function readFrameGuides(params: unknown): FrameGuide[] {
    const list = (params as { guides?: unknown } | null | undefined)?.guides
    if (!Array.isArray(list)) return []
    return list.filter((g): g is FrameGuide => {
        const q = g as Partial<FrameGuide> | null
        return !!q && typeof q.id === "string" && (q.axis === "x" || q.axis === "y") && Number.isFinite(q.at)
    })
}

export function addFrameGuide<P extends object>(params: P, guide: FrameGuide): P {
    return { ...params, guides: [...readFrameGuides(params), guide] }
}

export function moveFrameGuide<P extends object>(params: P, id: string, at: number): P {
    return { ...params, guides: readFrameGuides(params).map(g => (g.id === id ? { ...g, at } : g)) }
}

/** The last guide gone drops the key, so the Frame's params read as before. */
export function removeFrameGuide<P extends object>(params: P, id: string): P {
    const rest = readFrameGuides(params).filter(g => g.id !== id)
    if (rest.length > 0) return { ...params, guides: rest }
    const { guides: _gone, ...others } = params as P & { guides?: unknown }
    return others as P
}
