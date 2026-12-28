// Image planes (docs/design/3d-character-workflow.md, Set A 1): a picture
// from the board standing behind the mesh, Front, Side or Top, as Maya's
// image planes stand behind its orthographic cameras. The planes are the
// Mesh node's `planes` param (one undo step a change); the viewport draws
// them (MeshViewElement.setPlanes) in the views that look along them. This
// file reads them from the board, resolves each picture to its texture, and
// holds the panel the title bar's picture button opens.

import React, { useCallback, useEffect, useState } from "react"
import { View, Text, Popover, Pressable, Select, PropertyTitle, PropertyRow, PropertyNumber, PropertyPercent, PropertySwitch } from "../components"
import { useColors, useOverlay, useSizing, useTheme } from "../theme"
import type { MeshPlaneView, MeshViewPlane } from "../magerie"
import type { MeshImagePlane } from "../node-types"
import type { MeshEditorBoard, MeshImagePlanes } from "./types"

const VIEWS: Array<{ view: MeshPlaneView; label: string }> = [
    { view: "front", label: "Front" },
    { view: "side", label: "Side" },
    { view: "top", label: "Top" },
]

const PLANES_PANEL_WIDTH = 280

/** A new plane: 2 m tall, standing on the ground, half see-through. */
const DEFAULT_PLANE: Omit<MeshImagePlane, "image"> = { height: 2, across: 0, up: 0, opacity: 0.5, flip: false }

/** The view cube's disc that looks along a plane: Front, Right, Top. */
export function planeSide(view: MeshPlaneView): "z" | "x" | "y" {
    return view === "side" ? "x" : view === "top" ? "y" : "z"
}

interface BoardPlanes {
    planes: MeshImagePlanes
    pictures: Array<{ id: string; label: string }>
    /** What the viewport draws: each plane whose picture has a texture. */
    drawn: MeshViewPlane[]
}

function read(board: MeshEditorBoard | undefined, nodeId: string): BoardPlanes {
    if (!board) return { planes: {}, pictures: [], drawn: [] }
    const planes = board.planes(nodeId)
    const drawn: MeshViewPlane[] = []
    for (const { view } of VIEWS) {
        const p = planes[view]
        const texture = p ? board.textureOf(p.image) : undefined
        if (p && texture) drawn.push({ texture, view, height: p.height, across: p.across ?? 0, up: p.up ?? 0, opacity: p.opacity ?? 0.5, flip: p.flip === true })
    }
    return { planes, pictures: board.pictures(), drawn }
}

function same(a: BoardPlanes, b: BoardPlanes): boolean {
    return JSON.stringify(a) === JSON.stringify(b)
}

/** The open node's planes and the board's pictures, following the board. */
export function useBoardPlanes(board: MeshEditorBoard | undefined, nodeId: string): BoardPlanes {
    const [state, setState] = useState(() => read(board, nodeId))
    useEffect(() => {
        setState(prev => { const next = read(board, nodeId); return same(prev, next) ? prev : next })
        if (!board) return
        return board.subscribe(() => {
            setState(prev => { const next = read(board, nodeId); return same(prev, next) ? prev : next })
        })
    }, [board, nodeId])
    return state
}

export interface MeshPlanesPanelProps {
    nodeId: string
    board: MeshEditorBoard
    state: BoardPlanes
    /** The view the panel opens on (the one the camera looks along, else Front). */
    initialView: MeshPlaneView
    /** Screen top left. */
    position: { x: number; y: number }
    /** A picture was just pinned: turn the camera to that view. */
    onPinned: (view: MeshPlaneView) => void
    onClose: () => void
}

const NONE = "none"

/** A picture's row, marked with the other views it already stands on:
 *  "Goblin Front (on Side)". */
function pictureLabel(picture: { id: string; label: string }, planes: MeshImagePlanes, view: MeshPlaneView): string {
    const on = VIEWS.filter(v => v.view !== view && planes[v.view]?.image === picture.id).map(v => v.label)
    return on.length ? `${picture.label} (on ${on.join(", ")})` : picture.label
}

export function MeshPlanesPanel({ nodeId, board, state, initialView, position, onPinned, onClose }: MeshPlanesPanelProps) {
    const theme = useTheme()
    const colors = useColors()
    const overlay = useOverlay()
    const sizing = useSizing()
    const [view, setView] = useState<MeshPlaneView>(initialView)
    const plane = state.planes[view]
    const write = useCallback((next: MeshImagePlane | undefined, live = false) => {
        const planes: MeshImagePlanes = { ...board.planes(nodeId) }
        if (next) planes[view] = next
        else delete planes[view]
        board.setPlanes(nodeId, planes, live)
    }, [board, nodeId, view])
    // A slider's drag is live until its release, which is the one undo step.
    const patch = (p: Partial<MeshImagePlane>, phase?: "live" | "commit") => { if (plane) write({ ...plane, ...p }, phase === "live") }
    const options = [{ value: NONE, label: "None" }, ...state.pictures.map(p => ({ value: p.id, label: pictureLabel(p, state.planes, view) }))]
    const metres = (label: string, id: string, value: number, min: number, max: number, set: (v: number, phase: "live" | "commit") => void) => (
        <PropertyRow keySlot={false} label={label}>
            <PropertyNumber testID={id} value={value} step={0.01} min={min} max={max}
                            format={v => `${v.toFixed(2)} m`} parse={t => parseFloat(t)} onChange={set} />
        </PropertyRow>
    )
    return (
        <Popover testID="mesh-editor-planes-panel" onClose={onClose} position={position} minWidth={PLANES_PANEL_WIDTH} maxWidth={PLANES_PANEL_WIDTH}
                 paddingVertical={theme.spacing.md} paddingHorizontal={theme.spacing.md}>
            <PropertyTitle title="Image Planes" />
            <View style={{ flexDirection: "row", marginBottom: theme.spacing.sm }}>
                {VIEWS.map(v => {
                    const active = v.view === view
                    return (
                        <Pressable
                            key={v.view}
                            testID={`mesh-editor-planes-${v.view}`}
                            onPress={() => setView(v.view)}
                            style={({ hovered }) => ({
                                flex: 1, height: sizing.controlHeight, borderRadius: sizing.radiusSm, justifyContent: "center" as const, alignItems: "center" as const,
                                backgroundColor: active ? colors.accentFill : hovered ? overlay.titlebarButtonHover : "transparent",
                            })}
                        >
                            <Text style={{ fontSize: theme.typography.fontSizeMd, fontWeight: 500, color: colors.text }}>
                                {v.label}{state.planes[v.view] ? " •" : ""}
                            </Text>
                        </Pressable>
                    )
                })}
            </View>
            {/* Full width: a picture's name is long ("Goblin Front (on Side)"). */}
            <View style={{ marginBottom: theme.spacing.sm }}>
                <Select
                    testID="mesh-editor-planes-picture"
                    value={plane?.image ?? NONE}
                    options={options}
                    height={sizing.controlHeight}
                    placeholder={state.pictures.length === 0 ? "No pictures on the board" : "None"}
                    onChange={id => {
                        if (id === NONE) { write(undefined); return }
                        write({ ...DEFAULT_PLANE, ...(plane ?? {}), image: id })
                        if (!plane) onPinned(view)
                    }}
                />
            </View>
            {plane && (
                <>
                    {metres("Height", "mesh-editor-planes-height", plane.height, 0.1, 100, (v, phase) => patch({ height: v }, phase))}
                    {metres("Across", "mesh-editor-planes-across", plane.across ?? 0, -100, 100, (v, phase) => patch({ across: v }, phase))}
                    {metres("Up", "mesh-editor-planes-up", plane.up ?? 0, -100, 100, (v, phase) => patch({ up: v }, phase))}
                    <PropertyRow keySlot={false} label="Opacity">
                        <PropertyPercent testID="mesh-editor-planes-opacity" value={plane.opacity ?? 0.5} onChange={(v, phase) => patch({ opacity: v }, phase)} />
                    </PropertyRow>
                    <PropertySwitch testID="mesh-editor-planes-flip-row" label="Flip" value={plane.flip === true} onChange={v => patch({ flip: v })} />
                </>
            )}
        </Popover>
    )
}
