// The port CIRCLES on a node slot: absolutely positioned SIBLINGS of the body,
// placed by `portPosition.ts`. The label rows are in `NodePortsSection.tsx`;
// that split is why the reorder gesture lives above both.

import React from "react"
import { Port } from "./Port"
import { nodeRegistry } from "../nodes"
import { isUnplacedTimelinePort, isTimelineMediaPort } from "../video"
import { isPortVisibleForParams, type GraphNode } from "./types"
import { isQuietInput } from "./repeatedInputs"
import type { SharedTransform } from "../styles"
import type { SubgraphPortReorder } from "./hooks"
import type { GraphNodeSlotCtx, SlotFacts } from "./GraphNodeSlot"
import type { NodeInteractionStore } from "./interactionStore"

/** autoHidePorts nodes show ports when hovered, selected, wired, or a valid
 *  drop target; a quiet input (repeatedInputs) only for the last two. Wired
 *  means by a wire that is drawn: one to a hidden node shows no port.
 *  Graph facts come from the node itself, so the answer changes only when the
 *  slot re-renders anyway. */
export function isSlotPortVisible(
    node: GraphNode,
    portId: string,
    facts: SlotFacts,
    store: NodeInteractionStore,
    timelineLeftEdgePortIds: readonly string[],
): boolean {
    if (!nodeRegistry.get(node.type)?.capabilities?.autoHidePorts) return true
    // Timeline media inputs show IFF wired, reading as dynamic ports;
    // never a drop target (manual connect is blocked).
    if (node.type === "videoTimeline" && isTimelineMediaPort(portId)) return facts.shownWirePorts.has(portId)
    // Only the ports the left-edge list places exist; a placed one follows
    // the auto-hide rule (the one free slot reveals on hover).
    if (node.type === "videoTimeline" && portId.includes("in-signal") && !timelineLeftEdgePortIds.includes(portId)) return false
    if (facts.validDropPorts.has(portId) || facts.shownWirePorts.has(portId)) return true
    if (isQuietInput(node, portId)) return false
    // Read live; the slot re-renders when its interaction slice flips.
    return store.isHovered(node.id) || store.isSelected(node.id)
}

export function renderNodePortCircles({
    node,
    facts,
    ctx,
    portReorder,
    sharedTransform,
    timelineLeftEdgePortIds,
}: {
    node: GraphNode
    facts: SlotFacts
    ctx: GraphNodeSlotCtx
    portReorder: SubgraphPortReorder
    sharedTransform: SharedTransform | undefined
    /** Video Timeline: the ports its left edge PLACES. usePortPositions centres
     *  exactly this list, so any other port must not mount, or it takes an
     *  unbudgeted slot below the body. */
    timelineLeftEdgePortIds?: string[]
}): React.ReactNode[] {
    const nodeParams = node.params as Record<string, unknown> | undefined
    const portNote = nodeRegistry.get(node.type)?.portNote
    return [
        ...node.inputs.map(p => ({ port: p, isInput: true })),
        ...node.outputs.map(p => ({ port: p, isInput: false })),
    ].map(({ port, isInput }) => {
        if (!isPortVisibleForParams(port, nodeParams)) return null
        const visible = isSlotPortVisible(node, port.id, facts, ctx.store, timelineLeftEdgePortIds ?? [])
        const autoHide = nodeRegistry.get(node.type)?.capabilities?.autoHidePorts
        // Auto-hide nodes keep Port mounted so visibility toggles instantly.
        // Timeline media inputs and quiet ones never hover-reveal, so they
        // UNMOUNT when hidden: no unseen dot below the node takes a press.
        const noHoverReveal = (node.type === "videoTimeline" && isTimelineMediaPort(port.id)) || isQuietInput(node, port.id)
        if (isUnplacedTimelinePort(node.type, port.id, timelineLeftEdgePortIds ?? [])) return null
        if (!visible && (!autoHide || noHoverReveal)) return null
        // No drag offset here: <Port> binds it natively via sharedTransform,
        // and adding it twice drifts 2x on a mid-drag re-render.
        const pos = ctx.getPortContainerPosition(node.id, port.id, !isInput, false)
        if (!pos) return null
        // Shift with the label row so the two halves never separate; `index`
        // counts within its own side, as the hook does.
        const reorderShift = portReorder.preview
            ? portReorder.displacementFor(
                isInput ? "input" : "output",
                (isInput ? node.inputs : node.outputs).indexOf(port),
            )
            : 0

        return (
            <Port
                key={`${node.id}-${port.id}`}
                port={port}
                isInput={isInput}
                nodeId={node.id}
                portX={pos.x}
                portY={pos.y + reorderShift}
                portVisible={visible}
                onDragStart={ctx.startDragWithCapture}
                onParamAltClick={ctx.onParamAltClick}
                isValidDropTarget={facts.validDropPorts.has(port.id)}
                isDropHovered={facts.hoveredPortId === port.id}
                onHoverNode={autoHide ? ctx.chrome.onHover : undefined}
                onLeaveNode={autoHide ? ctx.chrome.onHoverEnd : undefined}
                sharedTransform={sharedTransform}
                resolvedType={facts.videoPorts.has(port.id) ? "video" : undefined}
                note={portNote?.(nodeParams ?? {}, port.id) ?? undefined}
            />
        )
    })
}
