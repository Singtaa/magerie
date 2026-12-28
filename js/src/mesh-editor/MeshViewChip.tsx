// The view the 3D editor draws in, named while it is not the default (M
// turned the model to its slot colours and nothing said why or how back).
// Low left over the viewport, above the triangle count: "Slots", "Unlit,
// Pixels", "Warm Noon". A click returns to Lit under Studio with Pixels
// off. One treatment for every view the shading row offers, and for a light
// other than Studio while Lit draws with it.

import React from "react"
import { GlassPill, Icon, Pressable, Text } from "../components"
import { MESH_LIGHTS, MESH_PIXELS_LABEL, MESH_SHADING_ROWS, setMeshViewLook } from "../mesh"
import type { MeshViewLook } from "../mesh"
import { useColors, useSpacing, useTypography } from "../theme"

/** The chip's words for a look, or null for the default (Lit under Studio, no Pixels). */
function meshViewChipLabel(look: MeshViewLook): string | null {
    const words: string[] = []
    if (look.shading !== "lit") words.push(MESH_SHADING_ROWS.find(r => r.shading === look.shading)?.label ?? look.shading)
    else if (look.light !== "studio") words.push(MESH_LIGHTS.find(r => r.id === look.light)?.label ?? look.light)
    if (look.pixels) words.push(MESH_PIXELS_LABEL)
    return words.length ? words.join(", ") : null
}

/** Clears room for the triangle count under it (MeshTriangleCount). */
const ABOVE_COUNT = 26
const CHIP_H = 26

/** The chip's bottom, up from the viewport's bottom: above the triangle
 *  count, or with the Action Bar up over the low left (`barReach`, how far
 *  up the bar comes), above the bar. */
function chipBottom(spacing: { lg: number; sm: number }, barReach: number | null): number {
    return barReach === null ? spacing.lg + ABOVE_COUNT : barReach + spacing.sm
}

/** Where a card low left (the joint card) may start, up from the viewport's
 *  bottom: above the chip while it shows, else above the bar while it is up
 *  over the low left; undefined: the card's own floor. */
export function lowLeftFloor(spacing: { lg: number; sm: number }, chipShown: boolean, barReach: number | null): number | undefined {
    if (chipShown) return chipBottom(spacing, barReach) + CHIP_H + spacing.sm
    return barReach === null ? undefined : barReach + spacing.sm
}

export function MeshViewChip({ nodeId, look, hidden, barReach = null }: { nodeId: string; look: MeshViewLook; hidden: boolean; barReach?: number | null }) {
    const colors = useColors()
    const spacing = useSpacing()
    const typography = useTypography()
    const label = meshViewChipLabel(look)
    if (hidden || label === null) return null
    return (
        <GlassPill testID="mesh-editor-view-chip" style={{ position: "absolute", left: spacing.lg - spacing.sm, bottom: chipBottom(spacing, barReach) }}>
            <Pressable
                testID="mesh-editor-view-chip-back"
                onPress={() => setMeshViewLook(nodeId, { shading: "lit", pixels: false, light: "studio" })}
                style={{ flexDirection: "row", alignItems: "center", gap: spacing.xs, paddingHorizontal: spacing.sm, paddingVertical: spacing.xs }}
            >
                <Text testID="mesh-editor-view-chip-label" style={{ fontSize: typography.fontSizeSm, fontWeight: typography.fontWeightMedium, color: colors.text }}>
                    {label}
                </Text>
                <Icon name="ui-close" size={12} color={colors.textSecondary} />
            </Pressable>
        </GlassPill>
    )
}
