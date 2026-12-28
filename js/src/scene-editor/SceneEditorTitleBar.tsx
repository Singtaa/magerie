// What the title bar's pills hold while the Scene editor is up: Undo and
// Redo in the menu pill, the breadcrumb (the board, then the node) and Done
// in the centre, and the Hierarchy's button in the tools pill.

import React from "react"
import { View, Text, Pressable, Icon } from "../components"
import { Tooltip } from "../tooltip"
import { useColors, useOverlay } from "../theme"
import type { TitleBarEditorContent } from "../panels"
import type { SceneEditorController, SceneEditorTitleBarOptions } from "./types"

const CELL = { width: 34, height: 38, justifyContent: "center" as const, alignItems: "center" as const }
// eslint-disable-next-line magerie/no-raw-hex-colors -- the title bar's legibility shadow under its icons and text (TitleBar.tsx ICON_SHADOW)
const SHADOW = { offsetX: 0, offsetY: 1, color: "rgba(0,0,0,0.5)" }

/** The title bar content for the open editor, or undefined when it is closed. */
export function useSceneEditorTitleBar(editor: SceneEditorController, options: SceneEditorTitleBarOptions): TitleBarEditorContent | undefined {
    if (!editor.session) return undefined
    return {
        meta: (
            <>
                <IconButton testID="scene-editor-undo" icon="ui-undo" onPress={editor.undo} title="Undo" />
                <IconButton testID="scene-editor-redo" icon="ui-redo" onPress={editor.redo} title="Redo" />
            </>
        ),
        center: <CenterContent editor={editor} boardName={options.boardName} />,
        tools: (
            <>
                <IconButton testID="scene-editor-tool-laser" icon="ui-laser-pointer" active={editor.laser}
                            onPress={() => editor.setLaser(!editor.laser)} title="Laser" />
                <IconButton testID="scene-editor-hierarchy" icon="ui-layers" active={editor.hierarchyOpen}
                            onPress={() => editor.setHierarchyOpen(!editor.hierarchyOpen)} title="Hierarchy" />
            </>
        ),
    }
}

function IconButton({ testID, icon, active, onPress, title }: { testID: string; icon: string; active?: boolean; onPress: () => void; title: string }) {
    const overlay = useOverlay()
    const colors = useColors()
    return (
        <Tooltip title={title} testID={`${testID}-tip`}>
            <Pressable testID={testID} style={CELL} onPress={onPress}>
                {({ hovered, pressed }) => (
                    <Icon name={icon} size={18} shadow={SHADOW}
                          color={active ? colors.accent : pressed || hovered ? colors.text : overlay.titlebarText} />
                )}
            </Pressable>
        </Tooltip>
    )
}

function CenterContent({ editor, boardName }: { editor: SceneEditorController; boardName: string }) {
    const overlay = useOverlay()
    const colors = useColors()
    return (
        <View style={{ flexDirection: "row", alignItems: "center" }}>
            <Pressable testID="scene-editor-breadcrumb-board" style={{ paddingHorizontal: 4, paddingVertical: 8 }} onPress={editor.leave}>
                {({ hovered }) => (
                    <Text style={{ fontSize: 15, color: overlay.titlebarText, opacity: hovered ? 1 : 0.7, textDecorationLine: hovered ? "underline" : "none", textShadow: SHADOW }}>
                        {boardName}
                    </Text>
                )}
            </Pressable>
            <Text style={{ fontSize: 15, color: overlay.titlebarText, opacity: 0.4, marginHorizontal: 6 }}>{"›"}</Text>
            <Text testID="scene-editor-node-name" style={{ fontSize: 15, fontWeight: 600, color: overlay.titlebarText, paddingHorizontal: 4, textShadow: SHADOW }}>
                {editor.session?.label ?? ""}
            </Text>
            <View style={{ width: 1, height: 20, marginHorizontal: 6, backgroundColor: colors.border }} />
            <Pressable
                testID="scene-editor-done"
                onPress={editor.leave}
                style={({ hovered, pressed }) => ({
                    height: 28, paddingHorizontal: 12, borderRadius: 6, justifyContent: "center" as const,
                    backgroundColor: pressed ? overlay.titlebarButtonPressed : hovered ? overlay.titlebarButtonHover : overlay.titlebarButtonHover,
                })}
            >
                <Text style={{ fontSize: 14, fontWeight: 600, color: colors.text }}>Done</Text>
            </Pressable>
        </View>
    )
}
