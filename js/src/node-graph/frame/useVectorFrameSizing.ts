// The Frame's corner Scale gesture (frame + members together, output
// resolution kept), its preview, and the Output rows. Each keeps NodeGraph's
// LOCAL mirrors in step with the action it emits, and the scale takes the SAME
// plan the reducer applies so the two never drift.

import { useCallback } from "react"
import type { Dispatch, MutableRefObject, SetStateAction } from "react"
import type { GraphNode, VectorPath, VectorGroup, FrameImageElement, TextObject, Connection } from "../../graph-model"
import type { NodeGraphAction } from "../types"
import { NODE_WIDTH, NODE_HEIGHT } from "../types"
import type { NodeLiveRect } from "../interactionStore"
import { planFrameScale } from "./vectorFrameScale"
import type { FrameScaleAnchor } from "./vectorFrameScale"
import type { FrameDragOffsets } from "./types"


export interface UseVectorFrameSizingOptions {
    latestNodesRef: MutableRefObject<GraphNode[]>
    latestConnectionsRef: MutableRefObject<Connection[]>
    vectorPathsRef: MutableRefObject<VectorPath[]>
    frameImagesRef: MutableRefObject<FrameImageElement[]>
    textsRef: MutableRefObject<TextObject[]>
    vectorGroupsRef: MutableRefObject<VectorGroup[]>
    setNodes: Dispatch<SetStateAction<GraphNode[]>>
    setVectorPaths: Dispatch<SetStateAction<VectorPath[]>>
    setFrameImages: Dispatch<SetStateAction<FrameImageElement[]>>
    setTexts: Dispatch<SetStateAction<TextObject[]>>
    setVectorGroups: Dispatch<SetStateAction<VectorGroup[]>>
    setFrameDragOffsets: Dispatch<SetStateAction<FrameDragOffsets>>
    bumpVectorFrameMembership: () => void
    emitAction: (action: NodeGraphAction) => void
}

export function useVectorFrameSizing(o: UseVectorFrameSizingOptions) {
    const {
        latestNodesRef, latestConnectionsRef, vectorPathsRef, frameImagesRef, textsRef, vectorGroupsRef,
        setNodes, setVectorPaths, setFrameImages, setTexts, setVectorGroups, setFrameDragOffsets,
        bumpVectorFrameMembership, emitAction,
    } = o

    /** Local state only; the caller sends the action (a fit sends one for
     *  every node). Null when there was nothing to scale. */
    const applyFrameScaleLocal = useCallback((nodeId: string, scale: number, anchor: FrameScaleAnchor = "topLeft"): NodeLiveRect | null => {
        const plan = planFrameScale({
            nodes: latestNodesRef.current,
            connections: latestConnectionsRef.current,
            annotations: { strokes: [], paths: vectorPathsRef.current, images: frameImagesRef.current, texts: textsRef.current, groups: vectorGroupsRef.current },
        }, nodeId, scale, anchor)
        if (!plan) return null
        setNodes(prev => {
            const next = prev.map(n => (n.id === nodeId ? plan.node : n))
            latestNodesRef.current = next
            return next
        })
        if (plan.paths.length > 0) {
            const byId = new Map(plan.paths.map(p => [p.id, p]))
            setVectorPaths(prev => prev.map(p => byId.get(p.id) ?? p))
        }
        if (plan.images.length > 0) {
            const byId = new Map(plan.images.map(el => [el.id, el]))
            setFrameImages(prev => prev.map(el => byId.get(el.id) ?? el))
        }
        if (plan.texts.length > 0) {
            const byId = new Map(plan.texts.map(t => [t.id, t]))
            setTexts(prev => prev.map(t => byId.get(t.id) ?? t))
        }
        // Masks and rest transforms (#993): the reducer applies them too.
        if (plan.groups.length > 0) {
            const byId = new Map(plan.groups.map(g => [g.id, g]))
            setVectorGroups(prev => {
                const next = prev.map(g => byId.get(g.id) ?? g)
                vectorGroupsRef.current = next
                return next
            })
        }
        bumpVectorFrameMembership()
        const n = plan.node
        return { x: n.x, y: n.y, width: n.width ?? NODE_WIDTH, height: n.height ?? NODE_HEIGHT }
    }, [latestNodesRef, latestConnectionsRef, vectorPathsRef, frameImagesRef, textsRef, vectorGroupsRef, setNodes, setVectorPaths, setFrameImages, setTexts, setVectorGroups, bumpVectorFrameMembership])

    const handleScaleVectorFrame = useCallback((nodeId: string, scale: number, anchor: FrameScaleAnchor = "topLeft"): NodeLiveRect | null => {
        const rect = applyFrameScaleLocal(nodeId, scale, anchor)
        if (rect) emitAction({ type: "scaleVectorFrame", nodeId, scale, anchor })
        return rect
    }, [applyFrameScaleLocal, emitAction])

    /** About the frame origin until the commit; null clears. */
    const handleFrameScalePreview = useCallback((nodeId: string, scale: number | null) => {
        setFrameDragOffsets(prev => {
            const next = new Map(prev ?? [])
            const frame = latestNodesRef.current.find(n => n.id === nodeId)
            if (scale === null || Math.abs(scale - 1) < 1e-9 || !frame) next.delete(nodeId)
            else next.set(nodeId, { dx: 0, dy: 0, scale, ox: frame.x, oy: frame.y })
            return next.size === 0 ? null : next
        })
    }, [latestNodesRef, setFrameDragOffsets])

    const handleSetVectorFrameOutputSize = useCallback((nodeId: string, outputWidth: number, outputHeight: number) => {
        const ow = Math.max(1, Math.round(outputWidth))
        const oh = Math.max(1, Math.round(outputHeight))
        setNodes(prev => {
            const next = prev.map(n => {
                if (n.id !== nodeId) return n
                const params = (n.params ?? {}) as Record<string, unknown>
                return { ...n, params: { ...params, outputWidth: ow, outputHeight: oh } }
            })
            latestNodesRef.current = next
            return next
        })
        emitAction({ type: "setVectorFrameOutputSize", nodeId, outputWidth: ow, outputHeight: oh })
    }, [latestNodesRef, setNodes, emitAction])

    return { handleScaleVectorFrame, applyFrameScaleLocal, handleFrameScalePreview, handleSetVectorFrameOutputSize }
}
