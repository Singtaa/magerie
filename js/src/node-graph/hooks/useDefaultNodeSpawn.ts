// Drag a port into empty space to spawn a node. Output drags spawn a default
// DESTINATION (PORT_TYPE_DEFAULTS); input
// drags from an empty input spawn a default SOURCE (PORT_TYPE_SOURCE_DEFAULTS)
// wired back into it; one from a held input lets its wire go and makes
// nothing (a disconnect, `removeConnections`). One drag, one undo step
// (`addNodeWithConnection`); the made node becomes the selection, as an Omni
// menu add's does. A drag with no default never cancels silently:
// it says "none", and the release opens the Omni menu filtered to the nodes
// that fit, as Alt+release does. Only a
// system-owned (managed) wire says "refused".
//
// `trySpawnNodeTypeForDrag` is the same with the type CHOSEN (Alt+release
// opens the Omni menu filtered to compatible nodes): it wires the first
// compatible port, or the default's own port and params when the choice IS
// the default.

import { useCallback } from "react"
import type { Dispatch, MutableRefObject, SetStateAction } from "react"
import type { GraphNode, Connection as ConnectionData, ConnectionDragState, NodeGraphAction } from "../types"
import { NODE_WIDTH, NODE_HEIGHT } from "../types"
import { nearestFreeSpot } from "../spawnPlacement"
import { createGraphNode, getPortLocalOffset } from "../nodeFactory"
import { isPortVisibleForParams, arePortTypesCompatible, portTakesType, portTakerOf } from "../../graph-model"
import { followsInput, wireRules } from "../../nodes"
import { generateConnectionId } from "../../document"
import { nodeRegistry, getPortTypeDefault, getPortTypeSourceDefault, sourceParamsForValue } from "../../nodes"
import type { DefaultDestination } from "../../nodes"
import type { DragSpawn, UseDefaultNodeSpawnOptions, UseDefaultNodeSpawnResult } from "./types"

/** Structural view of a script node's `portManifest` entry (the //@input
 *  directive record): enough to seed a spawned source node's label + value. */
interface DirectiveManifestEntry {
    name: string
    default?: number[]
}

/** The default a drag would spawn (the port-type table), or null when there
 *  is none. */
export function defaultSpawnForDrag(
    drag: Pick<ConnectionDragState, "sourcePortType" | "sourceIsOutput">,
): { nodeType: string; portId?: string; initialParams?: Record<string, unknown> } | null {
    if (drag.sourceIsOutput) {
        const destination: DefaultDestination | null = getPortTypeDefault(drag.sourcePortType)
        return destination ? { nodeType: destination.nodeType, portId: destination.inputPortId, initialParams: destination.initialParams } : null
    }
    const source = getPortTypeSourceDefault(drag.sourcePortType)
    return source ? { nodeType: source.nodeType, portId: source.outputPortId, initialParams: source.initialParams } : null
}

export function useDefaultNodeSpawn(options: UseDefaultNodeSpawnOptions): UseDefaultNodeSpawnResult {
    const {
        latestNodesRef,
        latestConnectionsRef,
        setNodes,
        setConnections,
        screenToWorld,
        bumpNodeZOrder,
        selectNodes,
        emitAction,
        measuredNodeHeights,
        containerSize,
        getViewport,
    } = options

    const spawnForDrag = useCallback((drag: ConnectionDragState, chosenType?: string): DragSpawn => {
        const sourceNode = latestNodesRef.current.find(n => n.id === drag.sourceNodeId)
        if (!sourceNode) return "none"

        // A wire pulled off a held input and let go on the board is a
        // disconnect: it goes, and nothing is made. A chosen type (Alt+release)
        // still replaces it.
        if (!drag.sourceIsOutput && !chosenType) {
            const held = latestConnectionsRef.current.find(
                c => c.toNodeId === drag.sourceNodeId && c.toPortId === drag.sourcePortId
            )
            if (held?.managed) return "refused"
            if (held) {
                setConnections(prev => {
                    const next = prev.filter(c => c.id !== held.id)
                    latestConnectionsRef.current = next
                    return next
                })
                emitAction({ type: "removeConnections", connectionIds: [held.id] })
                return "done"
            }
        }

        // A chosen type, else the port-type default,
        // else cancel. A chosen type that IS the default keeps its port and
        // params (a Number's mode).
        const fallback = defaultSpawnForDrag(drag)
        const spec: { nodeType: string; portId?: string; initialParams?: Record<string, unknown> } | null =
            !chosenType || chosenType === fallback?.nodeType ? fallback : { nodeType: chosenType }
        if (!spec) return "none"
        const useDefault = spec === fallback
        const spawnNodeType = spec.nodeType
        let spawnInitialParams = spec.initialParams
        const spawnPortId = spec.portId                  // registry id on the new node
        let spawnLabel: string | undefined       // directive-named inputs label the new node
        if (!drag.sourceIsOutput) {
            // //@input directive inputs carry a name and a default in the
            // portManifest: the spawned source opens named after the port, at that
            // value.
            const draggedPort = sourceNode.inputs.find(p => p.id === drag.sourcePortId)
            const manifest = (sourceNode.params as { portManifest?: DirectiveManifestEntry[] } | undefined)?.portManifest
            const entry = draggedPort && manifest?.find(m => m.name === draggedPort.name)
            if (entry) {
                spawnLabel = entry.name
                // The declared default seeds only the default source node,
                // whose params it was written for.
                if (entry.default && useDefault) {
                    const seeded = sourceParamsForValue(drag.sourcePortType, entry.default)
                    if (seeded) spawnInitialParams = { ...spawnInitialParams, ...seeded }
                }
            }
        }
        if (!nodeRegistry.get(spawnNodeType)) {
            console.warn(`port-type default references unregistered node type "${spawnNodeType}"`)
            return "none"
        }

        // An occupied input is replaced (inputs take one). Managed connections
        // are system-owned: no replace, no spawn.
        let replaceConnectionId: string | undefined
        if (!drag.sourceIsOutput) {
            const existing = latestConnectionsRef.current.find(
                c => c.toNodeId === drag.sourceNodeId && c.toPortId === drag.sourcePortId
            )
            if (existing?.managed) return "refused"
            replaceConnectionId = existing?.id
        }

        // initialParams: multi-modal nodes (Number) gate the visible port on
        // `mode`.
        const newNode = createGraphNode({
            type: spawnNodeType,
            x: 0,
            y: 0,
            label: spawnLabel,
            params: spawnInitialParams,
        })

        // Registry id -> runtime id; output drags wire into the new node's INPUT,
        // input drags from its OUTPUT.
        const newNodePorts = drag.sourceIsOutput ? newNode.inputs : newNode.outputs
        let newNodePortId: string
        if (spawnPortId) {
            newNodePortId = `${newNode.id}-${spawnPortId}`
        } else {
            // First type-compatible visible port (output type -> input type).
            const newParams = newNode.params as Record<string, unknown> | undefined
            const candidate = newNodePorts.find(p =>
                isPortVisibleForParams(p, newParams) &&
                (drag.sourceIsOutput
                    ? portTakesType(drag.sourcePortType, p.type, portTakerOf(wireRules, newNode.type))
                    : portTakesType(p.type, drag.sourcePortType, portTakerOf(wireRules, sourceNode.type)))
            )
            if (!candidate) return "none"
            newNodePortId = candidate.id
        }

        // Place the node so the wired port lands at the cursor
        const offset = getPortLocalOffset(newNode, newNodePortId, !drag.sourceIsOutput)
        if (!offset) return "none"
        const world = screenToWorld(drag.cursorX, drag.cursorY)
        newNode.x = world.x - offset.x
        newNode.y = world.y - offset.y
        // Clear of every node and Frame, as near the release as room allows,
        // on the board the user sees (a keyboard add steps clear the same
        // way, spawnPlacement). The wire follows the node.
        const { width: cw, height: ch } = containerSize.current
        const vp = getViewport()
        const spot = nearestFreeSpot(
            { x: newNode.x, y: newNode.y, width: newNode.width ?? NODE_WIDTH, height: newNode.height ?? NODE_HEIGHT },
            latestNodesRef.current.map(n => ({
                x: n.x, y: n.y,
                width: n.width ?? NODE_WIDTH,
                height: n.height ?? measuredNodeHeights.current.get(n.id) ?? NODE_HEIGHT,
            })),
            { x: -vp.x / vp.scale, y: -vp.y / vp.scale, width: cw / vp.scale, height: ch / vp.scale },
        )
        newNode.x = spot.x
        newNode.y = spot.y

        // Direction is always output → input (Connection invariant)
        const connection: ConnectionData = drag.sourceIsOutput
            ? {
                id: generateConnectionId(),
                fromNodeId: drag.sourceNodeId,
                fromPortId: drag.sourcePortId,
                toNodeId: newNode.id,
                toPortId: newNodePortId,
            }
            : {
                id: generateConnectionId(),
                fromNodeId: newNode.id,
                fromPortId: newNodePortId,
                toNodeId: drag.sourceNodeId,
                toPortId: drag.sourcePortId,
            }

        setNodes(prev => {
            const next = [...prev, newNode]
            latestNodesRef.current = next
            return next
        })
        setConnections(prev => {
            const filtered = replaceConnectionId
                ? prev.filter(c => c.id !== replaceConnectionId)
                : prev
            const next = [...filtered, connection]
            latestConnectionsRef.current = next
            return next
        })

        // The node just made is the selected one, as an Omni menu add is:
        // its keys work on it, and its name pill shows.
        selectNodes([newNode.id])
        bumpNodeZOrder([newNode.id])

        emitAction({
            type: "addNodeWithConnection",
            node: newNode,
            connection,
            ...(replaceConnectionId ? { removeConnectionId: replaceConnectionId } : {}),
        })
        return "done"
    }, [latestNodesRef, latestConnectionsRef, setNodes, setConnections, screenToWorld, bumpNodeZOrder, selectNodes, emitAction, measuredNodeHeights, containerSize, getViewport])

    const tryCreateDefaultNodeForDrag = useCallback((drag: ConnectionDragState) => spawnForDrag(drag), [spawnForDrag])
    const trySpawnNodeTypeForDrag = useCallback((drag: ConnectionDragState, nodeType: string) => spawnForDrag(drag, nodeType) === "done", [spawnForDrag])

    return { tryCreateDefaultNodeForDrag, trySpawnNodeTypeForDrag }
}
