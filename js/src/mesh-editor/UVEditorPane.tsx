// The UV Editor's half of the 3D editor (docs/design/3d-material-slots.md
// section 6): one picture at a time with the islands that lie on it. Several
// material slots may draw with one picture; they share its layout. Selecting
// a face goes to its picture, and with more than one picture a chip names the
// one shown and opens the list. What it shows is a view: no undo step,
// nothing saved.

import React, { useEffect, useMemo, useRef, useState } from "react"
import { GlassPill, Icon, Pressable, Text, View, useContextMenu } from "../components"
import type { MeshViewAction, MeshViewElement } from "../magerie"
import { onMeshChange } from "../mesh"
import type { MeshViewLook } from "../mesh"
import { useColors, useSizing, useSpacing, useTypography } from "../theme"
import type { MeshEditorBoard } from "./types"
import { uvMenuItems } from "./meshMenus"
import { DIVIDER, RIGHT_HALF } from "./editorShell"
import { pictureOf, selectedSlots, uvPictures } from "./uvPictures"

const CHIP_MAX_W = 260

export interface UVEditorPaneProps {
    nodeId: string
    meshId: string
    board?: MeshEditorBoard
    /** Slot 0's picture and the further slots' by slot, as the 3D view has them. */
    albedo: string | undefined
    slotAlbedos: Array<string | undefined>
    /** The node's settle count (MeshEditorBoard.revisionOf). */
    revision: number
    look: MeshViewLook
    /** Moves with each selection made outside this view. */
    selectionTick: number
    /** An edit or a picked island; the right-click menu is this view's own. */
    onAction: (action: MeshViewAction) => void
    /** Add Layout to Picture's answer, said to the person. */
    onNotice: (text: string) => void
}

/** The texture when it has a layout to show: a Material with only a glow
 *  gives one white pixel as its albedo, the same wherever the UVs lie. */
function layoutPicture(texture: string | undefined): string | undefined {
    const size = texture ? magerie.gpu?.getTextureSize(texture) : undefined
    return size && size.width === 1 && size.height === 1 ? undefined : texture
}

export function UVEditorPane({ nodeId, meshId, board, albedo, slotAlbedos, revision, look, selectionTick, onAction, onNotice }: UVEditorPaneProps) {
    const colors = useColors()
    const spacing = useSpacing()
    const sizing = useSizing()
    const typography = useTypography()
    const { openContextMenu } = useContextMenu()
    const view = useRef<MeshViewElement | null>(null)
    const [changes, setChanges] = useState(0)
    useEffect(() => onMeshChange(id => {
        if (id === nodeId || id === "*") setChanges(c => c + 1)
    }), [nodeId])
    const info = useMemo(() => magerie.mesh!.info(meshId), [meshId, changes, selectionTick])
    const pictures = useMemo(() => uvPictures(info, layoutPicture(albedo), slotAlbedos.map(layoutPicture), slot => board?.slotPictureName?.(nodeId, slot)),
        [info, albedo, slotAlbedos, board, nodeId])
    // The picture shown, by a slot that draws with it: a texture's id changes
    // as it is painted. Null: none picked yet, the first shows.
    const [slot, setSlot] = useState<number | null>(null)
    const shown = pictureOf(pictures, slot) ?? pictures[0]
    const shownRef = useRef(shown)
    shownRef.current = shown
    // A selection goes to its picture; one that reaches the picture shown
    // leaves it.
    useEffect(() => {
        const slots = selectedSlots(info)
        if (slots.length > 0 && !slots.some(s => shownRef.current.slots.includes(s))) setSlot(slots[0])
    // Only a new selection moves it: a picture chosen from the list stays.
    }, [selectionTick])
    const liveCanvas = shown.texture ? board?.liveCanvasOf?.(nodeId, shown.slots[0]) ?? null : null
    const act = (action: MeshViewAction) => {
        if (action.type !== "contextMenu") return onAction(action)
        const addLayout = board ? () => onNotice(board.addLayout(nodeId, meshId, shown.slots).message) : null
        openContextMenu(uvMenuItems(view.current, addLayout), { x: action.x, y: action.y })
    }
    const openList = () => {
        const r = magerie.findElementByTestId("mesh-editor-uv-picture")?.getScreenRect()
        if (!r) return
        openContextMenu(pictures.map(p => ({ label: p.name, checked: p === shown, onSelect: () => setSlot(p.slots[0]) })), { x: r.x, y: r.y + r.height + spacing.xs })
    }
    return (
        <>
            <magerie-mesh-view
                ref={view}
                testID="mesh-editor-uv-view"
                meshId={meshId}
                mode="face"
                uvView
                uvSlots={pictures.length > 1 ? shown.slots : undefined}
                albedo={shown.texture}
                liveCanvas={liveCanvas}
                shading={look.shading}
                pixels={look.pixels}
                meshRevision={revision}
                onAction={act}
                style={RIGHT_HALF}
            />
            <View testID="mesh-editor-uv-divider" style={{ ...DIVIDER, backgroundColor: colors.border }} />
            {pictures.length > 1 && (
                <View style={{ ...RIGHT_HALF, pointerEvents: "box-none" }}>
                    <GlassPill testID="mesh-editor-uv-picture" style={{ position: "absolute", left: spacing.lg, top: sizing.titlebarHeight + spacing.lg, maxWidth: CHIP_MAX_W }}>
                        <Pressable
                            testID="mesh-editor-uv-picture-open"
                            onPress={openList}
                            style={{ flexDirection: "row", alignItems: "center", gap: spacing.xs, paddingHorizontal: spacing.sm, paddingVertical: spacing.xs }}
                        >
                            <Text testID="mesh-editor-uv-picture-name" numberOfLines={1}
                                  style={{ flexShrink: 1, fontSize: typography.fontSizeSm, fontWeight: typography.fontWeightMedium, color: colors.text }}>
                                {shown.name}
                            </Text>
                            <Icon name="ui-chevron-down" size={12} color={colors.textSecondary} />
                        </Pressable>
                    </GlassPill>
                </View>
            )}
        </>
    )
}
