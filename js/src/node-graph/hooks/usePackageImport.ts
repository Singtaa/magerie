// Drag-to-board NodePackage import (the chat link-pill drop and any other
// outside source): bounds check, screen->world, the { $asset: hash } marker
// walk with async fetch + embed, and the post-import param patches.

import { useCallback } from "react"
import type { Dispatch, MutableRefObject, SetStateAction } from "react"
import type { GraphNode, Connection, NodeGraphAction } from "../types"
import { NODE_WIDTH, NODE_HEIGHT } from "../types"
import { importPackage, isAssetMarker, fetchAsset } from "../../document"
import type { NodePackage } from "../../document"
import { probeImageDimensions } from "./useGraphFileDrop"
import { useDocumentOptional } from "../../context"
import { forkTake, jobTurn } from "../../determinism"
import type { UsePackageImportOptions, UsePackageImportResult } from "./types"

/**
 * Markers are blanked to "" before a node reaches the graph, so the Image
 * executor first runs with no image, creates a WHITE bottom layer and caches
 * it. When the fetch lands its `isCached` guard is already true, so the white
 * would be permanent: clear these keys. BOTH, because `isCached` is
 * `(tex && hasTexture(tex)) || !!assetId`.
 */
export function bootstrapCacheKeys(
    node: { type?: string; params?: unknown } | undefined,
    paramKey: string,
): string[] {
    if (paramKey !== "assetRef") return []
    if (!node || node.type !== "image") return []
    const layers = (node.params as { layers?: Array<{ id?: string }> } | undefined)?.layers
    const bottomId = layers?.[0]?.id
    if (!bottomId) return []
    return [`paintCanvasTextureId:${bottomId}`, `canvasDataAssetId:${bottomId}`]
}

export function usePackageImport(options: UsePackageImportOptions): UsePackageImportResult {
    const {
        latestNodesRef,
        latestConnectionsRef,
        containerSize,
        containerBounds,
        updateContainerBounds,
        screenToWorld,
        setNodes,
        setConnections,
        bumpNodeZOrder,
        selectNodes,
        emitAction,
        handleParamChange,
        setNodeInstanceState,
    } = options

    const docContext = useDocumentOptional()

    const isScreenPosOverCanvas = useCallback((screenX: number, screenY: number): boolean => {
        updateContainerBounds()
        const { width, height } = containerSize.current
        const localX = screenX - containerBounds.current.x
        const localY = screenY - containerBounds.current.y
        return localX >= 0 && localX <= width && localY >= 0 && localY <= height
    }, [updateContainerBounds, containerSize, containerBounds])

    const clearBootstrapCache = useCallback((nodeId: string, paramKey: string) => {
        if (!setNodeInstanceState) return
        const node = latestNodesRef.current.find(n => n.id === nodeId)
        for (const key of bootstrapCacheKeys(node, paramKey)) {
            setNodeInstanceState(nodeId, key, undefined)
        }
    }, [setNodeInstanceState, latestNodesRef])

    const importPackageAtScreenPosition = useCallback((pkg: NodePackage, screenX: number, screenY: number): boolean => {
        if (!isScreenPosOverCanvas(screenX, screenY)) return false
        if (pkg.nodes.length === 0) return false

        const localX = screenX - containerBounds.current.x
        const localY = screenY - containerBounds.current.y
        const worldPos = screenToWorld(localX, localY)

        // importPackage puts the bbox top-left at dropPosition: centre it.
        const minX = Math.min(...pkg.nodes.map(n => n.x))
        const minY = Math.min(...pkg.nodes.map(n => n.y))
        const maxX = Math.max(...pkg.nodes.map(n => n.x + (n.width ?? NODE_WIDTH)))
        const maxY = Math.max(...pkg.nodes.map(n => n.y + (n.height ?? NODE_HEIGHT)))
        const bboxW = maxX - minX
        const bboxH = maxY - minY

        const result = importPackage(pkg, {
            dropPosition: {
                x: worldPos.x - bboxW / 2,
                y: worldPos.y - bboxH / 2,
            },
        })

        // Blank each { $asset: hash } marker (the executor would choke on the
        // object) and fetch it; each lands embedded in the .mage as
        // "assets/<id>", so saved boards survive /tmp sweeps.
        const pendingFetches: Array<{ nodeId: string; paramKey: string; hash: string }> = []
        for (const node of result.nodes) {
            if (!node.params) continue
            const params = node.params as Record<string, unknown>
            for (const [key, value] of Object.entries(params)) {
                if (isAssetMarker(value)) {
                    pendingFetches.push({ nodeId: node.id, paramKey: key, hash: value.$asset })
                    params[key] = ""
                }
            }
        }

        setNodes(prev => {
            const next = [...prev, ...result.nodes]
            latestNodesRef.current = next
            return next
        })
        setConnections(prev => {
            const next = [...prev, ...result.connections]
            latestConnectionsRef.current = next
            return next
        })

        for (const node of result.nodes) emitAction({ type: "addNode", node })
        for (const conn of result.connections) emitAction({ type: "addConnection", connection: conn })
        // As paste: painted textures follow.
        emitAction({ type: "clonePaintedTextures", idMap: result.cloneIdMap, layerIdMaps: result.layerIdMaps, frameIds: result.frameIds })

        bumpNodeZOrder(result.nodes.map(n => n.id))
        selectNodes(result.nodes.map(n => n.id))

        // One fetch per hash. A failure leaves a blank canvas and a warning.
        // The fills are written in the package's order, each minting on a
        // fork taken now and at that fork's turn: which fetch answers first
        // decides neither, and a replay lands each fill among the clicks where
        // its take did (Record Mode).
        if (pendingFetches.length > 0) {
            const hashes = [...new Set(pendingFetches.map(p => p.hash))]
            const forks = hashes.map(() => forkTake("packageAsset"))
            const answers: (ArrayBuffer | null | undefined)[] = hashes.map(() => undefined)
            let written = 0
            let waiting = false
            const writeAnswered = () => {
                while (!waiting && written < hashes.length && answers[written] !== undefined) {
                    const i = written
                    const data = answers[i]
                    const write = () => {
                        written = i + 1
                        if (data) forks[i](() => fill(hashes[i], data))
                    }
                    const turn = data ? jobTurn(forks[i], 0) : null
                    if (!turn) { write(); continue }
                    waiting = true
                    void turn.then(() => { waiting = false; write(); writeAnswered() })
                }
            }
            const fill = (hash: string, data: ArrayBuffer) => {
                // Without a doc (a test) drop the asset rather than write a
                // raw file to tempDir: the asset-ref invariant.
                const assetRef = docContext?.embedBuffer(data, "png") ?? null
                if (!assetRef) {
                    console.warn(`[chat asset] no document handle - dropping ${hash.slice(0, 12)}`)
                    return
                }
                // The package's canvas dims may be stale (1024x1024 from an
                // old board) and would squash the image once layers are added.
                const dims = probeImageDimensions(assetRef, undefined, docContext?.readAsset)
                // Through handleParamChange: the quiet path leaves the
                // pipeline holding the blank texture.
                for (const p of pendingFetches) {
                    if (p.hash !== hash) continue
                    handleParamChange(p.nodeId, p.paramKey, assetRef)
                    // Not enough alone (see bootstrapCacheKeys). The setState
                    // shim releases the discarded white texture.
                    clearBootstrapCache(p.nodeId, p.paramKey)
                    if (dims && p.paramKey === "assetRef") {
                        const target = latestNodesRef.current.find(n => n.id === p.nodeId)
                        if (target?.type === "image") {
                            handleParamChange(p.nodeId, "canvasWidth", dims.width)
                            handleParamChange(p.nodeId, "canvasHeight", dims.height)
                        }
                    }
                }
            }
            hashes.forEach((hash, i) => fetchAsset(hash, (res) => {
                if (!res.ok) console.warn(`[chat asset] fetch failed for ${hash.slice(0, 12)}: ${res.error}`)
                answers[i] = res.ok ? res.data : null
                writeAnswered()
            }))
        }

        return true
    }, [isScreenPosOverCanvas, screenToWorld, emitAction, selectNodes, handleParamChange, docContext,
        containerBounds, latestNodesRef, latestConnectionsRef, setNodes, setConnections, bumpNodeZOrder,
        clearBootstrapCache])

    return { isScreenPosOverCanvas, importPackageAtScreenPosition }
}
