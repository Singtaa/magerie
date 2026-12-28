// Swatch, hex text/input and ColorPickerPanel popover; the consumer owns the
// row chrome. The picker mounts at the app overlay slot to float over
// node-graph clipping.

import React, { forwardRef, useCallback, useEffect, useId, useImperativeHandle, useRef, useState } from "react"
import { View } from "../../primitives"
import { Text } from "../../primitives"
import { TextInput } from "../TextInput"
import { EditBackdrop } from "./EditBackdrop"
import { Pressable } from "../Pressable"
import { ColorPickerPanel, computeColorPickerPosition } from "../ColorPickerPanel"
import { ColorPickerPopover } from "../ColorPickerPopover"
import { Icon } from "../Icon"
import { Checkerboard } from "../Checkerboard"
import { useAppOverlay } from "../AppOverlay"
import { hslToRgb } from "../../utils"
import { useColors, useTypography } from "../../theme"
import type { PointerEvent } from "../../styles"
import type { ChangePhase } from "../../utils"
import type { NodeColorEditorRef } from "./types"

const SWATCH_SIZE = 16
/** The stored value of None: fully transparent. */
const NONE = "#00000000"

/** The swatch shows transparency, so the text drops the alpha digits; fully
 *  transparent reads "None", since "#00000000" looks black. */
function colorDisplay(value: string): { alpha: number; text: string } {
    const parsed = parseColorString(value)
    if (!parsed) return { alpha: 1, text: value }
    const alpha = parsed.length === 9 ? parseInt(parsed.slice(7), 16) / 255 : 1
    return { alpha, text: alpha === 0 ? "None" : parsed.slice(0, 7) }
}

export interface NodeColorEditorProps {
    value: string
    onChange: (value: string, phase?: ChangePhase) => void
    /** "start" (default) hugs the left neighbour; "end" packs against the row
     *  edge (label left, value right). Edit mode always fills the slot. */
    align?: "start" | "end"
    /** Offer None ("#00000000") in the picker, for an optional colour. */
    allowNone?: boolean
    /** Prefix for the swatch + value + input testIDs (suffixes: -swatch, -value, -edit;
     *  -swatch-checker is the transparency grid, present below full alpha). */
    testIDPrefix?: string
    /** Replaces `${testIDPrefix}-swatch-${reactId}`, for a consumer that mounts
     *  one editor at a time. */
    swatchTestID?: string
}

/** Normalized hex, or null. Accepts #rgb[a], #rrggbb[aa], rgb[a](), hsl[a](),
 *  hex without #, and bare "255, 128, 0". */
export function parseColorString(input: string): string | null {
    const s = input.trim().toLowerCase()
    if (!s) return null

    const hexMatch = s.match(/^#?([0-9a-f]{3,8})$/)
    if (hexMatch) {
        const hex = hexMatch[1]
        if (hex.length === 3) return `#${hex[0]}${hex[0]}${hex[1]}${hex[1]}${hex[2]}${hex[2]}`
        if (hex.length === 4) return `#${hex[0]}${hex[0]}${hex[1]}${hex[1]}${hex[2]}${hex[2]}${hex[3]}${hex[3]}`
        if (hex.length === 6) return `#${hex}`
        if (hex.length === 8) return `#${hex}`
        return null
    }

    const rgbMatch = s.match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*([\d.]+)\s*)?\)$/)
    if (rgbMatch) {
        const r = clamp255(parseInt(rgbMatch[1]))
        const g = clamp255(parseInt(rgbMatch[2]))
        const b = clamp255(parseInt(rgbMatch[3]))
        let hex = `#${toHex2(r)}${toHex2(g)}${toHex2(b)}`
        if (rgbMatch[4] !== undefined) {
            const a = Math.min(1, Math.max(0, parseFloat(rgbMatch[4])))
            hex += toHex2(Math.round(a * 255))
        }
        return hex
    }

    const hslMatch = s.match(/^hsla?\(\s*(\d+)\s*,\s*(\d+)%?\s*,\s*(\d+)%?\s*(?:,\s*([\d.]+)\s*)?\)$/)
    if (hslMatch) {
        const c = hslToRgb(
            (parseInt(hslMatch[1]) % 360) / 360,
            Math.min(100, Math.max(0, parseInt(hslMatch[2]))) / 100,
            Math.min(100, Math.max(0, parseInt(hslMatch[3]))) / 100
        )
        const r = Math.round(c.r * 255), g = Math.round(c.g * 255), b = Math.round(c.b * 255)
        let hex = `#${toHex2(r)}${toHex2(g)}${toHex2(b)}`
        if (hslMatch[4] !== undefined) {
            const a = Math.min(1, Math.max(0, parseFloat(hslMatch[4])))
            hex += toHex2(Math.round(a * 255))
        }
        return hex
    }

    const bareRgbMatch = s.match(/^(\d+)\s*,\s*(\d+)\s*,\s*(\d+)$/)
    if (bareRgbMatch) {
        const r = clamp255(parseInt(bareRgbMatch[1]))
        const g = clamp255(parseInt(bareRgbMatch[2]))
        const b = clamp255(parseInt(bareRgbMatch[3]))
        return `#${toHex2(r)}${toHex2(g)}${toHex2(b)}`
    }

    return null
}

function clamp255(v: number): number {
    return Math.min(255, Math.max(0, v))
}

function toHex2(v: number): string {
    return v.toString(16).padStart(2, "0")
}

export const NodeColorEditor = forwardRef<NodeColorEditorRef, NodeColorEditorProps>(function NodeColorEditor({
    value,
    onChange,
    align = "start",
    testIDPrefix = "node-color",
    swatchTestID,
    allowNone = false,
}, ref) {
    const colors = useColors()
    const typo = useTypography()
    const appOverlay = useAppOverlay()

    const [isEditing, setIsEditing] = useState(false)
    const [editValue, setEditValue] = useState("")
    const editStartValueRef = useRef("")
    // React key: a fresh TextInput per session (autoFocus is mount-time only).
    const [editSession, setEditSession] = useState(0)
    // Swallows the blur a closed TextInput fires on unmount; otherwise it lands
    // on the next session's onBlur and cancels it.
    const skipNextBlurRef = useRef(false)

    // Per instance, so several editors on one node don't collide on testIDs.
    const reactId = useId()
    const resolvedSwatchTestID = swatchTestID ?? `${testIDPrefix}-swatch-${reactId}`
    const valueTestID = `${testIDPrefix}-value`
    const editTestID = `${testIDPrefix}-edit`
    const eyedropperTestID = `${testIDPrefix}-eyedropper`

    // Read by the picker, which renders in the overlay slot outside this tree.
    const valueRef = useRef(value)
    valueRef.current = value
    const onChangeRef = useRef(onChange)
    onChangeRef.current = onChange
    const appOverlayRef = useRef(appOverlay)
    appOverlayRef.current = appOverlay

    // The overlay slot is shared: clear it only while we still own it.
    const ownsOverlayRef = useRef(false)

    const closePickerOverlay = useCallback(() => {
        if (!ownsOverlayRef.current) return
        ownsOverlayRef.current = false
        appOverlayRef.current?.setOverlay(null)
    }, [])

    // Native screen-colour loupe, as FillColorPicker; "" means cancelled. Alpha
    // is dropped, as the paint eyedropper does (`parseEyedropperHex`): a
    // translucent pixel's #rrggbbaa would silently thin whatever the param feeds.
    const handleEyedropper = useCallback(() => {
        const dialogApi = (typeof magerie !== "undefined") ? magerie?.dialog : undefined
        if (!dialogApi?.showEyedropper) return
        if (isEditing) setIsEditing(false)
        dialogApi.showEyedropper((result: { color: string }) => {
            if (!result?.color) return
            const parsed = parseColorString(result.color)
            if (parsed) onChangeRef.current(parsed.length === 9 ? parsed.slice(0, 7) : parsed)
        })
    }, [isEditing])

    const handleSwatchPress = useCallback(() => {
        if (isEditing) setIsEditing(false)
        if (!appOverlayRef.current) return
        const isNone = colorDisplay(valueRef.current).alpha === 0

        const swatchEl = magerie.findElementByTestId(resolvedSwatchTestID) as
            { getScreenRect?: () => { x: number; y: number; width: number; height: number } } | undefined
        const rect = swatchEl?.getScreenRect?.() ?? { x: 0, y: 0, width: 0, height: 0 }
        const { left: popoverLeft, top: popoverTop } = computeColorPickerPosition(rect, "app-root")

        ownsOverlayRef.current = true
        appOverlayRef.current.setOverlay(
            <React.Fragment>
                <View
                    testID={`${testIDPrefix}-picker-backdrop`}
                    style={{
                        position: "absolute",
                        left: -9999,
                        top: -9999,
                        width: 99999,
                        height: 99999,
                    }}
                    onPointerDown={(e: PointerEvent) => {
                        e.stopPropagation()
                        closePickerOverlay()
                    }}
                />
                <ColorPickerPopover left={popoverLeft} top={popoverTop}>
                    <ColorPickerPanel
                        testID={`${testIDPrefix}-picker`}
                        // At None the wheel starts from the colour's RGB.
                        color={isNone ? valueRef.current.slice(0, 7) : valueRef.current}
                        onNone={allowNone ? () => { onChangeRef.current(NONE, "commit"); closePickerOverlay() } : undefined}
                        isNone={isNone}
                        onChange={(hex) => onChangeRef.current(hex, "live")}
                        onChangeEnd={(hex) => onChangeRef.current(hex, "commit")}
                        onClose={closePickerOverlay}
                    />
                </ColorPickerPopover>
            </React.Fragment>
        )
    }, [isEditing, closePickerOverlay, resolvedSwatchTestID, testIDPrefix, allowNone])

    useImperativeHandle(ref, () => ({
        openPicker: handleSwatchPress,
    }), [handleSwatchPress])

    useEffect(() => {
        return () => {
            if (ownsOverlayRef.current) {
                ownsOverlayRef.current = false
                appOverlayRef.current?.setOverlay(null)
            }
        }
    }, [])

    const handleStartEdit = useCallback(() => {
        editStartValueRef.current = value
        setEditValue(value)
        setEditSession(s => s + 1)
        setIsEditing(true)
    }, [value])

    const handleEditChange = useCallback((text: string) => {
        setEditValue(text)
        const parsed = parseColorString(text)
        if (parsed) onChange(parsed, "live")
    }, [onChange])

    const handleEditCancel = useCallback(() => {
        if (skipNextBlurRef.current) {
            skipNextBlurRef.current = false
            return
        }
        skipNextBlurRef.current = true
        onChange(editStartValueRef.current, "commit")
        setIsEditing(false)
    }, [onChange])

    const handleEditSubmit = useCallback(() => {
        if (skipNextBlurRef.current) {
            skipNextBlurRef.current = false
            return
        }
        skipNextBlurRef.current = true
        const parsed = parseColorString(editValue)
        if (parsed) onChange(parsed, "commit")
        else onChange(editStartValueRef.current, "commit")
        setIsEditing(false)
    }, [editValue, onChange])

    const handleEditKeyDown = useCallback((e: { key: string }) => {
        if (e.key === "Escape") handleEditCancel()
        else if (e.key === "Enter") handleEditSubmit()
    }, [handleEditCancel, handleEditSubmit])

    // Click-outside commit: an EditBackdrop in the overlay slot (cut around the
    // field, so a click there sets the caret and a drag selects). It shares
    // the slot with the picker, but the two never coexist (handleSwatchPress
    // closes the hex edit first).
    const submitRef = useRef(handleEditSubmit)
    submitRef.current = handleEditSubmit
    const ownsEditOverlayRef = useRef(false)
    useEffect(() => {
        if (!isEditing || !appOverlayRef.current) return
        ownsEditOverlayRef.current = true
        appOverlayRef.current.setOverlay(
            <EditBackdrop
                testID={`${testIDPrefix}-edit-backdrop`}
                fieldTestID={editTestID}
                onPressOutside={() => submitRef.current()}
            />
        )
        return () => {
            if (ownsEditOverlayRef.current) {
                ownsEditOverlayRef.current = false
                appOverlayRef.current?.setOverlay(null)
            }
        }
    }, [isEditing, testIDPrefix, editTestID])

    const display = colorDisplay(value)

    return (
        // flexGrow with auto basis, not flex: 1 (0 basis ignores content): the
        // label truncates before the hex clips, and spare space still lands here.
        <View style={{
            flexDirection: "row",
            alignItems: "center",
            flexGrow: 1,
            flexShrink: 0,
            justifyContent: align === "end" ? "flex-end" : undefined,
        }}>
            {/* Leads the row so the hex stays flush right against the row padding
                (pinned in node-parameters.test.tsx). Hidden while editing. */}
            {!isEditing && (
                <Pressable
                    testID={eyedropperTestID}
                    onPress={handleEyedropper}
                    style={{ marginRight: 6, flexShrink: 0, hitSlop: 4 }}
                >
                    <Icon name="ui-eyedropper" size={12} color={colors.textSecondary} />
                </Pressable>
            )}

            <Pressable
                testID={resolvedSwatchTestID}
                onPress={handleSwatchPress}
                style={{
                    width: SWATCH_SIZE,
                    height: SWATCH_SIZE,
                    backgroundColor: display.alpha < 1 ? undefined : value,
                    borderRadius: 2,
                    borderWidth: 1,
                    borderColor: colors.backgroundTertiary,
                    marginRight: 8,
                    overflow: display.alpha < 1 ? "hidden" : undefined,
                }}
            >
                {/* Any alpha below full shows the transparency grid under the
                    colour, the convention for transparent pixels on the board. */}
                {display.alpha < 1 && (
                    <React.Fragment>
                        <Checkerboard
                            testID={`${testIDPrefix}-swatch-checker`}
                            cellSize={4}
                            style={{ position: "absolute", left: 0, top: 0, right: 0, bottom: 0 }}
                        />
                        <View style={{ position: "absolute", left: 0, top: 0, right: 0, bottom: 0, backgroundColor: value }} />
                    </React.Fragment>
                )}
            </Pressable>

            {isEditing ? (
                <TextInput
                    key={editSession}
                    testID={editTestID}
                    value={editValue}
                    onChangeText={handleEditChange}
                    onBlur={handleEditSubmit}
                    onKeyDown={handleEditKeyDown}
                    style={{
                        flex: 1,
                        flexShrink: 1,
                        height: 22,
                        backgroundColor: colors.background,
                        borderRadius: 2,
                        color: colors.text,
                        fontSize: 12,
                        fontFamily: typo.fontFamilyMono,
                        paddingHorizontal: 6,
                    }}
                    selection={{ start: 0, end: editValue.length }}
                    autoFocus
                />
            ) : (
                // No overflow:hidden: the cap-trim box ends at the baseline, so a
                // clip shaves the digits' descending ink. flexShrink: 0 keeps the
                // hex from truncating.
                <Pressable
                    testID={`${testIDPrefix}-value-hit`}
                    onPress={handleStartEdit}
                    style={{ flexShrink: 0 }}
                >
                    <Text
                        testID={valueTestID}
                        numberOfLines={1}
                        style={{
                            color: colors.text,
                            fontSize: typo.fontSizeBase,
                            fontFamily: typo.fontFamilyMono,
                        }}
                    >
                        {display.text}
                    </Text>
                </Pressable>
            )}
        </View>
    )
})
