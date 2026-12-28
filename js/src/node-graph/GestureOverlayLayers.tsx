// Isolated gesture layers: the gesture mounts the layer once, the pointer
// handler mutates a live ref and calls `bumpRef.current?.()`, and only the
// layer re-renders per move, never NodeGraph. Pinned by the render-count
// probe + node-graph-gesture-isolation.test.tsx.

import React, { useCallback, useEffect, useRef, useState } from "react"
import { View, Text, NoticeBubble } from "../components"
import { useColors, useShadows, useSizing, useSpacing, useTooltipColors, useTypography } from "../theme"
import { Connection } from "./Connection"
import type { ConnectionDragState, GraphNode, Connection as GraphConnection } from "./types"
import { planTimelineDrop, timelineDropDurationSec, type TimelineDropGeometry, type TimelineDropResolver } from "./videoNodeShared"
import { pipelineConnections } from "../graph-model"
import type { FrameImageElement } from "../graph-model"
import type { TimelineTrack } from "../video"
import type { BoxSelectState, DropRefusal } from "./hooks/types"

/** Above every node slot (zIndex = document order * Z_STRIDE). The number
 *  NodeGraph and BoardVectorContent use for chrome that must clear the
 *  board. */
const ABOVE_NODES_Z = 1_000_000_000

interface BoxSelectMarqueeLayerProps {
    /** Flips only at gesture start/end. */
    active: boolean
    /** Mutated per move by useBoxSelect.updateBoxSelect. */
    rectRef: React.MutableRefObject<BoxSelectState | null>
    /** Host calls bumpRef.current?.() after each mutation. */
    bumpRef: React.MutableRefObject<(() => void) | null>
    fill: string
    border: string
}

export function BoxSelectMarqueeLayer({ active, rectRef, bumpRef, fill, border }: BoxSelectMarqueeLayerProps) {
    const [, setTick] = useState(0)
    const bump = useCallback(() => setTick(t => t + 1), [])
    bumpRef.current = bump
    useEffect(() => {
        return () => { bumpRef.current = null }
    }, [bumpRef])

    if (!active) return null
    const r = rectRef.current
    if (!r) return null

    return (
        <View
            style={{
                position: "absolute",
                left: Math.min(r.startX, r.currentX),
                top: Math.min(r.startY, r.currentY),
                width: Math.abs(r.currentX - r.startX),
                height: Math.abs(r.currentY - r.startY),
                backgroundColor: fill,
                borderWidth: 1,
                borderColor: border,
                pointerEvents: "none",
            }}
        />
    )
}

interface ConnectionDragPreviewLayerProps {
    /** Flips at drag promote/end. */
    active: boolean
    /** Cursor mutated per move by updateCursor. */
    liveRef: React.MutableRefObject<ConnectionDragState | null>
    /** Reads viewport SharedValues live. */
    screenToWorld: (x: number, y: number) => { x: number; y: number }
    bumpRef: React.MutableRefObject<(() => void) | null>
}

export function ConnectionDragPreviewLayer({ active, liveRef, screenToWorld, bumpRef }: ConnectionDragPreviewLayerProps) {
    const [, setTick] = useState(0)
    const bump = useCallback(() => setTick(t => t + 1), [])
    bumpRef.current = bump
    useEffect(() => {
        return () => { bumpRef.current = null }
    }, [bumpRef])

    if (!active) return null
    const ds = liveRef.current
    if (!ds) return null

    const fromScreenX = ds.sourceIsOutput ? ds.sourceX : ds.cursorX
    const fromScreenY = ds.sourceIsOutput ? ds.sourceY : ds.cursorY
    const toScreenX = ds.sourceIsOutput ? ds.cursorX : ds.sourceX
    const toScreenY = ds.sourceIsOutput ? ds.cursorY : ds.sourceY
    const from = screenToWorld(fromScreenX, fromScreenY)
    const to = screenToWorld(toScreenX, toScreenY)

    // The target side faces the source's.
    const srcSide = ds.sourcePortSide
    const targetSide = srcSide === "right" ? "left" : "right"

    return (
        <Connection
            fromX={from.x}
            fromY={from.y}
            toX={to.x}
            toY={to.y}
            fromSide={ds.sourceIsOutput ? srcSide : targetSide}
            toSide={ds.sourceIsOutput ? targetSide : srcSide}
            portType={ds.sourcePortType}
            strokeWidth={2}
            isTemporary={true}
        />
    )
}

/** How long a refused drop's reason stays up. */
const DROP_REFUSAL_MS = 2500

interface DropRefusalNoticeProps {
    /** useConnectionDrag's refuseDrop and NodeGraph's drop call what this registers; null hides. */
    showRef: React.MutableRefObject<((refusal: DropRefusal | null) => void) | null>
}

/** Why a wire drop made nothing, or what it unplugged, at the drop for a
 *  moment (#1060): "Image can't take a video", "Disconnected Levels > Image".
 *  Its own state, so it never renders NodeGraph; the next wire drag hides
 *  it. Screen space, so it reads at any zoom. */
export function DropRefusalNotice({ showRef }: DropRefusalNoticeProps) {
    const [refusal, setRefusal] = useState<DropRefusal | null>(null)
    const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
    const show = useCallback((next: DropRefusal | null) => {
        if (timerRef.current) clearTimeout(timerRef.current)
        timerRef.current = next ? setTimeout(() => { timerRef.current = null; setRefusal(null) }, DROP_REFUSAL_MS) : null
        setRefusal(next)
    }, [])
    showRef.current = show
    useEffect(() => {
        return () => {
            showRef.current = null
            if (timerRef.current) clearTimeout(timerRef.current)
        }
    }, [showRef])
    const sp = useSpacing()

    if (!refusal) return null
    return (
        <NoticeBubble
            testID="drop-refusal-notice"
            text={refusal.text}
            style={{ left: refusal.x + sp.md, top: refusal.y + sp.md, zIndex: ABOVE_NODES_Z }}
        />
    )
}

interface TimelineDropPreviewLayerProps {
    /** Video sources get the same ghost on an alt-instance drag. */
    instanceRef?: React.MutableRefObject<import("./hooks/types").InstanceDragState | null>
    /** Flips only at the start/end of a VIDEO wire drag. */
    active: boolean
    /** Cursor mutated per move by updateCursor. */
    liveRef: React.MutableRefObject<ConnectionDragState | null>
    /** Reads viewport SharedValues live. */
    screenToWorld: (x: number, y: number) => { x: number; y: number }
    /** Host calls bumpRef.current?.() after each mutation. */
    bumpRef: React.MutableRefObject<(() => void) | null>
    /** Published by each VideoTimelineNode. */
    registryRef: React.MutableRefObject<Map<string, TimelineDropResolver>>
    /** For the dragged source's duration (ghost width). */
    nodesRef: React.MutableRefObject<GraphNode[]>
    /** Resolve the effective source through pass-throughs (a Monitor wire ->
     *  the Render it shows) and gate the ghost on it. */
    connectionsRef: React.MutableRefObject<GraphConnection[]>
    /** Node-sourced Frame members: the drop's time walk follows them. */
    frameImagesRef?: React.MutableRefObject<FrameImageElement[]>
}

// Lives here, not on the timeline node, because that node is frozen mid-gesture
// and can't repaint. Geometry comes from the target timeline's live resolver,
// so lane/time/snap match what a release commits.
export function TimelineDropPreviewLayer({ active, liveRef, instanceRef, screenToWorld, bumpRef, registryRef, nodesRef, connectionsRef, frameImagesRef }: TimelineDropPreviewLayerProps) {
    const colors = useColors()
    const [, setTick] = useState(0)
    const bump = useCallback(() => setTick(t => t + 1), [])
    bumpRef.current = bump
    useEffect(() => {
        return () => { bumpRef.current = null }
    }, [bumpRef])

    if (!active) return null
    // A video WIRE drag and an alt INSTANCE drag of a video source share the
    // ghost.
    const ds = liveRef.current
    const inst = instanceRef?.current
    let world: { x: number; y: number }
    let sourceNodeId: string
    let sourcePortId: string | undefined
    let portType: string
    if (ds && ds.sourceIsOutput && (ds.sourcePortType === "video" || ds.sourcePortType === "image")) {
        world = screenToWorld(ds.cursorX, ds.cursorY)
        sourceNodeId = ds.sourceNodeId
        sourcePortId = ds.sourcePortId
        portType = ds.sourcePortType
    } else if (inst && inst.timelineDropPortType && inst.cursorWorldX !== undefined && inst.cursorWorldY !== undefined) {
        world = { x: inst.cursorWorldX, y: inst.cursorWorldY }
        sourceNodeId = inst.sourceNode.id
        portType = inst.timelineDropPortType
    } else return null
    // The SAME resolution the drop uses, so the ghost never promises a drop
    // that fails (a Monitor fed by a Timeline shows nothing).
    const nodes = nodesRef.current
    const plan = planTimelineDrop(sourceNodeId, portType, nodes,
        pipelineConnections(nodes, connectionsRef.current, frameImagesRef?.current), sourcePortId)
    if (!plan) return null
    let geo: TimelineDropGeometry | null = null
    let targetId = ""
    for (const [id, resolver] of registryRef.current) {
        const g = resolver(world.x, world.y, Math.max(0.1, plan.durationSec || 1))
        if (g) { geo = g; targetId = id; break }
    }
    if (!geo) return null
    // A clip that runs to the composition's end is as long as where it lands
    // says; the resolver's time does not depend on the length it draws.
    if (plan.kind === "make") {
        const tracks = (nodes.find(n => n.id === targetId)?.params as { tracks?: TimelineTrack[] } | undefined)?.tracks
        const g = registryRef.current.get(targetId)?.(world.x, world.y, Math.max(0.1, timelineDropDurationSec(plan, tracks, geo.timeSec)))
        if (g) geo = g
    }

    return (
        // An explicit zIndex: node slots stack at document order * stride, so
        // at 0 every later node painted over the ghost.
        <View style={{ position: "absolute", left: 0, top: 0, width: 0, height: 0, pointerEvents: "none", zIndex: ABOVE_NODES_Z }}>
            {/* Body highlight (accent border over the target timeline). */}
            <View
                testID="timeline-drop-highlight"
                style={{
                    position: "absolute", left: geo.body.left, top: geo.body.top, width: geo.body.width, height: geo.body.height,
                    borderWidth: 2, borderColor: colors.accent, borderRadius: 4, pointerEvents: "none",
                }}
            />
            {/* Provisional clip ghost at the cursor's lane + time. */}
            <View
                testID="timeline-drop-ghost"
                style={{
                    position: "absolute", left: geo.ghost.left, top: geo.ghost.top, width: geo.ghost.width, height: geo.ghost.height,
                    backgroundColor: colors.surfaceHover, borderWidth: 1, borderColor: colors.accent, borderRadius: 4, pointerEvents: "none",
                }}
            />
            {/* Off-screen debug probe: the resolved target + lane + time, so a pin can
                assert the ghost follows the cursor mid-drag WITHOUT flushAll defeating
                the frozen-board freeze (this layer, not the board, repaints via bump). */}
            <Text testID="timeline-drop-debug" style={{ position: "absolute", left: -9999, top: -9999 }}>
                {`${targetId}:${geo.trackIndex}:${geo.timeSec.toFixed(2)}`}
            </Text>
        </View>
    )
}
