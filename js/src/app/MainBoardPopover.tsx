// The Main Board's own settings, from the titlebar name (at root only): its
// name, and the Working Size every picture on the board is made at.

import { useState, useCallback, useEffect, useRef } from "react"
import { View, Text } from "../primitives"
import { TextInput, Popover, Pressable } from "../components"
import { useColors, useMenuColors, useTheme, useTypography, useSizing, useSpacing, useEffects } from "../theme"
import { WORKING_SCALES, WORKING_SCALE_LABELS } from "../pipeline"
import type { WorkingScale } from "../pipeline"

export interface MainBoardPopoverProps {
    name: string
    onRename: (name: string) => void
    workingScale: WorkingScale
    onWorkingScaleChange: (scale: WorkingScale) => void
    onClose: () => void
}


export function MainBoardPopover({
    name,
    onRename,
    workingScale,
    onWorkingScaleChange,
    onClose,
}: MainBoardPopoverProps) {
    const menu = useMenuColors()
    const colors = useColors()
    const theme = useTheme()
    const [localName, setLocalName] = useState(name)
    const commitRef = useRef(false)

    useEffect(() => { setLocalName(name) }, [name])

    const commitName = useCallback(() => {
        if (commitRef.current) return
        commitRef.current = true
        // Never a blank titlebar: blank keeps the name it had.
        const trimmed = localName.trim() || name
        if (trimmed !== name) {
            onRename(trimmed)
        }
        commitRef.current = false
    }, [localName, name, onRename])

    return (
        <Popover
            testID="main-board-popover"
            onClose={onClose}
            initialFocusTestID="main-board-name-input"
            minWidth={264}
        >
            <View style={{ paddingHorizontal: 12, paddingVertical: 4 }}>
                <TextInput
                    testID="main-board-name-input"
                    value={localName}
                    onChangeText={setLocalName}
                    onBlur={commitName}
                    onKeyDown={(e: { key: string }) => {
                        if (e.key === "Enter") { commitName(); onClose() }
                        if (e.key === "Escape") onClose()
                    }}
                    style={{
                        height: 28,
                        backgroundColor: colors.glassFill,
                        borderRadius: 6,
                        paddingHorizontal: 8,
                        color: menu.text,
                        fontSize: 14,
                        focusedBorderColor: theme.colors.accent,
                    }}
                />
            </View>
            <WorkingSizeRow value={workingScale} onChange={onWorkingScaleChange} />
        </Popover>
    )
}

/** Full, Half, Quarter, Eighth: one press switches the whole board. Exports
 *  are written at Full whichever is on. */
function WorkingSizeRow({ value, onChange }: { value: WorkingScale; onChange: (scale: WorkingScale) => void }) {
    const colors = useColors()
    const typo = useTypography()
    const sz = useSizing()
    const sp = useSpacing()
    const fx = useEffects()
    return (
        <View testID="working-size" style={{ paddingHorizontal: sp.md, paddingTop: sp.sm, gap: sp.xs }}>
            <Text style={{ color: colors.textSecondary, fontSize: typo.fontSizeSm, fontWeight: typo.fontWeightMedium }}>
                Working Size
            </Text>
            <View style={{ flexDirection: "row", height: sz.controlHeightLg, borderRadius: sz.radiusMd, backgroundColor: colors.surface }}>
                {WORKING_SCALES.map(scale => {
                    const active = scale === value
                    const id = `working-size-${WORKING_SCALE_LABELS[scale].toLowerCase()}`
                    return (
                        <Pressable
                            key={scale}
                            testID={id}
                            onPress={() => { if (!active) onChange(scale) }}
                            style={{
                                flex: 1,
                                justifyContent: "center",
                                alignItems: "center",
                                borderRadius: sz.radiusMd,
                                backgroundColor: active ? colors.accentFill : undefined,
                            }}
                        >
                            <Text testID={`${id}-label`} style={{
                                color: active ? colors.text : colors.textSecondary,
                                fontSize: typo.fontSizeBase,
                                fontWeight: active ? typo.fontWeightMedium : typo.fontWeightNormal,
                                ...(active ? fx.onAccentTextShadow : null),
                            }}>
                                {WORKING_SCALE_LABELS[scale]}
                            </Text>
                        </Pressable>
                    )
                })}
            </View>
        </View>
    )
}
