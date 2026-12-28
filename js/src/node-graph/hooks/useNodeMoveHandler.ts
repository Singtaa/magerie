// The per-move logic of a node drag: promotion past the threshold, the
// instance-drag ghost and drop-target hit-tests, joint stroke and frame-member
// translation, and the per-frame SharedValue write.

import { useCallback } from "react"
import type { Dispatch, MutableRefObject, SetStateAction } from "react"
import { snapToGrid } from "../../graph-model"
import type { GraphNode, PenStroke } from "../../graph-model"
import { translateAnchors } from "../../vector"
import type { SharedValue } from "../../animation"
import { trackSignalGraphTargets } from "../../video"
import type { FilterDropTarget, NodeMoveHandler, TimelineDropTarget, UseNodeMoveHandlerOptions } from "./types"

/** A clip pill wins; the empty part of a lane means the whole TRACK.
 *  `affectedClipIds` lets the hover show Alt vs Alt+Shift BEFORE release. */
export function signalDropTarget(
    timeline: { id: string; params?: unknown },
    screenX: number, screenY: number,
    ref: string, shiftHeld: boolean,
): FilterDropTarget | null {
    const nodeEl = magerie.findElementByTestId(`node-${timeline.id}`)
    if (!nodeEl) return null
    const nr = nodeEl.getScreenRect()
    if (screenX < nr.x || screenX > nr.x + nr.width || screenY < nr.y || screenY > nr.y + nr.height) return null
    const tracks = (timeline.params as { tracks?: Array<{ clips: Array<{ id: string; signalGraph?: { ref: string } }> }> } | undefined)?.tracks
    if (!Array.isArray(tracks)) return null

    for (const tr of tracks) {
        for (const c of tr.clips) {
            const pill = magerie.findElementByTestId(`timeline-clip-${c.id}`)
            if (!pill) continue
            const pr = pill.getScreenRect()
            if (screenX >= pr.x && screenX <= pr.x + pr.width && screenY >= pr.y && screenY <= pr.y + pr.height) {
                return { nodeId: timeline.id, layerId: "", kind: "signalClip", clipId: c.id, affectedClipIds: [c.id] }
            }
        }
    }
    // Lanes carry stable testIDs: the same hit-test as the pills.
    for (let ti = 0; ti < tracks.length; ti++) {
        const lane = magerie.findElementByTestId(`timeline-lane-${timeline.id}-${ti}`)
        if (!lane) continue
        const lr = lane.getScreenRect()
        if (screenY < lr.y || screenY > lr.y + lr.height) continue
        if (screenX < lr.x || screenX > lr.x + lr.width) continue
        // The SAME predicate the commit uses, so the clips the wash lights
        // are the clips the release touches.
        const affected = trackSignalGraphTargets(
            tracks as unknown as ReadonlyArray<{ clips: ReadonlyArray<Record<string, unknown>> }>,
            ti, ref, shiftHeld)
        return { nodeId: timeline.id, layerId: "", kind: "signalTrack", trackIndex: ti, affectedClipIds: affected, onlyUnset: shiftHeld }
    }
    return null
}

/**
 * Only `viewportScale`, `nodeDragOffsetX` and `nodeDragOffsetY` are deps;
 * everything else is read through refs.
 */
export function useNodeMoveHandler(options: UseNodeMoveHandlerOptions): NodeMoveHandler {
    const {
        pendingDragIdsRef,
        interimGestureActiveRef,
        selectedStrokeIdsRef,
        jointDragStrokesRef,
        penStrokesRef,
        frameCarry,
        rawDragOffsetRef,
        dragBasePositionRef,
        dragOffsetRef,
        gridSnapEnabledRef,
        gridSizeRef,
        instanceDragRef,
        layersPopoverNodeIdsRef,
        latestNodesRef,
        filterDropTargetRef,
        timelineDropTargetRef,
        timelineDropPreviewBumpRef,
        screenToWorld,
        dragLayerBumpRef,
        setDraggingNodeIds,
        bumpNodeZOrder,
        setPenStrokes,
        setFilterDropTarget,
        setTimelineDropTarget,
        setDragRenderTick,
        viewportScale,
        nodeDragOffsetX,
        nodeDragOffsetY,
    } = options

    return useCallback((_nodeId: string, dx: number, dy: number, snapHeld: boolean, screenX?: number, screenY?: number, shiftHeld?: boolean) => {
        // Promote at the first move past the threshold, so the control bar
        // and layers popover hide on movement, not pointer-down. An instance
        // drag never sets pendingDragIdsRef.
        if (pendingDragIdsRef.current && !instanceDragRef.current) {
            const ids = pendingDragIdsRef.current
            pendingDragIdsRef.current = null
            setDraggingNodeIds(ids)
            bumpNodeZOrder(ids)
            interimGestureActiveRef.current = true

            // Reducer no-ops on empty strokeIds at emit time.
            if (selectedStrokeIdsRef.current.size > 0 && !jointDragStrokesRef.current) {
                const strokeOriginals = new Map<string, PenStroke>()
                for (const s of penStrokesRef.current) {
                    if (selectedStrokeIdsRef.current.has(s.id)) strokeOriginals.set(s.id, s)
                }
                if (strokeOriginals.size > 0) jointDragStrokesRef.current = strokeOriginals
            }

            // A dragged Frame carries its members: the port picks the Frames.
            frameCarry.begin(ids, latestNodesRef.current)
        }

        const scale = viewportScale.value as number
        const worldDx = dx / scale
        const worldDy = dy / scale

        rawDragOffsetRef.current.x += worldDx
        rawDragOffsetRef.current.y += worldDy

        let offX = rawDragOffsetRef.current.x
        let offY = rawDragOffsetRef.current.y

        const snapEnabled = gridSnapEnabledRef.current
        const shouldSnap = snapEnabled ? !snapHeld : snapHeld

        if (shouldSnap) {
            const baseX = dragBasePositionRef.current.x
            const baseY = dragBasePositionRef.current.y
            const gs = gridSizeRef.current
            offX = snapToGrid(baseX + offX, gs) - baseX
            offY = snapToGrid(baseY + offY, gs) - baseY
        }

        // Instance drag: move the ghost, not the node.
        if (instanceDragRef.current) {
            const src = instanceDragRef.current.sourceNode
            instanceDragRef.current.worldX = src.x + offX
            instanceDragRef.current.worldY = src.y + offY

            // Drop target, two passes: layer rows in an open Layers popover
            // (that layer; first match wins), then Image node bodies (the
            // active layer, else layer 0). NodeGraph.tsx picks the action by
            // source type.
            if ((instanceDragRef.current.isValidFilter || instanceDragRef.current.isImageSource
                || instanceDragRef.current.isValidTransition || instanceDragRef.current.isImageOpSource === true
                || instanceDragRef.current.isValidSignalGraph === true)
                && screenX !== undefined && screenY !== undefined) {
                let newTarget: FilterDropTarget | null = null

                // Skip the canonical source: dropping an instance of B onto
                // B's own Layers row would self-paste. Same in the body pass.
                const src = instanceDragRef.current.sourceNode
                const sourceCanonicalId = src.instanceOf ?? src.id

                // Transition graphs only target junctions.
                if (layersPopoverNodeIdsRef.current.size > 0 && !instanceDragRef.current.isValidTransition
                    && instanceDragRef.current.isImageOpSource !== true) {
                    outer: for (const popNodeId of layersPopoverNodeIdsRef.current) {
                        if (popNodeId === sourceCanonicalId) continue
                        const popNode = latestNodesRef.current.find(n => n.id === popNodeId)
                        const popLayers = (popNode?.params as Record<string, unknown>)?.layers as
                            Array<{ id: string }> | undefined
                        if (!popLayers) continue
                        for (const layer of popLayers) {
                            const el = magerie.findElementByTestId(`layer-row-${layer.id}`)
                            if (el) {
                                const rect = el.getScreenRect()
                                if (screenX >= rect.x && screenX <= rect.x + rect.width
                                    && screenY >= rect.y && screenY <= rect.y + rect.height) {
                                    newTarget = { nodeId: popNodeId, layerId: layer.id }
                                    break outer
                                }
                            }
                        }
                    }
                }

                if (!newTarget) {
                    // Reverse order approximates top-most z first, as in
                    // useColorDropDrag.hitTestNode. Skip instances: they mirror
                    // their source, so their layers param is not canonical.
                    const all = latestNodesRef.current
                    const forFilter = instanceDragRef.current.isValidFilter
                    const forTransition = instanceDragRef.current.isValidTransition === true
                    const forImageOp = instanceDragRef.current.isImageOpSource === true
                    for (let i = all.length - 1; i >= 0; i--) {
                        const n = all[i]
                        if (n.instanceOf || n.id === sourceCanonicalId) continue
                        // Transition subgraphs drop on junctions, hit-tested
                        // by their stable testIDs.
                        if (n.type === "videoTimeline") {
                            // Before the transition path; the drags are
                            // mutually exclusive by port shape.
                            if (instanceDragRef.current?.isValidSignalGraph) {
                                const t = signalDropTarget(n, screenX, screenY,
                                    instanceDragRef.current.sourceNode.instanceOf ?? instanceDragRef.current.sourceNode.id,
                                    shiftHeld === true)
                                if (t) { newTarget = t; break }
                                continue
                            }
                            if (!forTransition) continue
                            const nodeEl = magerie.findElementByTestId(`node-${n.id}`)
                            if (!nodeEl) continue
                            const nr = nodeEl.getScreenRect()
                            if (screenX < nr.x || screenX > nr.x + nr.width
                                || screenY < nr.y || screenY > nr.y + nr.height) continue
                            const tracks = (n.params as Record<string, unknown> | undefined)?.tracks as
                                Array<{ clips: Array<{ id: string; kind?: string }> }> | undefined
                            for (const tr of tracks ?? []) {
                                for (const c of tr.clips) {
                                    if (c.kind === "audio") continue   // transitions need video frames
                                    // Keyed by the OUTGOING clip id. The diamond
                                    // is a 16 px dot, so accept a padded box; the
                                    // wedge pads its rect.
                                    const dia = magerie.findElementByTestId(`timeline-junction-${c.id}`)
                                    if (dia) {
                                        const dr = dia.getScreenRect()
                                        const cx = dr.x + dr.width / 2
                                        const cy = dr.y + dr.height / 2
                                        if (Math.abs(screenX - cx) <= 16 && Math.abs(screenY - cy) <= 24) {
                                            newTarget = { nodeId: n.id, layerId: "", kind: "junction", clipId: c.id }
                                            break
                                        }
                                    }
                                    const wedge = magerie.findElementByTestId(`timeline-wedge-${c.id}`)
                                    if (wedge) {
                                        const wr = wedge.getScreenRect()
                                        if (screenX >= wr.x - 4 && screenX <= wr.x + wr.width + 4
                                            && screenY >= wr.y - 4 && screenY <= wr.y + wr.height + 4) {
                                            newTarget = { nodeId: n.id, layerId: "", kind: "junction", clipId: c.id }
                                            break
                                        }
                                    }
                                }
                                if (newTarget) break
                            }
                            if (newTarget) break
                            continue
                        }
                        if (n.type === "flipbook") {
                            // Only IMAGE sources target flipbooks.
                            if (forFilter || forTransition || forImageOp) continue
                            const strip = magerie.findElementByTestId(`flipbook-strip-${n.id}`)
                            if (!strip) continue
                            const sr = strip.getScreenRect()
                            if (screenX >= sr.x && screenX <= sr.x + sr.width
                                && screenY >= sr.y && screenY <= sr.y + sr.height) {
                                const fbFrames = ((n.params as Record<string, unknown> | undefined)?.frames as unknown[] | undefined) ?? []
                                // From the LIVE thumb rects (zoom and strip
                                // scroll exact): the first thumb whose centre
                                // is right of the pointer; past the last = end.
                                let idx = fbFrames.length
                                for (let t = 0; t < fbFrames.length; t++) {
                                    const thumb = magerie.findElementByTestId(`flipbook-thumb-${n.id}-${t}`)
                                    if (!thumb) continue
                                    const tr = thumb.getScreenRect()
                                    if (screenX < tr.x + tr.width / 2) { idx = t; break }
                                }
                                newTarget = { nodeId: n.id, layerId: "", kind: "flipbookStrip", insertIndex: idx, sourceNodeId: sourceCanonicalId }
                                break
                            }
                            continue
                        }
                        if (n.type === "frameBaker") {
                            if (!forFilter && !forImageOp) continue
                            const el = magerie.findElementByTestId(`node-${n.id}`)
                            if (!el) continue
                            const rect = el.getScreenRect()
                            if (screenX >= rect.x && screenX <= rect.x + rect.width
                                && screenY >= rect.y && screenY <= rect.y + rect.height) {
                                newTarget = { nodeId: n.id, layerId: "", kind: "baker" }
                                break
                            }
                            continue
                        }
                        if (n.type !== "image" || forTransition || forImageOp) continue
                        const el = magerie.findElementByTestId(`node-${n.id}`)
                        if (!el) continue
                        const rect = el.getScreenRect()
                        if (screenX >= rect.x && screenX <= rect.x + rect.width
                            && screenY >= rect.y && screenY <= rect.y + rect.height) {
                            const params = n.params as Record<string, unknown> | undefined
                            const layers = params?.layers as Array<{ id: string }> | undefined
                            const activeLayerId = (params?.activeLayerId as string | undefined)
                                ?? layers?.[0]?.id
                            if (activeLayerId) {
                                newTarget = { nodeId: n.id, layerId: activeLayerId }
                                break
                            }
                        }
                    }
                }

                const curr = filterDropTargetRef.current
                const changed = curr?.nodeId !== newTarget?.nodeId || curr?.layerId !== newTarget?.layerId
                    || curr?.clipId !== newTarget?.clipId || curr?.kind !== newTarget?.kind
                    || curr?.insertIndex !== newTarget?.insertIndex
                    // Shift changes only what a signal drop would touch,
                    // so the preview refreshes on it too.
                    || curr?.onlyUnset !== newTarget?.onlyUnset
                    || curr?.trackIndex !== newTarget?.trackIndex
                    || (curr?.affectedClipIds?.join() ?? "") !== (newTarget?.affectedClipIds?.join() ?? "")
                if (changed) {
                    filterDropTargetRef.current = newTarget
                    setFilterDropTarget(newTarget)
                }
            }

            // Every alt-drag tracks the CURSOR: drop sites that place under the
            // pointer (a Frame image member, a Timeline clip) would otherwise
            // fall back to `worldX`, the dragged node's origin.
            if (screenX !== undefined && screenY !== undefined) {
                const cw = screenToWorld(screenX, screenY)
                instanceDragRef.current.cursorWorldX = cw.x
                instanceDragRef.current.cursorWorldY = cw.y
            }

            // Top-most z first, like the image pass.
            if (instanceDragRef.current.timelineDropPortType && screenX !== undefined && screenY !== undefined) {
                timelineDropPreviewBumpRef.current?.()   // ghost follows the alt-drag too (#419 V2y)
                let tl: TimelineDropTarget | null = null
                const all = latestNodesRef.current
                for (let i = all.length - 1; i >= 0; i--) {
                    const n = all[i]
                    if (n.type !== "videoTimeline") continue
                    const el = magerie.findElementByTestId(`node-${n.id}`)
                    if (!el) continue
                    const rect = el.getScreenRect()
                    if (screenX >= rect.x && screenX <= rect.x + rect.width
                        && screenY >= rect.y && screenY <= rect.y + rect.height) {
                        tl = { nodeId: n.id }
                        break
                    }
                }
                if (timelineDropTargetRef.current?.nodeId !== tl?.nodeId) {
                    timelineDropTargetRef.current = tl
                    setTimelineDropTarget(tl)
                }
            }

            setDragRenderTick(t => t + 1)
            return
        }

        dragOffsetRef.current.x = offX
        dragOffsetRef.current.y = offY

        // Native: moves node elements without React.
        nodeDragOffsetX.value = offX
        nodeDragOffsetY.value = offY

        // Reissued from the originals, so it stays exact however many moves
        // fire.
        const jointStrokes = jointDragStrokesRef.current
        if (jointStrokes) {
            setPenStrokes(prev =>
                prev.map(s => {
                    const orig = jointStrokes.get(s.id)
                    if (!orig) return s
                    return {
                        ...s,
                        points: orig.points.map(p => ({ ...p, x: p.x + offX, y: p.y + offY })),
                    }
                })
            )
        }

        // Frame members do NOT move during the drag: each carried frame's
        // member layer shifts by one offset, so Path elements keep their
        // tessellation and React reconciles one transform, not a d-string per
        // member per move. The delta lands once at release (handleNodeDragEnd).
        frameCarry.move(offX, offY)

        // NodeGraph itself does not re-render.
        dragLayerBumpRef.current?.()
    }, [viewportScale, nodeDragOffsetX, nodeDragOffsetY,
        pendingDragIdsRef, interimGestureActiveRef,
        selectedStrokeIdsRef, jointDragStrokesRef, penStrokesRef,
        frameCarry,
        rawDragOffsetRef, dragBasePositionRef, dragOffsetRef,
        gridSnapEnabledRef, gridSizeRef,
        instanceDragRef, layersPopoverNodeIdsRef, latestNodesRef, filterDropTargetRef,
        dragLayerBumpRef,
        setDraggingNodeIds, bumpNodeZOrder, setPenStrokes, setFilterDropTarget, setDragRenderTick,
    ])
}
