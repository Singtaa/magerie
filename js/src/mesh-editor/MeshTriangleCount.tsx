// The triangle readout (Set A 3): low left in the viewport, what the mesh
// costs a game engine, "1,248 triangles" (n-gons count as the triangles the
// .glb writes). The shown parts' alone; with a part hidden, the whole mesh's
// beside it, "3,100 triangles (4,219 with hidden parts)". It follows every change: an op, an undo, a load. Beside it
// the selection's count, and under symmetry what its mirror reaches
// ("2 faces selected, 2 mirrored").

import React, { useEffect, useState } from "react"
import { Text, View } from "../components"
import { onMeshChange } from "../mesh"
import { useColors, useSpacing, useTypography } from "../theme"

// eslint-disable-next-line magerie/no-raw-hex-colors -- the title bar's legibility shadow under text over the 3D view (TitleBar.tsx ICON_SHADOW)
const SHADOW = { offsetX: 0, offsetY: 1, color: "rgba(0,0,0,0.6)" }

/** "1,248": thousands grouped (QuickJS has no Intl). */
function groupThousands(n: number): string {
    return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ",")
}

/** The selection as the viewport last said it. */
export type MeshSelectionCount = { mode: "object" | "vertex" | "edge" | "face"; count: number; mirrored: number }

const KIND: Record<string, [string, string]> = { vertex: ["vertex", "vertices"], edge: ["edge", "edges"], face: ["face", "faces"] }

/** "2 faces selected, 2 mirrored"; null for none, or in Object Mode. */
function selectionWords(s: MeshSelectionCount | null): string | null {
    if (!s || s.count === 0 || !KIND[s.mode]) return null
    const [one, many] = KIND[s.mode]
    return `${groupThousands(s.count)} ${s.count === 1 ? one : many} selected${s.mirrored > 0 ? `, ${groupThousands(s.mirrored)} mirrored` : ""}`
}

/** `selectionSink` is set to the count's setter: a click renders this
 *  readout, not the editor. */
export function MeshTriangleCount({ nodeId, meshId, edits, hidden, selectionSink }: {
    nodeId: string; meshId: string; edits: number; hidden: boolean
    selectionSink: React.MutableRefObject<((s: MeshSelectionCount) => void) | null>
}) {
    const colors = useColors()
    const spacing = useSpacing()
    const typography = useTypography()
    const [selection, setSelection] = useState<MeshSelectionCount | null>(null)
    selectionSink.current = setSelection
    const [changes, setChanges] = useState(0)
    useEffect(() => onMeshChange(id => {
        if (id === nodeId || id === "*") setChanges(c => c + 1)
    }), [nodeId])
    // Read on each render: `edits` and `changes` are what bring one.
    void edits
    void changes
    const info = meshId ? magerie.mesh?.info(meshId) : undefined
    if (hidden || !info) return null
    const triangles = info.shownTriangles
    const all = info.triangles > triangles ? ` (${groupThousands(info.triangles)} with hidden parts)` : ""
    const style = { fontSize: typography.fontSizeSm, fontWeight: typography.fontWeightMedium, color: colors.textSecondary, textShadow: SHADOW }
    const selected = selectionWords(selection)
    return (
        <View style={{ position: "absolute", left: spacing.lg, bottom: spacing.lg, flexDirection: "row", gap: spacing.lg, pointerEvents: "none" }}>
            <Text testID="mesh-editor-triangles" style={style}>
                {`${groupThousands(triangles)} ${triangles === 1 ? "triangle" : "triangles"}${all}`}
            </Text>
            {selected ? <Text testID="mesh-editor-selection" style={style}>{selected}</Text> : null}
        </View>
    )
}
