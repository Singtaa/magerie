// Brush node Simple-mode body (category chips + macro sliders) and the
// Simple/Advanced toggle. Presentation only: the model is js/src/brush-simple,
// commits are BrushNode's. Heights live in brushSimpleLayout.ts (shared with
// calculateNodeMinSize), not inline.

import React, { memo, useCallback, useRef } from "react"
import { View, Text, Pressable, Icon } from "../../components"
import { useColors, useTypography, useSizing, useEffects } from "../../theme"
import type { PointerEvent } from "../../styles"
import { BRUSH_CATEGORIES, getBrushCategory, isMacroCustomized, type BrushUiMode } from "../../brush-simple"
import type { BrushDefinition } from "../../brush"
import { BrushMacroSlider } from "../controls"
import { NODE_PREVIEW_PADDING_H } from "../nodePreviewLayout"
import {
    BRUSH_CHIP_HEIGHT,
    BRUSH_CHIP_GAP,
    BRUSH_CHIPS_PER_ROW,
    BRUSH_MACROS_MARGIN_TOP,
    BRUSH_SIMPLE_HINT_HEIGHT,
    BRUSH_SIMPLE_HINT_MARGIN_TOP,
    BRUSH_MODE_TOGGLE_HEIGHT,
    BRUSH_MODE_TOGGLE_MARGIN_BOTTOM,
} from "./brushSimpleLayout"
import type { ChangePhase } from "../../utils"

const stopPointerDown = (e: PointerEvent) => e.stopPropagation()

const CategoryChip = memo(function CategoryChip({
    nodeId,
    id,
    label,
    icon,
    selected,
    width,
    onSelect,
}: {
    nodeId: string
    id: string
    label: string
    icon: string
    selected: boolean
    width: number
    onSelect: (categoryId: string) => void
}) {
    const colors = useColors()
    const typo = useTypography()
    const sz = useSizing()
    const fx = useEffects()
    return (
        <Pressable
            testID={`brush-cat-${id}-${nodeId}`}
            onPress={() => onSelect(id)}
            onPointerDown={stopPointerDown}
            style={({ hovered }) => ({
                width,
                height: BRUSH_CHIP_HEIGHT,
                borderRadius: sz.radiusSm,
                alignItems: "center" as const,
                justifyContent: "center" as const,
                gap: 4,
                backgroundColor: selected
                    ? colors.accentFill
                    : hovered ? colors.backgroundTertiary : colors.background,
            })}
        >
            <Icon
                name={icon}
                size={20}
                // eslint-disable-next-line magerie/no-raw-hex-colors -- content on an accent fill is white (ui-guidelines "Accent: identity vs fill")
                color={selected ? "#ffffff" : colors.textSecondary}
            />
            <Text style={{
                // eslint-disable-next-line magerie/no-raw-hex-colors -- content on an accent fill is white (ui-guidelines)
                color: selected ? "#ffffff" : colors.textSecondary,
                fontSize: typo.fontSizeSm,
                ...(selected ? fx.onAccentTextShadow : null),
            }}>
                {label}
            </Text>
        </Pressable>
    )
})

export interface BrushSimpleControlsProps {
    nodeId: string
    /** Node width minus the controls' horizontal padding. Chips split it into
     *  BRUSH_CHIPS_PER_ROW fixed widths: no percent flexBasis. */
    innerWidth: number
    /** params.simpleCategory (may name a category this build doesn't know). */
    selectedCategoryId?: string
    /** params.simpleMacros — committed macro positions. */
    macroValues?: Record<string, number>
    /** For the customized-macro dot (a macro's params edited in Advanced).
     *  Identity changes on commit only, so the memo holds during drags. */
    params?: Partial<BrushDefinition>
    onPickCategory: (categoryId: string) => void
    onMacroChange: (macroKey: string, value: number, phase?: ChangePhase) => void
}

export const BrushSimpleControls = memo(function BrushSimpleControls({
    nodeId,
    innerWidth,
    selectedCategoryId,
    macroValues,
    params,
    onPickCategory,
    onMacroChange,
}: BrushSimpleControlsProps) {
    const colors = useColors()
    const typo = useTypography()
    const category = getBrushCategory(selectedCategoryId)

    // Stable per-macro onChange so BrushMacroSlider's memo holds across the
    // preview regen re-renders a drag produces.
    const onMacroChangeRef = useRef(onMacroChange)
    onMacroChangeRef.current = onMacroChange
    const macroHandlersRef = useRef(new Map<string, (value: number, phase?: ChangePhase) => void>())
    const handlerFor = useCallback((macroKey: string) => {
        let handler = macroHandlersRef.current.get(macroKey)
        if (!handler) {
            handler = (value: number, phase?: ChangePhase) => {
                onMacroChangeRef.current(macroKey, value, phase)
            }
            macroHandlersRef.current.set(macroKey, handler)
        }
        return handler
    }, [])

    const chipWidth = Math.floor(
        (innerWidth - (BRUSH_CHIPS_PER_ROW - 1) * BRUSH_CHIP_GAP) / BRUSH_CHIPS_PER_ROW
    )

    return (
        <View>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: BRUSH_CHIP_GAP }}>
                {BRUSH_CATEGORIES.map(cat => (
                    <CategoryChip
                        key={cat.id}
                        nodeId={nodeId}
                        id={cat.id}
                        label={cat.label}
                        icon={cat.icon}
                        selected={cat.id === selectedCategoryId}
                        width={chipWidth}
                        onSelect={onPickCategory}
                    />
                ))}
            </View>

            {!category && (
                <Text
                    testID={`brush-simple-hint-${nodeId}`}
                    style={{
                        // colors.text: the instruction is content (pinned by the
                        // brush-simple WCAG assertion).
                        color: colors.text,
                        fontSize: typo.fontSizeBase,
                        // Explicit lineHeight = exact box height (both text
                        // engines), so calculateNodeMinSize stays exact.
                        lineHeight: BRUSH_SIMPLE_HINT_HEIGHT,
                        marginTop: BRUSH_SIMPLE_HINT_MARGIN_TOP,
                        textAlign: "center",
                    }}
                >
                    Pick a style to start.
                </Text>
            )}

            {category && (
                <View style={{ marginTop: BRUSH_MACROS_MARGIN_TOP }}>
                    {category.macros.map(m => {
                        const value = macroValues?.[m.key] ?? m.defaultValue
                        return (
                            <BrushMacroSlider
                                key={m.key}
                                testID={`brush-macro-${m.key}-${nodeId}`}
                                label={m.label}
                                minLabel={m.minLabel}
                                maxLabel={m.maxLabel}
                                value={value}
                                customized={params ? isMacroCustomized(m, value, params) : false}
                                onChange={handlerFor(m.key)}
                            />
                        )
                    })}
                </View>
            )}
        </View>
    )
})

export interface BrushUiModeToggleProps {
    nodeId: string
    mode: BrushUiMode
    /** Full node width: the thumb needs a numeric width for translateX, and
     *  the parent knows it, so no first-frame measuring. */
    nodeWidth: number
    /** While painting (brush mode) the node body is pointerEvents:"none";
     *  the wrapper resets to "auto" the same way the controls container does. */
    brushMode: boolean
    onSetMode: (mode: BrushUiMode) => void
}

const MODE_OPTIONS: ReadonlyArray<{ value: BrushUiMode; label: string }> = [
    { value: "simple", label: "Simple" },
    { value: "advanced", label: "Advanced" },
]

export const BrushUiModeToggle = memo(function BrushUiModeToggle({
    nodeId,
    mode,
    nodeWidth,
    brushMode,
    onSetMode,
}: BrushUiModeToggleProps) {
    const colors = useColors()
    const typo = useTypography()
    const sz = useSizing()
    const fx = useEffects()
    const width = nodeWidth - NODE_PREVIEW_PADDING_H * 2
    const segmentWidth = width / MODE_OPTIONS.length
    const activeIndex = mode === "simple" ? 0 : 1
    return (
        <View
            testID={`brush-mode-toggle-${nodeId}`}
            style={{
                flexDirection: "row",
                marginHorizontal: NODE_PREVIEW_PADDING_H,
                width,
                height: BRUSH_MODE_TOGGLE_HEIGHT,
                marginBottom: BRUSH_MODE_TOGGLE_MARGIN_BOTTOM,
                // Rounded rect, not a stadium: the chip / SettingsSegmented family.
                borderRadius: sz.radiusMd,
                backgroundColor: colors.background,
                pointerEvents: brushMode ? "auto" : undefined,
            }}
            onPointerDown={stopPointerDown}
        >
            {/* Sliding thumb — full track height, no inset ring. */}
            <View style={{
                position: "absolute",
                top: 0,
                bottom: 0,
                left: 0,
                width: segmentWidth,
                borderRadius: sz.radiusMd,
                backgroundColor: colors.accentFill,
                boxShadow: "0 1px 3px rgba(0,0,0,0.35)",
                transform: [{ translateX: activeIndex * segmentWidth }],
                transition: "transform 200ms ease-out",
            }} />
            {MODE_OPTIONS.map(opt => {
                const isActive = opt.value === mode
                return (
                    <Pressable
                        key={opt.value}
                        testID={`brush-mode-${opt.value}-${nodeId}`}
                        onPress={() => onSetMode(opt.value)}
                        style={{
                            flex: 1,
                            height: BRUSH_MODE_TOGGLE_HEIGHT,
                            alignItems: "center",
                            justifyContent: "center",
                        }}
                    >
                        {({ hovered }) => (
                            <Text style={{
                                color: isActive
                                    // eslint-disable-next-line magerie/no-raw-hex-colors -- content on an accent fill is white (ui-guidelines)
                                    ? "#ffffff"
                                    : hovered ? colors.text : colors.textSecondary,
                                fontSize: typo.fontSizeSm,
                                ...(isActive ? fx.onAccentTextShadow : null),
                            }}>
                                {opt.label}
                            </Text>
                        )}
                    </Pressable>
                )
            })}
        </View>
    )
})
