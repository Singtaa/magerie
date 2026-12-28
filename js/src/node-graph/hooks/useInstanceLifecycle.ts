// Instance lifecycle for source nodes: alt+drag ghost (begin / finish /
// cancel), drop-target highlights, and delete confirmation for sources with
// surviving instances (release vs delete-all).
//
// Callbacks defined after the hook call site (performDeleteNodes,
// disposeBrushEngines, releaseHistoryPlayer) are late-bound through refs:
// safe, because they only run on user events.

import { useCallback, useEffect, useRef, useState } from "react"
import type { Dispatch, MutableRefObject, SetStateAction } from "react"
import type { GraphNode, Connection, NodeGraphAction } from "../types"
import type { LayerAction } from "../../nodes"
import { isValidFilterSubgraph, nodeRegistry } from "../../nodes"
import { isValidSignalSubgraph, setClipSignalGraph, setTrackSignalGraph } from "../../video"
import { createGraphNode } from "../nodeFactory"
import { staleTimelineWireIds, getTimelinePublishedGuids, planTimelineDrop, timelineDropDurationSec, IMAGE_BAKE_NODE_TYPE, type TimelineDropResolver } from "../videoNodeShared"
import { videoSourceDropDurationSec } from "../../video"
import { NODE_WIDTH } from "../types"
import { stillGuidForPort, timelineImagePortId, STILL_DEFAULT_DURATION_SEC } from "../../video"
import type { TimelineTrack } from "../../video"
import type { NodeType } from "../../document"
import { generateGuid, pipelineConnections } from "../../graph-model"
import type { FrameImageElement } from "../../graph-model"
import { isValidTransitionSubgraph } from "../../video"
import type { ChangePhase } from "../../utils"
import type { InstanceDragState, FilterDropTarget, TimelineDropTarget, DeleteConfirmDialogState, SignalBindRequest, TimelineDropRequest, TransitionDropRequest, UseInstanceLifecycleOptions, UseInstanceLifecycleResult } from "./types"

export function useInstanceLifecycle(options: UseInstanceLifecycleOptions): UseInstanceLifecycleResult {
    const {
        latestNodesRef,
        latestConnectionsRef,
        frameImagesRef,
        measuredNodeHeights,
        interimGestureActiveRef,
        rawDragOffsetRef,
        dragOffsetRef,
        dragBasePositionRef,
        handleLayerActionRef,
        handleFlipbookActionRef,
        frameDrops,
        handleParamChangeRef,
        performDeleteNodesRef,
        disposeBrushEnginesRef,
        releaseHistoryPlayerRef,
        setNodes,
        setConnections,
        bumpNodeZOrder,
        removeNodeZOrder,
        emitAction,
        selectNodes,
        clearSelection,
    } = options

    const instanceDragRef = useRef<InstanceDragState | null>(null)
    const [instanceDragActive, setInstanceDragActive] = useState(false)
    /** Per image node: several Layers popovers can be open. */
    const filterDropTargetRef = useRef<FilterDropTarget | null>(null)
    const [filterDropTarget, setFilterDropTarget] = useState<FilterDropTarget | null>(null)
    const timelineDropTargetRef = useRef<TimelineDropTarget | null>(null)
    const [timelineDropTarget, setTimelineDropTarget] = useState<TimelineDropTarget | null>(null)
    const [timelineDropRequest, setTimelineDropRequest] = useState<TimelineDropRequest | null>(null)
    const [signalBindRequest, setSignalBindRequest] = useState<SignalBindRequest | null>(null)
    const [transitionDropRequest, setTransitionDropRequest] = useState<TransitionDropRequest | null>(null)
    const dropNonceRef = useRef(0)
    // A bake's Render press waits a tick for the pipeline; it goes with the
    // board (#897).
    const pressTimers = useRef(new Set<ReturnType<typeof setTimeout>>())
    useEffect(() => () => {
        for (const t of pressTimers.current) clearTimeout(t)
        pressTimers.current.clear()
    }, [])
    const timelineDropPreviewRegistryRef = useRef<Map<string, TimelineDropResolver>>(new Map())
    const timelineDropPreviewBumpRef = useRef<(() => void) | null>(null)
    const altKeyOnSelectRef = useRef(false)
    // Escape: finishInstanceDrag swallows the trailing drag end.
    const instanceDragCancelledRef = useRef(false)

    const [deleteConfirmDialog, setDeleteConfirmDialog] = useState<DeleteConfirmDialogState | null>(null)

    const beginInstanceDrag = useCallback((nodeId: string): boolean => {
        // A stranded drag (capture lost before pointerUp) is cleaned up first.
        if (instanceDragRef.current) {
            instanceDragRef.current = null
            setInstanceDragActive(false)
            interimGestureActiveRef.current = false
        }
        instanceDragCancelledRef.current = false

        if (altKeyOnSelectRef.current) {
            altKeyOnSelectRef.current = false
            const node = latestNodesRef.current.find(n => n.id === nodeId)
            if (node && (node.type === "subgraph" || node.type === "image" || node.type === "videoProxy" || node.type === "video" || node.type === "audioSource" || !!nodeRegistry.get(node.type)?.imageOp)) {
                // Filter (1 image in, 1 out) or transition (2 image in +
                // progress number + 1 image out): mutually exclusive.
                const slots = node.type === "subgraph"
                    ? (node.params as Record<string, unknown>)?.portSlots as
                        Array<{ nodeId: string; type: string; direction: string }> | undefined
                    : undefined
                instanceDragRef.current = {
                    sourceNode: node,
                    worldX: node.x,
                    worldY: node.y,
                    isValidFilter: !!slots && isValidFilterSubgraph(slots),
                    isValidTransition: !!slots && isValidTransitionSubgraph(slots),
                    isValidSignalGraph: !!slots && isValidSignalSubgraph(slots),
                    isImageSource: node.type === "image",
                    isImageOpSource: !!nodeRegistry.get(node.type)?.imageOp,
                    // videoRender does NOT: it sends by dragging its OUT-VIDEO
                    // WIRE onto the timeline, so its body stays its controls'.
                    timelineDropPortType: node.type === "videoProxy" || node.type === "video" || node.type === "audioSource" ? "video"
                        : node.type === "image" ? "image" : null,
                }
                setInstanceDragActive(true)
                rawDragOffsetRef.current = { x: 0, y: 0 }
                dragOffsetRef.current = { x: 0, y: 0 }
                dragBasePositionRef.current = { x: node.x, y: node.y }
                interimGestureActiveRef.current = true
                return true
            }
        }
        altKeyOnSelectRef.current = false
        return false
    }, [latestNodesRef, interimGestureActiveRef, rawDragOffsetRef, dragOffsetRef, dragBasePositionRef])

    // Reuses the wire this output already feeds, else the first free port of
    // its type, as a new managed wire for the caller to commit. Null (warns)
    // when every such input is taken.
    const timelineMediaConnectionFor = useCallback((
        source: GraphNode, outPortId: string | undefined, timeline: GraphNode, portType: "video" | "image",
    ): { port: string; add?: Connection } | null => {
        const outPort = outPortId
            ? source.outputs.find(p => p.id === outPortId)
            : source.outputs.find(p => p.type === portType) ?? source.outputs[0]
        if (!outPort) return null
        const inPorts = timeline.inputs.filter(p => p.id.includes(`in-${portType}`))
        const existing = latestConnectionsRef.current.find(c =>
            c.fromNodeId === source.id && c.fromPortId === outPort.id
            && c.toNodeId === timeline.id && inPorts.some(p => p.id === c.toPortId))
        if (existing) return { port: existing.toPortId }
        const taken = new Set(latestConnectionsRef.current
            .filter(c => c.toNodeId === timeline.id).map(c => c.toPortId))
        const freePort = inPorts.find(p => !taken.has(p.id))
        if (!freePort) {
            console.warn(`[video] timeline drop: all Video Timeline ${portType} inputs are connected; not placing a clip`)
            return null
        }
        return {
            port: freePort.id,
            add: {
                id: generateGuid(),
                fromNodeId: source.id, fromPortId: outPort.id,
                toNodeId: timeline.id, toPortId: freePort.id,
                managed: true,  // system wiring: exists because a clip uses it (#410 round 7)
            },
        }
    }, [latestConnectionsRef])

    const ensureTimelineMediaConnection = useCallback((
        source: GraphNode, outPortId: string | undefined, timeline: GraphNode, portType: "video" | "image",
    ): string | null => {
        const wire = timelineMediaConnectionFor(source, outPortId, timeline, portType)
        if (!wire) return null
        const conn = wire.add
        if (conn) {
            setConnections(prev => {
                const next = [...prev, conn]
                latestConnectionsRef.current = next
                return next
            })
            emitAction({ type: "addConnection", connection: conn })
        }
        return wire.port
    }, [timelineMediaConnectionFor, latestConnectionsRef, setConnections, emitAction])

    // A drop wires the source in as its clip lands, in the clip's undo step
    // (useTimelineClipDrop): a managed wire is there because a clip uses it,
    // so one Cmd+Z takes both, and a wait that ends with no clip leaves no
    // wire. `port` is the input it will take; null when every input of the
    // type is taken now.
    const wireOnLanding = useCallback((
        source: GraphNode, outPortId: string | undefined, timeline: GraphNode, portType: "video" | "image" = "video",
    ): { port: string; wireClip: () => boolean } | null => {
        const planned = timelineMediaConnectionFor(source, outPortId, timeline, portType)
        if (!planned) return null
        return {
            port: planned.port,
            wireClip: () => {
                const now = latestNodesRef.current.find(n => n.id === timeline.id)
                return !!now && ensureTimelineMediaConnection(source, outPortId, now, portType) !== null
            },
        }
    }, [timelineMediaConnectionFor, ensureTimelineMediaConnection, latestNodesRef])

    // Wires the image output into an image port; the timeline makes a speed-0
    // clip named by that port.
    const requestStillDrop = useCallback((
        source: GraphNode, outPortId: string | undefined, timeline: GraphNode, worldX: number, worldY: number,
    ): boolean => {
        const landing = wireOnLanding(source, outPortId, timeline, "image")
        const imagePort = landing ? timelineImagePortId(landing.port) : undefined
        if (!landing || !imagePort) return false
        setTimelineDropRequest({
            nodeId: timeline.id, worldX, worldY, guid: stillGuidForPort(imagePort), still: true,
            durationSec: STILL_DEFAULT_DURATION_SEC, kind: "video", hasAudio: false,
            wireClip: landing.wireClip,
            nonce: (dropNonceRef.current += 1),
        })
        return true
    }, [wireOnLanding])

    // A moving picture with nothing to hold its bake: one undo entry makes an
    // Image to Video beside the source, fed by it; then it renders like any
    // unrendered source, keeping any transparency as the still it replaces
    // does, and its video wires onto the Timeline as the clip lands. Without an encoder the Render
    // could only refuse, so the picture lands as a still.
    const makeBakeAndDrop = useCallback((
        plan: { feed: { nodeId: string; portId: string } } & Parameters<typeof timelineDropDurationSec>[0],
        timeline: GraphNode, worldX: number, worldY: number,
    ): boolean => {
        const feedNode = latestNodesRef.current.find(n => n.id === plan.feed.nodeId)
        if (!feedNode) return false
        const feedPort = feedNode.outputs.find(p => p.id === plan.feed.portId) ?? feedNode.outputs.find(p => p.type === "image")
        if (!feedPort) return false
        if (!magerie.video?.capabilities?.().export) return requestStillDrop(feedNode, feedPort.id, timeline, worldX, worldY)
        const timeSec = timelineDropPreviewRegistryRef.current.get(timeline.id)?.(worldX, worldY, 1)?.timeSec ?? null
        const tracks = (timeline.params as { tracks?: TimelineTrack[] } | undefined)?.tracks
        const durationSec = timelineDropDurationSec(plan, tracks, timeSec)
        const bake = createGraphNode({
            type: IMAGE_BAKE_NODE_TYPE,
            x: feedNode.x + (feedNode.width ?? NODE_WIDTH) + 80,
            y: feedNode.y,
            params: { durationSec },
        })
        const bakeIn = bake.inputs.find(p => p.type === "image")
        if (!bakeIn) return false
        // A free input first, so a full Timeline gets no orphan node. Its
        // Timeline wire comes with the clip.
        const landing = wireOnLanding(bake, undefined, timeline)
        if (!landing) return false
        const feed: Connection = {
            id: generateGuid(),
            fromNodeId: feedNode.id, fromPortId: feedPort.id,
            toNodeId: bake.id, toPortId: bakeIn.id,
        }
        const wires = [feed]
        setNodes(prev => {
            const next = [...prev, bake]
            latestNodesRef.current = next
            return next
        })
        setConnections(prev => {
            const next = [...prev, ...wires]
            latestConnectionsRef.current = next
            return next
        })
        bumpNodeZOrder([bake.id])
        emitAction({ type: "addNodes", nodes: [bake], connections: wires })
        // The tick lets the pipeline register the new node first.
        const press = setTimeout(function pressBakeRender() {
            pressTimers.current.delete(press)
            emitAction({ type: "nodeButtonPress", nodeId: bake.id, nodeType: bake.type, buttonKey: "renderButton" })
        }, 0)
        pressTimers.current.add(press)
        setTimelineDropRequest({
            nodeId: timeline.id, worldX, worldY, guid: "",
            durationSec, kind: "video", hasAudio: false,
            awaitRenderOf: { nodeId: bake.id, label: bake.label },
            wireClip: landing.wireClip,
            nonce: (dropNonceRef.current += 1),
        })
        return true
    }, [latestNodesRef, latestConnectionsRef, wireOnLanding, requestStillDrop, setNodes, setConnections, bumpNodeZOrder, emitAction])

    // Connects a free in-signal port, then hands the timeline a bind request:
    // it owns the point -> clip math and the commit, so undo is one entry
    // through the same funnel as the context menu. False when every signal
    // input is taken (the caller toasts).
    const dropSignalWireOnTimeline = useCallback((
        sourceNodeId: string, sourcePortId: string, timelineId: string, worldX: number, worldY: number,
    ): boolean => {
        const timeline = latestNodesRef.current.find(n => n.id === timelineId)
        if (!timeline || timeline.type !== "videoTimeline") return false
        const inPorts = timeline.inputs.filter(p => p.id.includes("in-signal"))
        if (inPorts.length === 0) return false
        // Dropping the same signal on a second clip binds both to one wire.
        const existing = latestConnectionsRef.current.find(c =>
            c.fromNodeId === sourceNodeId && c.fromPortId === sourcePortId
            && c.toNodeId === timelineId && inPorts.some(p => p.id === c.toPortId))
        let port = existing?.toPortId
        let wire: (() => void) | undefined
        if (!port) {
            const taken = new Set(latestConnectionsRef.current
                .filter(c => c.toNodeId === timelineId).map(c => c.toPortId))
            const free = inPorts.find(p => !taken.has(p.id))
            if (!free) return false
            port = free.id
            const conn: Connection = {
                id: generateGuid(),
                fromNodeId: sourceNodeId, fromPortId: sourcePortId,
                toNodeId: timelineId, toPortId: port,
            }
            wire = () => {
                setConnections(prev => {
                    const next = [...prev, conn]
                    latestConnectionsRef.current = next
                    return next
                })
                emitAction({ type: "addConnection", connection: conn })
            }
        }
        setSignalBindRequest({ nodeId: timelineId, worldX, worldY, port, ...(wire ? { wire } : {}), nonce: (dropNonceRef.current += 1) })
        return true
    }, [latestNodesRef, latestConnectionsRef, setConnections, emitAction])

    // planTimelineDrop, the resolver the drag ghost uses, decides what lands:
    //   - a picture Play would not animate: a still
    //   - a rendered source (through pass-throughs like a Monitor), or the
    //     rendered bake of a moving picture: its clip
    //   - one not rendered yet: press its Render; the timeline places the
    //     clip when the render lands
    //   - a moving picture nothing bakes yet: make an Image to Video fed by
    //     it, then the same (#863)
    //   - a video a filter makes on the way: wire it; the timeline places the
    //     clip under the guid its published video names (#1060)
    // False if nothing resolves or every timeline input is taken.
    const dropMediaWireOnTimeline = useCallback((
        sourceNodeId: string, sourcePortId: string, sourcePortType: string, timelineId: string, worldX: number, worldY: number,
    ): boolean => {
        const timeline = latestNodesRef.current.find(n => n.id === timelineId)
        if (!timeline || timeline.type !== "videoTimeline") return false
        const nodes = latestNodesRef.current
        const plan = planTimelineDrop(sourceNodeId, sourcePortType, nodes,
            pipelineConnections(nodes, latestConnectionsRef.current, frameImagesRef?.current), sourcePortId)
        if (!plan) return false
        if (plan.kind === "still") {
            const source = latestNodesRef.current.find(n => n.id === sourceNodeId)
            return !!source && requestStillDrop(source, sourcePortId, timeline, worldX, worldY)
        }
        if (plan.kind === "make") return makeBakeAndDrop(plan, timeline, worldX, worldY)
        if (plan.kind === "fed") {
            const landing = wireOnLanding(plan.node, plan.portId, timeline)
            if (!landing) return false
            setTimelineDropRequest({
                nodeId: timeline.id, worldX, worldY, guid: "",
                durationSec: plan.durationSec, kind: "video",
                fedOutputOf: { nodeId: plan.node.id, label: plan.node.label },
                wireClip: landing.wireClip,
                nonce: (dropNonceRef.current += 1),
            })
            return true
        }
        const source = plan.source
        // A holder inside a Subgraph is wired from the Subgraph's output.
        const wire = plan.wire
        const landing = wireOnLanding(wire?.node ?? source, wire?.portId, timeline)
        if (!landing) return false
        if (plan.kind === "render") {
            // Pressed where it lives (#874); the clip lands when the board
            // node the Timeline is wired from carries the render.
            emitAction({
                type: "nodeButtonPress", nodeId: source.id, nodeType: source.type, buttonKey: "renderButton",
                ...(plan.path ? { graphPath: plan.path } : {}),
            })
            setTimelineDropRequest({
                nodeId: timeline.id, worldX, worldY, guid: "",
                durationSec: plan.durationSec, kind: "video", hasAudio: false,
                awaitRenderOf: { nodeId: wire?.node.id ?? source.id, label: source.label },
                wireClip: landing.wireClip,
                nonce: (dropNonceRef.current += 1),
            })
            return true
        }
        const params = source.params as Record<string, unknown> | undefined
        // Rendered sources carry no embedded audio; an audio-only Proxy /
        // Audio Source (probe width 0) lands as audio.
        const isProxy = source.type === "videoProxy" || source.type === "video" || source.type === "audioSource"
        setTimelineDropRequest({
            nodeId: timeline.id, worldX, worldY, guid: params?.sourceGuid as string,
            durationSec: plan.durationSec,
            kind: isProxy && ((params?.width as number) || 0) <= 0 ? "audio" : "video",
            hasAudio: isProxy ? (params?.hasAudio as boolean | undefined) : false,
            wireClip: landing.wireClip,
            // Where pointed: the ghost showed this spot.
            nonce: (dropNonceRef.current += 1),
        })
        return true
    }, [latestNodesRef, latestConnectionsRef, frameImagesRef, wireOnLanding, requestStillDrop, makeBakeAndDrop, emitAction])

    // Its own removeConnections action, in the tracks commit's undo step: the
    // Timeline commits through runAsOneStep (VideoTimelineNode's commit).
    // The mounted Timeline names what each wired node publishes, so a
    // filtered video's wire goes with its last clip too (#1060).
    const pruneTimelineWires = useCallback((timelineId: string, tracksValue: unknown, nodes: GraphNode[]) => {
        const staleIds = staleTimelineWireIds(
            timelineId, tracksValue as Parameters<typeof staleTimelineWireIds>[1], nodes, latestConnectionsRef.current,
            getTimelinePublishedGuids(timelineId))
        if (staleIds.length === 0) return
        const staleSet = new Set(staleIds)
        setConnections(prev => {
            const next = prev.filter(c => !staleSet.has(c.id))
            latestConnectionsRef.current = next
            return next
        })
        emitAction({ type: "removeConnections", connectionIds: staleIds })
    }, [latestConnectionsRef, setConnections, emitAction])

    const finishInstanceDrag = useCallback((): boolean => {
        // Cancelled by Escape: no moveNodes.
        if (instanceDragCancelledRef.current) {
            instanceDragCancelledRef.current = false
            return true
        }

        if (!instanceDragRef.current) return false
        const { sourceNode, worldX, worldY, isValidFilter, isValidTransition, isValidSignalGraph, isImageSource, timelineDropPortType, isImageOpSource, cursorWorldX, cursorWorldY } = instanceDragRef.current
        const dropTarget = filterDropTargetRef.current
        const tlTarget = timelineDropTargetRef.current
        const endTimelineDrop = () => {
            instanceDragRef.current = null
            setInstanceDragActive(false)
            timelineDropTargetRef.current = null
            setTimelineDropTarget(null)
            rawDragOffsetRef.current = { x: 0, y: 0 }
            dragOffsetRef.current = { x: 0, y: 0 }
            interimGestureActiveRef.current = false
        }

        // Off a timeline, the image's other alt-drops apply below. On one, the
        // same plan as its wire drop: a still, or a render when it moves.
        if (timelineDropPortType === "image" && tlTarget) {
            const imagePort = sourceNode.outputs.find(p => p.type === "image")
            if (imagePort) dropMediaWireOnTimeline(sourceNode.id, imagePort.id, "image", tlTarget.nodeId, cursorWorldX ?? worldX, cursorWorldY ?? worldY)
            endTimelineDrop()
            return true
        }

        // The source never moves: a send-to-timeline gesture. The timeline maps
        // the point to lane + time. Any outcome swallows the drag.
        if (timelineDropPortType === "video") {
            const timeline = tlTarget ? latestNodesRef.current.find(n => n.id === tlTarget.nodeId) : undefined
            const params = sourceNode.params as Record<string, unknown> | undefined
            const guid = params?.sourceGuid as string | undefined
            const landing = timeline && guid ? wireOnLanding(sourceNode, undefined, timeline) : null
            if (timeline && guid && landing) {
                setTimelineDropRequest({
                    // The CURSOR's spot, not the node's top-left.
                    nodeId: timeline.id, worldX: cursorWorldX ?? worldX, worldY: cursorWorldY ?? worldY, guid,
                    durationSec: videoSourceDropDurationSec(params),
                    // Probe width 0 = audio-only.
                    kind: ((params?.width as number) || 0) <= 0 ? "audio" : "video",
                    hasAudio: params?.hasAudio as boolean | undefined,
                    wireClip: landing.wireClip,
                    nonce: (dropNonceRef.current += 1),
                })
            }
            endTimelineDrop()
            return true
        }

        // From an instance, instanceOf dereferences: filter assignments and
        // pixel reads want the canonical source.
        if (isValidTransition && dropTarget?.kind === "junction" && dropTarget.clipId) {
            // The timeline owns the duration clamp, refusal toast and commit.
            setTransitionDropRequest({
                nodeId: dropTarget.nodeId,
                outgoingClipId: dropTarget.clipId,
                graphRef: sourceNode.instanceOf ?? sourceNode.id,
                nonce: (dropNonceRef.current += 1),
            })
        } else if (isValidSignalGraph && (dropTarget?.kind === "signalClip" || dropTarget?.kind === "signalTrack")) {
            // A shared REFERENCE. One paramChange, so undo
            // is one step for one clip or nine.
            const sourceId = sourceNode.instanceOf ?? sourceNode.id
            const tl = latestNodesRef.current.find(n => n.id === dropTarget.nodeId)
            const tracks = (tl?.params as Record<string, unknown> | undefined)?.tracks
            if (Array.isArray(tracks)) {
                const shaped = tracks as unknown as ReadonlyArray<{ clips: ReadonlyArray<Record<string, unknown>> }>
                const next = dropTarget.kind === "signalClip"
                    ? (dropTarget.clipId ? setClipSignalGraph(shaped, dropTarget.clipId, sourceId) : null)
                    // Alt+Shift skips clips that carry a subgraph; plain Alt
                    // replaces. The modifier rides the target from hit-test
                    // time, so preview and commit agree.
                    : setTrackSignalGraph(shaped, dropTarget.trackIndex ?? 0, sourceId, dropTarget.onlyUnset === true)
                if (next) handleParamChangeRef.current(dropTarget.nodeId, "tracks", next, "commit")
            }
        } else if ((isValidFilter || isImageOpSource) && dropTarget?.kind === "baker") {
            // handleParamChange regrows the node to fit the row and emits the
            // undoable action.
            const sourceId = sourceNode.instanceOf ?? sourceNode.id
            const baker = latestNodesRef.current.find(n => n.id === dropTarget.nodeId)
            const current = (baker?.params as Record<string, unknown> | undefined)?.filters
            const filters = Array.isArray(current) ? current as string[] : []
            handleParamChangeRef.current(dropTarget.nodeId, "filters", [...filters, sourceId], "commit")
        } else if (isValidFilter && dropTarget) {
            const sourceId = sourceNode.instanceOf ?? sourceNode.id
            handleLayerActionRef.current(dropTarget.nodeId, { type: "setFilter", layerId: dropTarget.layerId, filterNodeId: sourceId })
        } else if (isImageSource && !dropTarget
            && frameDrops.nodeImage(sourceNode, cursorWorldX ?? worldX, cursorWorldY ?? worldY, latestNodesRef.current)) {
            // Onto a Frame: the Frame port placed a member copied from the
            // node's pixels.
        } else if (isImageSource && dropTarget?.kind === "flipbookStrip") {
            const sourceId = sourceNode.instanceOf ?? sourceNode.id
            handleFlipbookActionRef?.current?.(dropTarget.nodeId, { type: "insertImageFrame", sourceNodeId: sourceId, index: dropTarget.insertIndex })
        } else if (isImageSource && dropTarget) {
            const sourceId = sourceNode.instanceOf ?? sourceNode.id
            handleLayerActionRef.current(dropTarget.nodeId, { type: "compositeImage", layerId: dropTarget.layerId, sourceNodeId: sourceId })
        } else if (isImageOpSource) {
            // imageOp nodes don't instance: a miss is a no-op, not an untested
            // clone of a Run-gated AI node.
        } else {
            // Only past a distance, so an alt+click doesn't instance.
            const dx = worldX - sourceNode.x
            const dy = worldY - sourceNode.y
            if (Math.abs(dx) > 5 || Math.abs(dy) > 5) {
                const instanceNode = createGraphNode({
                    type: sourceNode.type as NodeType,
                    x: worldX,
                    y: worldY,
                    label: sourceNode.label,
                    params: sourceNode.params ? { ...sourceNode.params } : undefined,
                    width: sourceNode.width,
                    height: sourceNode.height,
                })
                // Point at the root source, so its counter stays on it.
                instanceNode.instanceOf = sourceNode.instanceOf ?? sourceNode.id

                setNodes(prev => {
                    const next = [...prev, instanceNode]
                    latestNodesRef.current = next
                    return next
                })
                bumpNodeZOrder([instanceNode.id])
                selectNodes([instanceNode.id])
                emitAction({ type: "addNode", node: instanceNode })
            }
        }

        instanceDragRef.current = null
        setInstanceDragActive(false)
        filterDropTargetRef.current = null
        setFilterDropTarget(null)
        rawDragOffsetRef.current = { x: 0, y: 0 }
        dragOffsetRef.current = { x: 0, y: 0 }
        interimGestureActiveRef.current = false
        return true
    }, [latestNodesRef, interimGestureActiveRef, rawDragOffsetRef, dragOffsetRef,
        handleLayerActionRef, handleParamChangeRef, setNodes, bumpNodeZOrder, selectNodes, emitAction,
        wireOnLanding, dropMediaWireOnTimeline])

    // Aborted, not completed: no actions.
    const resetInstanceDragForCaptureLoss = useCallback(() => {
        if (instanceDragRef.current) {
            instanceDragRef.current = null
            setInstanceDragActive(false)
            filterDropTargetRef.current = null
            setFilterDropTarget(null)
            timelineDropTargetRef.current = null
            setTimelineDropTarget(null)
        }
    }, [])

    const cancelInstanceDrag = useCallback(() => {
        if (!instanceDragRef.current) return
        instanceDragRef.current = null
        setInstanceDragActive(false)
        filterDropTargetRef.current = null
        setFilterDropTarget(null)
        timelineDropTargetRef.current = null
        setTimelineDropTarget(null)
        rawDragOffsetRef.current = { x: 0, y: 0 }
        dragOffsetRef.current = { x: 0, y: 0 }
        interimGestureActiveRef.current = false
        // So the trailing handleNodeDragEnd doesn't commit a normal move.
        instanceDragCancelledRef.current = true
    }, [rawDragOffsetRef, dragOffsetRef, interimGestureActiveRef])

    const maybeConfirmInstanceDelete = useCallback((nodeIdsToDelete: string[]): boolean => {
        // latestNodesRef is in sync with nodes state, often ahead of it
        // mid-gesture.
        const deleteSet = new Set(nodeIdsToDelete)
        const counts = new Map<string, number>()
        for (const n of latestNodesRef.current) {
            if (n.instanceOf) {
                counts.set(n.instanceOf, (counts.get(n.instanceOf) ?? 0) + 1)
            }
        }
        const sourceIds = nodeIdsToDelete.filter(id => (counts.get(id) ?? 0) > 0)
        if (sourceIds.length === 0) return false

        const sourceSet = new Set(sourceIds)
        const survivingInstanceIds = latestNodesRef.current
            .filter(n => n.instanceOf && sourceSet.has(n.instanceOf) && !deleteSet.has(n.id))
            .map(n => n.id)
        if (survivingInstanceIds.length === 0) return false

        setDeleteConfirmDialog({
            sourceIds,
            survivingInstanceIds,
            otherIds: nodeIdsToDelete.filter(id => !sourceSet.has(id)),
        })
        return true
    }, [latestNodesRef])

    // Copies each source's shared data (e.g. subgraph sidecar) onto its
    // surviving instances, clears their instanceOf, then deletes the sources.
    const handleReleaseInstances = useCallback(() => {
        if (!deleteConfirmDialog) return
        const { sourceIds, survivingInstanceIds, otherIds } = deleteConfirmDialog

        const sourceSet = new Set(sourceIds)
        const survivingSet = new Set(survivingInstanceIds)
        const deleteSet = new Set([...sourceIds, ...otherIds])

        const sourceSubgraphData = new Map<string, unknown>()
        for (const n of latestNodesRef.current) {
            if (sourceSet.has(n.id)) {
                const sg = (n as GraphNode & { subgraph?: unknown }).subgraph
                if (sg !== undefined) sourceSubgraphData.set(n.id, sg)
            }
        }

        const newNodes = latestNodesRef.current
            .map(n => {
                if (survivingSet.has(n.id) && n.instanceOf && sourceSet.has(n.instanceOf)) {
                    const sg = sourceSubgraphData.get(n.instanceOf)
                    const released: GraphNode = { ...n, instanceOf: undefined }
                    if (sg !== undefined) {
                        ;(released as GraphNode & { subgraph?: unknown }).subgraph =
                            JSON.parse(JSON.stringify(sg))
                    }
                    return released
                }
                return n
            })
            .filter(n => !deleteSet.has(n.id))

        const newConnections = latestConnectionsRef.current.filter(
            c => !deleteSet.has(c.fromNodeId) && !deleteSet.has(c.toNodeId)
        )

        disposeBrushEnginesRef.current([...deleteSet])
        for (const id of deleteSet) {
            measuredNodeHeights.current.delete(id)
            releaseHistoryPlayerRef.current(id)
        }
        removeNodeZOrder(deleteSet)

        // One setGraph through useGraphActions, so the parent's sync won't
        // revert the release.
        emitAction({
            type: "setGraph",
            graph: { nodes: newNodes, connections: newConnections },
            label: sourceIds.length === 1
                ? `Release ${survivingInstanceIds.length} instance${survivingInstanceIds.length === 1 ? "" : "s"}`
                : `Release instances of ${sourceIds.length} subgraphs`,
        })

        // Set now for a responsive UI; the sync effect confirms it next render.
        setNodes(newNodes)
        latestNodesRef.current = newNodes
        setConnections(newConnections)
        latestConnectionsRef.current = newConnections

        clearSelection()
        setDeleteConfirmDialog(null)
    }, [deleteConfirmDialog, latestNodesRef, latestConnectionsRef, measuredNodeHeights,
        disposeBrushEnginesRef, releaseHistoryPlayerRef, setNodes, setConnections, removeNodeZOrder,
        emitAction, clearSelection])

    const handleDeleteAllInstances = useCallback(() => {
        if (!deleteConfirmDialog) return
        const { sourceIds, survivingInstanceIds, otherIds } = deleteConfirmDialog
        performDeleteNodesRef.current([...sourceIds, ...survivingInstanceIds, ...otherIds])
        setDeleteConfirmDialog(null)
    }, [deleteConfirmDialog, performDeleteNodesRef])

    return {
        instanceDragRef,
        instanceDragActive,
        filterDropTargetRef,
        filterDropTarget,
        setFilterDropTarget,
        timelineDropTargetRef,
        timelineDropPreviewRegistryRef,
        timelineDropPreviewBumpRef,
        timelineDropTarget,
        setTimelineDropTarget,
        timelineDropRequest,
        transitionDropRequest,
        dropMediaWireOnTimeline,
        dropSignalWireOnTimeline,
        signalBindRequest,
        altKeyOnSelectRef,
        beginInstanceDrag,
        finishInstanceDrag,
        resetInstanceDragForCaptureLoss,
        cancelInstanceDrag,
        deleteConfirmDialog,
        setDeleteConfirmDialog,
        maybeConfirmInstanceDelete,
        handleReleaseInstances,
        handleDeleteAllInstances,
        pruneTimelineWires,
    }
}
