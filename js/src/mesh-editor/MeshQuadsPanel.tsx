// Tris to Quads' options: Blender's Max Face Angle and Max Shape Angle as
// two fields, and Join to run it on the selection with them. The values
// stay for the session, so the menu's plain Tris to Quads row uses them
// too.

import React, { useState } from "react"
import { Button, Popover, View, PropertyTitle, PropertyRow, PropertyNumber } from "../components"
import { useSizing, useTheme } from "../theme"

const QUADS_PANEL_WIDTH = 280

/** Degrees, 0 to 180; Blender's defaults. */
export interface QuadsAngles { faceAngle: number; shapeAngle: number }
const angles: QuadsAngles = { faceAngle: 40, shapeAngle: 40 }

/** The angles the last Join used (the defaults until then). */
export function quadsAngles(): QuadsAngles {
    return { ...angles }
}

export interface MeshQuadsPanelProps {
    /** Screen top left. */
    position: { x: number; y: number }
    /** Runs Tris to Quads with these angles; false when it did not apply. */
    onJoin: (a: QuadsAngles) => void
    onClose: () => void
}

export function MeshQuadsPanel({ position, onJoin, onClose }: MeshQuadsPanelProps) {
    const theme = useTheme()
    const sizing = useSizing()
    const [face, setFace] = useState(angles.faceAngle)
    const [shape, setShape] = useState(angles.shapeAngle)
    const row = (label: string, id: string, value: number, set: (v: number) => void) => (
        <PropertyRow keySlot={false} label={label}>
            <PropertyNumber testID={id} value={value} step={1} min={0} max={180}
                            format={v => `${Math.round(v)}°`} parse={t => parseFloat(t)} onChange={v => set(Math.round(v))} />
        </PropertyRow>
    )
    return (
        <Popover testID="mesh-editor-quads-panel" onClose={onClose} position={position} minWidth={QUADS_PANEL_WIDTH} maxWidth={QUADS_PANEL_WIDTH}
                 paddingVertical={theme.spacing.md} paddingHorizontal={theme.spacing.md}>
            <PropertyTitle title="Tris to Quads" />
            {row("Face angle", "mesh-editor-quads-face-angle", face, setFace)}
            {row("Shape angle", "mesh-editor-quads-shape-angle", shape, setShape)}
            <View style={{ flexDirection: "row", justifyContent: "flex-end", paddingTop: theme.spacing.sm }}>
                <Button testID="mesh-editor-quads-join" label="Join" variant="solid" intent="primary" size="sm" height={sizing.controlHeight}
                        onPress={() => {
                            angles.faceAngle = face
                            angles.shapeAngle = shape
                            onJoin({ faceAngle: face, shapeAngle: shape })
                        }} />
            </View>
        </Popover>
    )
}
