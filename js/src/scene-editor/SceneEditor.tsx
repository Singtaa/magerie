// The Scene editor over the board (docs/design/3d-scene-node.md 8.1 and 12,
// phase 1: open a place and look around): the 3D editor's backdrop, the
// native viewport in scene mode (MeshViewElement with a sceneId: one
// instanced draw a source over the cells the camera sees, the camera, view
// cube and fly the 3D editor's own) and the read-only Hierarchy at the
// right (editor3d), eyes and selection only. A click in the view picks an
// object; a row selects one; both show the same selection, drawn as boxes.
// W puts the Move gizmo on the selection: a drag is one `set` step
// (sceneMove.ts); eyes are one step each (sceneEyes.ts). The board stays mounted under it.

import React, { useCallback, useEffect, useMemo, useState } from "react"
import { Text, View, useContextMenu, useOverlayFocus } from "../components"
import { useColors, useSizing, useSpacing, useTheme, useTypography } from "../theme"
import { useScope } from "../keybindings"
import type { MeshViewAction, SceneObjectRow } from "../magerie"
import { sceneForNode, onSceneChange } from "../scene"
import { HierarchyDock, HierarchyPanel, HIERARCHY_PANEL_WIDTH, useVoiceSurface, viewMenuItems } from "../editor3d"
import type { HierarchyAction, HierarchyLit } from "../editor3d"
import { LaserPointerOverlay } from "../node-graph"
import { useSceneKey } from "./sceneKeys"
import { countText, sceneTree } from "./sceneHierarchy"
import type { SceneEditorController, SceneEditorProps, SceneEditorSession } from "./types"
import { SceneTimelineDock, SCENE_TIMELINE_HEIGHT } from "./SceneTimelineDock"
import { useSceneBar } from "./SceneActionBar"
import { createSceneMove } from "./sceneMove"
import { SceneObjectCard } from "./SceneObjectCard"

// eslint-disable-next-line magerie/no-raw-hex-colors -- the 3D editor's backdrop (3d-mesh.md 9.3): dark, lighter toward the horizon; no theme token for a 3D sky
const BACKDROP = { type: "linear" as const, angle: 90, colors: ["#1d1f22", "#33353a"] as [string, string] }
// eslint-disable-next-line magerie/no-raw-hex-colors -- the title bar's legibility shadow under text over the 3D view (TitleBar.tsx ICON_SHADOW)
const SHADOW = { offsetX: 0, offsetY: 1, color: "rgba(0,0,0,0.6)" }
const PANES = [{ testID: "scene-editor-viewport", place: "the 3D view" }]
const FILL = { position: "absolute" as const, left: 0, top: 0, right: 0, bottom: 0 }

export function SceneEditor({ editor, laserColor, bar, onBarKeys }: SceneEditorProps) {
    if (!editor.session) return null
    return <OpenSceneEditor key={editor.session.nodeId} editor={editor} session={editor.session} laserColor={laserColor} bar={bar} onBarKeys={onBarKeys} />
}

/** The scene's object rows, re-read on each change to the node's scene. */
function useSceneRows(nodeId: string, sceneId: string): { rows: SceneObjectRow[]; revision: number } {
    const [revision, setRevision] = useState(0)
    useEffect(() => onSceneChange(changed => {
        if (changed === nodeId || changed === "*") setRevision(r => r + 1)
    }), [nodeId])
    const rows = useMemo(() => (sceneId ? magerie.scene?.objects(sceneId) : null) ?? [],
        // revision stands for the scene's content and eyes.
        [sceneId, revision])
    return { rows, revision }
}

function OpenSceneEditor({ editor, session, laserColor, bar, onBarKeys }: { editor: SceneEditorController; session: SceneEditorSession } & Pick<SceneEditorProps, "laserColor" | "bar" | "onBarKeys">) {
    const { nodeId } = session
    // The scene loads when the editor opens on a node whose preview never drew.
    const [sceneId] = useState(() => sceneForNode(nodeId) ?? "")
    const [camera] = useState(() => session.camera ?? null)
    const theme = useTheme()
    const sizing = useSizing()

    const voice = useVoiceSurface({
        node: { id: nodeId, type: "scene", label: session.label }, name: "the Scene editor", tool: editor.laser ? "laser" : editor.tool, panes: PANES,
    })
    useScope("edit:scene", true, { modal: true })
    useOverlayFocus("scene-editor-viewport")
    const view = editor.viewRef
    const still = useCallback(() => !(view.current?.isNavigating() ?? false), [view])
    useSceneKey("scene.frame", () => view.current?.frame(false), { when: still })
    useSceneKey("scene.frameAll", () => view.current?.frame(true), { when: still })
    // The timeline docks at the foot of the views when the scene has anything
    // in time or a mesh or an effect is picked; the bar rises over its last rows from the very edge only.
    const [docked, setDocked] = useState(false)
    const [busy, setBusy] = useState(false)
    const actionBar = useSceneBar({ store: bar, editor, onBarKeys, docked, busy })
    const { openContextMenu } = useContextMenu()
    useSceneKey("scene.menu.view", () => openContextMenu(viewMenuItems(view.current), actionBar.pointer(), { pickKeys: true }), { when: still })
    useSceneKey("scene.tool.move", () => editor.setTool("move"), { when: still })
    useSceneKey("scene.tool.select", () => editor.setTool("select"), { when: still })
    useSceneKey("scene.tool.laser", () => editor.setLaser(true), { when: still })
    useSceneKey("scene.hierarchy", () => editor.setHierarchyOpen(!editor.hierarchyOpen), { when: still })
    useSceneKey("scene.undo", editor.undo)
    useSceneKey("scene.redo", editor.redo)
    useSceneKey("scene.escape", () => {
        if (editor.laser) editor.setLaser(false)
        else if ((view.current?.escape() ?? "none") === "none") editor.leave()
    })

    const { rows } = useSceneRows(nodeId, sceneId)
    const tree = useMemo(() => {
        const triangles = new Map((sceneId ? magerie.scene?.sources(sceneId) : null)?.map(s => [s.id, s.triangles]) ?? [])
        return sceneTree(rows, r => r.placements * r.sources.reduce((sum, id) => sum + (triangles.get(id) ?? 0), 0))
    }, [rows, sceneId])
    const selected = useMemo(() => new Set(editor.selection), [editor.selection])
    // One object picked (not a folder): its card under the Hierarchy.
    const picked = editor.selection.length === 1 ? rows.find(r => r.id === editor.selection[0] && r.kind !== "folder") : undefined
    const shown = useCallback((key: string) => tree.byId.get(Number(key))?.shown ?? false, [tree])
    const lit = useCallback((key: string): HierarchyLit => selected.has(Number(key)) ? "all" : "none", [selected])
    const editorRef = React.useRef(editor)
    editorRef.current = editor
    const onHierarchy = useCallback((a: HierarchyAction) => {
        const e = editorRef.current
        if (a.type === "eye") return e.setShown(a.set.map(s => ({ object: Number(s.key), shown: s.shown })))
        if (a.type === "select") {
            const keys = a.keys.map(Number)
            e.setSelection(a.shift ? [...e.selection.filter(id => !keys.includes(id)), ...keys] : keys)
            return true
        }
        return false
    }, [])
    const [move] = useState(() => createSceneMove(nodeId, () => editorRef.current.getLog()))
    useEffect(() => move.dispose, [move])
    const onAction = useCallback((action: MeshViewAction) => {
        if (action.type === "sceneSelection") editorRef.current.setSelection(action.objects)
        else if (action.type === "sceneMove") move.take(action)
    }, [move])

    const dock = editor.hierarchyOpen ? HIERARCHY_PANEL_WIDTH + theme.spacing.md * 2 : 0
    // Above the timeline; with none, above the raised bar in a narrow window.
    const readoutLift = docked ? SCENE_TIMELINE_HEIGHT + theme.spacing.md : actionBar.reach ?? 0
    return (
        <View testID="scene-editor" style={FILL} onPointerMoveCapture={actionBar.onPointerMoveCapture} onPointerLeave={actionBar.onPointerLeave}>
            <View testID="scene-editor-backdrop" style={{ ...FILL, backgroundGradient: BACKDROP }} />
            <View testID="scene-editor-views" style={{ ...FILL, right: dock }}
                  onPointerDownCapture={voice.onPointerDownCapture} onPointerMoveCapture={voice.onPointerMoveCapture} onPointerUp={voice.onRelease}>
                <magerie-mesh-view
                    ref={view}
                    testID="scene-editor-viewport"
                    sceneId={sceneId}
                    sceneSelection={editor.selection as number[]}
                    tool={editor.tool}
                    camera={camera}
                    onAction={onAction}
                    style={FILL}
                />
                <SceneReadout sceneId={sceneId} rows={rows} selection={editor.selection} lift={readoutLift} />
                <SceneTimelineDock nodeId={nodeId} sceneId={sceneId} objects={rows} selection={editor.selection} getLog={editor.getLog} onDocked={setDocked} onBusyChange={setBusy}
                    style={{ position: "absolute", left: theme.spacing.md, right: theme.spacing.md, bottom: theme.spacing.md }} />
            </View>
            {editor.hierarchyOpen && (
                <HierarchyDock testID="scene-editor-hierarchy-dock" top={sizing.titlebarHeight + theme.spacing.sm}>
                    <HierarchyPanel
                        title="Hierarchy"
                        items={tree.items}
                        shown={shown}
                        lit={lit}
                        readOnly
                        onAction={onHierarchy}
                        testID="scene-hierarchy"
                        rowTestID="scene-hierarchy"
                        itemWord="object"
                        foldMemory={sceneId}
                        emptyText="This scene is empty."
                        noMatchText="No object matches."
                        searchPlaceholder="Search objects"
                    />
                    {picked && (
                        <View style={{ marginTop: theme.spacing.sm }}>
                            <SceneObjectCard nodeId={nodeId} sceneId={sceneId} object={picked} objects={rows} getLog={editor.getLog} />
                        </View>
                    )}
                </HierarchyDock>
            )}
            {actionBar.element}
            <View style={{ ...FILL, pointerEvents: "box-none" }} onPointerDownCapture={voice.onPointerDownCapture} onPointerMoveCapture={voice.onPointerMoveCapture}>
                <LaserPointerOverlay active={editor.laser} color={laserColor} testIDPrefix="scene-editor-" onRelease={voice.onRelease} />
            </View>
        </View>
    )
}

/** "74,666": thousands grouped (QuickJS has no Intl). */
function groupThousands(n: number): string {
    return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ",")
}

function shownText(triangles: number, effects: number): string {
    const fx = `${effects} effect${effects === 1 ? "" : "s"}`
    if (effects === 0) return `${groupThousands(triangles)} triangles shown`
    return triangles > 0 ? `${groupThousands(triangles)} triangles, ${fx} shown` : `${fx} shown`
}

/** Low left: what the view shows ("74,012 triangles shown", with effects
 *  "1 effect shown" or "74,012 triangles, 2 effects shown") and the
 *  selection ("Trees selected", "3 objects selected"). */
function SceneReadout({ sceneId, rows, selection, lift = 0 }: { sceneId: string; rows: readonly SceneObjectRow[]; selection: readonly number[]; lift?: number }) {
    const colors = useColors()
    const spacing = useSpacing()
    const typography = useTypography()
    const info = sceneId ? magerie.scene?.info(sceneId) : undefined
    if (!info) return null
    const style = { fontSize: typography.fontSizeSm, fontWeight: typography.fontWeightMedium, color: colors.textSecondary, textShadow: SHADOW }
    const one = selection.length === 1 ? rows.find(r => r.id === selection[0]) : undefined
    const picked = selection.length === 0 ? null : one ? `${one.name || "1 object"} selected` : `${countText(selection.length)} objects selected`
    return (
        <View style={{ position: "absolute", left: spacing.lg, bottom: spacing.lg + lift, flexDirection: "row", gap: spacing.lg, pointerEvents: "none" }}>
            <Text testID="scene-editor-triangles" style={style}>{shownText(info.shownTriangles, rows.filter(r => r.kind === "effect" && r.shown).length)}</Text>
            {picked ? <Text testID="scene-editor-selection" style={style}>{picked}</Text> : null}
        </View>
    )
}
