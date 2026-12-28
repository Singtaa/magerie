// The Spreadsheet node's sheet tabs (#1088 phase 2), always at its foot as
// in Sheets and Excel, live while the node is selected: a press shows a
// sheet, a double-click renames it, a right-click opens its menu (rename,
// delete), the "+" adds one. Showing a sheet is not
// an undo step; adding and renaming are (one ActionLog action each).

import React, { memo } from "react"
import { View, Text, Pressable, isContextClick } from "../../components"
import { useColors, useSizing, useTypography } from "../../theme"
import type { PointerEvent } from "../../styles"
import { EditableLabel } from "../EditableLabel"

export interface SheetTabsProps {
    nodeId: string
    names: readonly string[]
    active: number
    /** Unselected, the strip is the node's: a press selects or drags it. */
    interactive: boolean
    onShow: (sheet: number) => void
    onAdd: () => void
    onRename: (sheet: number, name: string) => void
    /** A right-click on a tab, at its screen point. */
    onMenu: (sheet: number, x: number, y: number) => void
    /** Opens a tab's label for editing; each new trigger opens it again. */
    renameRequest: { sheet: number; trigger: number } | null
}

const stop = (e: PointerEvent) => e.stopPropagation()

export const SheetTabs = memo(function SheetTabs({ nodeId, names, active, interactive, onShow, onAdd, onRename, onMenu, renameRequest }: SheetTabsProps) {
    const colors = useColors()
    const sizing = useSizing()
    const typo = useTypography()
    return (
        <View
            testID={`spreadsheet-tabs-${nodeId}`}
            style={{ height: sizing.controlHeightSm, flexDirection: "row", alignItems: "stretch", backgroundColor: colors.surface, overflow: "hidden", pointerEvents: interactive ? "auto" : "none" }}
            // A press on the live strip is the sheet's, never a node drag.
            onPointerDown={interactive ? stop : undefined}
        >
            {names.map((name, i) => {
                const on = i === active
                return (
                    <Pressable
                        key={i}
                        testID={`spreadsheet-tab-${nodeId}-${i}`}
                        onPress={() => onShow(i)}
                        onPointerDown={(e: PointerEvent) => { if (isContextClick(e)) onMenu(i, e.x, e.y) }}
                        style={{
                            justifyContent: "center",
                            paddingHorizontal: 8,
                            backgroundColor: on ? colors.background : colors.surface,
                        }}
                    >
                        <EditableLabel
                            value={name}
                            testID={`spreadsheet-tab-label-${nodeId}-${i}`}
                            onChange={next => onRename(i, next)}
                            editTrigger={renameRequest?.sheet === i ? renameRequest.trigger : 0}
                            // A single press shows the sheet (the tab's); a double-click renames.
                            dragPassthrough
                            style={{ fontSize: typo.fontSizeSm, color: on ? colors.text : colors.textSecondary }}
                        />
                    </Pressable>
                )
            })}
            <View style={{ width: 1, backgroundColor: colors.border }} />
            <Pressable
                testID={`spreadsheet-tab-add-${nodeId}`}
                onPress={onAdd}
                style={{ width: sizing.controlHeightSm, alignItems: "center", justifyContent: "center" }}
            >
                <Text style={{ fontSize: typo.fontSizeBase, color: colors.textSecondary }}>+</Text>
            </Pressable>
        </View>
    )
})
