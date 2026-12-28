// Composition format (raster size, frame rate): not per-clip, so its own
// panel, exclusive with the TimelineInspector. Every edit flows back through
// the two callbacks; no graph state lives here.

import React, { useEffect, useState } from "react"
import { View, Text, Pressable, TextInput, Icon, stopUnlessContextClick } from "../../components"
import { useColors, useTypography, useSpacing, shadows } from "../../theme"
import { Tooltip } from "../../tooltip"
import type { PointerEvent } from "../../styles"

/** The caller keeps the two panels exclusive: they share one slot. */
export function TimelinePillBadges({ nodeId, settingsOpen, inspectorOpen, onToggle }: {
    nodeId: string
    settingsOpen: boolean
    inspectorOpen: boolean
    onToggle: (which: "settings" | "inspector") => void
}) {
    const colors = useColors()
    const badge = (which: "settings" | "inspector", open: boolean, icon: string, tip: string) => (
        <Tooltip description={tip} testID={`timeline-${which}-tip-${nodeId}`}>
            <Pressable
                testID={`timeline-${which}-badge-${nodeId}`}
                onPress={() => onToggle(which)}
                onPointerDown={stopUnlessContextClick}
                style={{
                    width: 22, height: 22, borderRadius: 4,
                    alignItems: "center", justifyContent: "center",
                    backgroundColor: open ? colors.surfaceHover : "transparent",
                }}
            >
                <Icon name={icon} size={14} color={open ? colors.accent : colors.textSecondary} />
            </Pressable>
        </Tooltip>
    )
    return (
        // Settings = gear, app-wide.
        <View style={{ flexDirection: "row", alignItems: "center", gap: 2 }}>
            {badge("inspector", inspectorOpen, "ui-sliders", "Inspector")}
            {badge("settings", settingsOpen, "ui-gear", "Composition settings")}
        </View>
    )
}

export interface TimelineSettingsPanelProps {
    nodeId: string
    left: number
    top: number
    width: number
    compWidth: number
    compHeight: number
    fps: number
    /** ONE undo entry: width rides interim, height finalizes. */
    onSizeChange: (w: number, h: number) => void
    onFpsChange: (fps: number) => void
}

// A click keeps the tier (short side) and re-derives the long side.
const ASPECTS: Array<{ id: string; label: string; w: number; h: number }> = [
    { id: "16-9", label: "16:9", w: 16, h: 9 },
    { id: "9-16", label: "9:16", w: 9, h: 16 },
    { id: "1-1", label: "1:1", w: 1, h: 1 },
    { id: "4-5", label: "4:5", w: 4, h: 5 },
]
// The SHORT side in px, so "1080p" is 1920x1080 and 1080x1920 alike. A
// click keeps the ratio.
const TIERS = [2160, 1080, 720]
const FPS_CHIPS = [24, 25, 30, 50, 60]

// Encoders want even dimensions; clamp to a sane raster range.
const evenClamp = (n: number) => Math.max(16, Math.min(8192, Math.round(n / 2) * 2))
const clampFps = (n: number) => Math.max(1, Math.min(120, Math.round(n)))

function rasterFor(aw: number, ah: number, shortSide: number): { w: number; h: number } {
    if (aw >= ah) return { w: evenClamp((shortSide * aw) / ah), h: evenClamp(shortSide) }
    return { w: evenClamp(shortSide), h: evenClamp((shortSide * ah) / aw) }
}

export function TimelineSettingsPanel({
    nodeId, left, top, width,
    compWidth, compHeight, fps,
    onSizeChange, onFpsChange,
}: TimelineSettingsPanelProps) {
    const colors = useColors()
    const typo = useTypography()
    const sp = useSpacing()

    // Synced from props by effect: the props lag keystrokes.
    const [wText, setWText] = useState(String(compWidth))
    const [hText, setHText] = useState(String(compHeight))
    const [fpsText, setFpsText] = useState(String(fps))
    useEffect(() => { setWText(String(compWidth)) }, [compWidth])
    useEffect(() => { setHText(String(compHeight)) }, [compHeight])
    useEffect(() => { setFpsText(String(fps)) }, [fps])

    const commitSizeField = (which: "w" | "h", text: string) => {
        const n = parseInt(text, 10)
        if (!Number.isFinite(n) || n <= 0) {
            if (which === "w") setWText(String(compWidth)); else setHText(String(compHeight))
            return
        }
        const v = evenClamp(n)
        if (which === "w") onSizeChange(v, compHeight)
        else onSizeChange(compWidth, v)
    }
    const commitFpsField = (text: string) => {
        const n = parseFloat(text)
        if (!Number.isFinite(n) || n <= 0) { setFpsText(String(fps)); return }
        onFpsChange(clampFps(n))
    }

    const ratio = compWidth / Math.max(1, compHeight)
    const shortSide = Math.min(compWidth, compHeight)

    const chip = (key: string, label: string, active: boolean, onPress: () => void, testID: string) => (
        <Pressable
            key={key}
            testID={testID}
            onPress={onPress}
            style={({ hovered }) => ({
                height: 22, paddingLeft: 8, paddingRight: 8, borderRadius: 4,
                alignItems: "center", justifyContent: "center",
                backgroundColor: active ? colors.accent : (hovered ? colors.surfaceHover : "transparent"),
            })}
        >
            <Text style={{ fontSize: typo.fontSizeXs, fontWeight: "semibold", color: active ? colors.background : colors.text }}>
                {label}
            </Text>
        </Pressable>
    )

    // A bordered wrapper: TextInputStyle has no border props, and
    // focusedBorderColor expands the element.
    const numField = (key: string, value: string, setValue: (t: string) => void, commit: (t: string) => void, fieldWidth: number, testID: string) => (
        <View key={key} style={{ width: fieldWidth, height: 24, borderWidth: 1, borderColor: colors.border, borderRadius: 4, justifyContent: "center" }}>
            <TextInput
                testID={testID}
                value={value}
                onChangeText={setValue}
                onBlur={() => commit(value)}
                onKeyDown={(e) => { if (e.key === "Enter") commit(value) }}
                style={{ height: 22, fontSize: typo.fontSizeSm, textAlign: "center", color: colors.text, backgroundColor: "transparent" }}
            />
        </View>
    )

    return (
        <View
            testID={`timeline-settings-${nodeId}`}
            style={{
                position: "absolute", left, top, width,
                backgroundColor: colors.backgroundSecondary, borderRadius: 6,
                borderWidth: 1, borderColor: colors.border,
                boxShadow: shadows.md,
                paddingLeft: sp.md, paddingRight: sp.md, paddingTop: sp.md, paddingBottom: sp.md, gap: sp.sm,
            }}
            onPointerDown={(e: PointerEvent) => e.stopPropagation()}
        >
            {/* Title + format summary */}
            <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: sp.sm }}>
                <Text style={{ fontSize: typo.fontSizeSm, fontWeight: "semibold", color: colors.text }}>Composition</Text>
                <Text testID={`timeline-settings-summary-${nodeId}`} style={{ fontSize: typo.fontSizeSm, color: colors.textSecondary }}>
                    {`${compWidth}x${compHeight} · ${fps} fps`}
                </Text>
            </View>

            {/* Aspect */}
            <View style={{ flexDirection: "row", gap: sp.xs }}>
                {ASPECTS.map(a => {
                    const active = Math.abs(ratio - a.w / a.h) < 0.005
                    return chip(a.id, a.label, active, () => {
                        const r = rasterFor(a.w, a.h, shortSide)
                        onSizeChange(r.w, r.h)
                    }, `timeline-settings-aspect-${a.id}-${nodeId}`)
                })}
            </View>

            {/* Resolution */}
            <View style={{ flexDirection: "row", gap: sp.xs }}>
                {TIERS.map(t => {
                    const active = shortSide === t
                    return chip(String(t), `${t}p`, active, () => {
                        const r = ratio >= 1
                            ? { w: evenClamp(t * ratio), h: evenClamp(t) }
                            : { w: evenClamp(t), h: evenClamp(t / ratio) }
                        onSizeChange(r.w, r.h)
                    }, `timeline-settings-tier-${t}-${nodeId}`)
                })}
            </View>

            {/* Custom size */}
            <View style={{ flexDirection: "row", alignItems: "center", gap: sp.xs }}>
                <Text style={{ fontSize: typo.fontSizeSm, color: colors.textSecondary }}>W</Text>
                {numField("w", wText, setWText, (t) => commitSizeField("w", t), 56, `timeline-settings-w-${nodeId}`)}
                <Text style={{ fontSize: typo.fontSizeSm, color: colors.textSecondary }}>H</Text>
                {numField("h", hText, setHText, (t) => commitSizeField("h", t), 56, `timeline-settings-h-${nodeId}`)}
                <View style={{ flex: 1 }} />
                <Pressable
                    testID={`timeline-settings-swap-${nodeId}`}
                    onPress={() => onSizeChange(compHeight, compWidth)}
                    style={({ hovered }) => ({
                        height: 22, paddingLeft: 8, paddingRight: 8, borderRadius: 4,
                        alignItems: "center", justifyContent: "center",
                        backgroundColor: hovered ? colors.surfaceHover : "transparent",
                        borderWidth: 1, borderColor: colors.border,
                    })}
                >
                    <Text style={{ fontSize: typo.fontSizeXs, fontWeight: "semibold", color: colors.text }}>Swap</Text>
                </Pressable>
            </View>

            <View style={{ height: 1, backgroundColor: colors.border }} />

            {/* Frame rate */}
            <Text style={{ fontSize: typo.fontSizeSm, fontWeight: "semibold", color: colors.text }}>Frame Rate</Text>
            <View style={{ flexDirection: "row", alignItems: "center", gap: sp.xs }}>
                {FPS_CHIPS.map(f => chip(String(f), String(f), fps === f, () => onFpsChange(f), `timeline-settings-fps-${f}-${nodeId}`))}
                <View style={{ flex: 1 }} />
                {numField("fps", fpsText, setFpsText, commitFpsField, 44, `timeline-settings-fpsinput-${nodeId}`)}
            </View>
        </View>
    )
}
