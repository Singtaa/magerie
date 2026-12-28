// Click the bar to insert a stop; drag markers (clamped between neighbours);
// edit the selected stop in NodeColorEditor, which degrades to hex-only
// without an AppOverlayProvider (test harnesses). `alpha` adds per-stop
// opacity over a checkerboard; off for the gradient NODE param.

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { View, Text, Pressable, Icon, NodeColorEditor, Checkerboard, Slider, isPrimaryPress } from "../../components"
import type { NodeColorEditorRef } from "../../components"
import { useColors, useNodeGraph, useTypography } from "../../theme"
import type { PointerEvent, LayoutEvent } from "../../styles"
import type { GradientStop } from "../../nodes"
import { hexToRgb } from "../../utils"
import { useKeybindingsOptional } from "../../keybindings"
import { parseColorString } from "./ColorControl"
import type { ChangePhase, PressTime } from "../../utils"
import { pressTime, isDoublePress } from "../../utils"

export interface GradientStopsEditorProps {
    label: string
    value: GradientStop[]
    minStops?: number
    maxStops?: number
    onChange: (value: GradientStop[], phase?: ChangePhase) => void
    onLayout?: (e: LayoutEvent) => void
    /** On for the vector style bar; the gradient node's stops keep no `alpha`. */
    alpha?: boolean
    /** Bumps on a node-body pointer-down outside any param control: deselect. */
    blurSignal?: number
}

const BAR_HEIGHT = 22
const MARKER_WIDTH = 12
const MARKER_HEIGHT = 14
/** Under the label (its marginBottom), and the bar with its marker strip
 *  (marginTop 2, MARKER_HEIGHT + 2): explicit so calculateNodeMinSize adds
 *  the editor exactly. The selected stop's row is not counted: no stop is
 *  selected at spawn. */
export const GRADIENT_EDITOR_LABEL_GAP = 4
export const GRADIENT_EDITOR_BAR_HEIGHT = BAR_HEIGHT + 2 + MARKER_HEIGHT + 2
const HIT_SLOP = 4

function clampPosition(
    stops: GradientStop[],
    index: number,
    targetPos: number,
): number {
    const lo = index > 0 ? stops[index - 1].position : 0
    const hi = index < stops.length - 1 ? stops[index + 1].position : 1
    return Math.max(lo, Math.min(hi, targetPos))
}

function sortStops(stops: GradientStop[]): GradientStop[] {
    return [...stops].sort((a, b) => a.position - b.position)
}

function interpolateColor(a: string, b: string, t: number): string {
    const aNorm = parseColorString(a) ?? a
    const bNorm = parseColorString(b) ?? b
    const ca = hexToRgb(aNorm)
    const cb = hexToRgb(bNorm)
    // Mix in whole 0-255 steps, as the bar's 8-bit stops do.
    const mix = (x: number, y: number) => {
        const x8 = Math.round(x * 255)
        return Math.round(x8 + (Math.round(y * 255) - x8) * t)
    }
    const r = mix(ca.r, cb.r)
    const g = mix(ca.g, cb.g)
    const bCh = mix(ca.b, cb.b)
    const toHex = (v: number) => v.toString(16).padStart(2, "0")
    return `#${toHex(r)}${toHex(g)}${toHex(bCh)}`
}

/** The stop's colour with its own alpha baked into an 8-digit hex, so one
 *  string drives the bar, the marker and the swatch. */
function withAlpha(stop: GradientStop, enabled: boolean): string {
    const a = stop.alpha ?? 1
    if (!enabled || a >= 1) return stop.color
    const norm = parseColorString(stop.color) ?? stop.color
    const hex = norm.length >= 7 ? norm.slice(0, 7) : norm
    return `${hex}${Math.round(Math.max(0, Math.min(1, a)) * 255).toString(16).padStart(2, "0")}`
}

function sampleGradientAt(stops: GradientStop[], pos: number): string {
    if (stops.length === 0) return "#000000"
    const sorted = sortStops(stops)
    if (pos <= sorted[0].position) return sorted[0].color
    if (pos >= sorted[sorted.length - 1].position) return sorted[sorted.length - 1].color
    for (let i = 0; i < sorted.length - 1; i++) {
        const a = sorted[i]
        const b = sorted[i + 1]
        if (pos >= a.position && pos <= b.position) {
            const span = b.position - a.position
            const t = span > 0 ? (pos - a.position) / span : 0
            return interpolateColor(a.color, b.color, t)
        }
    }
    return sorted[sorted.length - 1].color
}

export function GradientStopsEditor({
    label,
    value,
    minStops = 2,
    maxStops = 16,
    alpha = false,
    onChange,
    onLayout,
    blurSignal,
}: GradientStopsEditorProps) {
    const colors = useColors()
    const ng = useNodeGraph()
    const typo = useTypography()
    const keybindings = useKeybindingsOptional()

    const stops = value.length > 0 ? value : [
        // eslint-disable-next-line magerie/no-raw-hex-colors -- default gradient is black->white stop data, not theme chrome
        { position: 0, color: "#000000" },
        // eslint-disable-next-line magerie/no-raw-hex-colors -- default gradient is black->white stop data, not theme chrome
        { position: 1, color: "#ffffff" },
    ]

    // Index into the current stops; -1 so a new node highlights nothing.
    const [selectedIndex, setSelectedIndex] = useState(-1)

    // While focused, Delete/Backspace remove a stop, not the node.
    const [hasFocus, setHasFocus] = useState(false)

    // Interim paramChanges skip the parent render, so the marker follows this
    // until the commit hands back to the prop.
    const [dragPosition, setDragPosition] = useState<{ idx: number; position: number } | null>(null)

    // Double-clicking a marker opens the picker. The editor mounts only once a
    // stop is selected, so pendingOpenPickerRef covers the first click.
    const colorEditorRef = useRef<NodeColorEditorRef>(null)
    const pendingOpenPickerRef = useRef(false)

    const lastMarkerClickRef = useRef<{ index: number; time: PressTime | null }>({ index: -1, time: null })
    const DOUBLE_CLICK_MS = 400

    const dragIndexRef = useRef<number | null>(null)
    const barRectRef = useRef<{ x: number; width: number }>({ x: 0, width: 0 })
    // The intended stops, in-flight drags included. Never synced from the prop
    // in render: it lags behind interim drags and any re-render would clobber
    // the drag. External commits sync in the effect below.
    const stopsRef = useRef<GradientStop[]>(stops)
    useEffect(() => {
        stopsRef.current = stops
    }, [stops])

    // Pixel-exact segments with a 1px overlap, so no sub-pixel seam shows.
    const [barPixelWidth, setBarPixelWidth] = useState(0)
    const handlePreviewBarLayout = useCallback((e: LayoutEvent) => {
        if (Math.abs(e.width - barPixelWidth) > 0.5) {
            setBarPixelWidth(e.width)
        }
    }, [barPixelWidth])

    const clampedSelected = (selectedIndex >= 0 && selectedIndex < stops.length)
        ? selectedIndex
        : -1
    const selectedStop = clampedSelected >= 0 ? stops[clampedSelected] : null

    // Or a stale index jumps to an unrelated stop when the array regrows.
    useEffect(() => {
        if (selectedIndex >= stops.length && stops.length > 0) {
            setSelectedIndex(stops.length - 1)
        }
    }, [stops.length, selectedIndex])

    // Undefined when mounted standalone; the mount run is skipped.
    const lastBlurSignalRef = useRef(blurSignal)
    useEffect(() => {
        if (blurSignal === undefined) return
        if (blurSignal === lastBlurSignalRef.current) return
        lastBlurSignalRef.current = blurSignal
        // Mid-drag, deselecting would strand dragIndexRef.
        if (dragIndexRef.current !== null) return
        setSelectedIndex(-1)
        setHasFocus(false)
    }, [blurSignal])

    const effectiveStops = useMemo(() => {
        if (!dragPosition) return stops
        return stops.map((s, i) =>
            i === dragPosition.idx ? { ...s, position: dragPosition.position } : s
        )
    }, [stops, dragPosition])

    const segments = useMemo(() => {
        const sorted = sortStops(effectiveStops)
        const result: Array<{ left: number; width: number; from: string; to: string }> = []
        const c = (stop: GradientStop) => withAlpha(stop, alpha)
        if (sorted.length === 1) {
            result.push({ left: 0, width: 1, from: c(sorted[0]), to: c(sorted[0]) })
            return result
        }
        if (sorted[0].position > 0) {
            result.push({ left: 0, width: sorted[0].position, from: c(sorted[0]), to: c(sorted[0]) })
        }
        for (let i = 0; i < sorted.length - 1; i++) {
            const a2 = sorted[i]
            const b2 = sorted[i + 1]
            const w = b2.position - a2.position
            if (w > 0) {
                result.push({ left: a2.position, width: w, from: c(a2), to: c(b2) })
            }
        }
        const last = sorted[sorted.length - 1]
        if (last.position < 1) {
            result.push({ left: last.position, width: 1 - last.position, from: c(last), to: c(last) })
        }
        return result
    }, [effectiveStops, alpha])

    // Stable callbacks read refs: re-memoizing re-attaches native listeners
    // mid-drag.
    const onChangeRef = useRef(onChange)
    onChangeRef.current = onChange
    const updateStop = useCallback((index: number, patch: Partial<GradientStop>, phase: ChangePhase) => {
        const next = stopsRef.current.map((s, i) => i === index ? { ...s, ...patch } : s)
        stopsRef.current = next
        onChangeRef.current(next, phase)
    }, [])

    const maxStopsRef = useRef(maxStops)
    maxStopsRef.current = maxStops

    const handleBarPointerDown = useCallback((e: PointerEvent) => {
        // Only the left button adds or drags a stop.
        if (!isPrimaryPress(e)) return
        e.stopPropagation()
        if (e.currentTarget?.getScreenRect) {
            barRectRef.current = e.currentTarget.getScreenRect()
        }
        const rect = barRectRef.current
        // Before grabbing focus, which would take Delete from the node.
        if (rect.width <= 0) return
        setHasFocus(true)

        const fraction = Math.max(0, Math.min(1, (e.x - rect.x) / rect.width))

        const slopFraction = (MARKER_WIDTH / 2 + HIT_SLOP) / rect.width
        let hitIndex = -1
        let hitDist = Infinity
        for (let i = 0; i < stopsRef.current.length; i++) {
            const dist = Math.abs(stopsRef.current[i].position - fraction)
            if (dist <= slopFraction && dist < hitDist) {
                hitDist = dist
                hitIndex = i
            }
        }

        if (hitIndex >= 0) {
            const now = pressTime(e)
            const last = lastMarkerClickRef.current
            const isDoubleClick = last.index === hitIndex && isDoublePress(last.time, now, DOUBLE_CLICK_MS)
            if (isDoubleClick) {
                lastMarkerClickRef.current = { index: -1, time: null }
                setSelectedIndex(hitIndex)
                if (colorEditorRef.current) {
                    colorEditorRef.current.openPicker()
                } else {
                    pendingOpenPickerRef.current = true
                }
                return
            }
            lastMarkerClickRef.current = { index: hitIndex, time: now }

            dragIndexRef.current = hitIndex
            setSelectedIndex(hitIndex)
            e.currentTarget?.setPointerCapture?.()
            return
        }

        if (stopsRef.current.length >= maxStopsRef.current) {
            let nearest = 0
            let nd = Infinity
            for (let i = 0; i < stopsRef.current.length; i++) {
                const d = Math.abs(stopsRef.current[i].position - fraction)
                if (d < nd) { nd = d; nearest = i }
            }
            setSelectedIndex(nearest)
            return
        }

        // Splice at the walked index: robust to a stop with the same
        // position and colour.
        const sampledColor = sampleGradientAt(stopsRef.current, fraction)
        const newStop: GradientStop = { position: fraction, color: sampledColor }
        const sorted = sortStops(stopsRef.current)
        let insertAt = sorted.length
        for (let i = 0; i < sorted.length; i++) {
            if (sorted[i].position > fraction) { insertAt = i; break }
        }
        const next = [...sorted.slice(0, insertAt), newStop, ...sorted.slice(insertAt)]
        stopsRef.current = next
        setSelectedIndex(insertAt)
        dragIndexRef.current = insertAt
        e.currentTarget?.setPointerCapture?.()
        onChangeRef.current(next, "commit")
    }, [])

    const handleBarPointerMove = useCallback((e: PointerEvent) => {
        if (dragIndexRef.current === null) return
        e.stopPropagation()
        const rect = barRectRef.current
        if (rect.width <= 0) return
        const fraction = Math.max(0, Math.min(1, (e.x - rect.x) / rect.width))
        const idx = dragIndexRef.current
        if (idx >= stopsRef.current.length) return
        const clamped = clampPosition(stopsRef.current, idx, fraction)
        setDragPosition({ idx, position: clamped })
        updateStop(idx, { position: clamped }, "live")
    }, [updateStop])

    const handleBarPointerUp = useCallback((e: PointerEvent) => {
        if (dragIndexRef.current === null) return
        e.stopPropagation()
        dragIndexRef.current = null
        setDragPosition(null)
        onChangeRef.current(stopsRef.current, "commit")
    }, [])

    const handleBarCaptureLost = useCallback(() => {
        if (dragIndexRef.current !== null) {
            dragIndexRef.current = null
            setDragPosition(null)
            // So undo sees no stranded interim write.
            onChangeRef.current(stopsRef.current, "commit")
        }
    }, [])

    const selectedIndexRef = useRef(clampedSelected)
    selectedIndexRef.current = clampedSelected
    const minStopsRef = useRef(minStops)
    minStopsRef.current = minStops

    // The LATEST index: a stop mutated while the picker is open must not take
    // the write.
    const handleColorChange = useCallback((hex: string, phase?: ChangePhase) => {
        const live = selectedIndexRef.current
        if (live >= 0) updateStop(live, { color: hex }, phase ?? "commit")
    }, [updateStop])

    useEffect(() => {
        if (pendingOpenPickerRef.current && colorEditorRef.current) {
            pendingOpenPickerRef.current = false
            colorEditorRef.current.openPicker()
        }
    }, [selectedIndex])

    const handleDelete = useCallback(() => {
        const idx = selectedIndexRef.current
        const current = stopsRef.current
        if (current.length <= minStopsRef.current) return
        const next = current.filter((_, i) => i !== idx)
        stopsRef.current = next
        const newIndex = Math.min(idx, next.length - 1)
        setSelectedIndex(Math.max(0, newIndex))
        onChangeRef.current(next, "commit")
    }, [])

    const canDelete = stops.length > minStops

    const handleDeleteRef = useRef(handleDelete)
    handleDeleteRef.current = handleDelete

    // A new object every render: in effect deps it would re-register forever.
    const keybindingsRef = useRef(keybindings)
    keybindingsRef.current = keybindings

    // A selected stop is an edit scope: its Delete beats the board's and the
    // members', and an open picker (an overlay, above it) closes first on
    // Escape.
    const shortcutIdRef = useRef(`gradient-editor-${Math.random().toString(36).slice(2)}`)
    useEffect(() => {
        const kb = keybindingsRef.current
        if (!hasFocus || !kb) return
        const baseId = shortcutIdRef.current
        const deleteId = `${baseId}-delete`
        const backspaceId = `${baseId}-backspace`
        const escapeId = `${baseId}-escape`
        const popScope = kb.pushScope({ id: "edit:gradient-stops" })

        const doDelete = () => {
            handleDeleteRef.current()
            setHasFocus(false)
        }
        // Deselect too, or the row and marker stay and Escape looks dead.
        const doEscape = () => {
            setSelectedIndex(-1)
            setHasFocus(false)
        }

        kb.registerCallbackShortcut({
            shortcut: "Delete", id: deleteId, callback: doDelete, scope: "edit:gradient-stops",
        })
        kb.registerCallbackShortcut({
            shortcut: "Backspace", id: backspaceId, callback: doDelete, scope: "edit:gradient-stops",
        })
        kb.registerCallbackShortcut({
            shortcut: "Escape", id: escapeId, callback: doEscape, scope: "edit:gradient-stops",
        })

        return () => {
            kb.unregisterCallbackShortcut(deleteId)
            kb.unregisterCallbackShortcut(backspaceId)
            kb.unregisterCallbackShortcut(escapeId)
            popScope()
        }
    }, [hasFocus])

    return (
        <View
            testID="gradient-stops-editor"
            style={{ marginBottom: 8 }}
            onLayout={onLayout}
            // No parent-node drag from the label or dead space.
            onPointerDown={(e: PointerEvent) => e.stopPropagation()}
        >
            <Text style={{
                color: colors.textSecondary,
                fontSize: typo.fontSizeLg,
                marginBottom: GRADIENT_EDITOR_LABEL_GAP,
            }}>
                {label}
            </Text>

            {/* Wraps bar and markers, which hang below it; hitSlop reaches the
                end markers' outer halves. */}
            <View
                testID="gradient-bar"
                style={{ position: "relative", hitSlop: MARKER_WIDTH / 2 }}
                onPointerDown={handleBarPointerDown}
                onPointerMove={handleBarPointerMove}
                onPointerUp={handleBarPointerUp}
                onLostPointerCapture={handleBarCaptureLost}
            >
                {/* Absolute pixel segments: flex or percentages round
                    differently each side of a boundary and leave a seam. */}
                <View
                    style={{
                        height: BAR_HEIGHT,
                        borderRadius: 4,
                        borderWidth: ng.controlBorderWidth || 1,
                        borderColor: ng.controlBorderColor ?? colors.border,
                        overflow: "hidden",
                        position: "relative",
                        pointerEvents: "none",
                    }}
                    onLayout={handlePreviewBarLayout}
                >
                    {/* Else alpha 0 reads as the node background. */}
                    {alpha && <Checkerboard cellSize={6} style={{ position: "absolute", left: 0, top: 0, right: 0, bottom: 0 }} />}
                    {barPixelWidth > 0 && segments.map((seg, i) => {
                        const leftPx = Math.round(seg.left * barPixelWidth)
                        const rightPx = Math.round((seg.left + seg.width) * barPixelWidth)
                        // The overlap pixel is the same stop colour both sides.
                        const isLast = i === segments.length - 1
                        const widthPx = rightPx - leftPx + (isLast ? 0 : 1)
                        return (
                            <View
                                key={`seg-${i}`}
                                style={{
                                    position: "absolute",
                                    left: leftPx,
                                    top: 0,
                                    bottom: 0,
                                    width: widthPx,
                                    backgroundGradient: seg.from === seg.to
                                        ? undefined
                                        : { type: "linear", angle: 0, colors: [seg.from, seg.to] },
                                    backgroundColor: seg.from === seg.to ? seg.from : undefined,
                                }}
                            />
                        )
                    })}
                </View>

                {/* Inside the hit zone. */}
                <View style={{ height: MARKER_HEIGHT + 2, position: "relative", marginTop: 2, pointerEvents: "none" }}>
                    {effectiveStops.map((stop, i) => {
                        const isSelected = i === clampedSelected
                        return (
                            <View
                                key={`marker-${i}`}
                                testID={`gradient-stop-marker-${i}`}
                                style={{
                                    position: "absolute",
                                    left: `${stop.position * 100}%` as `${number}%`,
                                    top: 0,
                                    marginLeft: -MARKER_WIDTH / 2,
                                    width: MARKER_WIDTH,
                                    height: MARKER_HEIGHT,
                                    borderRadius: 2,
                                    backgroundColor: withAlpha(stop, alpha),
                                    borderWidth: isSelected ? 2 : 1,
                                    // `border` equals nodeBackground on Carbon.
                                    borderColor: isSelected ? colors.accent : colors.textSecondary,
                                    pointerEvents: "none",
                                }}
                            />
                        )
                    })}
                </View>
            </View>

            {/* marginTop >= MARKER_WIDTH/2 keeps the zone's hitSlop out. */}
            {selectedStop && (
                <View
                    style={{
                        flexDirection: "row",
                        alignItems: "center",
                        height: 26,
                        marginTop: 10,
                        backgroundColor: colors.background,
                        borderRadius: 4,
                        borderWidth: ng.controlBorderWidth || undefined,
                        borderColor: ng.controlBorderWidth ? ng.controlBorderColor : undefined,
                        paddingHorizontal: 8,
                        gap: 8,
                    }}
                    onPointerDown={(e: PointerEvent) => { e.stopPropagation(); setHasFocus(true) }}
                >
                    <Text style={{
                        color: colors.textSecondary,
                        fontSize: typo.fontSizeBase,
                    }}>
                        {`#${clampedSelected + 1}`}
                    </Text>

                    <NodeColorEditor
                        ref={colorEditorRef}
                        value={selectedStop.color}
                        onChange={handleColorChange}
                        testIDPrefix="gradient-color"
                        swatchTestID="gradient-selected-swatch"
                    />

                    {alpha && (
                        <View style={{ flex: 1 }}>
                            <Slider
                                testID="gradient-stop-alpha"
                                value={selectedStop.alpha ?? 1}
                                min={0}
                                max={1}
                                step={0.01}
                                height={22}
                                formatValue={(v) => `${Math.round((typeof v === "number" ? v : v[0]) * 100)}%`}
                                onChange={(v) => updateStop(clampedSelected, { alpha: typeof v === "number" ? v : v[0] }, "live")}
                                onChangeEnd={(v) => updateStop(clampedSelected, { alpha: typeof v === "number" ? v : v[0] }, "commit")}
                            />
                        </View>
                    )}

                    <Pressable
                        testID="gradient-delete-stop"
                        onPress={canDelete ? handleDelete : undefined}
                        style={({ hovered }) => ({
                            width: 22,
                            height: 22,
                            justifyContent: "center",
                            alignItems: "center",
                            borderRadius: 4,
                            backgroundColor: canDelete && hovered ? colors.surfaceHover : "transparent",
                            opacity: canDelete ? 1 : 0.3,
                        })}
                    >
                        {({ hovered }) => (
                            <Icon
                                name="ui-trash"
                                size={14}
                                color={canDelete && hovered ? colors.text : colors.textSecondary}
                            />
                        )}
                    </Pressable>
                </View>
            )}
        </View>
    )
}
