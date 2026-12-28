// A Frame's outline, painted ABOVE its members: a Frame is a container, so its
// chrome belongs in front. On the node slot it sat behind every vector member
// (they paint in the overlay stack above the whole world container), and the
// clip box's 1 px inset (FRAME_CLIP_INSET) loses to the 2 px selected border
// and does nothing for a non-clipping Frame.
//
// Each outline carries its node's zOrder as a native zIndex, like its slot, so
// raising a Frame raises its outline. The FILL stays on the slot (it must stay
// behind the members), as does the resize handle, which owns the gesture and
// straddles the corner so its outer half stays clear of the content.
//
// A dragged Frame's outline rides the slot's own drag transform, natively, so
// it moves with the body however the drag carries the members (a new, empty
// Frame has none). The border is screen-space (#1014): a hairline at any zoom,
// just outside the Frame, so it never covers the art's edge. The shadow / glow
// lives on the slot, behind the members, for the same reason.
//
// Beside each outline sits the Frame's chrome host: its title pill portals
// there (NodePanel), at the outline's z, so its own art never covers the pill
// or takes its presses, while a node above the Frame still does.

import * as React from "react"
import { createContext, memo, useCallback, useContext, useSyncExternalStore } from "react"
import { View } from "../../components"
import type { Element } from "../../magerie"
import type { SharedTransform } from "../../styles"
import { useColors, useNodeGraph } from "../../theme"
import { useNodeInteraction, frameChromeZIndex, type NodeInteractionStore } from "../interactionStore"
import { useValueChannel } from "./valueChannel"
import type { FrameDragOffsetsChannel } from "./types"

/** One Frame's world rect, as the board committed it. */
export interface FrameChromeRect {
    id: string
    x: number
    y: number
    width: number
    height: number
    /** Hidden nodes draw a dashed outline (and only while "show hidden" is on). */
    hidden?: boolean
}

/** Each Frame's chrome host element, by Frame id, once mounted. */
export interface FrameChromeHosts {
    get: (frameId: string) => Element | null
    set: (frameId: string, host: Element | null) => void
    subscribe: (listener: () => void) => () => void
}

export function createFrameChromeHosts(): FrameChromeHosts {
    const hosts = new Map<string, Element>()
    const listeners = new Set<() => void>()
    return {
        get: (id) => hosts.get(id) ?? null,
        set: (id, host) => {
            if ((hosts.get(id) ?? null) === host) return
            if (host) hosts.set(id, host)
            else hosts.delete(id)
            for (const l of [...listeners]) l()
        },
        subscribe: (l) => { listeners.add(l); return () => { listeners.delete(l) } },
    }
}

export const FrameChromeHostsContext = createContext<FrameChromeHosts | null>(null)

/** The Frame's chrome host; null outside a board or before it mounts. */
export function useFrameChromeHost(frameId: string): Element | null {
    const hosts = useContext(FrameChromeHostsContext)
    const subscribe = useCallback((l: () => void) => hosts ? hosts.subscribe(l) : () => {}, [hosts])
    return useSyncExternalStore(subscribe, () => hosts?.get(frameId) ?? null)
}

export interface FrameChromeLayerProps {
    frames: readonly FrameChromeRect[]
    store: NodeInteractionStore
    /** Live per-frame drag / scale preview, the channel the clip boxes ride.
     *  Only its corner Scale is read here: a drag's translate comes from
     *  `dragTransform`. */
    dragOffsets?: FrameDragOffsetsChannel
    /** The slot's drag transform (NodeGraph's `dragSharedTransform`): a
     *  dragged Frame's outline rides it, as its slot does. */
    dragTransform?: SharedTransform
    /** Hide UI (#848): only a selected Frame's outline, the selection's own. */
    selectedOnly?: boolean
}

/**
 * Renders as a FRAGMENT, on purpose: each outline has to be a direct child of
 * the world container for its zIndex to interleave with the node slots. A
 * wrapper View would make them a stacking group of their own and put every
 * outline back above every node.
 */
export const FrameChromeLayer = memo(function FrameChromeLayer({ frames, store, dragOffsets, dragTransform, selectedOnly = false }: FrameChromeLayerProps) {
    const frameDragOffsets = useValueChannel(dragOffsets, null)
    // Where each Frame's host registers (FrameBoardProvider's).
    const hosts = useContext(FrameChromeHostsContext) ?? undefined
    if (frames.length === 0) return null
    return (
        <>
            {frames.map(f => (
                <FrameChrome key={f.id} frame={f} store={store} hosts={hosts} scale={frameDragOffsets?.get(f.id)?.scale}
                    dragTransform={dragTransform} selectedOnly={selectedOnly} />
            ))}
        </>
    )
})

const FrameChrome = memo(function FrameChrome({ frame, store, hosts, scale, dragTransform, selectedOnly }: {
    frame: FrameChromeRect
    store: NodeInteractionStore
    hosts?: FrameChromeHosts
    /** The corner Scale preview's factor, about the frame origin. */
    scale?: number
    dragTransform?: SharedTransform
    selectedOnly: boolean
}) {
    const colors = useColors()
    const ng = useNodeGraph()
    // Per-node subscription: a selection change re-renders this one outline,
    // never NodeGraph or the other frames.
    const slice = useNodeInteraction(store, frame.id)
    const isSelected = slice.isSelected
    const isHidden = !!frame.hidden
    // An animated Alt+Shift+F lays the outline out at the live rect, as its
    // slot does, so the outline keeps its width.
    const live = scale !== undefined ? undefined : slice.liveRect
    const frameId = frame.id
    const onHost = useCallback((el: Element | null) => hosts?.set(frameId, el), [hosts, frameId])
    // A fragment, as the layer's: both must be children of the world container.
    return (
        <>
        {!(selectedOnly && !isSelected) && <View
            testID={`frame-chrome-${frame.id}`}
            sharedTransform={slice.isDragging ? dragTransform : undefined}
            style={{
                position: "absolute",
                left: live ? live.x : frame.x,
                top: live ? live.y : frame.y,
                width: live ? live.width : frame.width,
                height: live ? live.height : frame.height,
                borderWidth: isSelected ? ng.nodeBorderWidthSelected : (isHidden ? 1 : ng.nodeBorderWidth),
                borderScreenSpace: true,
                borderColor: isSelected ? colors.nodeSelected : (isHidden ? colors.textSecondary : colors.nodeBorder),
                borderStyle: isHidden && !isSelected ? "dashed" : undefined,
                // The corner Scale preview scales the box the same way the clip
                // box scales, about the frame origin.
                ...(scale !== undefined ? { transform: [{ scale }], transformOrigin: [0, 0] as [number, number] } : {}),
                pointerEvents: "none",
                zIndex: frameChromeZIndex(slice.zOrder),
            }}
        />}
        {hosts && React.createElement("magerie-box", {
            ref: onHost,
            // No testID: the layout audit reads a zero-size element with one
            // as collapsed.
            style: { position: "absolute", left: 0, top: 0, width: 0, height: 0, pointerEvents: "box-none", zIndex: frameChromeZIndex(slice.zOrder) },
        })}
        </>
    )
})
