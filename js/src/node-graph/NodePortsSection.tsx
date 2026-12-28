// The label rows beside a node's port circles. The circles are GraphNodeSlot's
// siblings (`portPosition.ts`), which is why the reorder gesture is owned above
// both (`useSubgraphPortReorder`).

import React, { memo, useState } from "react"
import { View, Pressable, Icon } from "../components"
import { useColors, useNodeGraph, useTypography } from "../theme"
import { EditableLabel } from "./EditableLabel"
import type { SubgraphPortReorder } from "./hooks"
import type { PortColor } from "../pipeline"
import type { PointerEvent } from "../styles"
import { toLocalPortId, portTypeColor } from "../graph-model"
import {
    PORT_ROW_HEIGHT,
    PORT_SECTION_PADDING,
    PORT_SIZE,
    type Port,
} from "./types"

export interface PortsSectionProps {
    inputs: Port[]
    outputs: Port[]
    /** Strips port id prefixes for colour lookup. */
    nodeId: string
    /** Bare portId -> colour, for swatches. */
    portColors?: Map<string, PortColor>
    /** Makes labels double-click-to-edit. Receives the full port id
     *  (`<nodeId>-in-<slotNodeId>` / `<nodeId>-out-<slotNodeId>`). */
    onPortLabelChange?: (portId: string, newLabel: string) => void
    /** Image outputs show a re-export toggle flipping the slot's `reExported`
     *  (surfaces the image as an asset on the parent board). Also says which
     *  ports get the toggle. */
    portReExportState?: Map<string, { isImageOutput: boolean; reExported: boolean }>
    onPortReExportChange?: (portId: string, next: boolean) => void
    /** Subgraph wrappers only; absent hides the handles. Owned up in
     *  GraphNodeSlot because the circle must displace with the label. */
    portReorder?: SubgraphPortReorder
}

export const portSwatchTestID = (nodeId: string, barePortId: string) => `port-swatch-${nodeId}-${barePortId}`

/** 0-1 RGBA. */
export function portColorToHex(c: PortColor): string {
    const r = Math.round(Math.max(0, Math.min(1, c.r)) * 255)
    const g = Math.round(Math.max(0, Math.min(1, c.g)) * 255)
    const b = Math.round(Math.max(0, Math.min(1, c.b)) * 255)
    return `#${((r << 16) | (g << 8) | b).toString(16).padStart(6, "0")}`
}

/**
 * A `View`, not a `Pressable`: a Pressable claims the pointer and the moves
 * never arrive. It captures on down and carries move + up itself.
 *
 * Renders NOTHING with fewer than two ports on its side: a handle that can't
 * move anything is mistrusted, and a lone port is common (filter subgraphs).
 *
 * Keyboard: focus the handle, then Arrow Up / Down; the drag threshold keeps
 * a plain click from nudging the order.
 */
const PortReorderHandle = memo(function PortReorderHandle({
    port,
    direction,
    nodeId,
    portCount,
    reorder,
}: {
    port: { id: string; type: string }
    direction: "input" | "output"
    nodeId: string
    portCount: number
    reorder: SubgraphPortReorder | undefined
}) {
    const colors = useColors()
    if (!reorder || portCount < 2) return null
    // The slot's identity is the inner node's UUID, the suffix after
    // "<wrapperId>-in-" / "-out-".
    const stripped = toLocalPortId(nodeId, port.id)
    const dashIdx = stripped.indexOf("-")
    const slotNodeId = dashIdx >= 0 ? stripped.slice(dashIdx + 1) : stripped
    const isDragged = reorder.preview?.direction === direction && reorder.preview?.nodeId === slotNodeId

    return (
        <View
            testID={`port-reorder-handle-${port.id}`}
            focusable
            {...reorder.getHandleProps(direction, slotNodeId)}
            style={{
                width: 14,
                height: PORT_ROW_HEIGHT,
                alignItems: "center",
                justifyContent: "center",
                ...(direction === "input" ? { marginLeft: 2 } : { marginRight: 2 }),
            }}
        >
            <Icon
                name="ui-grip-vertical"
                size={12}
                color={isDragged ? colors.accent : colors.textMuted}
            />
        </View>
    )
})

/**
 * Labels only; NodeGraph renders the circles. Colour outputs get a swatch.
 */
export const PortsSection = memo(function PortsSection({
    inputs,
    outputs,
    nodeId,
    portColors,
    onPortLabelChange,
    portReExportState,
    onPortReExportChange,
    portReorder,
}: PortsSectionProps) {
    const colors = useColors()
    const ng = useNodeGraph()
    const typo = useTypography()
    const maxPorts = Math.max(inputs.length, outputs.length)
    // Hides the output's share icon during an inline edit: it competes with the
    // TextInput for space.
    const [editingOutputId, setEditingOutputId] = useState<string | null>(null)
    if (maxPorts === 0) return null

    const scaledRowHeight = PORT_ROW_HEIGHT
    const scaledPadding = PORT_SECTION_PADDING
    const scaledPortSize = PORT_SIZE
    const SWATCH_SIZE = 14

    return (
        <View
            style={{
                paddingVertical: scaledPadding,
            }}
        >
            {/* Render rows for each port pair (input + output on same row) */}
            {Array.from({ length: maxPorts }).map((_, index) => {
                const input = inputs[index]
                const output = outputs[index]
                // GraphNode ids are prefixed ("nodeId-out-color-1"); the
                // pipeline uses bare ids ("out-color-1").
                const barePortId = output && toLocalPortId(nodeId, output.id)
                const outputColor = barePortId && portColors?.get(barePortId)

                // The two halves displace INDEPENDENTLY: inputs and outputs are
                // separate orders sharing a row.
                const inputShift = portReorder?.displacementFor("input", index) ?? 0
                const outputShift = portReorder?.displacementFor("output", index) ?? 0

                return (
                    <View
                        key={index}
                        style={{
                            height: scaledRowHeight,
                            flexDirection: "row",
                            alignItems: "center",
                            justifyContent: "space-between",
                        }}
                    >
                        {/* Input port label (left side) */}
                        <View
                            style={{
                                flexDirection: "row",
                                alignItems: "center",
                                paddingLeft: scaledPortSize / 2,  // Space for port circle
                                ...(inputShift !== 0 ? { transform: [{ translateY: inputShift }] } : {}),
                            }}
                        >
                            {input && (
                                <PortReorderHandle
                                    port={input}
                                    direction="input"
                                    nodeId={nodeId}
                                    portCount={inputs.length}
                                    reorder={portReorder}
                                />
                            )}
                            {input && (
                                <EditableLabel
                                    testID={`port-label-${input.id}`}
                                    value={input.name}
                                    onChange={onPortLabelChange ? (v) => onPortLabelChange(input.id, v) : undefined}
                                    style={{
                                        color: portTypeColor(ng.portFamilyLabelColors, input.type) || colors.textSecondary,
                                        fontSize: typo.fontSizeLg,
                                        marginLeft: 6,
                                    }}
                                />
                            )}
                        </View>

                        {/* Output port label + optional color swatch (right side) */}
                        <View
                            style={{
                                flexDirection: "row",
                                alignItems: "center",
                                paddingRight: scaledPortSize / 2,  // Space for port circle
                                ...(outputShift !== 0 ? { transform: [{ translateY: outputShift }] } : {}),
                            }}
                        >
                            {output && (() => {
                                const reExportInfo = portReExportState?.get(output.id)
                                const isEditing = editingOutputId === output.id
                                const showReExport = !!reExportInfo?.isImageOutput && !!onPortReExportChange && !isEditing
                                return (
                                    <>
                                        {showReExport && (
                                            <Pressable
                                                testID={`port-reexport-${output.id}`}
                                                onPress={() => onPortReExportChange!(output.id, !reExportInfo!.reExported)}
                                                onPointerDown={(e: PointerEvent) => e.stopPropagation()}
                                                style={{
                                                    width: 22,
                                                    height: 22,
                                                    borderRadius: 4,
                                                    alignItems: "center",
                                                    justifyContent: "center",
                                                    marginRight: 4,
                                                }}
                                            >
                                                <Icon
                                                    name="ui-share"
                                                    size={14}
                                                    color={reExportInfo!.reExported ? colors.accent : colors.textSecondary}
                                                />
                                            </Pressable>
                                        )}
                                        {outputColor && (
                                            <View
                                                testID={portSwatchTestID(nodeId, barePortId)}
                                                style={{
                                                    width: SWATCH_SIZE,
                                                    height: SWATCH_SIZE,
                                                    borderRadius: 3,
                                                    backgroundColor: portColorToHex(outputColor),
                                                    marginRight: 5,
                                                    borderWidth: 1,
                                                    // eslint-disable-next-line magerie/no-raw-hex-colors -- neutral translucent-white outline around the port's color swatch
                                                    borderColor: "rgba(255,255,255,0.15)",
                                                }}
                                            />
                                        )}
                                        <EditableLabel
                                            testID={`port-label-${output.id}`}
                                            value={output.name}
                                            onChange={onPortLabelChange ? (v) => onPortLabelChange(output.id, v) : undefined}
                                            onEditingChange={(editing) => {
                                                if (editing) setEditingOutputId(output.id)
                                                else setEditingOutputId(curr => curr === output.id ? null : curr)
                                            }}
                                            style={{
                                                color: portTypeColor(ng.portFamilyLabelColors, output.type) || colors.textSecondary,
                                                fontSize: typo.fontSizeLg,
                                                marginRight: 6,
                                            }}
                                        />
                                    </>
                                )
                            })()}
                            {output && (
                                <PortReorderHandle
                                    port={output}
                                    direction="output"
                                    nodeId={nodeId}
                                    portCount={outputs.length}
                                    reorder={portReorder}
                                />
                            )}
                        </View>
                    </View>
                )
            })}
        </View>
    )
})