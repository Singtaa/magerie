// World / screen / container positions for any port: aligned ports (measured
// rows, estimated before layout), minimal-mode side-floating, rotation, and
// the live drag offset. Callbacks read refs, so they stay stable and wires do
// not re-render during gestures.

import { useCallback, useRef } from "react"
import type { MutableRefObject } from "react"
import type { GraphNode } from "../types"
import {
    NODE_WIDTH,
    NODE_HEIGHT,
    HEADER_HEIGHT,
    PORT_ROW_HEIGHT,
    PORT_SECTION_PADDING,
    BRUSH_PREVIEW_HEIGHT,
    PORT_SIZE,
} from "../types"
import { isPortVisibleForParams, PARAM_CONTAINER_PADDING } from "../../graph-model"
import { getControlRowHeight, isParamRowRendered } from "../nodeFactory"
import { NODE_SECTION_HEADER_EXPANDED_MARGIN_BOTTOM } from "../../components"
import type { Port, Connection } from "../../graph-model"
import { nodeRegistry } from "../../nodes"
import { nodeHasPreview, getNodePreviewLayout, NODE_PREVIEW_PADDING_TOP, BRUSH_PREVIEW_PADDING_BOTTOM } from "../nodePreviewLayout"
import { computePortLocalPosition } from "../portPosition"
import { splitQuietPorts } from "../repeatedInputs"
import { autoPortsFloat, groupedParamPortKeys, groupPortCenterY, parameterGroupHeaderHeight } from "../nodeSizing"
import { videoTimelineHeight } from "../videoNodeShared"
import { timelineLeftEdgePortIds, isTimelineMediaPort } from "../../video"
import type { NodeLiveRect } from "../interactionStore"
import type { UsePortPositionsOptions, UsePortPositionsResult } from "./types"

export function usePortPositions(options: UsePortPositionsOptions): UsePortPositionsResult {
    const {
        nodeMapRef,
        paramPortWorldYRef,
        draggingNodeIdsRef,
        dragOffsetRef,
        worldToScreen,
        connections,
        shownConnections,
        liveRectOf,
    } = options
    // Set in render, as nodeMapRef is: an undo's render places by its own wires.
    const connectionsRef = useRef(connections)
    connectionsRef.current = connections
    const shownConnectionsRef = useRef(shownConnections)
    shownConnectionsRef.current = shownConnections

    const calculateParameterPortY = useCallback((node: GraphNode, paramKey: string): number => {
        const definition = nodeRegistry.get(node.type)
        if (!definition || !definition.parameters) {
            return HEADER_HEIGHT + 20
        }

        const nodeParams = node.params as Record<string, unknown> | undefined
        const isVisible = (p: Port) => isPortVisibleForParams(p, nodeParams)
        const primaryInputs = node.inputs.filter(p => !p.alignWithParam && isVisible(p))
        const primaryOutputs = node.outputs.filter(p => !p.alignWithParam && isVisible(p))
        const numPrimaryRows = Math.max(primaryInputs.length, primaryOutputs.length)
        let y = HEADER_HEIGHT

        if (nodeHasPreview(definition)) {
            const nodeWidth = node.width ?? definition.width ?? NODE_WIDTH
            y += getNodePreviewLayout(nodeWidth).totalHeight
        }

        if (numPrimaryRows > 0 && !autoPortsFloat(definition)) {
            // + 1 border
            y += PORT_SECTION_PADDING * 2 + numPrimaryRows * PORT_ROW_HEIGHT + 1
        }

        y += PARAM_CONTAINER_PADDING / 2

        // HistogramStrip: 56px well + 6px margin.
        if (definition.capabilities?.inputHistogram) {
            y += 56 + 6
        }

        const paramEntries = Object.entries(definition.parameters)
        const processedInRow = new Set<string>()
        const countedGroupHeaders = new Set<string>()
        const portsByGroup = groupedParamPortKeys(definition, node.params ?? {}, paramEntries)

        for (const [key, schema] of paramEntries) {
            if (!isParamRowRendered(key, schema, node.params ?? {})) continue
            const group = schema.group
            const groupConfig = group ? definition.parameterGroups?.[group] : undefined
            if (group && groupConfig) {
                const collapsed = groupConfig.collapsed !== false
                if (!countedGroupHeaders.has(group)) {
                    countedGroupHeaders.add(group)
                    const keys = portsByGroup.get(group) ?? []
                    const headerHeight = parameterGroupHeaderHeight(collapsed ? keys.length : 0)
                    const portIndex = collapsed ? keys.indexOf(paramKey) : -1
                    if (portIndex !== -1) return y + groupPortCenterY(headerHeight, keys.length, portIndex)
                    y += headerHeight + (collapsed ? 0 : NODE_SECTION_HEADER_EXPANDED_MARGIN_BOTTOM)
                }
                if (collapsed) continue
            }

            // HueBandStrip above the hue row: 24 + 14 + 6.
            if (definition.capabilities?.hueBand?.hue === key) {
                y += 24 + 14 + 6
            }

            const controlHeight = getControlRowHeight(schema)

            const rowWith = (schema as { rowWith?: string }).rowWith
            if (rowWith && !processedInRow.has(key)) {
                processedInRow.add(key)
                processedInRow.add(rowWith)

                if (key === paramKey || rowWith === paramKey) {
                    return y + controlHeight / 2
                }
                y += controlHeight
            } else if (!processedInRow.has(key)) {
                if (key === paramKey) {
                    return y + controlHeight / 2
                }
                y += controlHeight
            }
        }

        return y
    }, [])

    // `includeDragOffset` (default true) bakes the live drag delta in, for
    // wires (no sharedTransform). False when the caller binds the drag
    // SharedValue itself, or the offset applies twice.
    const getPortWorldPosition = useCallback((
        nodeId: string,
        portId: string,
        isOutput: boolean,
        includeDragOffset: boolean = true
    ): { x: number; y: number } | null => {
        const stored = nodeMapRef.current.get(nodeId)
        if (!stored) return null
        // The slot shows { ...committed, ...liveRect } during a fit (useNodeSlot).
        const live = liveRectOf?.(nodeId)
        const node = live ? { ...stored, ...live } : stored

        const primaryPorts = isOutput ? node.outputs : node.inputs
        let port = primaryPorts.find((p) => p.id === portId)
        // Old documents can store a port id on the wrong side.
        if (!port) {
            const fallbackPorts = isOutput ? node.inputs : node.outputs
            port = fallbackPorts.find((p) => p.id === portId)
        }
        if (!port) return null
        const ports = primaryPorts.includes(port) ? primaryPorts : (isOutput ? node.inputs : node.outputs)
        const effectiveIsOutput = ports === node.outputs

        const nodeWidth = node.width ?? NODE_WIDTH
        // The Timeline's body height follows its track count and can differ
        // from a not-yet-persisted node.height: centre on the TRUE height.
        const vtTracks = (node.params as { tracks?: Array<{ kind?: "video" | "audio" }> } | undefined)?.tracks
        const nodeHeight = node.type === "videoTimeline"
            ? videoTimelineHeight(Array.isArray(vtTracks) ? vtTracks : [])
            : (node.height ?? NODE_HEIGHT)

        let portWorldX: number
        let portWorldY: number

        // Timeline left-edge inputs (wired in-video ports + signal ports)
        // are ONE centred stack; membership lives in timelineLeftEdgePortIds so
        // render, visibility and this centring cannot drift.
        const isTimelineLeftInput = node.type === "videoTimeline" && !effectiveIsOutput
            && (isTimelineMediaPort(port.id) || port.id.includes("in-signal"))
        if (isTimelineLeftInput) {
            const edgeIds = timelineLeftEdgePortIds(nodeId, node.inputs, connectionsRef.current, shownConnectionsRef.current)
            const idx = edgeIds.indexOf(port.id)
            const SPACING = 22
            const stackHeight = Math.max(0, edgeIds.length - 1) * SPACING
            portWorldX = -PORT_SIZE / 2 - 8
            portWorldY = nodeHeight / 2 - stackHeight / 2 + Math.max(0, idx) * SPACING
        } else if (port.alignWithParam && !node.minimal) {
            // Minimal mode floats these on the side instead (below).
            const measuredPositions = paramPortWorldYRef.current.get(node.id)
            const measuredY = measuredPositions?.get(port.alignWithParam)
            portWorldY = measuredY !== undefined
                ? measuredY
                : calculateParameterPortY(node, port.alignWithParam)
            portWorldX = effectiveIsOutput ? nodeWidth : 0
        } else {
            // Shared with nodeFactory's drag-out placement. Minimal mode puts
            // aligned ports in the same-side list: their rows are hidden.
            const nParams = node.params as Record<string, unknown> | undefined
            const visiblePrimary = ports.filter(p =>
                (node.minimal || !p.alignWithParam) && isPortVisibleForParams(p, nParams),
            )
            const definition = nodeRegistry.get(node.type)
            const { placed, quiet } = splitQuietPorts(node, visiblePrimary, shownConnectionsRef.current)
            const local = computePortLocalPosition({
                port,
                node: node.height === nodeHeight ? node : { ...node, height: nodeHeight },
                definition,
                isOutput: effectiveIsOutput,
                primaryPorts: placed,
                portsBelow: quiet,
            })
            if (local) {
                portWorldX = local.x
                portWorldY = local.y
            } else {
                // A port missing from the visible list (should not happen)
                // still gets a deterministic spot by raw index.
                const headerHeight = definition?.capabilities?.suppressAutoHeader ? 0 : HEADER_HEIGHT
                const brushPreviewOffset = node.type === "brush"
                    ? NODE_PREVIEW_PADDING_TOP + BRUSH_PREVIEW_HEIGHT + BRUSH_PREVIEW_PADDING_BOTTOM
                    : 0
                const previewOffset = nodeHasPreview(definition)
                    ? getNodePreviewLayout(nodeWidth).totalHeight
                    : 0
                const topOffset = headerHeight + brushPreviewOffset + previewOffset
                portWorldY = topOffset + PORT_SECTION_PADDING + (ports.indexOf(port) * PORT_ROW_HEIGHT) + PORT_ROW_HEIGHT / 2
                portWorldX = effectiveIsOutput ? nodeWidth : 0
            }
        }

        const rotation = node.rotation ?? 0
        if (rotation !== 0) {
            const cx = nodeWidth / 2
            const cy = nodeHeight / 2
            const lx = portWorldX - cx
            const ly = portWorldY - cy
            const cos = Math.cos(rotation)
            const sin = Math.sin(rotation)
            portWorldX = cx + lx * cos - ly * sin
            portWorldY = cy + lx * sin + ly * cos
        }

        let nodeX = node.x
        let nodeY = node.y
        if (includeDragOffset && draggingNodeIdsRef.current.has(nodeId)) {
            nodeX += dragOffsetRef.current.x
            nodeY += dragOffsetRef.current.y
        }

        return { x: nodeX + portWorldX, y: nodeY + portWorldY }
    }, [calculateParameterPortY, nodeMapRef, paramPortWorldYRef, draggingNodeIdsRef, dragOffsetRef, liveRectOf])

    const getPortScreenPosition = useCallback((
        nodeId: string,
        portId: string,
        isOutput: boolean
    ): { x: number; y: number } | null => {
        const world = getPortWorldPosition(nodeId, portId, isOutput)
        if (!world) return null
        return worldToScreen(world.x, world.y)
    }, [getPortWorldPosition, worldToScreen])

    // Container space IS world space (native sharedTransform scale): for
    // elements inside the sharedTransform container.
    const getPortContainerPosition = useCallback((
        nodeId: string,
        portId: string,
        isOutput: boolean,
        includeDragOffset: boolean = true
    ): { x: number; y: number } | null => {
        return getPortWorldPosition(nodeId, portId, isOutput, includeDragOffset)
    }, [getPortWorldPosition])

    return {
        calculateParameterPortY,
        getPortWorldPosition,
        getPortScreenPosition,
        getPortContainerPosition,
    }
}
