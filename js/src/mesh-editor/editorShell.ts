// The 3D editors' shared shell (docs/design/3d-mesh.md 9.2): the backdrop,
// the stage, and the way in and out, the viewport growing from the node's
// picture on the board to the window and shrinking back. The Mesh editor and
// the Skeleton editor (docs/design/3d-rigging-plan.md section 2) both use it,
// so they open, leave and look alike.

import { useCallback, useEffect, useState } from "react"
import type { LayoutEvent, TransitionValue } from "../styles"
import type { EditorKind } from "./types"

// eslint-disable-next-line magerie/no-raw-hex-colors -- the 3D editor's backdrop (9.3): dark, lighter toward the horizon; no theme token for a 3D sky
export const BACKDROP = { type: "linear" as const, angle: 90, colors: ["#1d1f22", "#33353a"] as [string, string] }

// The way in and out (9.2): the viewport grows from the node's preview to
// the window while the backdrop fades in over the board, and shrinks back
// into the node on leaving. Native transitions run it, no commit per frame.
export const MESH_EDITOR_MOTION_MS = 280
export const MOTION: TransitionValue = `transform ${MESH_EDITOR_MOTION_MS}ms ease-out, width ${MESH_EDITOR_MOTION_MS}ms ease-out, height ${MESH_EDITOR_MOTION_MS}ms ease-out`
export const FADE: TransitionValue = `opacity ${MESH_EDITOR_MOTION_MS}ms ease-out`
export const FILL = { position: "absolute" as const, left: 0, top: 0, right: 0, bottom: 0 }

/** Over everything in the editor, taking the pointer only where the laser does. */
export const LASER_LAYER = { ...FILL, pointerEvents: "box-none" as const }

export interface Box { x: number; y: number; width: number; height: number }

// The UV Editor beside the 3D view: each half the window, a 1px line between.
// The 3D view's width is always set: a size dropped for right: 0 keeps the half.
export const LEFT_HALF = { position: "absolute" as const, left: 0, top: 0, bottom: 0, width: "50%" as const }
export const WHOLE = { position: "absolute" as const, left: 0, top: 0, bottom: 0, width: "100%" as const }
export const RIGHT_HALF = { position: "absolute" as const, right: 0, top: 0, bottom: 0, width: "50%" as const }
export const DIVIDER = { position: "absolute" as const, left: "50%" as const, top: 0, bottom: 0, width: 1, pointerEvents: "none" as const }

/** The testID of the node's picture on the board: a Mesh node's preview, a
 *  Skeleton node's figure. */
function previewTestId(kind: EditorKind, nodeId: string): string {
    return kind === "skeleton" ? `skeleton-preview-${nodeId}` : `mesh-preview-${nodeId}`
}

/** The node's picture on screen, where the editor grows from and shrinks to;
 *  null when the board does not show it (the editor then fades alone). The
 *  editor covers the window from its top left, so screen is its own space. */
export function previewBox(kind: EditorKind, nodeId: string): Box | null {
    const r = magerie.findElementByTestId(previewTestId(kind, nodeId))?.getScreenRect()
    return r && r.width > 0 && r.height > 0 ? { x: r.x, y: r.y, width: r.width, height: r.height } : null
}

/** The stage's style at a box (moving) or filling the window (still). */
export function stageStyle(at: Box | null, moving: boolean) {
    if (!at) return { ...FILL, overflow: "hidden" as const }
    return {
        position: "absolute" as const, left: 0, top: 0, width: at.width, height: at.height, overflow: "hidden" as const,
        transform: [{ translateX: at.x }, { translateY: at.y }],
        ...(moving ? { transition: MOTION } : {}),
    }
}

/** Growing (from the node's box to the window), then still (the window's
 *  size, following a resize through onLayout, with no transition). */
export function useOpening(kind: EditorKind, nodeId: string) {
    const [from] = useState(() => previewBox(kind, nodeId))
    const [area, setArea] = useState<Box | null>(null)
    const [phase, setPhase] = useState<"start" | "growing" | "still">(from ? "start" : "still")
    const onLayout = useCallback(({ width, height }: LayoutEvent) => {
        setArea(prev => prev && prev.width === width && prev.height === height ? prev : { x: 0, y: 0, width, height })
    }, [])
    useEffect(() => {
        if (phase !== "start" || !area) return
        setPhase("growing")
    }, [phase, area])
    useEffect(() => {
        if (phase !== "growing") return
        const done = setTimeout(() => setPhase("still"), MESH_EDITOR_MOTION_MS + 20)
        return () => clearTimeout(done)
    }, [phase])
    // Still is the window's size in numbers too, not right and bottom: a
    // dropped size cuts a running size transition, and the timer that ends
    // the growing may run ahead of the native clock on a slow frame.
    const stage = stageStyle(phase === "start" ? from : area, phase === "growing")
    return { onLayout, stage, shown: phase !== "start", moving: phase !== "still" }
}
