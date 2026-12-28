// What the title bar's pills hold while the Effect editor is up, as the
// Scene editor's: Undo and Redo in the menu pill; the breadcrumb (the board,
// then the node), Preset and Done in the centre; Play in the tools pill. A
// preset is one undo step.

import React from "react"
import { View, Text, Pressable, Icon, useContextMenu } from "../components"
import { Tooltip } from "../tooltip"
import { useColors, useOverlay } from "../theme"
import type { TitleBarEditorContent } from "../panels"
import { effectOpStep } from "../node-graph"
import type { EffectEditorController, EffectEditorTitleBarOptions } from "./types"

const CELL = { width: 34, height: 38, justifyContent: "center" as const, alignItems: "center" as const }
// eslint-disable-next-line magerie/no-raw-hex-colors -- the title bar's legibility shadow under its icons and text (TitleBar.tsx ICON_SHADOW)
const SHADOW = { offsetX: 0, offsetY: 1, color: "rgba(0,0,0,0.5)" }

/** The title bar content for the open editor, or undefined when it is closed. */
export function useEffectEditorTitleBar(editor: EffectEditorController, options: EffectEditorTitleBarOptions): TitleBarEditorContent | undefined {
    if (!editor.session) return undefined
    return {
        meta: (
            <>
                <IconButton testID="effect-editor-undo" icon="ui-undo" onPress={editor.undo} title="Undo" />
                <IconButton testID="effect-editor-redo" icon="ui-redo" onPress={editor.redo} title="Redo" />
            </>
        ),
        center: <CenterContent editor={editor} boardName={options.boardName} />,
        tools: (
            <IconButton testID="effect-editor-play-tool" icon={editor.playing ? "ui-pause" : "ui-play"}
                onPress={() => editor.setPlaying(!editor.playing)} title={editor.playing ? "Stop (Space)" : "Play (Space)"} />
        ),
    }
}

function IconButton({ testID, icon, onPress, title }: { testID: string; icon: string; onPress: () => void; title: string }) {
    const overlay = useOverlay()
    const colors = useColors()
    return (
        <Tooltip title={title} testID={`${testID}-tip`}>
            <Pressable testID={testID} style={CELL} onPress={onPress}>
                {({ hovered, pressed }) => (
                    <Icon name={icon} size={18} shadow={SHADOW} color={pressed || hovered ? colors.text : overlay.titlebarText} />
                )}
            </Pressable>
        </Tooltip>
    )
}

function CenterContent({ editor, boardName }: { editor: EffectEditorController; boardName: string }) {
    const overlay = useOverlay()
    const colors = useColors()
    const { openContextMenu } = useContextMenu()
    const openPresets = () => {
        const nodeId = editor.session?.nodeId
        if (!nodeId) return
        const r = magerie.findElementByTestId("effect-editor-preset")?.getScreenRect()
        const names = magerie.effect?.presets() ?? []
        openContextMenu(names.map(name => ({
            id: `preset-${name}`,
            label: name,
            onSelect: () => {
                if (effectOpStep(editor.getLog(), nodeId, { op: "preset", name }, `Preset ${name}`)) editor.setPart({ kind: "emitter", index: 0 })
            },
        })), { x: r?.x ?? 0, y: (r?.y ?? 0) + (r?.height ?? 0) })
    }
    const text = { fontSize: 15, color: overlay.titlebarText, textShadow: SHADOW }
    return (
        <View style={{ flexDirection: "row", alignItems: "center" }}>
            <Pressable testID="effect-editor-breadcrumb-board" style={{ paddingHorizontal: 4, paddingVertical: 8 }} onPress={editor.leave}>
                {({ hovered }) => (
                    <Text style={{ ...text, opacity: hovered ? 1 : 0.7, textDecorationLine: hovered ? "underline" : "none" }}>{boardName}</Text>
                )}
            </Pressable>
            <Text style={{ ...text, opacity: 0.4, marginHorizontal: 6 }}>{"›"}</Text>
            <Text testID="effect-editor-node-name" style={{ ...text, fontWeight: 600, paddingHorizontal: 4 }}>{editor.session?.label ?? ""}</Text>
            <View style={{ width: 1, height: 20, marginHorizontal: 6, backgroundColor: colors.border }} />
            <Pressable testID="effect-editor-preset" onPress={openPresets} style={{ flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 6, paddingVertical: 8 }}>
                {({ hovered }) => (
                    <>
                        <Text style={{ ...text, opacity: hovered ? 1 : 0.7 }}>Preset</Text>
                        <Icon name="ui-chevron-down" size={14} shadow={SHADOW} color={overlay.titlebarText} />
                    </>
                )}
            </Pressable>
            <View style={{ width: 1, height: 20, marginHorizontal: 6, backgroundColor: colors.border }} />
            <Pressable
                testID="effect-editor-done"
                onPress={editor.leave}
                style={({ pressed }) => ({
                    height: 28, paddingHorizontal: 12, borderRadius: 6, justifyContent: "center" as const,
                    backgroundColor: pressed ? overlay.titlebarButtonPressed : overlay.titlebarButtonHover,
                })}
            >
                <Text style={{ fontSize: 14, fontWeight: 600, color: colors.text }}>Done</Text>
            </Pressable>
        </View>
    )
}
