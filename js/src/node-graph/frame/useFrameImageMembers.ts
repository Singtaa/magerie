// Frame raster members: the add, the alt-drop COPY (the source's current
// pixels baked into an embedded asset, so members are self-contained; both
// go to the store's imageDrop, where the Frame port's drops read them), and
// the member move under THE STATES RULE (base writes the rect; a non-base
// state writes its translate override from a gesture-start snapshot).

import { useCallback, useRef } from "react"
import type { Dispatch, MutableRefObject, SetStateAction } from "react"
import type { GraphNode, FrameImageElement } from "../../graph-model"
import type { VectorFrameParams } from "../../node-types"
import type { NodeGraphAction } from "../types"
import { compensateBaseMove } from "./frameStates"
import { memberEditTarget, translateMemberOverride, memberOverrideTransform, animationParamWrite } from "./frameAnimation"
import { memberDeltaToStored, type MemberChainSources } from "./frameMemberChain"
import type { ChangePhase } from "../../utils"
import type { DropAcrossFrames } from "./useFrameVectorEditing"
import type { FrameImageDrop, LiveMemberTransform } from "./types"

export interface UseFrameImageMembersOptions {
    emitAction: (action: NodeGraphAction) => void
    setFrameImages: Dispatch<SetStateAction<FrameImageElement[]>>
    frameImagesRef: MutableRefObject<FrameImageElement[]>
    /** The member store's imageDrop: written here once per render. */
    imageDrop: MutableRefObject<FrameImageDrop | null>
    latestNodesRef: MutableRefObject<GraphNode[]>
    getInDocTextureId: (nodeId: string) => string | null
    embedBuffer?: (data: ArrayBuffer, extension: string) => string | null
    /** A non-base drag publishes its WHOLE in-progress override here. */
    setLiveMemberTransform: Dispatch<SetStateAction<LiveMemberTransform | null>>
    /** In a 2+ member selection, the whole selection follows. */
    maybeGroupMove?: (kind: "path" | "image" | "text", leadId: string, pos: { x: number; y: number }, phase: ChangePhase) => boolean
    /** The board's elements, read at gesture time: a move inside a
     *  transformed group maps through its inverse chain (#993). */
    chainSources?: () => MemberChainSources
    /** A drag's release over another Frame joins it (#997), one entry. */
    dropAcrossFrames?: DropAcrossFrames
}

export interface UseFrameImageMembersResult {
    handleAddFrameImage: (element: FrameImageElement) => void
    handleFrameImageEdit: (elementId: string, x: number, y: number, phase: ChangePhase) => void
    handleRemoveFrameImage: (elementId: string) => void
}

export function useFrameImageMembers(options: UseFrameImageMembersOptions): UseFrameImageMembersResult {
    const { emitAction, setFrameImages, frameImagesRef, imageDrop, latestNodesRef, getInDocTextureId, embedBuffer, setLiveMemberTransform, maybeGroupMove } = options
    const dropRef = useRef(options.dropAcrossFrames)
    dropRef.current = options.dropAcrossFrames

    const handleAddFrameImage = useCallback((element: FrameImageElement) => {
        setFrameImages(prev => [...prev, element])
        emitAction({ type: "addFrameImage", element })
    }, [emitAction, setFrameImages])

    // Display texture -> PNG -> embedded asset; falls back to the node's own
    // embedded assetRef.
    const snapshot: FrameImageDrop["snapshot"] = sourceId => {
        const texId = getInDocTextureId(sourceId)
        if (texId && magerie.gpu && embedBuffer) {
            const png = magerie.gpu.encodeTextureToPng(texId)
            if (png) {
                const bytes = png.buffer.slice(png.byteOffset, png.byteOffset + png.byteLength) as ArrayBuffer
                const ref = embedBuffer(bytes, "png")
                if (ref) {
                    const dims = magerie.gpu.getTextureSize(texId)
                    return { source: { kind: "asset", assetRef: ref }, natW: dims?.width, natH: dims?.height }
                }
            }
        }
        const node = latestNodesRef.current.find(n => n.id === sourceId)
        const assetRef = (node?.params as Record<string, unknown> | undefined)?.assetRef as string | undefined
        return assetRef ? { source: { kind: "asset", assetRef } } : null
    }
    imageDrop.current = { add: handleAddFrameImage, snapshot }

    const imageMoveGestureRef = useRef(new Map<string, { params: VectorFrameParams; baseX: number; baseY: number }>())
    const imageBaseMoveRef = useRef(new Map<string, { params: VectorFrameParams | null; frameNodeId: string | null; baseX: number; baseY: number }>())
    // The stored origin at drag start, for the inverse-chain map.
    const imageChainRef = useRef(new Map<string, { x: number; y: number }>())
    const chainSourcesRef = useRef(options.chainSources)
    chainSourcesRef.current = options.chainSources
    const handleFrameImageEdit = useCallback((elementId: string, rawX: number, rawY: number, phase: ChangePhase) => {
        if (maybeGroupMove?.("image", elementId, { x: rawX, y: rawY }, phase)) return
        const el = frameImagesRef.current.find(e => e.id === elementId)
        if (!el) return
        // The board drags what it shows: map the screen delta into the stored
        // space under the image's group chain (identity outside one).
        let x = rawX, y = rawY
        const src = chainSourcesRef.current?.()
        if (src) {
            const start = imageChainRef.current.get(elementId) ?? { x: el.x, y: el.y }
            if (phase === "live") imageChainRef.current.set(elementId, start)
            else imageChainRef.current.delete(elementId)
            const d = memberDeltaToStored(src, el, rawX - start.x, rawY - start.y)
            x = start.x + d.dx
            y = start.y + d.dy
        }
        const frameNode = latestNodesRef.current.find(n => n.id === el.frameId)
        const stateParams = frameNode?.type === "vectorFrame" ? (frameNode.params ?? {}) as unknown as VectorFrameParams : undefined
        if (frameNode && stateParams && memberEditTarget(stateParams, elementId) === "override") {
            let gesture = imageMoveGestureRef.current.get(elementId)
            if (!gesture) {
                gesture = { params: stateParams, baseX: el.x, baseY: el.y }
                imageMoveGestureRef.current.set(elementId, gesture)
            }
            const dx = x - gesture.baseX
            const dy = y - gesture.baseY
            const next = translateMemberOverride(gesture.params, elementId, dx, dy)
            const write = animationParamWrite(gesture.params, next)
            if (phase === "live") {
                // The WHOLE override, as the commit records it: base+delta
                // under a frozen override displays R*delta once it rotates.
                const liveT = memberOverrideTransform(next, elementId)
                if (liveT) setLiveMemberTransform({ frameId: frameNode.id, elementId, transform: liveT })
                if (write) {
                    emitAction({ type: "paramChange", nodeId: frameNode.id, paramKey: write.paramKey, value: write.value, previousValue: write.previousValue, interim: true })
                }
                return
            }
            // The base rect was never touched: nothing to restore.
            imageMoveGestureRef.current.delete(elementId)
            setLiveMemberTransform(null)
            if (write) {
                emitAction({ type: "paramChange", nodeId: frameNode.id, paramKey: write.paramKey, value: write.value, previousValue: write.previousValue, interim: false })
            }
            return
        }
        // BASE move: capture the start (el.x is unmutated on the first call)
        // so the commit can pin non-base states with a compensating
        // translate.
        let baseGesture = imageBaseMoveRef.current.get(elementId)
        if (!baseGesture) {
            baseGesture = {
                params: frameNode && stateParams ? stateParams : null,
                frameNodeId: frameNode?.id ?? null,
                baseX: el.x, baseY: el.y,
            }
            imageBaseMoveRef.current.set(elementId, baseGesture)
        }
        setFrameImages(prev => prev.map(e => (e.id === elementId ? { ...e, x, y } : e)))
        if (phase === "commit") {
            imageBaseMoveRef.current.delete(elementId)
            // Released over another Frame: it joins it, the move in the same
            // entry; the old Frame's states are moot.
            if (dropRef.current?.([{ kind: "image", id: elementId }], { positions: new Map([[elementId, { x, y }]]) })) return
            emitAction({ type: "updateFrameImage", elementId, x, y, width: el.width, height: el.height })
            if (baseGesture.params && baseGesture.frameNodeId) {
                const comp = compensateBaseMove(baseGesture.params, elementId, x - baseGesture.baseX, y - baseGesture.baseY)
                if (comp !== baseGesture.params) {
                    emitAction({ type: "paramChange", nodeId: baseGesture.frameNodeId, paramKey: "states", value: comp.states, previousValue: baseGesture.params.states, interim: false })
                }
            }
        }
    }, [emitAction, setFrameImages, frameImagesRef, latestNodesRef, setLiveMemberTransform, maybeGroupMove])

    const handleRemoveFrameImage = useCallback((elementId: string) => {
        setFrameImages(prev => prev.filter(e => e.id !== elementId))
        emitAction({ type: "removeFrameImage", elementId })
    }, [emitAction, setFrameImages])

    return { handleAddFrameImage, handleFrameImageEdit, handleRemoveFrameImage }
}
