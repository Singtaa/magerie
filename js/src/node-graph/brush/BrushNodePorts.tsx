// Brush node ports section (Node.tsx's shape, inlined separately to avoid a
// circular dep).
//
// A brush recipe can carry a bundled shape/grain texture via
// shapeAssetPath/grainAssetPath with the matching port left unconnected. The
// port row deliberately does NOT name it: in Simple mode the built-in is
// implied by the selected category, in Advanced mode the SHAPE/GRAIN pickers
// show and change it, and a wire on the port overrides it at paint time.

import React, { memo } from "react"
import { View, Text } from "../../components"
import { useColors, useNodeGraph, useTypography } from "../../theme"
import { PORT_ROW_HEIGHT, PORT_SECTION_PADDING, PORT_SIZE, type Port } from "../types"
import { portTypeColor } from "../../graph-model"

export const BrushPortsSection = memo(function BrushPortsSection({
    inputs,
    outputs,
}: {
    inputs: Port[]
    outputs: Port[]
}) {
    const colors = useColors()
    const ng = useNodeGraph()
    const typo = useTypography()
    const maxPorts = Math.max(inputs.length, outputs.length)
    if (maxPorts === 0) return null

    return (
        <View style={{ paddingVertical: PORT_SECTION_PADDING }}>
            {Array.from({ length: maxPorts }).map((_, index) => {
                const input = inputs[index]
                const output = outputs[index]
                return (
                    <View
                        key={index}
                        style={{
                            flexDirection: "row",
                            height: PORT_ROW_HEIGHT,
                            alignItems: "center",
                        }}
                    >
                        <View style={{ flex: 1, flexDirection: "row", alignItems: "center", paddingLeft: PORT_SIZE / 2 }}>
                            {input && (
                                <Text style={{ color: portTypeColor(ng.portFamilyLabelColors, input.type) || colors.textSecondary, fontSize: typo.fontSizeLg, marginLeft: 6 }}>
                                    {input.name}
                                </Text>
                            )}
                        </View>
                        <View style={{ flex: 1, alignItems: "flex-end", paddingRight: PORT_SIZE / 2 }}>
                            {output && (
                                <Text style={{ color: portTypeColor(ng.portFamilyLabelColors, output.type) || colors.textSecondary, fontSize: typo.fontSizeLg, marginRight: 6 }}>
                                    {output.name}
                                </Text>
                            )}
                        </View>
                    </View>
                )
            })}
        </View>
    )
})
