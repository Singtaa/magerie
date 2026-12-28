import React, { useState, useCallback, useMemo, useRef } from "react"
import { Path } from "../components"
import { createDirectedBezierEdge } from "../utils"
import { type PortType, type PortSide, type SelectModifiers } from "./types"
import { portTypeColor } from "../graph-model"
import type { PointerEvent } from "../styles"
import { useNodeGraph } from "../theme"

export interface ConnectionProps {
    fromX: number
    fromY: number
    toX: number
    toY: number
    fromSide?: PortSide    // default "right"
    toSide?: PortSide      // default "left"
    portType?: PortType
    isSelected?: boolean
    strokeWidth?: number
    isTemporary?: boolean  // drag preview, dashed
    managed?: boolean      // locked icon, non-deletable
    opacity?: number
    disableHover?: boolean
    pointerDisabled?: boolean  // paint mode: strokes through a pointerEvents:none brush node reach the surface, not the wire
    onPointerDown?: (e: PointerEvent) => void
    connectionId?: string  // selects via the stable onConnectionSelect
    onConnectionSelect?: (connectionId: string, modifiers: SelectModifiers) => void
    onContextMenu?: (connectionId: string, position: { x: number; y: number }) => void
    testID?: string
}

export const Connection = React.memo(function Connection({
    fromX,
    fromY,
    toX,
    toY,
    fromSide = "right",
    toSide = "left",
    portType = "any",
    isSelected = false,
    strokeWidth: strokeWidthProp,
    isTemporary = false,
    managed = false,
    opacity: opacityOverride,
    disableHover = false,
    pointerDisabled = false,
    onPointerDown,
    connectionId,
    onConnectionSelect,
    onContextMenu,
    testID,
}: ConnectionProps) {
    const [isHovered, setIsHovered] = useState(false)
    const ng = useNodeGraph()
    const strokeWidth = strokeWidthProp ?? ng.connectionWidth

    const d = useMemo(
        () => createDirectedBezierEdge(fromX, fromY, fromSide, toX, toY, toSide),
        [fromX, fromY, fromSide, toX, toY, toSide]
    )

    const color = portTypeColor(ng.portFamilyColors, portType) || ng.portFamilyColors.any

    const handleHoverIn = useCallback(() => {
        if (!isTemporary && !disableHover) setIsHovered(true)
    }, [isTemporary, disableHover])

    const handleHoverOut = useCallback(() => {
        setIsHovered(false)
    }, [])

    const onConnectionSelectRef = useRef(onConnectionSelect)
    onConnectionSelectRef.current = onConnectionSelect
    const onContextMenuRef = useRef(onContextMenu)
    onContextMenuRef.current = onContextMenu

    const handlePointerDown = useCallback((e: PointerEvent) => {
        if (e.button === 2) {
            e.stopPropagation()
            if (connectionId) onContextMenuRef.current?.(connectionId, { x: e.x, y: e.y })
            return
        }
        if (connectionId && onConnectionSelectRef.current) {
            e.stopPropagation()
            onConnectionSelectRef.current(connectionId, {
                metaKey: !!e.metaKey,
                ctrlKey: !!e.ctrlKey,
                shiftKey: !!e.shiftKey,
                altKey: !!e.altKey,
            })
        }
    }, [connectionId])

    const effectivePointerDown = connectionId ? handlePointerDown : onPointerDown

    let strokeColor = color
    if (isSelected) {
        strokeColor = ng.connectionHighlight
    } else if (isHovered) {
        strokeColor = ng.connectionHighlight
    }

    let currentStrokeWidth = strokeWidth
    if (isSelected) {
        currentStrokeWidth = strokeWidth * ng.connectionSelectedScale
    } else if (isHovered) {
        currentStrokeWidth = strokeWidth * ng.connectionHoverScale
    }

    return (
        <Path
            d={d}
            testID={testID}
            style={{
                position: "absolute",
                left: 0,
                top: 0,
                stroke: strokeColor,
                strokeWidth: currentStrokeWidth,
                opacity: opacityOverride ?? (isTemporary ? 0.7 : managed ? 0.6 : (isHovered && !isSelected ? 0.8 : 1)),
                hitSlop: isTemporary ? 0 : 10,
                pointerEvents: isTemporary || pointerDisabled ? "none" : undefined,
            }}
            onPointerDown={effectivePointerDown}
            onPointerEnter={handleHoverIn}
            onPointerLeave={handleHoverOut}
        />
    )
})
