// PaintToolbar Component
// A compact Procreate-style vertical toolbar for painting tools.
// Positioned on the left edge of the canvas with tool mode buttons,
// vertical sliders for size/opacity, color swatch, and brush slots.
// Clicking any brush slot opens a dropdown panel showing all available brushes.

import React, { useState, useCallback, useRef, useMemo, useEffect, useSyncExternalStore } from "react"
import { View, Text, SearchField, Pressable, Image, Icon, GlassPill, useOverlayFocus } from "../components"
import { Tooltip } from "../tooltip"
import { useColors, useOverlay, useSizing, useSliderColors, inkOn } from "../theme"
import type { BrushSettings, BrushSizeLimit } from "../brush"
import { subscribeBrushSizeLimit, getBrushSizeLimitHit, MIN_BRUSH_SIZE, MAX_BRUSH_SIZE } from "../brush"
import type { ToolMode } from "../document"
import { APP_LAYERS } from "../styles"
import type { PointerEvent } from "../styles"
import type { BrushPreset } from "../brush-library"
import { usePickerBrushThumbnail, peekPickerBrushThumbnail } from "../node-graph"
import { brushThumbnailLook } from "../brush"
import type { BrushGPU } from "../brush"
import { useInternalDragOptional } from "../context"
import { fuzzyMatch } from "../utils"
import { pickColorWithEyedropper } from "../paint-tool-contract"

export interface PaintToolbarProps {
    /** Exposes the Brushes-picker toggle to the command layer (#593), so a
     *  second press of the Brush tool key opens/closes the picker. Set to the
     *  same handler the brush slot uses, so both entry points behave
     *  identically (including the measured popover position). */
    pickerToggleRef?: React.MutableRefObject<(() => void) | null>
    /**
     * Current paint mode (brush / eraser / smudge). PaintToolbar renders only
     * when one of these is active; it reads toolMode to label the opacity
     * slider ("Strength" for smudge) and to pick the correct active preset.
     * Tool selection now lives in the TitleBar tools pill — this panel no
     * longer renders the old Select/Paint/Erase/Smudge row.
     */
    toolMode: ToolMode
    brushSettings: BrushSettings
    activePresetId: string
    /** Brush presets from the brush library */
    brushPresets?: BrushPreset[]
    /** True when the doc has a brush node that isn't exported yet. Drives the
     *  picker's empty-state hint (nudge toward the Export toggle). */
    hasUnexportedBrush?: boolean
    /** Map of brush node preset ID → shape texture ID (for node presets with connected shape) */
    brushNodeShapeTextures?: Map<string, string>
    /** Incremented when brush thumbnails need regeneration (e.g., recorded stroke changed) */
    thumbnailVersion?: number
    onSettingsChange: (settings: Partial<BrushSettings>) => void
    /** Per-move values during a slider drag (#503 P0-F). When provided, the
     *  size/opacity sliders stream through this instead of onSettingsChange
     *  and commit the final value via onSettingsChange on release/capture
     *  loss — one React state update per gesture. When omitted, every move
     *  commits (legacy behavior). */
    onSettingsInterim?: (settings: Partial<BrushSettings>) => void
    onPresetChange: (id: string, settings?: Partial<BrushSettings>) => void
    titlebarHeight?: number
}

const TOOLBAR_WIDTH = 58
const BUTTON_SIZE = 44
const SLIDER_HEIGHT = 120
const SLIDER_WIDTH = 34
const SLOT_SIZE = 38
const GAP = 5

/** Category colors for brush slot thumbnails. Dry is the lightest tone of its
 *  old #a07050 that white text reads on at 4.5:1 (#922 H8). */
const CATEGORY_COLORS: Record<string, string> = {
    paint: "#e89040",
    dry: "#9b6c4d",
    ink: "#606068",
}

/** A thumbnail's initial over its category colour: white on a dark one, dark
 *  on a light one, whichever reads better (#922 H8). */
function CategoryInitial({ ground, letter, fontSize }: { ground: string; letter: string; fontSize: number }) {
    const colors = useColors()
    return (
        <Text style={{ color: inkOn(ground, colors.text, colors.textInverse), fontSize, fontWeight: 600 as const }}>
            {letter}
        </Text>
    )
}

/** Measure a trigger element's Y relative to the toolbar container */
function measureTriggerY(triggerTestId: string): number {
    const container = magerie.findElementByTestId("paint-toolbar-container") as any
    const trigger = magerie.findElementByTestId(triggerTestId) as any
    if (container?.getScreenRect && trigger?.getScreenRect) {
        return trigger.getScreenRect().y - container.getScreenRect().y
    }
    return 0
}

/** Unified brush slot data */
interface SlotBrush {
    id: string
    name: string
    settings: Partial<BrushSettings>
    isBuiltIn: boolean
    category?: string
}

function presetToSlot(preset: BrushPreset, shapeTextureId?: string): SlotBrush {
    return {
        id: preset.id,
        name: preset.name,
        settings: {
            spacing: preset.definition.spacing,
            rotationMode: preset.definition.rotationMode,
            rotation: preset.definition.rotation,
            jitterLateral: preset.definition.jitterLateral,
            smoothing: preset.definition.smoothing,
            blendMode: preset.definition.blendMode,
            shapeTexturePath: preset.definition.shapeAssetPath,
            shapeTextureId,
        },
        isBuiltIn: preset.isBuiltIn,
        category: preset.category,
    }
}

/** How long the size readout says "Max" / "Min" after a press at the limit. */
const SIZE_LIMIT_SHOWN_MS = 900

export function PaintToolbar({
    toolMode,
    brushSettings,
    activePresetId,
    brushPresets,
    hasUnexportedBrush,
    brushNodeShapeTextures,
    thumbnailVersion,
    onSettingsChange,
    onSettingsInterim,
    onPresetChange,
    pickerToggleRef,
    titlebarHeight: titlebarHeightProp,
}: PaintToolbarProps) {
    const colors = useColors()
    const overlay = useOverlay()
    const sizing = useSizing()
    const titlebarHeight = titlebarHeightProp ?? sizing.titlebarHeight

    // Tinted accent for slider fill — semi-transparent so backdrop blur shows through
    const accentR = parseInt(colors.accent.slice(1, 3), 16)
    const accentG = parseInt(colors.accent.slice(3, 5), 16)
    const accentB = parseInt(colors.accent.slice(5, 7), 16)
    const accentTint = `rgba(${accentR},${accentG},${accentB},0.55)`
    const pressedR = parseInt(colors.accentPressed.slice(1, 3), 16)
    const pressedG = parseInt(colors.accentPressed.slice(3, 5), 16)
    const pressedB = parseInt(colors.accentPressed.slice(5, 7), 16)
    const accentPressedTint = `rgba(${pressedR},${pressedG},${pressedB},0.55)`

    // A [ / ] press that cannot move the size (already at the end of the
    // range) shows "Max" / "Min" in the size readout for a moment, so it is
    // never silent (#767). Only presses after this mount count, and only
    // while the size is still AT that limit: any move off it shows the number.
    const limitHit = useSyncExternalStore(subscribeBrushSizeLimit, getBrushSizeLimitHit)
    const limitSeqAtMount = useRef(limitHit?.seq ?? 0)
    const [sizeLimitShown, setSizeLimitShown] = useState<BrushSizeLimit | null>(null)
    useEffect(() => {
        if (!limitHit || limitHit.seq <= limitSeqAtMount.current) return
        setSizeLimitShown(limitHit.limit)
        const t = setTimeout(() => setSizeLimitShown(null), SIZE_LIMIT_SHOWN_MS)
        return () => clearTimeout(t)
    }, [limitHit])

    // Single brush slot: derived directly from the parent's activePresetId.
    // No local slot array, no per-slot persistence — the active preset IS the
    // slot, and the dropdown is the only way to change it.
    const currentPreset = useMemo(
        () => brushPresets?.find(p => p.id === activePresetId),
        [brushPresets, activePresetId]
    )
    const currentSlot: SlotBrush | null = useMemo(() => {
        if (!currentPreset) return null
        return presetToSlot(currentPreset, brushNodeShapeTextures?.get(currentPreset.id))
    }, [currentPreset, brushNodeShapeTextures])
    const slotCategoryColor = CATEGORY_COLORS[currentSlot?.category ?? ""] ?? "#888"

    // Preview thumbnail for the active brush. Deferred resolve (the picker
    // mirror of #557): warm cache entries return synchronously, cold ones
    // stream in through the budgeted queue while the letter circle shows.
    const slotThumbnail = usePickerBrushThumbnail(
        currentPreset,
        currentSlot?.settings.shapeTextureId,
        thumbnailVersion,
    )

    // Dropdown visibility — replaces the per-index pickerSlotIndex.
    const [dropdownOpen, setDropdownOpen] = useState(false)
    // Dynamically measured popover Y position for the brush dropdown.
    const [dropdownY, setDropdownY] = useState(0)

    // Ref for stable access in the async eyedropper callback.
    const onSettingsChangeRef = useRef(onSettingsChange)
    onSettingsChangeRef.current = onSettingsChange

    // Eyedropper: native screen color sampler. Shared with the `I` shortcut so
    // both entry points commit the pick the same way (see paint-tool-contract).
    const handleEyedropper = useCallback(() => {
        pickColorWithEyedropper(partial => onSettingsChangeRef.current(partial))
    }, [])

    // The global color control (swatch + picker + Color Drop drag) now lives in
    // the TitleBar tools pill (#356). The paint toolbar keeps only the
    // eyedropper, which writes the global color through onSettingsChange.

    // Slot click: toggle the brush dropdown. There's only one slot now, and
    // it always represents the active preset, so there's no "switch active"
    // branch — you change the active brush by picking one from the dropdown.
    const handleSlotClick = useCallback(() => {
        // Align the picker's top edge with the TOOLBAR's, not the brush slot's.
        // The slot is the pill's first child, so anchoring to it left the panel
        // sitting the pill's 7px padding low against the toolbar it belongs to.
        setDropdownY(measureTriggerY("paint-toolbar"))
        setDropdownOpen(prev => !prev)
    }, [])

    // Publish the toggle for the command layer (#593). Same handler as the
    // slot click, so the keyboard path measures the popover position the same
    // way instead of opening it at a stale Y.
    if (pickerToggleRef) pickerToggleRef.current = handleSlotClick

    // Pick a brush from the dropdown — becomes the new active preset.
    const handlePickBrush = useCallback((slotBrush: SlotBrush) => {
        onPresetChange(slotBrush.id, slotBrush.settings)
        setDropdownOpen(false)
    }, [onPresetChange])

    // Close dropdown (used by backdrop click).
    const handlePickerClose = useCallback(() => {
        setDropdownOpen(false)
    }, [])


    return (
        <View
            testID="paint-toolbar-container"
            style={{
                position: "absolute",
                top: titlebarHeight + 8,
                left: 8,
                pointerEvents: "box-none",
                // The open brush dropdown is in the popover layer (#1044):
                // above dialogs and toasts, like the title bar's menu.
                zIndex: dropdownOpen ? APP_LAYERS.popover : undefined,
            }}
        >
            {/* Backdrop for dismissal — rendered BEFORE toolbar so toolbar is on top */}
            {dropdownOpen && (
                <View
                    testID="brush-picker-backdrop"
                    style={{
                        position: "absolute",
                        left: -9999,
                        top: -9999,
                        width: 99999,
                        height: 99999,
                    }}
                    onPointerDown={(e: any) => {
                        e.stopPropagation()
                        handlePickerClose()
                    }}
                />
            )}

            <GlassPill
                testID="paint-toolbar"
                boxShadow={overlay.omniShadow}
                style={{
                    width: TOOLBAR_WIDTH,
                    padding: 7,
                    gap: GAP,
                    alignItems: "center",
                }}
            >
                {/* Brush slot — single slot representing the active preset.
                    Clicking toggles the brush library dropdown. */}
                <Tooltip id="toolbar.brush">
                    <Pressable
                        testID="brush-slot"
                        onPress={handleSlotClick}
                        style={({ hovered, pressed }) => ({
                            width: SLOT_SIZE,
                            height: SLOT_SIZE,
                            borderRadius: 8,
                            justifyContent: "center" as const,
                            alignItems: "center" as const,
                            overflow: "hidden" as const,
                            backgroundColor: pressed
                                ? accentPressedTint
                                : dropdownOpen
                                    ? overlay.omniItemHighlight
                                    : accentTint,
                        })}
                    >
                        {currentSlot ? (
                            slotThumbnail ? (
                                <Image
                                    testID="brush-slot-image"
                                    textureId={slotThumbnail}
                                    style={{
                                        width: SLOT_SIZE - 4,
                                        height: SLOT_SIZE - 4,
                                        borderRadius: 4,
                                        ...brushThumbnailLook(slotThumbnail),
                                    }}
                                />
                            ) : (
                                <View style={{
                                    width: SLOT_SIZE - 4,
                                    height: SLOT_SIZE - 4,
                                    borderRadius: (SLOT_SIZE - 4) / 2,
                                    backgroundColor: slotCategoryColor,
                                    justifyContent: "center",
                                    alignItems: "center",
                                }}>
                                    <CategoryInitial ground={slotCategoryColor} letter={currentSlot.name.charAt(0).toUpperCase()} fontSize={14} />
                                </View>
                            )
                        ) : (
                            <View style={{
                                width: SLOT_SIZE - 4,
                                height: SLOT_SIZE - 4,
                                borderRadius: 4,
                                backgroundColor: colors.glassFill,
                            }} />
                        )}
                    </Pressable>
                </Tooltip>

                {/* Eyedropper */}
                <Tooltip id="toolbar.eyedropper">
                    <Pressable
                        testID="tool-eyedropper"
                        onPress={handleEyedropper}
                        style={({ hovered, pressed }) => ({
                            width: BUTTON_SIZE,
                            height: BUTTON_SIZE,
                            borderRadius: 10,
                            justifyContent: "center",
                            alignItems: "center",
                            backgroundColor: pressed
                                ? accentPressedTint
                                : hovered
                                    ? overlay.omniItemHover
                                    : "transparent",
                        })}
                    >
                        <Icon name="ui-eyedropper" size={20} color={overlay.omniItemText} />
                    </Pressable>
                </Tooltip>

                {/* Size vertical slider */}
                <VerticalSlider
                    testID="size-slider"
                    value={brushSettings.size}
                    min={MIN_BRUSH_SIZE}
                    max={MAX_BRUSH_SIZE}
                    step={1}
                    formatValue={(v) => sizeLimitShown === "max" && v >= MAX_BRUSH_SIZE ? "Max"
                        : sizeLimitShown === "min" && v <= MIN_BRUSH_SIZE ? "Min" : `${Math.round(v)}`}

                    // eslint-disable-next-line magerie/no-raw-hex-colors -- translucent-white slider track on the dark glass toolbar; no exact glass token at 0.10
                    trackColor="rgba(255,255,255,0.10)"
                    textColor={overlay.omniItemText}
                    onChange={(v) => (onSettingsInterim ?? onSettingsChange)({ size: v })}
                    onChangeEnd={onSettingsInterim ? (v) => onSettingsChange({ size: v }) : undefined}
                />

                {/* Opacity vertical slider — doubles as the Strength slider
                    when Smudge is active (Procreate-style: one physical
                    control, different semantic per tool). */}
                <Tooltip id={toolMode === "smudge" ? "toolbar.strength" : "toolbar.opacity"}>
                    <View>
                        <VerticalSlider
                            testID="opacity-slider"
                            value={Math.round(brushSettings.opacity * 100)}
                            min={1}
                            max={100}
                            step={1}
                            formatValue={(v) => `${Math.round(v)}`}

                            // eslint-disable-next-line magerie/no-raw-hex-colors -- translucent-white slider track on the dark glass toolbar; no exact glass token at 0.10
                            trackColor="rgba(255,255,255,0.10)"
                            textColor={overlay.omniItemText}
                            onChange={(v) => (onSettingsInterim ?? onSettingsChange)({ opacity: v / 100 })}
                            onChangeEnd={onSettingsInterim ? (v) => onSettingsChange({ opacity: v / 100 }) : undefined}
                        />
                    </View>
                </Tooltip>

                {/* Seamless heal toggle (Tier B Poisson, #340); heal mode only. */}
                {toolMode === "heal" && (
                    <Tooltip id="toolbar.seamless">
                        <Pressable
                            testID="seamless-toggle"
                            onPress={() => onSettingsChange({ healSeamless: !brushSettings.healSeamless })}
                            style={{
                                marginTop: GAP,
                                width: BUTTON_SIZE,
                                height: BUTTON_SIZE,
                                borderRadius: 10,
                                alignItems: "center",
                                justifyContent: "center",
                                backgroundColor: brushSettings.healSeamless ? colors.accentFill : "rgba(255,255,255,0.08)",
                            }}
                        >
                            <Icon name="ui-check" size={18} color={brushSettings.healSeamless ? "#ffffff" : "rgba(255,255,255,0.35)"} />
                        </Pressable>
                    </Tooltip>
                )}

            </GlassPill>

            {/* Brush dropdown panel — outside toolbar to escape rounded-rect clip */}
            {dropdownOpen && (
                <BrushDropdownPanel
                    brushPresets={brushPresets ?? []}
                    hasUnexportedBrush={!!hasUnexportedBrush}
                    activePresetId={activePresetId}
                    dropdownTop={dropdownY}
                    onSelect={handlePickBrush}
                    onClose={handlePickerClose}
                    colors={colors}
                    overlay={overlay}
                    brushNodeShapeTextures={brushNodeShapeTextures}
                    thumbnailVersion={thumbnailVersion}
                />
            )}

            {/* Debug state for testing */}
            <Text testID="debug-active-preset" style={{ position: "absolute", left: -9999 }}>
                {activePresetId}
            </Text>
            <Text testID="debug-dropdown-open" style={{ position: "absolute", left: -9999 }}>
                {dropdownOpen ? "open" : "closed"}
            </Text>
        </View>
    )
}

// Inline Vertical Slider

const VSLIDER_HANDLE_HEIGHT = 10
const VSLIDER_HANDLE_MARGIN = 4
const VSLIDER_VERTICAL_PAD = 4

interface VerticalSliderProps {
    testID: string
    value: number
    min: number
    max: number
    step: number
    formatValue: (v: number) => string
    trackColor: string
    textColor: string
    onChange: (value: number) => void
    /** Fired once on release / capture loss with the final value. When set,
     *  the slider keeps its drag value locally so the parent need not
     *  re-render per move (#503 P0-F). */
    onChangeEnd?: (value: number) => void
}

function VerticalSlider({
    testID,
    value,
    min,
    max,
    step,
    formatValue,
    trackColor,
    textColor,
    onChange,
    onChangeEnd,
}: VerticalSliderProps) {
    const sliderColors = useSliderColors()
    // Local drag value keeps the handle/readout live during an interim
    // gesture without a parent re-render; null outside a drag.
    const [dragValue, setDragValue] = useState<number | null>(null)
    const dragValueRef = useRef<number | null>(null)
    const displayValue = dragValue ?? value
    const range = max - min
    // Fraction 0=min (bottom), 1=max (top). Clamp to [0, 1] so the handle
    // never overflows the track if an out-of-range value sneaks in from
    // elsewhere (e.g. a shortcut handler using stale bounds).
    const rawFraction = range > 0 ? (displayValue - min) / range : 0
    const fraction = Math.max(0, Math.min(1, rawFraction))

    const isDraggingRef = useRef(false)
    const trackRectRef = useRef<{ y: number; height: number }>({ y: 0, height: 0 })

    const clampAndStep = useCallback((val: number): number => {
        const stepped = Math.round(val / step) * step
        return Math.max(min, Math.min(max, stepped))
    }, [min, max, step])

    const pointerToValue = useCallback((pointerY: number): number => {
        const { y, height } = trackRectRef.current
        if (height <= 0) return min
        const effectiveHeight = height - VSLIDER_HANDLE_HEIGHT - VSLIDER_VERTICAL_PAD * 2
        const relativeY = pointerY - y - VSLIDER_VERTICAL_PAD - VSLIDER_HANDLE_HEIGHT / 2
        const percent = 1 - Math.max(0, Math.min(1, relativeY / effectiveHeight))
        return min + percent * range
    }, [min, range])

    const applyInterim = useCallback((v: number) => {
        if (onChangeEnd) {
            dragValueRef.current = v
            setDragValue(v)
        }
        onChange(v)
    }, [onChange, onChangeEnd])

    const handlePointerDown = useCallback((e: PointerEvent) => {
        e.stopPropagation()
        if (e.currentTarget?.getScreenRect) {
            trackRectRef.current = e.currentTarget.getScreenRect()
        }
        isDraggingRef.current = true
        applyInterim(clampAndStep(pointerToValue(e.y)))
        e.currentTarget?.setPointerCapture?.()
    }, [pointerToValue, clampAndStep, applyInterim])

    const handlePointerMove = useCallback((e: PointerEvent) => {
        e.stopPropagation()
        if (!isDraggingRef.current) return
        applyInterim(clampAndStep(pointerToValue(e.y)))
    }, [pointerToValue, clampAndStep, applyInterim])

    const finishDrag = useCallback(() => {
        if (!isDraggingRef.current) return
        isDraggingRef.current = false
        const final = dragValueRef.current
        dragValueRef.current = null
        setDragValue(null)
        if (final != null) onChangeEnd?.(final)
    }, [onChangeEnd])

    const handlePointerUp = useCallback((e: PointerEvent) => {
        e.stopPropagation()
        finishDrag()
    }, [finishDrag])

    // OS revoked pointer capture mid-drag (alt-tab, modal) — no pointer-up
    // will arrive. Commit the last dragged value so the interim stream is
    // always closed by a commit (same finalizer contract as NodeSliderRow).
    const handleLostPointerCapture = useCallback(() => {
        finishDrag()
    }, [finishDrag])

    // Handle position within padded range
    const effectiveRange = SLIDER_HEIGHT - VSLIDER_HANDLE_HEIGHT - VSLIDER_VERTICAL_PAD * 2
    const handleTop = VSLIDER_VERTICAL_PAD + (1 - fraction) * effectiveRange

    // Text position — smoothly avoids handle
    const TEXT_H = 16
    const AVOID_GAP = 4
    const minSep = VSLIDER_HANDLE_HEIGHT / 2 + TEXT_H / 2 + AVOID_GAP
    const handleCenter = handleTop + VSLIDER_HANDLE_HEIGHT / 2
    const textNatural = SLIDER_HEIGHT / 2
    const overlap = minSep - Math.abs(textNatural - handleCenter)
    let textCenter = textNatural
    if (overlap > 0) {
        const dir = textNatural >= handleCenter ? 1 : -1
        textCenter = textNatural + dir * overlap
    }
    textCenter = Math.max(TEXT_H / 2, Math.min(SLIDER_HEIGHT - TEXT_H / 2, textCenter))
    const textTop = textCenter - TEXT_H / 2

    return (
        <View
            testID={testID}
            style={{
                width: SLIDER_WIDTH,
                height: SLIDER_HEIGHT,
                backgroundColor: trackColor,
                borderRadius: 8,
            }}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onLostPointerCapture={handleLostPointerCapture}
        >
            {/* Capsule handle */}
            <View
                testID={`${testID}-fill`}
                style={{
                    position: "absolute",
                    left: VSLIDER_HANDLE_MARGIN,
                    right: VSLIDER_HANDLE_MARGIN,
                    top: handleTop,
                    height: VSLIDER_HANDLE_HEIGHT,
                    borderRadius: VSLIDER_HANDLE_HEIGHT / 2,
                    backgroundColor: sliderColors.thumb,
                    boxShadow: "0 2px 5px rgba(0,0,0,0.4)",
                }}
            />

            {/* Value text — avoids handle smoothly */}
            <View
                style={{
                    position: "absolute",
                    left: 0,
                    right: 0,
                    top: textTop,
                    height: TEXT_H,
                    justifyContent: "center",
                    alignItems: "center",
                }}
            >
                <Text
                    testID={`${testID}-value`}
                    style={{
                        color: textColor,
                        fontSize: 13,
                        fontWeight: 600 as const,
                        // eslint-disable-next-line magerie/no-raw-hex-colors -- black legibility shadow behind the slider value text
                        textShadow: { offsetX: 0, offsetY: 1, color: "rgba(0,0,0,0.7)" },
                    }}
                >
                    {formatValue(displayValue)}
                </Text>
            </View>
        </View>
    )
}


/** Thumbnail for a brush preset in the dropdown. Resolution is deferred
 *  (brushPickerThumbs, the picker mirror of #557): warm cache entries render
 *  synchronously; cold ones stream in through the budgeted queue while the
 *  category-letter circle shows. Keying: MAL presets resolve by their baked
 *  previewThumbnail blob (stale only until the bake populator re-runs);
 *  everything else is content-addressed (full definition + recorded-path
 *  version + shape texture). The hook re-runs off the whole preset identity
 *  plus thumbnailVersion (bumped after the recorded path re-hydrates)
 *  rather than a hand-picked field list that silently goes stale on
 *  unlisted params or a new preview stroke. */
function DropdownPresetThumbnail({ preset, shapeTextureId, size, thumbnailVersion }: { preset: BrushPreset; shapeTextureId?: string; size: number; thumbnailVersion?: number }) {
    const texId = usePickerBrushThumbnail(preset, shapeTextureId, thumbnailVersion)

    if (texId) {
        return (
            <Image
                testID={`dropdown-thumb-${preset.id}`}
                textureId={texId}
                style={{
                    width: size,
                    height: size,
                    borderRadius: 6,
                    ...brushThumbnailLook(texId),
                }}
            />
        )
    }

    const ground = CATEGORY_COLORS[preset.category?.toLowerCase() ?? ""] ?? "#7060a0"
    return (
        <View
            testID={`dropdown-thumb-fallback-${preset.id}`}
            style={{
                width: size,
                height: size,
                borderRadius: size / 2,
                backgroundColor: ground,
                justifyContent: "center",
                alignItems: "center",
            }}
        >
            <CategoryInitial ground={ground} letter={preset.name.charAt(0).toUpperCase()} fontSize={15} />
        </View>
    )
}

// Brush Dropdown Panel

// Picker geometry. Tile height is explicit (not derived from text metrics) so
// the scroll contentSize can be computed deterministically on both platforms
// (DirectWrite renders text taller than CoreText at the same fontSize).
const PICKER_WIDTH = 372
const PICKER_GRID_COLS = 4
const TILE_WIDTH = 82
const TILE_HEIGHT = 94
const TILE_THUMB = 64
const TILE_LABEL_H = 16
const TILE_PAD = 4
const GRID_GAP = 8
const SECTION_HEADER_H = 24
const SECTION_GAP = 12
const LIST_PAD = 8
const LIST_MAX_HEIGHT = 420
// The engine draws no scrollbar: a list taller than LIST_MAX_HEIGHT fades out
// along its bottom edge to say more is below, and scrolls this much further so
// its last row clears the fade at the end.
const MORE_BELOW_FADE_H = 28

interface BrushDropdownPanelProps {
    brushPresets: BrushPreset[]
    hasUnexportedBrush: boolean
    activePresetId: string
    dropdownTop: number
    onSelect: (brush: SlotBrush) => void
    onClose: () => void
    colors: ReturnType<typeof useColors>
    overlay: ReturnType<typeof useOverlay>
    brushNodeShapeTextures?: Map<string, string>
    thumbnailVersion?: number
}

function BrushDropdownPanel({
    brushPresets,
    hasUnexportedBrush,
    activePresetId,
    dropdownTop,
    onSelect,
    onClose,
    colors,
    overlay,
    brushNodeShapeTextures,
    thumbnailVersion,
}: BrushDropdownPanelProps) {
    const handleSelectPreset = useCallback((preset: BrushPreset) => {
        onSelect(presetToSlot(preset, brushNodeShapeTextures?.get(preset.id)))
    }, [onSelect])

    // Each preset is both a click target (select) and an internal-drag source
    // (#256): drag it onto the Action Bar to store it in a slot. Plain Views
    // (not Pressables) so the drag's pointer capture isn't blipped by a
    // press-state re-render — same reason the color swatch is a View. Pointer
    // capture keeps the dropdown open + move events flowing while the cursor is
    // out over the bar.
    const internalDrag = useInternalDragOptional()
    const internalDragRef = useRef(internalDrag)
    internalDragRef.current = internalDrag
    const ITEM_DRAG_THRESHOLD = 4
    const itemDragRef = useRef<{ startX: number; startY: number; preset: BrushPreset; crossed: boolean } | null>(null)

    // Fuzzy search
    // Name matches always rank above category matches (the +1000 offset);
    // within each band, fuzzyMatch's own scoring orders the results. Only
    // positive scores are kept — same noise filter as OmniMenu.
    const [searchText, setSearchText] = useState("")
    const filteredPresets = useMemo(() => {
        const query = searchText.trim()
        if (!query) return brushPresets
        const scored: { preset: BrushPreset; score: number }[] = []
        for (const preset of brushPresets) {
            const nameMatch = fuzzyMatch(query, preset.name)
            if (nameMatch !== null && nameMatch.score > 0) {
                scored.push({ preset, score: nameMatch.score + 1000 })
                continue
            }
            const catMatch = preset.category ? fuzzyMatch(query, preset.category) : null
            if (catMatch !== null && catMatch.score > 0) {
                scored.push({ preset, score: catMatch.score })
            }
        }
        scored.sort((a, b) => b.score - a.score)
        return scored.map(s => s.preset)
    }, [brushPresets, searchText])

    // No query → group by category (stable, order of first appearance).
    // With a query → one flat list, ranked by score.
    const groups = useMemo(() => {
        if (searchText.trim()) {
            return filteredPresets.length > 0
                ? [{ category: "Results", items: filteredPresets }]
                : []
        }
        const byCategory = new Map<string, BrushPreset[]>()
        for (const preset of filteredPresets) {
            const cat = preset.category || "Other"
            const items = byCategory.get(cat)
            if (items) items.push(preset)
            else byCategory.set(cat, [preset])
        }
        return Array.from(byCategory, ([category, items]) => ({ category, items }))
    }, [filteredPresets, searchText])

    const flattened = useMemo(() => groups.flatMap(g => g.items), [groups])

    // Keyboard highlight — shared between arrow-key nav and pointer hover.
    const [highlightedIndex, setHighlightedIndex] = useState(0)
    useEffect(() => {
        setHighlightedIndex(0)
    }, [searchText])

    // Capture/restore focus around the picker's lifetime; self-focus the
    // search input so typing filters immediately.
    useOverlayFocus("brush-picker-search")

    // Deterministic scroll content height from item counts (avoids
    // onLayout → setState feedback loops; see OmniMenu).
    const { contentSize, moreBelow } = useMemo(() => {
        if (groups.length === 0) return { contentSize: undefined, moreBelow: false }
        let height = LIST_PAD * 2
        groups.forEach((group, i) => {
            const rows = Math.ceil(group.items.length / PICKER_GRID_COLS)
            height += SECTION_HEADER_H + rows * TILE_HEIGHT + (rows - 1) * GRID_GAP
            if (i > 0) height += SECTION_GAP
        })
        const overflows = height > LIST_MAX_HEIGHT
        return { contentSize: { width: 0, height: overflows ? height + MORE_BELOW_FADE_H : height }, moreBelow: overflows }
    }, [groups])

    // Attached to BOTH the search input and the panel container (clicking a
    // tile can move focus off the input). Handled keys stop propagation so
    // they don't double-fire via bubbling.
    const handleKeyDown = useCallback((e: {
        key: string
        preventDefault: () => void
        stopPropagation: () => void
    }) => {
        if (e.key === "Escape") {
            e.preventDefault()
            e.stopPropagation()
            onClose()
        } else if (e.key === "Enter") {
            e.preventDefault()
            e.stopPropagation()
            if (flattened.length > 0 && highlightedIndex < flattened.length) {
                handleSelectPreset(flattened[highlightedIndex])
            }
        } else if (e.key === "ArrowDown") {
            e.preventDefault()
            e.stopPropagation()
            setHighlightedIndex(prev => {
                const next = prev + PICKER_GRID_COLS
                return next < flattened.length ? next : prev
            })
        } else if (e.key === "ArrowUp") {
            e.preventDefault()
            e.stopPropagation()
            setHighlightedIndex(prev => {
                const next = prev - PICKER_GRID_COLS
                return next >= 0 ? next : prev
            })
        } else if (e.key === "ArrowRight") {
            e.preventDefault()
            e.stopPropagation()
            setHighlightedIndex(prev => (prev < flattened.length - 1 ? prev + 1 : prev))
        } else if (e.key === "ArrowLeft") {
            e.preventDefault()
            e.stopPropagation()
            setHighlightedIndex(prev => (prev > 0 ? prev - 1 : prev))
        }
    }, [flattened, highlightedIndex, handleSelectPreset, onClose])

    const handleItemPointerDown = useCallback((e: any, preset: BrushPreset) => {
        e.stopPropagation()
        itemDragRef.current = { startX: e.x, startY: e.y, preset, crossed: false }
        e.currentTarget?.setPointerCapture?.()
    }, [])

    // Doubles as the hover-highlight handler. Move, not enter: enter fires on
    // mount when a tile appears under a stationary cursor (see OmniMenu).
    const handleItemPointerMove = useCallback((e: any, flatIdx: number) => {
        const drag = itemDragRef.current
        if (!drag) {
            setHighlightedIndex(flatIdx)
            return
        }
        if (!drag.crossed) {
            const dx = e.x - drag.startX
            const dy = e.y - drag.startY
            if ((dx * dx + dy * dy) < ITEM_DRAG_THRESHOLD * ITEM_DRAG_THRESHOLD) return
            drag.crossed = true
            // Thumbnail for the cursor ghost (transient — not stored in the
            // slot). Cache-only peek: a still-cold tile is showing its letter
            // fallback anyway, and a full generation inside a pointer-move
            // handler would hitch the drag start. The ghost tolerates
            // undefined (no preview image until drop).
            const previewTextureId =
                peekPickerBrushThumbnail(drag.preset, brushNodeShapeTextures?.get(drag.preset.id)) ?? undefined
            internalDragRef.current?.startDrag({ kind: "brush", presetId: drag.preset.id, previewTextureId }, e.x, e.y)
            return
        }
        internalDragRef.current?.updateDrag(e.x, e.y)
    }, [brushNodeShapeTextures])

    const handleItemPointerUp = useCallback((e: any) => {
        const drag = itemDragRef.current
        itemDragRef.current = null
        e.currentTarget?.releasePointerCapture?.()
        if (!drag) return
        if (drag.crossed) {
            // Over the bar → store the brush in a slot + close the picker;
            // released elsewhere → just cancel (leave the picker open).
            if (internalDragRef.current?.hitTest(e.x, e.y)) {
                internalDragRef.current.notifyDrop(e.x, e.y)
                onClose()
            } else {
                internalDragRef.current?.endDrag()
            }
        } else {
            handleSelectPreset(drag.preset)  // click → load the brush
        }
    }, [handleSelectPreset, onClose])

    const handleItemPointerCancel = useCallback(() => {
        const drag = itemDragRef.current
        itemDragRef.current = null
        if (drag?.crossed) internalDragRef.current?.endDrag()
    }, [])

    const hasBrushes = brushPresets.length > 0
    const noMatches = hasBrushes && searchText.trim().length > 0 && flattened.length === 0

    // Running flat index across sections (for keyboard nav + hover highlight)
    let flatIndex = 0

    return (
        <View
            testID="brush-dropdown-panel"
            focusable={true}
            onKeyDown={handleKeyDown}
            style={{
                position: "absolute",
                left: TOOLBAR_WIDTH + 4,
                top: dropdownTop,
                width: PICKER_WIDTH,
                overflow: "hidden",
                backgroundColor: overlay.toolbarGlassBackground,
                borderWidth: 1,
                borderColor: overlay.omniBorder,
                borderRadius: 12,
                backdropBlur: 40,
                boxShadow: overlay.omniShadow,
            }}
            onPointerDown={(e: any) => e.stopPropagation()}
        >
            {/* Off-screen debug probe for keyboard-nav tests */}
            <Text testID="brush-picker-debug-highlight" style={{ position: "absolute", left: -9999, top: -9999 }}>
                {String(highlightedIndex)}
            </Text>

            {/* Search row */}
            <View style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 8,
                paddingHorizontal: 10,
                paddingVertical: 8,
            }}>
                <SearchField
                    testID="brush-picker-search"
                    value={searchText}
                    placeholder="Search brushes..."
                    onChangeText={setSearchText}
                    onKeyDown={handleKeyDown}
                    height={26}
                    fontSize={12}
                    textColor={overlay.omniItemTextHighlighted}
                    placeholderColor={overlay.omniCategoryText}
                />
            </View>
            <View style={{ height: 1, backgroundColor: overlay.omniSearchBorder }} />

            {/* Results — scrollable category sections of brush tiles */}
            {flattened.length > 0 && (
                <View>
                    <View
                        testID="brush-picker-list"
                        scrollEnabled={true}
                        contentSize={contentSize}
                        style={{ maxHeight: LIST_MAX_HEIGHT, overflow: "hidden" }}
                    >
                        <View style={{ padding: LIST_PAD, gap: SECTION_GAP }}>
                            {groups.map(group => {
                                const slug = group.category.toLowerCase().replace(/\s+/g, "-")
                                return (
                                    <View key={group.category}>
                                        <View
                                            testID={`dropdown-section-${slug}`}
                                            style={{
                                                height: SECTION_HEADER_H,
                                                justifyContent: "flex-end",
                                                paddingBottom: 6,
                                                paddingHorizontal: TILE_PAD,
                                            }}
                                        >
                                            <Text style={{
                                                color: overlay.omniCategoryText,
                                                fontSize: 11,
                                                fontWeight: 600 as const,
                                                letterSpacing: 0.5,
                                                textTransform: "uppercase",
                                            }}>
                                                {group.category}
                                            </Text>
                                        </View>
                                        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: GRID_GAP }}>
                                            {group.items.map(preset => {
                                                const isActive = preset.id === activePresetId
                                                const flatIdx = flatIndex++
                                                const isHighlighted = flatIdx === highlightedIndex
                                                return (
                                                    <View
                                                        key={preset.id}
                                                        testID={`dropdown-preset-${preset.id}`}
                                                        onPointerDown={(e: any) => handleItemPointerDown(e, preset)}
                                                        onPointerMove={(e: any) => handleItemPointerMove(e, flatIdx)}
                                                        onPointerUp={handleItemPointerUp}
                                                        onLostPointerCapture={handleItemPointerCancel}
                                                        style={{
                                                            width: TILE_WIDTH,
                                                            height: TILE_HEIGHT,
                                                            padding: TILE_PAD,
                                                            gap: TILE_PAD,
                                                            borderRadius: 8,
                                                            justifyContent: "center",
                                                            alignItems: "center",
                                                            backgroundColor: isActive
                                                                ? overlay.omniItemHighlight
                                                                : isHighlighted
                                                                    ? overlay.pickerFocusBackground
                                                                    : "rgba(255,255,255,0.03)",
                                                            borderWidth: isActive ? 2 : 1,
                                                            borderColor: isActive
                                                                ? colors.accent
                                                                : isHighlighted
                                                                    ? overlay.pickerFocusBorder
                                                                    : overlay.omniBorder,
                                                        }}
                                                    >
                                                        <DropdownPresetThumbnail
                                                            preset={preset}
                                                            shapeTextureId={brushNodeShapeTextures?.get(preset.id)}
                                                            size={TILE_THUMB}
                                                            thumbnailVersion={thumbnailVersion}
                                                        />
                                                        {/* Fixed-height label row keeps tile height
                                                            deterministic across text engines */}
                                                        <View style={{
                                                            height: TILE_LABEL_H,
                                                            alignSelf: "stretch",
                                                            justifyContent: "center",
                                                            alignItems: "center",
                                                            overflow: "hidden",
                                                        }}>
                                                            <Text
                                                                testID={`dropdown-preset-name-${preset.id}`}
                                                                numberOfLines={1}
                                                                style={{
                                                                    color: isActive
                                                                        ? overlay.omniItemTextHighlighted
                                                                        : overlay.omniItemText,
                                                                    fontSize: 11,
                                                                    fontWeight: isActive ? 500 as const : 400 as const,
                                                                }}
                                                            >
                                                                {preset.name}
                                                            </Text>
                                                        </View>
                                                    </View>
                                                )
                                            })}
                                        </View>
                                    </View>
                                )
                            })}
                        </View>
                    </View>
                    {moreBelow && (
                        <View
                            testID="brush-picker-more-below"
                            style={{
                                position: "absolute",
                                left: 0,
                                right: 0,
                                bottom: 0,
                                height: MORE_BELOW_FADE_H,
                                backgroundGradient: { type: "linear", angle: 90, colors: ["transparent", overlay.toolbarGlassBackground] },
                                pointerEvents: "none",
                            }}
                        />
                    )}
                </View>
            )}

            {/* Search query with no hits */}
            {noMatches && (
                <View style={{ padding: 16, alignItems: "center" }}>
                    <Text
                        testID="brush-picker-no-results"
                        style={{ color: overlay.omniCategoryText, fontSize: 12 }}
                    >
                        {`No brushes match "${searchText.trim()}"`}
                    </Text>
                </View>
            )}

            {/* Empty state. When the doc has brush nodes that simply aren't
                exported yet, nudge toward the Export toggle (export-gated
                picker); otherwise there's genuinely nothing to paint with. */}
            {!hasBrushes && (
                <View style={{ padding: 16, alignItems: "center" }}>
                    <Text
                        testID="brush-dropdown-empty"
                        style={{ color: overlay.omniCategoryText, fontSize: 12 }}
                    >
                        {hasUnexportedBrush
                            ? "Toggle Export on a brush node to paint with it."
                            : "No brushes available"}
                    </Text>
                </View>
            )}
        </View>
    )
}
