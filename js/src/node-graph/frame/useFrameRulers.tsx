// The rulers (Shift+R), the Frames' guides and the pixel grid (Cmd+'), the
// layers FrameMemberLayers and FrameRulerLayer mount. Each guide edit is one "guides" param
// write, so one undo entry; the last guide removed writes undefined, so the
// key drops.

import React, { useMemo, useRef } from "react"
import type { SharedValue } from "../../animation"
import type { GraphNode } from "../../graph-model"
import type { FrameGuide } from "../../node-types"
import { addFrameGuide, moveFrameGuide, removeFrameGuide } from "./frameGuides"
import { FrameGuidesLayer } from "./FrameGuidesLayer"
import { FrameRulers } from "./FrameRulers"
import { FramePixelGridLayer } from "./FramePixelGrid"
import type { BoardAids, FrameSnapApi } from "./types"

export interface UseFrameRulersInputs {
    boardAids: BoardAids | undefined
    nodes: readonly GraphNode[] | undefined
    onParamChange: ((nodeId: string, key: string, value: unknown) => void) | undefined
    topInset: number
    /** The pointer tool: guides take presses. */
    interactive: boolean
    screenToWorld: (sx: number, sy: number) => { x: number; y: number }
    viewportX: SharedValue<number>
    viewportY: SharedValue<number>
    viewportScale: SharedValue<number>
    subscribeScale: (listener: () => void) => () => void
    frameDragOffsets?: Map<string, { dx: number; dy: number; scale?: number }> | null
    /** The rulers label in the selection's Frame units and light its extent. */
    frameSnap?: FrameSnapApi
}

export function useFrameRulers(i: UseFrameRulersInputs): { pixelGridLayer: React.ReactNode; guidesLayer: React.ReactNode; rulers: React.ReactNode } {
    const { onParamChange } = i
    const frames = useMemo(() => (i.nodes ?? []).filter(n => n.type === "vectorFrame"), [i.nodes])
    // A write reads the Frame's params at the time of the edit.
    const framesRef = useRef(frames)
    framesRef.current = frames
    const edits = useMemo(() => {
        const write = (frameId: string, edit: (params: object) => { guides?: FrameGuide[] }) => {
            const frame = framesRef.current.find(n => n.id === frameId)
            if (frame) onParamChange?.(frameId, "guides", edit(frame.params ?? {}).guides)
        }
        return {
            add: (frameId: string, guide: FrameGuide) => write(frameId, p => addFrameGuide(p, guide)),
            move: (frameId: string, guideId: string, at: number) => write(frameId, p => moveFrameGuide(p, guideId, at)),
            remove: (frameId: string, guideId: string) => write(frameId, p => removeFrameGuide(p, guideId)),
        }
    }, [onParamChange])
    const pixelGridLayer = i.boardAids?.pixelGrid ? (
        <FramePixelGridLayer frames={frames} viewportX={i.viewportX} viewportY={i.viewportY} viewportScale={i.viewportScale} frameDragOffsets={i.frameDragOffsets} />
    ) : null
    if (!i.boardAids?.rulers) return { pixelGridLayer, guidesLayer: null, rulers: null }
    return {
        pixelGridLayer,
        guidesLayer: (
            <FrameGuidesLayer
                frames={frames}
                viewportX={i.viewportX}
                viewportY={i.viewportY}
                viewportScale={i.viewportScale}
                subscribeScale={i.subscribeScale}
                frameDragOffsets={i.frameDragOffsets}
                interactive={i.interactive}
                onMoveGuide={edits.move}
                onRemoveGuide={edits.remove}
            />
        ),
        rulers: (
            <FrameRulers
                frames={frames}
                viewportX={i.viewportX}
                viewportY={i.viewportY}
                viewportScale={i.viewportScale}
                ruled={i.frameSnap?.selectionBox() ?? null}
                topInset={i.topInset}
                screenToWorld={i.screenToWorld}
                onAddGuide={edits.add}
            />
        ),
    }
}
