import React, { memo, useMemo, useRef, useCallback, useEffect, useState } from "react"
import { View, Pressable, Text, TextInput, Icon, BodyText, stopUnlessContextClick, isContextClick } from "../components"
import type { SelectOption } from "../components"
import { useColors, useNodeGraph, useTypography } from "../theme"
import { nodeBorderStyle } from "./nodeBorder"
import { useNodeShell } from "./hooks"
import { PILL_BELOW_GAP, NODE_TITLE_PILL_HEIGHT } from "./titlePillMetrics"
import { useBoardChromeHidden } from "./BoardChromeContext"
import type { SubgraphPortReorder } from "./hooks"
import { EditableLabel, DOUBLE_CLICK_MS } from "./EditableLabel"
import { PortsSection, portColorToHex, portSwatchTestID } from "./NodePortsSection"
import { useShortcut } from "../keybindings"
import { Tooltip, useTooltip } from "../tooltip"
import { ExportBadge, InstanceLinkBadge, NodeErrorChip, StaleDot } from "./NodeBadges"
import { useNodeStatus } from "./nodeStatus"
import { NodeParameters, NodePreview, MeshOutputPreview, AudioAuditionStrip, TransformGizmoOverlay, CropRectOverlay } from "./controls"
import {
    nodeHasPreview,
    nodePreviewsMesh,
    nodeHasAudioStrip,
    getNodePreviewLayout,
    NODE_PREVIEW_PADDING_H,
    NODE_PREVIEW_PADDING_TOP,
    NODE_PREVIEW_PADDING_BOTTOM,
    NODE_PREVIEW_BORDER_RADIUS,
} from "./nodePreviewLayout"
import type { SharedTransform, PointerEvent } from "../styles"
import { useNodeDrivenParams, useNodePortColors } from "../pipeline"
import type { PlaybackStore, PortColor } from "../pipeline"
import type { FedPosition } from "../video"
import { nodeRegistry } from "../nodes"
import { autoPortsFloat, SUBGRAPH_EMPTY_MIN_HEIGHT } from "./nodeSizing"
import { LIBRARY_LINK_COLORS } from "../theme"
import type { NodeType } from "../document"
import { toLocalPortId } from "../graph-model"
import {
    NODE_WIDTH,
    HEADER_HEIGHT,
    PORT_ROW_HEIGHT,
    PORT_SECTION_PADDING,
    PORT_SIZE,
    PILL_ICON_SIZE,
    PILL_LINK_ICON_SIZE,
    isPortVisibleForParams,
    crossDocLibraryKind,
    isCrossDocRef,
    type GraphNode,
    type NodeChromeHandlers,
    type Port,
} from "./types"
import type { ChangePhase, PressTime } from "../utils"
import type { BoxElement } from "../magerie"
import { pressTime, isDoublePress } from "../utils"

interface SubgraphAssetSlotShape {
    nodeId: string
    label: string
    type: "brush" | "image" | "subgraph"
    reExported: boolean
}

const SubgraphAssetRows = memo(function SubgraphAssetRows({
    nodeId,
    params,
    onChange,
    hasPortsAbove,
}: {
    nodeId: string
    params: { assetSlots?: SubgraphAssetSlotShape[] } | undefined
    onChange: (paramKey: string, value: unknown, phase?: ChangePhase) => void
    hasPortsAbove: boolean
}) {
    const colors = useColors()
    const typo = useTypography()
    const slots = params?.assetSlots ?? []
    if (slots.length === 0) return null

    const toggleReExport = (slotNodeId: string) => {
        const next = slots.map(s =>
            s.nodeId === slotNodeId ? { ...s, reExported: !s.reExported } : s,
        )
        onChange("assetSlots", next, "commit")
    }

    const renameSlot = (slotNodeId: string, newLabel: string) => {
        const next = slots.map(s =>
            s.nodeId === slotNodeId ? { ...s, label: newLabel } : s,
        )
        onChange("assetSlots", next, "commit")
    }

    return (
        <View
            testID={`subgraph-asset-rows-${nodeId}`}
            style={{
                alignSelf: "stretch",
                paddingTop: hasPortsAbove ? 6 : PORT_SECTION_PADDING,
                paddingBottom: PORT_SECTION_PADDING,
                paddingHorizontal: 10,
            }}
        >
            {slots.map(slot => {
                const iconName = assetTypeIcon(slot.type) ?? "ui-workflow"
                return (
                    <View
                        key={slot.nodeId}
                        testID={`subgraph-asset-row-${slot.nodeId}`}
                        style={{
                            flexDirection: "row",
                            alignItems: "center",
                            height: 28,
                        }}
                    >
                        <Icon
                            name={iconName}
                            size={14}
                            color={colors.textSecondary}
                        />
                        <View style={{ flex: 1, marginLeft: 6 }}>
                            <EditableLabel
                                testID={`subgraph-asset-label-${slot.nodeId}`}
                                value={slot.label}
                                onChange={(v) => renameSlot(slot.nodeId, v)}
                                style={{
                                    fontSize: typo.fontSizeBase,
                                    color: colors.text,
                                }}
                            />
                        </View>
                        <Pressable
                            testID={`subgraph-asset-reexport-${slot.nodeId}`}
                            onPress={() => toggleReExport(slot.nodeId)}
                            onPointerDown={(e: PointerEvent) => e.stopPropagation()}
                            style={{
                                width: 22,
                                height: 22,
                                borderRadius: 4,
                                alignItems: "center",
                                justifyContent: "center",
                            }}
                        >
                            <Icon
                                name="ui-share"
                                size={14}
                                color={slot.reExported ? colors.accent : colors.textSecondary}
                            />
                        </Pressable>
                    </View>
                )
            })}
        </View>
    )
})

function assetTypeIcon(type: "brush" | "image" | "subgraph"): string {
    switch (type) {
        case "brush":    return "ui-brush"
        case "image":    return "ui-image"
        case "subgraph": return "ui-workflow"
    }
}

// The title pill sits below the body in normal flow; marginTop makes the gap
// independent of the body's measured height.

interface DragHandlers {
    onPointerDown: (e: PointerEvent) => void
    onPointerMove: (e: PointerEvent) => void
    onPointerUp: (e: PointerEvent) => void
    onLostPointerCapture?: (e: PointerEvent) => void
}

interface NodeTitlePillProps {
    nodeId: string
    label: string
    /** Hovering the title shows the type in the HUD, since a rename hides
     *  it. Optional only for callers without it in scope; pass it. */
    nodeType?: string
    dragHandlers?: DragHandlers
    /** On pointer-down with button 2: image nodes' pills are siblings of the body. */
    onContextMenu?: (position: { x: number; y: number }) => void
    /** A control in it passes `stopUnlessContextClick` as onPointerDown: no
     *  node drag from it, while a right-click still reaches the node menu. */
    leadingContent?: React.ReactNode
    /** Same rule as leadingContent. */
    trailingContent?: React.ReactNode
    /** 2px left padding instead of 10, for an icon-button with its own
     *  padded hover background. */
    leadingCompact?: boolean
    /** Omitted: plain Text. Empty or unchanged labels never arrive. */
    onRename?: (nodeId: string, label: string) => void
    /** See EditableLabelProps.editTrigger. */
    editTrigger?: number
    /** False for a node that shows its own error (the code nodes): the pill
     *  then leaves the slot's error chip out. */
    errorChip?: boolean
}

export { PILL_BELOW_GAP, NODE_TITLE_PILL_HEIGHT }

export const NodeTitlePill = memo(function NodeTitlePill({
    nodeId,
    label,
    nodeType,
    dragHandlers,
    onContextMenu,
    leadingContent,
    trailingContent,
    leadingCompact,
    onRename,
    editTrigger,
    errorChip = true,
}: NodeTitlePillProps) {
    const colors = useColors()
    const typo = useTypography()
    const nodeError = useNodeStatus().error
    // Hide UI (#848): kept in the layout, so nothing under it moves.
    const hidden = useBoardChromeHidden()

    const handleRename = useCallback((next: string) => {
        onRename?.(nodeId, next)
    }, [onRename, nodeId])

    // The type's description, and its name when a rename hides it (an
    // unrenamed pill showed nothing). None when the label is the
    // type's name and the type says nothing more.
    const def = nodeType ? nodeRegistry.get(nodeType as NodeType) : undefined
    // Terminal passes undefined before the shell has a title.
    const renamed = !!def && (label ?? "").trim() !== def.displayName
    const tells = renamed || !!def?.description
    const titleTooltip = useTooltip(
        () => {
            const d = nodeType ? nodeRegistry.get(nodeType as NodeType) : undefined
            if (!d) return { title: label }
            return {
                title: d.displayName,
                description: d.description,
                details: `Node type: ${nodeType}`,
            }
        },
        { disabled: !tells },
    )

    return (
        <View
            style={{
                marginTop: PILL_BELOW_GAP,
                flexDirection: "row",
                justifyContent: "center",
                pointerEvents: hidden ? "none" : "box-none",
                ...(hidden ? { opacity: 0 } : {}),
            }}
        >
            <View
                testID={`node-title-pill-${nodeId}`}
                style={{
                    flexDirection: "row",
                    alignItems: "center",
                    height: NODE_TITLE_PILL_HEIGHT,
                    gap: 4,
                    maxWidth: 320,
                    backgroundColor: colors.backgroundSecondary,
                    borderWidth: 1,
                    borderColor: colors.border,
                    borderRadius: 6,
                    paddingLeft: leadingCompact ? 2 : 10,
                    paddingRight: 10,
                }}
                onPointerDown={(e: PointerEvent) => {
                    if (isContextClick(e) && onContextMenu) {
                        e.stopPropagation()
                        onContextMenu({ x: e.x, y: e.y })
                        return
                    }
                    if (dragHandlers) {
                        dragHandlers.onPointerDown(e)
                        return
                    }
                    // Image nodes drag by the body. The pill is a world-level
                    // sibling: unstopped, a fast double-click on it opens the
                    // Omni menu instead of the rename editor.
                    e.stopPropagation()
                }}
                onPointerMove={(e: PointerEvent) => {
                    dragHandlers?.onPointerMove?.(e)
                    titleTooltip.onPointerMove(e)
                }}
                onPointerUp={dragHandlers?.onPointerUp}
                onLostPointerCapture={dragHandlers?.onLostPointerCapture}
                // On the whole pill; the badges' own Tooltips win over them.
                onPointerEnter={titleTooltip.onPointerEnter}
                onPointerLeave={titleTooltip.onPointerLeave}
            >
                {leadingContent}
                {/* EditableLabel owns its own pointer handling for the rename
                    gesture; this wrapper only keeps the tip's testID anchor. */}
                <View
                    testID={`node-title-tip-${nodeId}`}
                    style={{ flexShrink: 1, flexDirection: "row", alignItems: "center" }}
                >
                <EditableLabel
                    testID={`node-title-${nodeId}`}
                    value={label}
                    onChange={onRename ? handleRename : undefined}
                    enabled={!!onRename}
                    dragPassthrough
                    editTrigger={editTrigger}
                    style={{
                        color: colors.text,
                        fontSize: typo.fontSizeBase,
                        fontWeight: "semibold",
                    }}
                />
                </View>
                {errorChip && nodeError ? <NodeErrorChip nodeId={nodeId} message={nodeError} /> : null}
                {trailingContent}
            </View>
        </View>
    )
})

export interface NodeProps {
    node: GraphNode
    isSelected: boolean
    /** For `bodyHint`; computed by the slot, which has the connections. */
    hasInputConnection?: boolean
    isDragging?: boolean
    /** A hidden node shown by the toggle: reduced opacity. */
    isHidden?: boolean
    playbackStore?: PlaybackStore
    /** Feeds the histogram strip. */
    getNodeInstanceState?: <T = unknown>(nodeId: string, key: string) => T | undefined
    /** A cropRect node's preview shows this source, so the crop window
     *  overlays the input image. */
    cropSourceNodeId?: string
    /** A filter fed a video (#1060): it previews the video's frame and
     *  carries Render. */
    videoFed?: boolean
    /** Its Render is out of date: the stale dot. */
    renderStale?: boolean
    /** The moment a fed preview shows (video/fedPosition.ts). */
    fedPosition?: FedPosition
    onParamPositions?: (nodeId: string, positions: Map<string, number>) => void
    chrome: NodeChromeHandlers
    onParamChange?: (nodeId: string, paramKey: string, value: unknown, phase?: ChangePhase) => void
    onButtonPress?: (nodeId: string, nodeType: string, buttonKey: string) => void
    onOpenDropdown?: (
        nodeId: string,
        paramKey: string,
        position: { x: number; y: number },
        width: number,
        options: SelectOption[],
        currentValue: string,
        parseValue?: (value: string) => unknown
    ) => void
    /** Owned by GraphNodeSlot so the port circles it renders displace with
     *  the labels. */
    portReorder?: SubgraphPortReorder
    /** Renames the inner node the port exports. */
    onPortRename?: (nodeId: string, slotNodeId: string, label: string) => void
    sharedTransform?: SharedTransform
    /** Managed satellite nodes. */
    readOnly?: boolean
    /** Their controls show disabled: the wire drives them. */
    connectedParamKeys?: ReadonlySet<string>
    /** Driven by a curve node: the control stays live (writes go to the
     *  curve at the playhead) and gains "(at playhead)". */
    curveDrivenParamKeys?: ReadonlySet<string>
    /** Creates a curve in one gesture. */
    onParamAltClick?: (nodeId: string, paramKey: string) => void
    /** For box selection. */
    onMeasuredHeight?: (nodeId: string, height: number) => void
    instanceCount?: number
    onToggleExport?: (nodeId: string) => void
    /** Shown next to the export badge. */
    exportClassification?: "input" | "output" | "ignored"
    /** Only for nodeHasPreview nodes. */
    onToggleMinimal?: (nodeId: string) => void
    /** A change opens the title editor (F2). */
    renameTrigger?: number
    /** Local instance nodes only. */
    onNavigateToSource?: (sourceId: string) => void
}

export const Node = memo(function Node({
    node,
    isSelected,
    hasInputConnection,
    isDragging: isDraggingProp,
    isHidden,
    playbackStore,
    getNodeInstanceState,
    cropSourceNodeId,
    videoFed,
    renderStale,
    fedPosition,
    onParamPositions,
    chrome,
    onParamChange,
    onButtonPress,
    onOpenDropdown,
    connectedParamKeys,
    curveDrivenParamKeys,
    onParamAltClick,
    sharedTransform,
    readOnly,
    onMeasuredHeight,
    instanceCount,
    onToggleExport,
    exportClassification,
    onToggleMinimal,
    renameTrigger,
    portReorder,
    onPortRename,
    onNavigateToSource,
}: NodeProps) {
    const { onSelect, onMove, onDragStart, onDragEnd, onCaptureLost, onClickEnd, onContextMenu, onHover, onHoverEnd, onRename } = chrome
    // Only a node that hides its ports has something to show on hover.
    const hidesPorts = !!nodeRegistry.get(node.type)?.capabilities?.autoHidePorts
    const colors = useColors()
    const ng = useNodeGraph()
    const typo = useTypography()
    const nodeWidth = node.width ?? NODE_WIDTH

    const drivenParamValues = useNodeDrivenParams(playbackStore, node.id)

    const portColors = useNodePortColors(playbackStore, node.id, (next) => {
        for (const [portId, color] of next) {
            const swatch = magerie.findElementByTestId(portSwatchTestID(node.id, portId)) as BoxElement | null
            swatch?.setBackgroundColor(magerie.Color.fromHex(portColorToHex(color)))
        }
    })

    // Playback writes the driven param texts natively, bypassing React.
    useEffect(() => {
        if (!playbackStore) return
        const definition = nodeRegistry.get(node.type)
        if (!definition?.parameters) return
        const cachedEls = new Map<string, { setText: (t: string) => void }>()
        return playbackStore.registerNativeBinding(`node-${node.id}`, (snapshot) => {
            const driven = snapshot.drivenParamValues.get(node.id)
            if (!driven) return
            for (const [paramKey, value] of Object.entries(driven)) {
                let el = cachedEls.get(paramKey)
                if (!el) {
                    el = magerie.findElementByTestId(`driven-value-${node.id}-${paramKey}`) as typeof el
                    if (el) cachedEls.set(paramKey, el)
                }
                if (el) {
                    const schema = definition.parameters[paramKey] as { type: string; step?: number } | undefined
                    let formatted: string
                    if (schema && (schema.type === "number" || schema.type === "slider")) {
                        const step = schema.step ?? 1
                        if (step >= 1) formatted = Math.round(value).toString()
                        else if (step >= 0.1) formatted = value.toFixed(1)
                        else formatted = value.toFixed(2)
                    } else {
                        formatted = value.toFixed(2)
                    }
                    el.setText(formatted)
                }
            }
        })
    }, [playbackStore, node.id, node.type])

    const onToggleMinimalRef = useRef(onToggleMinimal)
    onToggleMinimalRef.current = onToggleMinimal

    const previewEligibleRef = useRef(false)

    // Double-click on the preview toggles minimal mode, and still bubbles so
    // select and drag work. Not on subgraphs: double-click enters them.
    const lastPreviewPressRef = useRef<PressTime | null>(null)
    const isMinimalRef = useRef(false)
    const handlePreviewPointerDown = useCallback((e: PointerEvent) => {
        if (e.button !== 0) return
        if (!previewEligibleRef.current) return
        if (node.type === "subgraph") return
        const now = pressTime(e)
        const double = isDoublePress(lastPreviewPressRef.current, now, DOUBLE_CLICK_MS)
        lastPreviewPressRef.current = double ? null : now
        if (double) onToggleMinimalRef.current?.(node.id)
    }, [node.id, node.type])

    // A press that becomes a drag stops counting toward a double-click. onMove
    // fires past the 5px threshold; onDragStart fires on pointer-down and
    // cannot tell.
    const onMoveRef = useRef(onMove)
    onMoveRef.current = onMove
    // Forward every arg: a node drag captures the pointer, so `shiftKey` here
    // is the drop hit-test's only live modifier. Dropping it fails silently.
    const handleMove = useCallback((nodeId: string, dx: number, dy: number, snap: boolean, screenX: number, screenY: number, shiftKey: boolean) => {
        lastPreviewPressRef.current = null
        onMoveRef.current(nodeId, dx, dy, snap, screenX, screenY, shiftKey)
    }, [])

    const { isDragging, dragHandlers, bodyStandsDown, bodyHandlers, nodeTestId } = useNodeShell({
        nodeId: node.id,
        isSelected,
        onSelect,
        onMove: handleMove,
        onDragStart,
        onDragEnd,
        onCaptureLost,
        onClickEnd,
        onContextMenu,
        isDragging: isDraggingProp,
    })

    // Param controls with selection state (GradientStopsEditor) clear it when
    // this bumps: on a body pointer-down outside them, and on deselection.
    const [paramBlurSignal, setParamBlurSignal] = useState(0)
    const handleBodyPointerDown = useCallback((e: PointerEvent) => {
        setParamBlurSignal(s => s + 1)
        if (isMinimalRef.current) handlePreviewPointerDown(e)
        dragHandlers.onPointerDown(e)
    }, [dragHandlers, handlePreviewPointerDown])

    const wasSelectedRef = useRef(isSelected)
    useEffect(() => {
        const wasSelected = wasSelectedRef.current
        wasSelectedRef.current = isSelected
        if (wasSelected && !isSelected) {
            setParamBlurSignal(s => s + 1)
        }
    }, [isSelected])

    const onParamChangeRef = useRef(onParamChange)
    onParamChangeRef.current = onParamChange
    const onPortRenameRef = useRef(onPortRename)
    onPortRenameRef.current = onPortRename
    const onButtonPressRef = useRef(onButtonPress)
    onButtonPressRef.current = onButtonPress
    const onOpenDropdownRef = useRef(onOpenDropdown)
    onOpenDropdownRef.current = onOpenDropdown

    const stableOnPortLabelChange = useCallback((portId: string, newLabel: string) => {
        if (node.type !== "subgraph") return
        const slots = (node.params as { portSlots?: Array<{ nodeId: string; label: string }> } | undefined)?.portSlots
        if (!slots) return
        // "<wrapperId>-in-<slotNodeId>" or "<wrapperId>-out-<slotNodeId>"
        const stripped = toLocalPortId(node.id, portId)
        const dashIdx = stripped.indexOf("-")
        const slotNodeId = dashIdx >= 0 ? stripped.slice(dashIdx + 1) : stripped
        if (!slots.some(s => s.nodeId === slotNodeId)) return
        // NOT a paramChange on portSlots: a port and its inner node have ONE
        // name, which lives in the source's stored interior (no param write
        // reaches it) and changes in one undo step. The slot label derives
        // from it.
        onPortRenameRef.current?.(node.id, slotNodeId, newLabel)
    }, [node.id, node.type, node.params])

    // reExported surfaces an image output as an asset to the parent board too.
    const stableOnPortReExportChange = useCallback((portId: string, next: boolean) => {
        if (node.type !== "subgraph") return
        const slots = (node.params as { portSlots?: Array<{ nodeId: string; type: string; direction: string; reExported?: boolean }> } | undefined)?.portSlots
        if (!slots) return
        const stripped = toLocalPortId(node.id, portId)
        const dashIdx = stripped.indexOf("-")
        const slotNodeId = dashIdx >= 0 ? stripped.slice(dashIdx + 1) : stripped
        const updated = slots.map(s =>
            s.nodeId === slotNodeId
                ? (next ? { ...s, reExported: true } : (() => { const { reExported, ...rest } = s; return rest })())
                : s
        )
        onParamChangeRef.current?.(node.id, "portSlots", updated, "commit")
    }, [node.id, node.type, node.params])

    const portReExportState = useMemo(() => {
        if (node.type !== "subgraph") return undefined
        const slots = (node.params as { portSlots?: Array<{ nodeId: string; type: string; direction: string; reExported?: boolean }> } | undefined)?.portSlots
        if (!slots) return undefined
        const map = new Map<string, { isImageOutput: boolean; reExported: boolean }>()
        for (const s of slots) {
            if (s.direction !== "output") continue
            const portId = `${node.id}-out-${s.nodeId}`
            map.set(portId, {
                isImageOutput: s.type === "image",
                reExported: !!s.reExported,
            })
        }
        return map
    }, [node.id, node.type, node.params])

    const stableOnChange = useCallback((paramKey: string, value: unknown, phase?: ChangePhase) => {
        onParamChangeRef.current?.(node.id, paramKey, value, phase)
    }, [node.id])

    const onParamAltClickRef = useRef(onParamAltClick)
    onParamAltClickRef.current = onParamAltClick
    const stableOnAltClickParam = useCallback((paramKey: string) => {
        onParamAltClickRef.current?.(node.id, paramKey)
    }, [node.id])

    const stableOnButtonPress = useCallback((paramKey: string) => {
        onButtonPressRef.current?.(node.id, node.type, paramKey)
    }, [node.id, node.type])

    const stableOnOpenDropdown = useCallback((
        paramKey: string,
        position: { x: number; y: number },
        width: number,
        options: SelectOption[],
        currentValue: string,
        parseValue?: (value: string) => unknown
    ) => {
        onOpenDropdownRef.current?.(node.id, paramKey, position, width, options, currentValue, parseValue)
    }, [node.id])

    // Param control centre Ys from NodeParameters, for aligned ports. Layout
    // pixels ARE world pixels: the native transform does the scaling.
    const paramWorldYsRef = useRef(new Map<string, number>())
    const alignedParamKeys = useMemo(() => new Set([...node.inputs, ...node.outputs].map(port => port.alignWithParam)), [node.inputs, node.outputs])

    const handleParamLayout = useCallback((paramKey: string, centerY: number) => {
        if (!alignedParamKeys.has(paramKey)) return
        const prev = paramWorldYsRef.current.get(paramKey)
        if (prev === undefined || Math.abs(prev - centerY) > 0.5) {
            paramWorldYsRef.current.set(paramKey, centerY)
            onParamPositions?.(node.id, paramWorldYsRef.current)
        }
    }, [alignedParamKeys, node.id, onParamPositions])

    const { primaryInputs, primaryOutputs, parameterPorts } = useMemo(() => {
        const isVisible = (p: Port) => isPortVisibleForParams(p, node.params as Record<string, unknown> | undefined)
        const primaryInputs = node.inputs.filter(p => !p.alignWithParam && isVisible(p))
        const primaryOutputs = node.outputs.filter(p => !p.alignWithParam && isVisible(p))
        const parameterPorts = node.inputs.filter(p => p.alignWithParam && isVisible(p))
        return { primaryInputs, primaryOutputs, parameterPorts }
    }, [node.inputs, node.outputs, node.params])

    // Its ports float at its sides (nodeSizing autoPortsFloat): no label rows.
    const portsFloat = useMemo(() => autoPortsFloat(nodeRegistry.get(node.type)), [node.type])

    const previewEligible = useMemo(() => {
        const def = nodeRegistry.get(node.type)
        return nodeHasPreview(def)
    }, [node.type])
    const previewMesh = useMemo(() => nodePreviewsMesh(nodeRegistry.get(node.type)), [node.type])
    const previewMeshCamera = useMemo(() => nodeRegistry.get(node.type)?.capabilities?.meshPreview, [node.type])

    // The input an input histogram reads, as the executor's path does
    // (publishInputHistogram): fed a video, the preview probes it.
    const inputReadoutPort = useMemo(() => {
        const def = nodeRegistry.get(node.type)
        return def?.capabilities?.inputHistogram ? def.ports.inputs.find(p => p.type === "image")?.id : undefined
    }, [node.type])
    previewEligibleRef.current = previewEligible

    // The strip self-gates on playback availability.
    const hasAudioStrip = useMemo(() => nodeHasAudioStrip(nodeRegistry.get(node.type)), [node.type])

    const bodyHint = useMemo(
        () => {
            const def = nodeRegistry.get(node.type)
            // A type this build does not have (an addon's says so itself): the document keeps the node whole.
            if (!def) return node.type.includes(":") ? undefined : "Not available in this version. Kept as it is."
            return hasInputConnection ? undefined : def.bodyHint
        },
        [node.type, hasInputConnection],
    )

    const isMinimal = previewEligible && !!node.minimal
    isMinimalRef.current = isMinimal

    // Zero in minimal mode: the body itself is the preview.
    const previewSize = useMemo(() => {
        if (!previewEligible || isMinimal) return 0
        return getNodePreviewLayout(nodeWidth).size
    }, [previewEligible, isMinimal, nodeWidth])

    const scaledWidth = nodeWidth
    const scaledHeaderHeight = HEADER_HEIGHT

    const onMeasuredHeightRef = useRef(onMeasuredHeight)
    onMeasuredHeightRef.current = onMeasuredHeight
    const lastMeasuredHeight = useRef(0)
    const handleLayout = useCallback((e: { width: number; height: number }) => {
        if (Math.abs(e.height - lastMeasuredHeight.current) > 0.5) {
            lastMeasuredHeight.current = e.height
            onMeasuredHeightRef.current?.(node.id, e.height)
        }
    }, [node.id])

    const subgraphInstanceVisible = node.type === "subgraph" && (!!node.instanceOf || (instanceCount ?? 0) > 0)
    const instanceLinkIsButton = subgraphInstanceVisible && !!node.instanceOf
        && !isCrossDocRef(node.instanceOf) && !!onNavigateToSource
    const instanceLinkBadge = subgraphInstanceVisible ? (
        <InstanceLinkBadge
            nodeId={node.id}
            instanceOf={node.instanceOf}
            count={instanceCount ?? 0}
            onNavigateToSource={onNavigateToSource}
            libraryLinkColors={LIBRARY_LINK_COLORS}
        />
    ) : undefined

    return (
        <View
            style={{
                position: "absolute",
                left: node.x,
                top: node.y,
                width: scaledWidth,
            }}
            sharedTransform={sharedTransform}
        >
            {/* Main node body — onLayout is on the body (not the wrapper) so the
                reported height stays equal to the body height even though the
                title pill renders as a normal-flow sibling below. */}
            <View
                testID={nodeTestId}
                style={{
                    backgroundColor: colors.nodeBackground,
                    borderRadius: ng.nodeBorderRadius,
                    ...nodeBorderStyle(ng, colors, { selected: isSelected, hidden: isHidden }),
                    boxShadow: `inset 0 1px 2 ${colors.nodeTopHighlight}`,
                    glow: isSelected
                        ? { radius: ng.nodeSelectedGlowRadius, color: ng.nodeSelectedGlowColor }
                        : { radius: ng.nodeShadowRadius, color: ng.nodeShadowColor },
                    overflow: "hidden",
                }}
                onLayout={handleLayout}
                onPointerEnter={hidesPorts ? () => onHover?.(node.id) : undefined}
                onPointerLeave={hidesPorts ? () => onHoverEnd?.(node.id) : undefined}
                onPointerDown={bodyStandsDown ? undefined : handleBodyPointerDown}
                onPointerMove={bodyHandlers.onPointerMove}
                onPointerUp={bodyHandlers.onPointerUp}
                onLostPointerCapture={bodyHandlers.onLostPointerCapture}
            >
                {isMinimal ? (
                    /* The body clips the corners, so the preview takes radius
                       0. The double-click to expand comes through the body's
                       onPointerDown: a wrapper View would collapse the body's
                       height (no explicit size). */
                    previewMesh ? (
                        <MeshOutputPreview nodeId={node.id} size={nodeWidth} borderRadius={0} playbackStore={playbackStore} camera={previewMeshCamera} />
                    ) : (
                        <NodePreview
                            nodeId={node.id}
                            playbackStore={playbackStore}
                            size={nodeWidth}
                            borderRadius={0}
                            videoFed={videoFed}
                        />
                    )
                ) : (
                    <>
                        {/* Subgraphs drop the top pad for symmetric padding;
                            other nodes keep it until their layouts are audited. */}
                        {node.type !== "subgraph" && (
                            <View style={{ height: scaledHeaderHeight }} />
                        )}

                        {/* Double-click collapses to minimal mode. */}
                        {previewSize > 0 && (
                            <View
                                style={{
                                    paddingHorizontal: NODE_PREVIEW_PADDING_H,
                                    paddingTop: NODE_PREVIEW_PADDING_TOP,
                                    paddingBottom: NODE_PREVIEW_PADDING_BOTTOM,
                                }}
                                onPointerDown={bodyStandsDown ? undefined : handlePreviewPointerDown}
                            >
                                {previewMesh ? (
                                    <MeshOutputPreview nodeId={node.id} size={previewSize} borderRadius={NODE_PREVIEW_BORDER_RADIUS} playbackStore={playbackStore} camera={previewMeshCamera} />
                                ) : <NodePreview
                                    nodeId={node.id}
                                    playbackStore={playbackStore}
                                    size={previewSize}
                                    borderRadius={NODE_PREVIEW_BORDER_RADIUS}
                                    sourceNodeId={nodeRegistry.get(node.type)?.capabilities?.cropRect ? cropSourceNodeId : undefined}
                                    videoFed={videoFed}
                                    fedPosition={fedPosition}
                                    inputReadoutPort={inputReadoutPort}
                                />}
                                {/* Over the INPUT image shown above. */}
                                {(() => {
                                    const rectRoles = nodeRegistry.get(node.type)?.capabilities?.cropRect
                                    if (!rectRoles || !node.params || !onParamChange) return null
                                    const p = node.params as Record<string, unknown>
                                    const num = (k: string, fallback: number) =>
                                        typeof p[k] === "number" ? p[k] as number : fallback
                                    return (
                                        <View style={{
                                            position: "absolute",
                                            left: NODE_PREVIEW_PADDING_H,
                                            top: NODE_PREVIEW_PADDING_TOP,
                                            width: previewSize,
                                            height: previewSize,
                                        }}>
                                            <CropRectOverlay
                                                nodeId={node.id}
                                                size={previewSize}
                                                playbackStore={playbackStore}
                                                sourceNodeId={cropSourceNodeId}
                                                values={{
                                                    left: num(rectRoles.left, 0),
                                                    top: num(rectRoles.top, 0),
                                                    right: num(rectRoles.right, 1),
                                                    bottom: num(rectRoles.bottom, 1),
                                                }}
                                                roles={rectRoles}
                                                onParamChange={(key, v, phase) =>
                                                    onParamChangeRef.current?.(node.id, key, v, phase)}
                                            />
                                        </View>
                                    )
                                })()}
                                {/* Transform gizmo over the preview square. */}
                                {(() => {
                                    const gizmoRoles = nodeRegistry.get(node.type)?.capabilities?.transformGizmo
                                    if (!gizmoRoles || !node.params || !onParamChange) return null
                                    const p = node.params as Record<string, unknown>
                                    const num = (k: string, fallback: number) =>
                                        typeof p[k] === "number" ? p[k] as number : fallback
                                    return (
                                        <View style={{
                                            position: "absolute",
                                            left: NODE_PREVIEW_PADDING_H,
                                            top: NODE_PREVIEW_PADDING_TOP,
                                            width: previewSize,
                                            height: previewSize,
                                        }}>
                                            <TransformGizmoOverlay
                                                nodeId={node.id}
                                                size={previewSize}
                                                playbackStore={playbackStore}
                                                values={{
                                                    translateX: num(gizmoRoles.translateX, 0),
                                                    translateY: num(gizmoRoles.translateY, 0),
                                                    scale: num(gizmoRoles.scale, 1),
                                                    rotation: num(gizmoRoles.rotation, 0),
                                                }}
                                                disabledKeys={connectedParamKeys}
                                                roles={gizmoRoles}
                                                onParamChange={(key, v, phase) =>
                                                    onParamChangeRef.current?.(node.id, key, v, phase)}
                                            />
                                        </View>
                                    )
                                })()}
                            </View>
                        )}

                        {/* Primary Ports Section (ports without alignWithParam) */}
                        {!portsFloat && (primaryInputs.length > 0 || primaryOutputs.length > 0) && (
                            <PortsSection
                                inputs={primaryInputs}
                                outputs={primaryOutputs}
                                nodeId={node.id}
                                portColors={portColors}
                                onPortLabelChange={node.type === "subgraph" ? stableOnPortLabelChange : undefined}
                                portReExportState={portReExportState}
                                onPortReExportChange={node.type === "subgraph" ? stableOnPortReExportChange : undefined}
                                portReorder={node.type === "subgraph" ? portReorder : undefined}
                            />
                        )}

                        {/* One per assetSlot. */}
                        {node.type === "subgraph" && (
                            <SubgraphAssetRows
                                nodeId={node.id}
                                params={node.params as { assetSlots?: SubgraphAssetSlotShape[] } | undefined}
                                onChange={stableOnChange}
                                hasPortsAbove={primaryInputs.length > 0 || primaryOutputs.length > 0}
                            />
                        )}

                        {/* Double-click anywhere enters; this only signals it. */}
                        {node.type === "subgraph" &&
                         primaryInputs.length === 0 &&
                         primaryOutputs.length === 0 &&
                         (((node.params as { assetSlots?: unknown[] } | undefined)?.assetSlots?.length ?? 0) === 0) && (
                            <View
                                testID={`subgraph-empty-${node.id}`}
                                style={{
                                    alignSelf: "stretch",
                                    minHeight: SUBGRAPH_EMPTY_MIN_HEIGHT,
                                    alignItems: "center",
                                    justifyContent: "center",
                                    paddingHorizontal: 12,
                                    paddingVertical: 12,
                                }}
                            >
                                <Text
                                    testID={`subgraph-empty-text-${node.id}`}
                                    style={{
                                        color: colors.textSecondary,
                                        fontSize: typo.fontSizeBase,
                                    }}
                                >
                                    Double-click to Enter
                                </Text>
                            </View>
                        )}

                        {/* So an unwired node does not read as broken. */}
                        {bodyHint && (
                            <View
                                testID={`node-bodyhint-${node.id}`}
                                style={{ alignSelf: "stretch", paddingHorizontal: 10, paddingBottom: 8, paddingTop: 2 }}
                            >
                                <BodyText
                                    testID={`node-bodyhint-text-${node.id}`}
                                    style={{ color: colors.textSecondary, fontSize: typo.fontSizeXs }}
                                >
                                    {bodyHint}
                                </BodyText>
                            </View>
                        )}

                        {/* Parameters */}
                        {node.params && onParamChange && (
                            <NodeParameters
                                nodeId={node.id}
                                nodeType={node.type}
                                params={node.params}
                                drivenParamValues={drivenParamValues}
                                connectedParamKeys={connectedParamKeys}
                                curveDrivenParamKeys={curveDrivenParamKeys}
                                onAltClickParam={onParamAltClick ? stableOnAltClickParam : undefined}
                                playbackStore={playbackStore}
                                getNodeInstanceState={getNodeInstanceState}
                                onParamLayout={onParamPositions ? handleParamLayout : undefined}
                                onChange={stableOnChange}
                                onOpenDropdown={onOpenDropdown ? stableOnOpenDropdown : undefined}
                                onButtonPress={onButtonPress ? stableOnButtonPress : undefined}
                                paramBlurSignal={paramBlurSignal}
                                readOnly={readOnly}
                            />
                        )}

                        {/* Below the params, so it grows the node without moving
                            port offsets. */}
                        {hasAudioStrip && (
                            <AudioAuditionStrip nodeId={node.id} playbackStore={playbackStore} />
                        )}
                    </>
                )}
                <StaleDot testID={`node-stale-dot-${node.id}`} clearedBy={renderStale ? "render" : undefined} />
            </View>

            <NodeTitlePill
                nodeId={node.id}
                nodeType={node.type}
                label={node.label}
                dragHandlers={dragHandlers}
                onRename={onRename}
                editTrigger={renameTrigger}
                leadingContent={instanceLinkBadge}
                leadingCompact={instanceLinkIsButton}
                trailingContent={onToggleExport ? (
                    <ExportBadge
                        nodeId={node.id}
                        exported={!!node.exported}
                        onToggleExport={onToggleExport}
                        classification={exportClassification}
                    />
                ) : undefined}
            />

        </View>
    )
})
