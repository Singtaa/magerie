// What the title bar's pills hold while the 3D editor is up (9.3; the
// toolbar redesign: tools only, related ones folded):
// the menu pill gets Undo and Redo; the centre pill the breadcrumb, the four
// select modes as glyphs and Done (the board's name drops first when the bar
// is narrow); the tools pill seven slots: Select, Transform (a flyout: Move,
// Rotate, Scale, the gizmo's axes and Soft Select), Brush (a flyout: Paint
// and the weight brush, docs/design/3d-weight-brush.md), the laser, then
// Snap and Symmetry (flyouts of their settings) and Panels (a flyout:
// Hierarchy, the UV Editor, Image Planes). X-ray is a View row in the
// right-click menu. The flyouts are the board's (panels ToolFlyout), drawn by
// the title bar: a second press on a button closes its flyout. Transform and
// Panels centre under their button; Snap and Symmetry open as menus do, from
// the button's outer edge on the tools pill's side (menuLeftUnder), the Mac's
// right-hand pill and Windows' left-hand one alike.

import React, { useRef, useState } from "react"
import { View, Text, Pressable, Icon } from "../components"
import { Tooltip } from "../tooltip"
import { ToolGroupFace, menuLeftUnder } from "../panels"
import type { TitleBarEditorFlyout, ToolFlyoutRow } from "../panels"
import { useColors, useOverlay } from "../theme"
import type { MeshOrientation, MeshSnap, MeshSymmetry } from "../magerie"
import type { MeshEditMode, MeshEditTool, MeshEditorController, MeshEditorTitleBarContent, MeshEditorTitleBarOptions, SkeletonView } from "./types"
import { symmetryRows } from "./meshMenus"

const CELL = { width: 34, height: 38, justifyContent: "center" as const, alignItems: "center" as const }
// eslint-disable-next-line magerie/no-raw-hex-colors -- the title bar's legibility shadow under its icons and text (TitleBar.tsx ICON_SHADOW)
const SHADOW = { offsetX: 0, offsetY: 1, color: "rgba(0,0,0,0.5)" }

const MODES: Array<{ mode: MeshEditMode; icon: string }> = [
    { mode: "object", icon: "ui-mesh-mode-object" },
    { mode: "vertex", icon: "ui-mesh-mode-vertex" },
    { mode: "edge", icon: "ui-mesh-mode-edge" },
    { mode: "face", icon: "ui-mesh-mode-face" },
]

type TransformTool = "move" | "rotate" | "scale"
const TRANSFORMS: Array<{ tool: TransformTool; icon: string; label: string; key: string }> = [
    { tool: "move", icon: "ui-move", label: "Move", key: "W" },
    { tool: "rotate", icon: "ui-rotate-cw", label: "Rotate", key: "E" },
    { tool: "scale", icon: "ui-scale", label: "Scale", key: "R" },
]
const isTransform = (tool: MeshEditTool): tool is TransformTool => tool === "move" || tool === "rotate" || tool === "scale"
type BrushTool = "paint" | "weights"
const BRUSHES: Array<{ tool: BrushTool; icon: string; label: string }> = [
    { tool: "paint", icon: "ui-brush", label: "Paint" },
    { tool: "weights", icon: "ui-airbrush", label: "Weights" },
]
const isBrush = (tool: MeshEditTool): tool is BrushTool => tool === "paint" || tool === "weights"
const BRUSH_FLYOUT_WIDTH = 160

// Maya's names for the Move tool's Axis Orientation (Blender's Global is World).
const ORIENTATIONS: Array<{ orientation: MeshOrientation; label: string }> = [
    { orientation: "global", label: "Axes: World" },
    { orientation: "normal", label: "Axes: Normal" },
    { orientation: "custom", label: "Axes: Custom" },
]
const TRANSFORM_FLYOUT_WIDTH = 236
// The narrowest the node's name truncates to (its padding, a letter and the
// ellipsis): narrower, the centre pill wraps to its own row (#1265). Kept
// small, so the bar still holds the pill at 760 on the Mac and 800 on
// Windows (mesh-editor.test.tsx, "narrower still").
const NAME_MIN_WIDTH = 24
const PANELS_FLYOUT_WIDTH = 176

type Flyout = { group: "transform" | "brush" | "panels" | "snap" | "symmetry"; anchor: { x: number; y: number; width: number; height: number } }

/** The title bar content for the open editor, or undefined when it is closed. */
export function useMeshEditorTitleBar(editor: MeshEditorController, options: MeshEditorTitleBarOptions): MeshEditorTitleBarContent | undefined {
    // The Transform slot's face: the transform tool last used.
    const lastFace = useRef<TransformTool>("move")
    if (isTransform(editor.tool)) lastFace.current = editor.tool
    const face = lastFace.current
    // The Brush slot's face: the brush last used.
    const lastBrush = useRef<BrushTool>("paint")
    if (isBrush(editor.tool)) lastBrush.current = editor.tool
    const brush = lastBrush.current
    const [flyout, setFlyout] = useState<Flyout | null>(null)
    // The modes and Done as laid out: the part of the centre that never gives.
    const [fixedWidth, setFixedWidth] = useState(0)
    if (!editor.session) return undefined
    const center = (compact: boolean) => <CenterContent editor={editor} boardName={compact ? null : options.boardName} onFixedWidth={setFixedWidth} />
    const centerFloor = fixedWidth > 0 ? fixedWidth + NAME_MIN_WIDTH : undefined
    if (editor.session.kind === "skeleton" && editor.skeletonView !== "model") {
        return {
            meta: <MetaContent onUndo={editor.undo} onRedo={editor.redo} />,
            center,
            centerFloor,
            tools: <SkeletonToolsContent editor={editor} />,
        }
    }
    const open = (group: Flyout["group"], testID: string) => {
        const r = magerie.findElementByTestId(testID)?.getScreenRect()
        setFlyout(prev => (prev?.group === group || !r ? null : { group, anchor: { x: r.x, y: r.y, width: r.width, height: r.height } }))
    }
    return {
        meta: <MetaContent onUndo={editor.undo} onRedo={editor.redo} />,
        center,
        centerFloor,
        tools: <ToolsContent editor={editor} face={face} brush={brush} onOpen={open} />,
        colorSwatch: editor.tool === "paint",
        flyout: flyout ? flyoutOf(editor, flyout, () => setFlyout(null)) : undefined,
    }
}

/** The open flyout's rows: each picks and closes it. */
function flyoutOf(editor: MeshEditorController, open: Flyout, close: () => void): TitleBarEditorFlyout {
    const pick = (run: () => void) => () => { close(); run() }
    const anchor = open.anchor
    if (open.group === "snap") {
        const rows: ToolFlyoutRow[] = [
            { testID: "mesh-editor-snap-row-none", label: "Off", checked: editor.snap === "none", onSelect: pick(() => editor.setSnap("none")) },
            { separator: true as const },
            ...SNAPS.map(({ snap, label }) => ({
                testID: `mesh-editor-snap-row-${snap}`, label, checked: editor.snap === snap, onSelect: pick(() => editor.setSnap(snap)),
            })),
        ]
        return { testID: "mesh-editor-snap-flyout", rows, anchor, align: "pill", width: SNAP_MENU_WIDTH, onClose: close }
    }
    if (open.group === "symmetry") {
        // Symmetrize, Select Unpaired, Snap and the tolerance, as in the 3D
        // view's menu; the tolerance's panel opens where the flyout does.
        const ops = symmetryRows(editor, { x: menuLeftUnder(anchor, SYMMETRY_MENU_WIDTH), y: anchor.y + anchor.height + 4 })
        const rows: ToolFlyoutRow[] = [
            { testID: "mesh-editor-symmetry-row-none", label: "Off", checked: editor.symmetry === "none", onSelect: pick(() => editor.setSymmetry("none")) },
            { separator: true as const },
            ...SYMMETRIES.map(({ symmetry, label }) => ({
                testID: `mesh-editor-symmetry-row-${symmetry}`, label, checked: editor.symmetry === symmetry, onSelect: pick(() => editor.setSymmetry(symmetry)),
            })),
            ...(ops.length > 0 ? [{ separator: true as const }] : []),
            ...ops.map((op, i) => ({ testID: `mesh-editor-symmetry-row-op-${i}`, label: op.label, disabled: op.disabled, onSelect: pick(op.onSelect) })),
        ]
        return { testID: "mesh-editor-symmetry-flyout", rows, anchor, align: "pill", width: SYMMETRY_MENU_WIDTH, onClose: close }
    }
    if (open.group === "brush") {
        const rows: ToolFlyoutRow[] = BRUSHES.map(b => ({
            testID: `mesh-editor-brush-row-${b.tool}`, icon: b.icon, label: b.label,
            active: !editor.laser && editor.tool === b.tool, onSelect: pick(() => editor.setTool(b.tool)),
        }))
        return { testID: "mesh-editor-brush-flyout", rows, anchor, width: BRUSH_FLYOUT_WIDTH, onClose: close }
    }
    if (open.group === "panels") {
        const rows: ToolFlyoutRow[] = [
            { testID: "mesh-editor-parts", icon: "ui-layers", label: "Hierarchy", checked: editor.partsOpen, onSelect: pick(() => editor.setPartsOpen(!editor.partsOpen)) },
            { testID: "mesh-editor-uv", icon: "ui-mesh-uv", label: "UV Editor", checked: editor.uvOpen, onSelect: pick(() => editor.setUVOpen(!editor.uvOpen)) },
            { testID: "mesh-editor-planes", icon: "ui-image", label: "Image Planes", checked: editor.planesOpen, onSelect: pick(() => editor.setPlanesOpen(!editor.planesOpen)) },
        ]
        return { testID: "mesh-editor-panels-flyout", rows, anchor, width: PANELS_FLYOUT_WIDTH, onClose: close }
    }
    const view = editor.viewRef.current
    const selected = editor.mode !== "object" && (view?.viewState()?.selected.length ?? 0) > 0
    const rows: ToolFlyoutRow[] = [
        ...TRANSFORMS.map(t => ({
            testID: `mesh-editor-tool-${t.tool}`, icon: t.icon, label: t.label, shortcut: t.key,
            active: !editor.laser && editor.tool === t.tool, onSelect: pick(() => editor.setTool(t.tool)),
        })),
        { separator: true as const },
        ...ORIENTATIONS.map(o => ({
            testID: `mesh-editor-orientation-${o.orientation}`, label: o.label, checked: editor.orientation === o.orientation,
            onSelect: pick(() => editor.setOrientation(o.orientation)),
        })),
        ...(selected ? [{ testID: "mesh-editor-orientation-set", label: "Set Custom from Selection",
                          onSelect: pick(() => { if (view?.setCustomOrientation()) editor.setOrientation("custom") }) }] : []),
        { separator: true as const },
        { testID: "mesh-editor-soft", label: "Soft Select...", checked: editor.softSelect.on, onSelect: pick(() => editor.setSoftOpen(true)) },
    ]
    return { testID: "mesh-editor-transform-flyout", rows, anchor, width: TRANSFORM_FLYOUT_WIDTH, onClose: close }
}

function IconButton({ testID, icon, active, onPress, tooltip }: { testID: string; icon: string; active?: boolean; onPress: () => void; tooltip: string }) {
    const overlay = useOverlay()
    const colors = useColors()
    return (
        <Tooltip id={tooltip}>
            <Pressable testID={testID} style={CELL} onPress={onPress}>
                {({ hovered, pressed }) => (
                    <Icon name={icon} size={18} shadow={SHADOW}
                          color={active ? colors.accent : pressed ? colors.text : hovered ? colors.text : overlay.titlebarText} />
                )}
            </Pressable>
        </Tooltip>
    )
}

function MetaContent({ onUndo, onRedo }: { onUndo: () => void; onRedo: () => void }) {
    return (
        <>
            <IconButton testID="mesh-editor-undo" icon="ui-undo" onPress={onUndo} tooltip="mesh.undo" />
            <IconButton testID="mesh-editor-redo" icon="ui-redo" onPress={onRedo} tooltip="mesh.redo" />
        </>
    )
}

function Divider({ testID }: { testID?: string }) {
    const colors = useColors()
    return <View testID={testID} style={{ width: 1, height: 20, marginHorizontal: 6, backgroundColor: colors.border }} />
}

/** The breadcrumb (the board's name left out when `boardName` is null), the
 *  modes as glyphs, Done. `onFixedWidth` hears the width of the part that
 *  never gives (the modes and Done), for the title bar's wrap (#1265). */
function CenterContent({ editor, boardName, onFixedWidth }: { editor: MeshEditorController; boardName: string | null; onFixedWidth: (width: number) => void }) {
    const overlay = useOverlay()
    const colors = useColors()
    return (
        <View style={{ flexDirection: "row", alignItems: "center", flexShrink: 1 }}>
            {boardName !== null && (
                <>
                    <Pressable testID="mesh-editor-breadcrumb-board" style={{ paddingHorizontal: 4, paddingVertical: 8 }} onPress={editor.leave}>
                        {({ hovered }) => (
                            <Text style={{ fontSize: 15, color: overlay.titlebarText, opacity: hovered ? 1 : 0.7, textDecorationLine: hovered ? "underline" : "none", textShadow: SHADOW }}>
                                {boardName}
                            </Text>
                        )}
                    </Pressable>
                    <Text style={{ fontSize: 15, color: overlay.titlebarText, opacity: 0.4, marginHorizontal: 6 }}>{"›"}</Text>
                </>
            )}
            {/* The one part that gives when the bar is narrower still: the modes and Done stay whole. */}
            <Text testID="mesh-editor-node-name" numberOfLines={1} style={{ flexShrink: 1, minWidth: NAME_MIN_WIDTH, fontSize: 15, fontWeight: 600, color: overlay.titlebarText, paddingHorizontal: 4, textShadow: SHADOW }}>
                {editor.session?.label ?? ""}
            </Text>
            <View style={{ flexDirection: "row", alignItems: "center", flexShrink: 0 }}
                  onLayout={e => onFixedWidth(Math.ceil(e.width))}>
                <Divider />
                {(editor.session?.kind !== "skeleton" || editor.skeletonView === "model") && (
                    <View style={{ flexDirection: "row", gap: 2 }}>
                        {MODES.map(({ mode, icon }) => {
                            const active = editor.mode === mode
                            return (
                                <Tooltip key={mode} id={`mesh.mode.${mode}`}>
                                    <Pressable
                                        testID={`mesh-editor-mode-${mode}`}
                                        onPress={() => editor.setMode(mode)}
                                        style={({ hovered, pressed }) => ({
                                            width: 32, height: 28, borderRadius: 6, justifyContent: "center" as const, alignItems: "center" as const,
                                            backgroundColor: active ? (pressed ? colors.accentFillPressed : hovered ? colors.accentFillHover : colors.accentFill)
                                                : pressed ? overlay.titlebarButtonPressed : hovered ? overlay.titlebarButtonHover : "transparent",
                                        })}
                                    >
                                        <Icon name={icon} size={18} shadow={SHADOW} color={active ? colors.text : overlay.titlebarText} />
                                    </Pressable>
                                </Tooltip>
                            )
                        })}
                    </View>
                )}
                {/* The modes and the Skeleton's views are two groups (the
                    Face button sat touching the Model pill). */}
                {editor.session?.kind === "skeleton" && editor.skeletonView === "model" && <Divider testID="skeleton-editor-views-divider" />}
                {editor.session?.kind === "skeleton" && (
                    <View style={{ flexDirection: "row", gap: 2 }}>
                        {SKELETON_VIEWS.map(({ view, label }) => {
                            const active = editor.skeletonView === view
                            return (
                                <Tooltip key={view} id={`skeleton.view.${view}`}>
                                    <Pressable
                                        testID={`skeleton-editor-view-${view}`}
                                        onPress={() => editor.setSkeletonView(view)}
                                        style={({ hovered, pressed }) => ({
                                            height: 28, paddingHorizontal: 10, borderRadius: 6, justifyContent: "center" as const,
                                            backgroundColor: active ? (pressed ? colors.accentFillPressed : hovered ? colors.accentFillHover : colors.accentFill)
                                                : pressed ? overlay.titlebarButtonPressed : hovered ? overlay.titlebarButtonHover : "transparent",
                                        })}
                                    >
                                        <Text style={{ fontSize: 14, fontWeight: 600, color: active ? colors.text : overlay.titlebarText, textShadow: SHADOW }}>{label}</Text>
                                    </Pressable>
                                </Tooltip>
                            )
                        })}
                    </View>
                )}
                <Divider />
                <Pressable
                    testID="mesh-editor-done"
                    onPress={editor.leave}
                    style={({ hovered, pressed }) => ({
                        height: 28, paddingHorizontal: 12, borderRadius: 6, justifyContent: "center" as const,
                        backgroundColor: pressed ? overlay.titlebarButtonPressed : hovered ? overlay.titlebarButtonHover : overlay.titlebarButtonHover,
                    })}
                >
                    <Text style={{ fontSize: 14, fontWeight: 600, color: colors.text }}>Done</Text>
                </Pressable>
            </View>
        </View>
    )
}

/** The Skeleton editor's tools: in Build Select, Joint and the laser, then
 *  Mirror; in Animate Select, Move, Rotate and the laser. */
function SkeletonToolsContent({ editor }: { editor: MeshEditorController }) {
    if (editor.skeletonView === "animate") {
        return (
            <>
                <IconButton testID="mesh-editor-tool-select" icon="ui-select" active={!editor.laser && editor.tool === "select"}
                            onPress={() => editor.setTool("select")} tooltip="mesh.tool.select" />
                <IconButton testID="mesh-editor-tool-move" icon="ui-move" active={!editor.laser && editor.tool === "move"}
                            onPress={() => editor.setTool("move")} tooltip="skeleton.pose.move" />
                <IconButton testID="mesh-editor-tool-rotate" icon="ui-rotate-cw" active={!editor.laser && editor.tool === "rotate"}
                            onPress={() => editor.setTool("rotate")} tooltip="skeleton.pose.rotate" />
                <IconButton testID="mesh-editor-tool-laser" icon="ui-laser-pointer" active={editor.laser}
                            onPress={() => editor.setLaser(!editor.laser)} tooltip="mesh.tool.laser" />
            </>
        )
    }
    return (
        <>
            <IconButton testID="mesh-editor-tool-select" icon="ui-select" active={!editor.laser && !editor.jointTool}
                        onPress={() => editor.setJointTool(false)} tooltip="mesh.tool.select" />
            <IconButton testID="mesh-editor-tool-joint" icon="ui-mesh-joint" active={!editor.laser && editor.jointTool}
                        onPress={() => editor.setJointTool(true)} tooltip="mesh.tool.joint" />
            <IconButton testID="mesh-editor-tool-laser" icon="ui-laser-pointer" active={editor.laser}
                        onPress={() => editor.setLaser(!editor.laser)} tooltip="mesh.tool.laser" />
            <Divider />
            <IconButton testID="mesh-editor-mirror" icon="ui-mesh-symmetry" active={editor.mirrorJoints}
                        onPress={() => editor.setMirrorJoints(!editor.mirrorJoints)} tooltip="skeleton.mirror" />
        </>
    )
}

const SKELETON_VIEWS: Array<{ view: SkeletonView; label: string }> = [
    { view: "model", label: "Model" },
    { view: "build", label: "Build" },
    { view: "animate", label: "Animate" },
]

const SNAPS: Array<{ snap: MeshSnap; label: string }> = [
    { snap: "grid", label: "Grid" },
    { snap: "vertex", label: "Vertices" },
    { snap: "edge", label: "Edges" },
]
const SNAP_MENU_WIDTH = 160
const SYMMETRY_MENU_WIDTH = 220

const SYMMETRIES: Array<{ symmetry: MeshSymmetry; label: string }> = [
    { symmetry: "x", label: "X" },
    { symmetry: "y", label: "Y" },
    { symmetry: "z", label: "Z" },
]

function ToolsContent({ editor, face, brush, onOpen }: { editor: MeshEditorController; face: TransformTool; brush: BrushTool; onOpen: (group: Flyout["group"], testID: string) => void }) {
    const transforming = !editor.laser && isTransform(editor.tool)
    const faceDef = TRANSFORMS.find(t => t.tool === face)!
    const brushing = !editor.laser && isBrush(editor.tool)
    const brushDef = BRUSHES.find(b => b.tool === brush)!
    return (
        <>
            <IconButton testID="mesh-editor-tool-select" icon="ui-select" active={!editor.laser && editor.tool === "select"}
                        onPress={() => editor.setTool("select")} tooltip="mesh.tool.select" />
            {/* A click takes the face's tool; on it already, the flyout. The
                dot: Soft Select is on, out of sight in the flyout. */}
            <ToolGroupFace testID="mesh-editor-tool-transform" icon={faceDef.icon} iconSize={18} tooltipId={`mesh.tool.${face}`}
                           active={transforming} marked={editor.softSelect.on} markTestID="mesh-editor-soft-mark"
                           onPress={() => (transforming ? onOpen("transform", "mesh-editor-tool-transform") : editor.setTool(face))}
                           onOpen={() => onOpen("transform", "mesh-editor-tool-transform")} />
            {/* Paint and Weights, as Transform: a click takes the face's brush; on it already, the flyout. */}
            <ToolGroupFace testID="mesh-editor-tool-paint" icon={brushDef.icon} iconSize={18} tooltipId={`mesh.tool.${brush}`}
                           active={brushing}
                           onPress={() => (brushing ? onOpen("brush", "mesh-editor-tool-paint") : editor.setTool(brush))}
                           onOpen={() => onOpen("brush", "mesh-editor-tool-paint")} />
            <IconButton testID="mesh-editor-tool-laser" icon="ui-laser-pointer" active={editor.laser}
                        onPress={() => editor.setLaser(!editor.laser)} tooltip="mesh.tool.laser" />
            <Divider />
            <ToolGroupFace testID="mesh-editor-snap" icon="ui-mesh-snap" iconSize={18} tooltipId="mesh.snap"
                           active={editor.snap !== "none"} onPress={() => onOpen("snap", "mesh-editor-snap")} onOpen={() => onOpen("snap", "mesh-editor-snap")} />
            <ToolGroupFace testID="mesh-editor-symmetry" icon="ui-mesh-symmetry" iconSize={18} tooltipId="mesh.symmetry"
                           active={editor.symmetry !== "none"} onPress={() => onOpen("symmetry", "mesh-editor-symmetry")} onOpen={() => onOpen("symmetry", "mesh-editor-symmetry")} />
            <ToolGroupFace testID="mesh-editor-panels" icon="ui-sidebar" iconSize={18} tooltipId="mesh.panels"
                           active={editor.partsOpen || editor.uvOpen || editor.planesOpen}
                           onPress={() => onOpen("panels", "mesh-editor-panels")} onOpen={() => onOpen("panels", "mesh-editor-panels")} />
        </>
    )
}
