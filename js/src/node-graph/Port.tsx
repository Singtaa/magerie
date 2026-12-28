import React, { useState, useCallback, useMemo, useRef } from "react"
import { View, Path, isPrimaryPress } from "../components"
import { PORT_SIZE, PORT_TYPE_VISUALS, type Port as PortData, type PortType, type PortIdentifier } from "./types"
import { portTypeColor } from "../graph-model"
import type { PointerEvent, SharedTransform } from "../styles"
import { useColors, useNodeGraph } from "../theme"
import { getPortShapePath } from "./portShapes"
import { useTooltip } from "../tooltip"

export interface PortProps {
    port: PortData
    isInput: boolean
    nodeId: string  // Needed to identify port fully
    /** World/container space. */
    portX: number
    /** World/container space. */
    portY: number
    /** False: an invisible hit target only. */
    portVisible?: boolean
    onPortClick?: (portId: string) => void
    onDragStart?: (
        nodeId: string,
        portId: string,
        isOutput: boolean,
        portType: PortType,
        e: PointerEvent
    ) => void
    onDragEnter?: (port: PortIdentifier) => void
    onDragLeave?: () => void
    /** Alt-click on an aligned param INPUT: Curve creation / focus, checked
     *  before the connection drag. (nodeId, paramKey) lets callers pass ONE
     *  stable handler for every port, keeping the memo. */
    onParamAltClick?: (nodeId: string, paramKey: string) => void
    isValidDropTarget?: boolean
    isDropHovered?: boolean
    onHoverNode?: (nodeId: string) => void
    onLeaveNode?: (nodeId: string) => void
    /** Set while the parent node drags, so the port follows natively. */
    sharedTransform?: SharedTransform
    /** What the port carries when its wires change it (a filter fed a
     *  video carries video, #1060); absent: `port.type`. */
    resolvedType?: PortType
    /** The node's hover note for this port (NodeDefinition.portNote). */
    note?: string
}

export const Port = React.memo(function Port({
    port,
    isInput,
    nodeId,
    portX,
    portY,
    portVisible = true,
    onPortClick,
    onDragStart,
    onDragEnter,
    onDragLeave,
    onParamAltClick,
    isValidDropTarget = false,
    isDropHovered = false,
    onHoverNode,
    onLeaveNode,
    sharedTransform,
    resolvedType,
    note,
}: PortProps) {
    const colors = useColors()
    const ng = useNodeGraph()
    const [isHovered, setIsHovered] = useState(false)

    const portType = resolvedType ?? port.type
    const portVisual = PORT_TYPE_VISUALS[portType] ?? PORT_TYPE_VISUALS.any
    const { color, hoverColor, activeDropColor } = useMemo(() => {
        const c = portTypeColor(ng.portFamilyColors, portType) || ng.portFamilyColors.any
        return {
            color: c,
            hoverColor: lightenColor(c, 40),
            activeDropColor: lightenColor(c, 80),
        }
    }, [portType, ng.portFamilyColors])

    let fillColor = color
    let strokeColor = colors.background
    let strokeWidth = ng.portBorderWidth

    if (isDropHovered) {
        fillColor = activeDropColor
        strokeColor = ng.connectionHighlight
        strokeWidth = ng.portBorderWidthActive
    } else if (isValidDropTarget) {
        fillColor = hoverColor
        strokeColor = ng.connectionHighlight
        strokeWidth = ng.portBorderWidthActive
    } else if (isHovered) {
        fillColor = hoverColor
    }

    // Scale only on drop hover: scaling on plain hover would grow the hit area
    // so onPointerLeave never fires.
    const portScale = isDropHovered ? 1.4 : 1

    const baseSize = PORT_SIZE
    const radius = baseSize / 2

    // Inset by half the stroke so its outer edge sits on PORT_SIZE.
    const visualRadius = radius - strokeWidth / 2

    // An `alignWithParam` input drives its param row, so it renders as a
    // DIAMOND (a shape within the family). +1 radius matches the circles'
    // visual weight.
    const isParamPort = isInput && !!port.alignWithParam
    const shape = isParamPort ? "diamond" : portVisual.shape

    // Centred at (radius, radius); the element sits at (portX - radius,
    // portY - radius).
    const shapePath = useMemo(
        () => getPortShapePath(shape, radius, radius, isParamPort ? Math.min(radius, visualRadius + 1) : visualRadius),
        [shape, isParamPort, radius, visualRadius]
    )

    // Names the driven param and the alt-click Curve sugar; any other port
    // shows its node's note, if it has one.
    const tooltipContent = useMemo(() => isParamPort ? {
        title: `Drives "${port.name}"`,
        description: "Wire any number to animate this parameter.",
        shortcut: "Alt+Click",
    } : { title: port.name, description: note ?? "" }, [isParamPort, port.name, note])
    const tooltip = useTooltip(tooltipContent, { disabled: !isParamPort && !note })

    const hitSlop = ng.portHitSlop

    const testID = `port-${nodeId}-${port.id}`

    const onDragEnterRef = useRef(onDragEnter)
    onDragEnterRef.current = onDragEnter
    const onHoverNodeRef = useRef(onHoverNode)
    onHoverNodeRef.current = onHoverNode
    const onLeaveNodeRef = useRef(onLeaveNode)
    onLeaveNodeRef.current = onLeaveNode
    const onDragLeaveRef = useRef(onDragLeave)
    onDragLeaveRef.current = onDragLeave
    const onPortClickRef = useRef(onPortClick)
    onPortClickRef.current = onPortClick
    const onDragStartRef = useRef(onDragStart)
    onDragStartRef.current = onDragStart
    const onParamAltClickRef = useRef(onParamAltClick)
    onParamAltClickRef.current = onParamAltClick

    const handlePointerEnter = useCallback((e: PointerEvent) => {
        setIsHovered(true)
        onHoverNodeRef.current?.(nodeId)
        if (isValidDropTarget && onDragEnterRef.current) {
            onDragEnterRef.current({ nodeId, portId: port.id, isOutput: !isInput })
        }
        if (!isValidDropTarget) tooltip.onPointerEnter(e)
    }, [nodeId, port.id, isInput, isValidDropTarget, tooltip.onPointerEnter])

    const handlePointerLeave = useCallback(() => {
        setIsHovered(false)
        onLeaveNodeRef.current?.(nodeId)
        onDragLeaveRef.current?.()
        tooltip.onPointerLeave()
    }, [nodeId, tooltip.onPointerLeave])

    const handlePointerDown = useCallback((e: PointerEvent) => {
        // Only the left button starts a wire; a right press goes on to the
        // node's menu.
        if (!isPrimaryPress(e)) return
        e.stopPropagation()
        tooltip.hide()
        if (e.altKey && isInput && port.alignWithParam && onParamAltClickRef.current) {
            onParamAltClickRef.current(nodeId, port.alignWithParam)
            return
        }
        onPortClickRef.current?.(port.id)
        onDragStartRef.current?.(nodeId, port.id, !isInput, portType, e)
    }, [nodeId, port.id, portType, port.alignWithParam, isInput, tooltip.hide])

    // A View for pointer events: layout-rect hit testing gives reliable
    // enter/leave, while Path geometry hover sticks under transforms or
    // hitSlop.
    //
    // A hidden port keeps an invisible hit target so the hitSlop area can
    // still reveal it on approach.
    return (
        <View
            testID={testID}
            style={{
                position: "absolute",
                left: portX - radius,
                top: portY - radius,
                width: baseSize,
                height: baseSize,
                transform: portScale !== 1 ? [{ scale: portScale }] : undefined,
                transformOrigin: "center",
                hitSlop,
            }}
            sharedTransform={sharedTransform}
            onPointerEnter={handlePointerEnter}
            onPointerLeave={handlePointerLeave}
            onPointerDown={handlePointerDown}
        >
            {portVisible && (
                <Path
                    testID={`${testID}-shape-${shape}`}
                    d={shapePath}
                    style={{
                        position: "absolute",
                        left: 0,
                        top: 0,
                        fill: fillColor,
                        stroke: strokeColor,
                        strokeWidth,
                    }}
                />
            )}
        </View>
    )
})

function lightenColor(hex: string, percent: number): string {
    const num = parseInt(hex.replace("#", ""), 16)
    const r = Math.min(255, ((num >> 16) & 0xff) + percent)
    const g = Math.min(255, ((num >> 8) & 0xff) + percent)
    const b = Math.min(255, (num & 0xff) + percent)
    return `#${((r << 16) | (g << 8) | b).toString(16).padStart(6, "0")}`
}
