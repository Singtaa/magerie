// Soft selection's panel (src/core/mesh/MeshShaping.h; Maya's Soft Select,
// Blender's Proportional Editing), from the tools pill's button: on or off,
// the radius in metres, the falloff curve (Blender's seven), and Connected
// Only (Blender; Maya's Surface falloff): the reach follows the edges, so
// the other leg stays put. The settings are the editor's, for every mesh.
// No backdrop: the panel stays open while the viewport takes its presses
// and the wheel, so a drag shows the radius it sets (with a backdrop the
// first press on the gizmo only closed the panel). Its button or Escape
// closes it.

import React from "react"
import { View, Popover, Select, PropertyTitle, PropertyRow, PropertyNumber, PropertySwitch } from "../components"
import { useSizing, useTheme } from "../theme"
import type { MeshSoftFalloff, MeshSoftSelect } from "../magerie"

export const SOFT_PANEL_WIDTH = 280

/** Blender's names, in its order. */
const FALLOFFS: Array<{ value: MeshSoftFalloff; label: string }> = [
    { value: "smooth", label: "Smooth" },
    { value: "sphere", label: "Sphere" },
    { value: "root", label: "Root" },
    { value: "inverseSquare", label: "Inverse Square" },
    { value: "sharp", label: "Sharp" },
    { value: "linear", label: "Linear" },
    { value: "constant", label: "Constant" },
]

export interface MeshSoftPanelProps {
    soft: MeshSoftSelect
    /** Screen top left. */
    position: { x: number; y: number }
    onChange: (soft: Partial<MeshSoftSelect>) => void
    onClose: () => void
}

export function MeshSoftPanel({ soft, position, onChange, onClose }: MeshSoftPanelProps) {
    const theme = useTheme()
    const sizing = useSizing()
    return (
        <Popover testID="mesh-editor-soft-panel" onClose={onClose} position={position} backdrop={false} minWidth={SOFT_PANEL_WIDTH} maxWidth={SOFT_PANEL_WIDTH}
                 paddingVertical={theme.spacing.md} paddingHorizontal={theme.spacing.md}>
            <PropertyTitle title="Soft Select" />
            <PropertySwitch testID="mesh-editor-soft-on-row" label="On" value={soft.on} onChange={v => onChange({ on: v })} />
            <PropertyRow keySlot={false} label="Radius">
                <PropertyNumber testID="mesh-editor-soft-radius" value={soft.radius} step={0.01} min={0.01} max={1000}
                                format={v => `${v.toFixed(2)} m`} parse={t => parseFloat(t)} onChange={v => onChange({ radius: v })} />
            </PropertyRow>
            <PropertyRow keySlot={false} label="Falloff">
                <View style={{ flex: 1 }}>
                    <Select testID="mesh-editor-soft-falloff" value={soft.falloff} options={FALLOFFS} height={sizing.controlHeight}
                            onChange={v => onChange({ falloff: v as MeshSoftFalloff })} />
                </View>
            </PropertyRow>
            <PropertySwitch testID="mesh-editor-soft-connected-row" label="Connected Only" value={soft.connected} onChange={v => onChange({ connected: v })} />
        </Popover>
    )
}
