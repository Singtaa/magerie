import { useState, useCallback, useRef, useMemo } from "react"
import type { PointerEvent } from "../../styles"
import type {
    ConnectionDragState,
    PortIdentifier,
    Connection,
    PortType,
    GraphNode,
} from "../types"
import { canConnect } from "../types"
import { getRootGraphHandle, videoFedNodeIds, wireTypeCheck, wouldCreateCycle } from "../../graph-model"
import { followsInput, wireRules } from "../../nodes"
import { compositeWireCheck, isWirablePort } from "../editRules"
import type { UseConnectionDragOptions, UseConnectionDragResult } from "./types"

const DRAG_THRESHOLD = 5  // px

/** GraphCore::CanConnect's reason when only a wire below the follower it
 *  flips would break. */
const NATIVE_BREAKS_BELOW = "incompatible port types downstream"

export function useConnectionDrag(
    options: UseConnectionDragOptions
): UseConnectionDragResult {
    const { nodes, connections, getPortScreenPosition, onConnectionCreate, dropRefusalRef } = options

    // Pointer down, before the threshold.
    const [pendingDrag, setPendingDrag] = useState<ConnectionDragState | null>(null)
    const [activeDrag, setActiveDrag] = useState<ConnectionDragState | null>(null)
    const [hoveredPort, setHoveredPort] = useState<PortIdentifier | null>(null)

    // startDrag reaches every <Port>: a new identity per graph change would
    // re-render every port circle.
    const nodesRef = useRef(nodes)
    nodesRef.current = nodes
    const pendingDragRef = useRef<ConnectionDragState | null>(null)
    const activeDragRef = useRef<ConnectionDragState | null>(null)

    const startPosRef = useRef<{ x: number; y: number } | null>(null)
    const hasCrossedThreshold = useRef(false)
    const connectionsRef = useRef(connections)
    connectionsRef.current = connections

    // Type-compat and structure go through the native graph shadow, kept in
    // lockstep with React state. visibleWhen and `managed` connections are
    // JS-only and stay here.
    const validDropTargets = useMemo((): PortIdentifier[] => {
        const dragState = activeDrag || pendingDrag
        if (!dragState) return []

        const targets: PortIdentifier[] = []
        const sourcePort: PortIdentifier = {
            nodeId: dragState.sourceNodeId,
            portId: dragState.sourcePortId,
            isOutput: dragState.sourceIsOutput,
        }
        // Mounts without the action-log layer (some tests) leave the shadow
        // stale: no drag source there means the pure-JS validators.
        const rawHandle = getRootGraphHandle()
        const handle =
            rawHandle && rawHandle.hasNode(dragState.sourceNodeId) ? rawHandle : null
        // Native types a follower only as far as it can see (a dynamic port
        // is Any), so where a follower is involved the exact rule (#1060)
        // runs here too. Elsewhere native stays the type check.
        const fedBefore = videoFedNodeIds(nodes, connections, followsInput)
        const composite = compositeWireCheck(nodes, connections, followsInput)
        const dragNode = nodes.find(n => n.id === dragState.sourceNodeId)

        for (const node of nodes) {
            const portsToCheck = dragState.sourceIsOutput ? node.inputs : node.outputs
            const isOutput = !dragState.sourceIsOutput

            for (const port of portsToCheck) {
                // JS-only rules, shared with agents' wires.
                if (!isWirablePort(node, port, isOutput, connections)) continue

                const targetPort: PortIdentifier = {
                    nodeId: node.id,
                    portId: port.id,
                    isOutput,
                }

                const fromNodeId = dragState.sourceIsOutput ? dragState.sourceNodeId : node.id
                const fromPortId = dragState.sourceIsOutput ? dragState.sourcePortId : port.id
                const toNodeId   = dragState.sourceIsOutput ? node.id    : dragState.sourceNodeId
                const toPortId   = dragState.sourceIsOutput ? port.id    : dragState.sourcePortId
                if (handle) {
                    // Native: type, same-node, duplicate, direction and
                    // replacesConnectionId. A break below is the JS rule's
                    // call (wireTypeCheck): the drop unplugs it.
                    const native = handle.canConnect(fromNodeId, fromPortId, toNodeId, toPortId)
                    if (!native.ok && native.reason !== NATIVE_BREAKS_BELOW) continue
                } else {
                    // No native binding (tests).
                    if (!canConnect(sourcePort, targetPort, connections).valid) continue
                }
                const toNode = dragState.sourceIsOutput ? node : dragNode
                const followerInvolved = fedBefore.has(fromNodeId) || (toNode !== undefined && followsInput(toNode.type))
                if ((!handle || followerInvolved)
                    && wireTypeCheck(nodes, connections, { fromNodeId, fromPortId, toNodeId, toPortId }, wireRules, fedBefore).own) continue
                // Only a video can be a Timeline's picture.
                const fromType = dragState.sourceIsOutput ? dragState.sourcePortType : port.type
                if (fromType === "video" && composite({ fromNodeId, fromPortId, toNodeId, toPortId })) continue
                targets.push(targetPort)
            }
        }

        return targets
    }, [activeDrag, pendingDrag, nodes, connections])

    const startDrag = useCallback((
        nodeId: string,
        portId: string,
        isOutput: boolean,
        portType: PortType,
        e: PointerEvent
    ) => {
        const pos = getPortScreenPosition(nodeId, portId, isOutput)
        if (!pos) return

        const node = nodesRef.current.find(n => n.id === nodeId)
        const port = node ? (isOutput ? node.outputs : node.inputs).find(p => p.id === portId) : undefined
        const portSide = port?.side ?? (isOutput ? "right" as const : "left" as const)

        // Window coords: the same whichever element got the event.
        startPosRef.current = { x: e.x, y: e.y }
        hasCrossedThreshold.current = false

        // The cursor starts at the port (container-relative, like updateCursor),
        // so the line starts exactly there.
        const initialState: ConnectionDragState = {
            sourceNodeId: nodeId,
            sourcePortId: portId,
            sourceIsOutput: isOutput,
            sourcePortType: portType,
            sourcePortSide: portSide,
            sourceX: pos.x,
            sourceY: pos.y,
            cursorX: pos.x,
            cursorY: pos.y,
        }

        pendingDragRef.current = initialState
        setPendingDrag(initialState)
        dropRefusalRef.current?.(null)
    }, [getPortScreenPosition])

    const updateCursor = useCallback((containerX: number, containerY: number, windowX: number, windowY: number) => {
        if (!pendingDragRef.current && !activeDragRef.current) return

        if (!hasCrossedThreshold.current && startPosRef.current) {
            const dx = windowX - startPosRef.current.x
            const dy = windowY - startPosRef.current.y
            const distance = Math.sqrt(dx * dx + dy * dy)
            if (distance < DRAG_THRESHOLD) return

            hasCrossedThreshold.current = true
            if (pendingDragRef.current) {
                const promoted = { ...pendingDragRef.current, cursorX: containerX, cursorY: containerY }
                activeDragRef.current = promoted
                setActiveDrag(promoted)
                pendingDragRef.current = null
                setPendingDrag(null)
            }
            return
        }

        // In-place on purpose: no render per move, and the drag's identity
        // stays frozen so validDropTargets (native canConnect per candidate)
        // runs once per drag.
        const cur = activeDragRef.current
        if (cur) {
            cur.cursorX = containerX
            cur.cursorY = containerY
        }
    }, [])

    const endDrag = useCallback(() => {
        if (activeDrag && hoveredPort) {
            const fromNodeId = activeDrag.sourceIsOutput ? activeDrag.sourceNodeId : hoveredPort.nodeId
            const fromPortId = activeDrag.sourceIsOutput ? activeDrag.sourcePortId : hoveredPort.portId
            const toNodeId = activeDrag.sourceIsOutput ? hoveredPort.nodeId : activeDrag.sourceNodeId
            const toPortId = activeDrag.sourceIsOutput ? hoveredPort.portId : activeDrag.sourcePortId

            onConnectionCreate({
                fromNodeId,
                fromPortId,
                toNodeId,
                toPortId,
            })
        }

        pendingDragRef.current = null
        activeDragRef.current = null
        setPendingDrag(null)
        setActiveDrag(null)
        setHoveredPort(null)
        startPosRef.current = null
        hasCrossedThreshold.current = false
    }, [activeDrag, hoveredPort, onConnectionCreate])

    const cancelDrag = useCallback(() => {
        pendingDragRef.current = null
        activeDragRef.current = null
        setPendingDrag(null)
        setActiveDrag(null)
        setHoveredPort(null)
        startPosRef.current = null
        hasCrossedThreshold.current = false
    }, [])

    const refuseDrop = useCallback((nodeId: string, x: number, y: number) => {
        const drag = activeDragRef.current
        const node = nodesRef.current.find(n => n.id === nodeId)
        const text = drag && node ? refusalReason(drag, node, nodesRef.current, connectionsRef.current, x, y, getPortScreenPosition) : null
        cancelDrag()
        if (text) dropRefusalRef.current?.({ text, x, y })
    }, [cancelDrag, getPortScreenPosition])

    return {
        dragState: activeDrag,
        dragStateLiveRef: activeDragRef,
        validDropTargets,
        hoveredPort,
        startDrag,
        updateCursor,
        setHoveredPort,
        endDrag,
        cancelDrag,
        refuseDrop,
        dropRefusalRef,
    }
}

/** What the board says when a drag released at (x, y) over `node` makes
 *  nothing: the reason at its port nearest the release, on the drag's far
 *  side. Null when nothing needs saying (the drag's own node, the wire
 *  already there). */
function refusalReason(
    drag: ConnectionDragState,
    node: GraphNode,
    nodes: GraphNode[],
    connections: Connection[],
    x: number,
    y: number,
    getPortScreenPosition: UseConnectionDragOptions["getPortScreenPosition"],
): string | null {
    if (node.id === drag.sourceNodeId) return null
    const label = node.label || node.type
    const isOutput = !drag.sourceIsOutput
    const ports = isOutput ? node.outputs : node.inputs
    if (ports.length === 0) return `${label} has no ${isOutput ? "outputs" : "inputs"}`
    let nearest: { id: string } | null = null
    let nearestDist = Infinity
    for (const port of ports) {
        const pos = getPortScreenPosition(node.id, port.id, isOutput)
        if (!pos) continue
        const dist = Math.hypot(pos.x - x, pos.y - y)
        if (dist < nearestDist) { nearestDist = dist; nearest = port }
    }
    if (!nearest) return `${label} can't take this wire`
    const wire = drag.sourceIsOutput
        ? { fromNodeId: drag.sourceNodeId, fromPortId: drag.sourcePortId, toNodeId: node.id, toPortId: nearest.id }
        : { fromNodeId: node.id, fromPortId: nearest.id, toNodeId: drag.sourceNodeId, toPortId: drag.sourcePortId }
    if (connections.some(c => c.fromNodeId === wire.fromNodeId && c.fromPortId === wire.fromPortId
        && c.toNodeId === wire.toNodeId && c.toPortId === wire.toPortId)) return null
    return compositeWireCheck(nodes, connections, followsInput)(wire)
        ?? wireTypeCheck(nodes, connections, wire, wireRules).own
        ?? (wouldCreateCycle(wire.fromNodeId, wire.toNodeId, connections) ? "That would make a loop" : null)
        ?? `${label} can't take this wire`
}
