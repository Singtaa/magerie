// Symmetry Tolerance: how near a vertex's mirror another must be to count
// as its twin, for Select Unpaired, Snap to Symmetry and Symmetrize. Auto
// is the mesh's own (info().pairTolerance, about 1 mm on a 1.3 m body); a
// value set here stays for the session.

import React, { useEffect, useState } from "react"
import { Button, Popover, Text, View, PropertyTitle, PropertyRow, PropertyNumber } from "../components"
import { useColors, useSizing, useTheme } from "../theme"

const PANEL_WIDTH = 320
const MIN_MM = 0.01
const MAX_MM = 5

let chosen: number | null = null
let openAt: { x: number; y: number } | null = null
const listeners = new Set<() => void>()

/** The ops' params: the tolerance set here, metres; {} on Auto. */
export function symmetryParams(): { tolerance?: number } {
    return chosen === null ? {} : { tolerance: chosen }
}

function setOpenAt(at: { x: number; y: number } | null): void {
    openAt = at
    for (const l of listeners) l()
}

/** Opens the panel at a screen point (from either Symmetry menu). */
export function openSymmetryPanel(at: { x: number; y: number }): void {
    setOpenAt(at)
}

/** Where the panel stands open, null when closed. */
export function useSymmetryPanelAt(): [{ x: number; y: number } | null, () => void] {
    const [at, setAt] = useState(openAt)
    useEffect(() => {
        const l = () => setAt(openAt)
        listeners.add(l)
        return () => {
            listeners.delete(l)
            // The editor closed: the panel goes with it, not into the next one.
            if (listeners.size === 0) openAt = null
        }
    }, [])
    return [at, () => setOpenAt(null)]
}

export interface MeshSymmetryPanelProps {
    position: { x: number; y: number }
    /** The mesh's own tolerance, metres. */
    auto: number
    /** Runs the row's op with the panel's params. */
    onRun: (op: "selectUnpaired" | "snapSymmetry") => void
    onClose: () => void
}

const mmText = (mm: number) => `${mm.toFixed(2)} mm`

export function MeshSymmetryPanel({ position, auto, onRun, onClose }: MeshSymmetryPanelProps) {
    const theme = useTheme()
    const colors = useColors()
    const sizing = useSizing()
    const [mm, setMm] = useState(chosen === null ? null : chosen * 1000)
    const shown = mm ?? auto * 1000
    const commit = (value: number | null) => {
        setMm(value)
        chosen = value === null ? null : value / 1000
    }
    return (
        <Popover testID="mesh-editor-symmetry-panel" onClose={onClose} position={position} minWidth={PANEL_WIDTH} maxWidth={PANEL_WIDTH}
                 paddingVertical={theme.spacing.md} paddingHorizontal={theme.spacing.md}>
            <PropertyTitle title="Symmetry Tolerance" />
            <PropertyRow keySlot={false} label="Tolerance">
                <PropertyNumber testID="mesh-editor-symmetry-tolerance" value={shown} step={0.01} min={MIN_MM} max={MAX_MM}
                                format={mmText} parse={t => parseFloat(t)} onChange={v => commit(Math.round(v * 100) / 100)} />
                <View style={{ marginLeft: theme.spacing.sm }}>
                    <Button testID="mesh-editor-symmetry-auto" label="Auto" size="sm" height={sizing.controlHeight}
                            variant={mm === null ? "solid" : "ghost"} onPress={() => commit(null)} />
                </View>
            </PropertyRow>
            <Text testID="mesh-editor-symmetry-hint" style={{ fontSize: theme.typography.fontSizeSm, color: colors.textSecondary, marginTop: theme.spacing.xs }}>
                {mm === null ? `Auto: ${mmText(auto * 1000)}, from the mesh's size` : `Auto would be ${mmText(auto * 1000)}`}
            </Text>
            <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: theme.spacing.sm, paddingTop: theme.spacing.md }}>
                <Button testID="mesh-editor-symmetry-check" label="Select Unpaired" size="sm" height={sizing.controlHeight} onPress={() => onRun("selectUnpaired")} />
                <Button testID="mesh-editor-symmetry-snap" label="Snap to Symmetry" variant="solid" intent="primary" size="sm" height={sizing.controlHeight}
                        onPress={() => onRun("snapSymmetry")} />
            </View>
        </Popover>
    )
}
