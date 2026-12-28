// The structural port-position cases shared by nodeFactory.getPortLocalOffset
// (layout time) and NodeGraph.getPortContainerPosition (runtime, which adds
// drag offset, rotation and alignWithParam rows). Callers filter visibility.

import {
    NODE_WIDTH,
    NODE_HEIGHT,
    PORT_SIZE,
    PORT_ROW_HEIGHT,
    PORT_SECTION_PADDING,
    HEADER_HEIGHT,
    type Port,
} from "../graph-model"
import type { NodeDefinition } from "../nodes"
import { BRUSH_PREVIEW_HEIGHT, type GraphNode } from "./types"
import {
    nodeHasPreview,
    getNodePreviewLayout,
    NODE_PREVIEW_PADDING_TOP,
    BRUSH_PREVIEW_PADDING_BOTTOM,
} from "./nodePreviewLayout"

export interface PortLocalPositionInput {
    port: Port
    node: Pick<GraphNode, "type" | "width" | "height" | "minimal" | "inputs" | "outputs">
    /** Undefined for unknown types. */
    definition: NodeDefinition | undefined
    isOutput: boolean
    /** Same-side, non-alignWithParam, visible: the default stack's index.
     *  The caller filters; the predicates differ by context. */
    primaryPorts: Port[]
    /** Side-floating ports below the centred stack (repeatedInputs' quiet
     *  ones, splitQuietPorts): they never move the others. */
    portsBelow?: Port[]
}

export interface PortLocalPosition {
    x: number
    y: number
}

/** Relative to the node's top-left. Null for an alignWithParam port (the
 *  caller has the row positions) or one not in primaryPorts. */
export function computePortLocalPosition(input: PortLocalPositionInput): PortLocalPosition | null {
    const { port, node, definition, isOutput, primaryPorts, portsBelow = [] } = input
    const width = node.width ?? NODE_WIDTH
    const height = node.height ?? NODE_HEIGHT

    // Centred, pushed out by half PORT_SIZE so they clear the body.
    if (definition?.capabilities?.sideFloatingPorts || node.minimal) {
        const side = port.side ?? (isOutput ? "right" : "left")
        const onSide = (p: Port) => !p.side || p.side === side
        const sidePorts = primaryPorts.filter(onSide)
        const sideIndex = [...sidePorts, ...portsBelow.filter(onSide)].indexOf(port)
        const totalHeight = sidePorts.length * PORT_SIZE + (sidePorts.length - 1) * 10
        const startY = (height - totalHeight) / 2
        return {
            x: isOutput ? width + PORT_SIZE / 2 + 8 : -PORT_SIZE / 2 - 8,
            y: startY + sideIndex * (PORT_SIZE + 10) + PORT_SIZE / 2,
        }
    }

    if (port.alignWithParam) return null

    const index = primaryPorts.indexOf(port)
    if (index === -1) return null

    const headerHeight = definition?.capabilities?.suppressAutoHeader ? 0 : HEADER_HEIGHT
    const previewOffset = nodeHasPreview(definition)
        ? getNodePreviewLayout(width).totalHeight
        : 0
    const brushPreviewOffset = node.type === "brush"
        ? NODE_PREVIEW_PADDING_TOP + BRUSH_PREVIEW_HEIGHT + BRUSH_PREVIEW_PADDING_BOTTOM
        : 0

    return {
        x: isOutput ? width : 0,
        y: headerHeight + previewOffset + brushPreviewOffset + PORT_SECTION_PADDING + (index * PORT_ROW_HEIGHT) + PORT_ROW_HEIGHT / 2,
    }
}
