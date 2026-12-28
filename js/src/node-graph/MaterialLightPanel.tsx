// Material Preview light controls: the gear badge (as Image, Timeline,
// Flipbook) and a panel with a LIGHT DOME, Strength and Ambient. The params
// are degrees; the dome works in radians inside. Angle about the centre is the
// azimuth, distance from it the elevation (centre straight-on, rim grazing):
// the projection Photoshop's Lighting Effects and normal-map tools use, since
// a hemisphere of directions maps onto a disc exactly once. Elevation is
// clamped to [0, pi/2]: below 0 the shader's max(N.L, 0) floors nearly every
// pixel to ambient.

import React, { memo, useRef, useState } from "react"
import { View, Text, Pressable, Icon, NodeSliderRow, stopUnlessContextClick } from "../components"
import { screenRectOf } from "./screenRect"
import { useColors, useTypography, useSpacing, shadows } from "../theme"
import { Tooltip } from "../tooltip"
import type { PointerEvent } from "../styles"
import type { ChangePhase } from "../utils"

/** Mirrors js/src/nodes/materialPreview/definition.ts (radians; the params
 *  hold 135 and 45 degrees). */
export const DEFAULT_LIGHT_ANGLE = (3 * Math.PI) / 4
export const DEFAULT_LIGHT_ELEVATION = Math.PI / 4
export const DEFAULT_LIGHT_STRENGTH = 1
export const DEFAULT_AMBIENT = 0.15

const RAD2DEG = 180 / Math.PI
/** The params are degrees, the dome radians. */
export const toDegrees = (rad: number) => rad * RAD2DEG
export const toRadians = (deg: number) => deg / RAD2DEG

/** Straight-on. The rim of the dome is 0 (grazing). */
export const ELEVATION_MAX = Math.PI / 2

const DOME_SIZE = 132
const DOME_R = DOME_SIZE / 2
const HANDLE = 14

export const clampElevation = (e: number) => Math.max(0, Math.min(ELEVATION_MAX, e))

/** Light direction -> handle offset from the dome centre, in px.
 *  Screen Y is down, so the sine is negated: angle 3pi/4 (the default) puts
 *  the handle up and to the left, which is where its highlight appears. */
export function lightToDomeOffset(angle: number, elevation: number, radius = DOME_R): { x: number; y: number } {
    const r = (1 - clampElevation(elevation) / ELEVATION_MAX) * radius
    return { x: Math.cos(angle) * r, y: -Math.sin(angle) * r }
}

/** Handle offset from the dome centre -> light direction. Inverse of the above;
 *  offsets past the rim clamp to grazing rather than wrapping. */
export function domeOffsetToLight(dx: number, dy: number, radius = DOME_R): { angle: number; elevation: number } {
    const dist = Math.hypot(dx, dy)
    // Dead centre has no azimuth: the default angle, not 0.
    const angle = dist < 0.001 ? DEFAULT_LIGHT_ANGLE : Math.atan2(-dy, dx)
    const elevation = (1 - Math.min(1, dist / radius)) * ELEVATION_MAX
    return { angle, elevation }
}

const deg = (rad: number) => Math.round(((rad * 180) / Math.PI + 360) % 360)

/** Four 5px ticks just inside the rim, marking the cardinal azimuths. */
const TICK = 5
const AXIS_TICKS = [
    { k: "e", x: DOME_R - TICK - 2, y: 0, w: TICK, h: 1 },
    { k: "w", x: -(DOME_R - TICK - 2), y: 0, w: TICK, h: 1 },
    { k: "n", x: 0, y: -(DOME_R - TICK - 2), w: 1, h: TICK },
    { k: "s", x: 0, y: DOME_R - TICK - 2, w: 1, h: TICK },
]

export const MaterialLightBadge = memo(function MaterialLightBadge({
    nodeId, open, onToggle,
}: { nodeId: string; open: boolean; onToggle: (nodeId: string) => void }) {
    const colors = useColors()
    return (
        <View style={{ flexDirection: "row", alignItems: "center" }}>
            <Tooltip
                title="Light settings"
                description="Aim the preview light"
                details="Shift+Alt+drag on the preview aims it directly."
                testID={`material-light-badge-tip-${nodeId}`}
            >
                <Pressable
                    testID={`material-light-badge-${nodeId}`}
                    onPress={() => onToggle(nodeId)}
                    onPointerDown={stopUnlessContextClick}
                    style={{
                        width: 22, height: 22, borderRadius: 4,
                        alignItems: "center", justifyContent: "center",
                        backgroundColor: open ? colors.surfaceHover : "transparent",
                    }}
                >
                    <Icon name="ui-gear" size={14} color={open ? colors.accent : colors.textSecondary} />
                </Pressable>
            </Tooltip>
        </View>
    )
})

interface DomeProps {
    nodeId: string
    angle: number
    elevation: number
    onChange: (angle: number, elevation: number, phase: ChangePhase) => void
}

const LightDome = memo(function LightDome({ nodeId, angle, elevation, onChange }: DomeProps) {
    const colors = useColors()
    // Live offset while dragging: interim writes never reach props
    // so the handle renders from local state or it
    // would freeze and jump on release.
    const [live, setLive] = useState<{ angle: number; elevation: number } | null>(null)
    // For the handlers: onLostPointerCapture fires outside React's flow, where
    // the closed-over state can be a move behind.
    const liveRef = useRef<{ angle: number; elevation: number } | null>(null)
    const draggingRef = useRef(false)
    // containerX/Y are SCREEN px, DOME_R is layout: at 2x zoom the dome is 264
    // screen px wide and a 66px radius would saturate elevation. The live
    // screen radius is captured at pointer-down (zoom can't change mid-drag).
    const screenRadiusRef = useRef(DOME_R)

    const shown = live ?? { angle, elevation }
    const off = lightToDomeOffset(shown.angle, shown.elevation)

    const apply = (e: PointerEvent, phase: ChangePhase) => {
        const r = screenRadiusRef.current
        const dx = (e.containerX ?? 0) - r
        const dy = (e.containerY ?? 0) - r
        // Radius passed explicitly so the ratio is computed in the same space
        // as the offset; the returned angle/elevation are space-independent.
        const next = domeOffsetToLight(dx, dy, r)
        liveRef.current = next
        setLive(next)
        onChange(next.angle, next.elevation, phase)
        return next
    }

    const captureScreenRadius = () => {
        const rect = screenRectOf(`material-light-dome-${nodeId}`)
        screenRadiusRef.current = rect.width > 0 ? rect.width / 2 : DOME_R
    }

    return (
        <View style={{ alignItems: "center" }}>
            <View
                testID={`material-light-dome-${nodeId}`}
                style={{
                    width: DOME_SIZE,
                    height: DOME_SIZE,
                    borderRadius: DOME_R,
                    borderWidth: 1,
                    borderColor: colors.border,
                    // Shaded so it reads as a lit hemisphere: bright toward the
                    // handle's side of the sphere, falling off to the rim.
                    backgroundGradient: {
                        type: "radial",
                        centerX: 0.5 + (off.x / DOME_SIZE) * 0.85,
                        centerY: 0.5 + (off.y / DOME_SIZE) * 0.85,
                        colors: [colors.surfaceHover, colors.background],
                    },
                    cursor: "pointer",
                }}
                onPointerDown={(e: PointerEvent) => {
                    e.stopPropagation()
                    e.currentTarget?.setPointerCapture?.()
                    draggingRef.current = true
                    captureScreenRadius()
                    apply(e, "live")
                }}
                onPointerMove={(e: PointerEvent) => {
                    if (!draggingRef.current) return
                    e.stopPropagation()
                    apply(e, "live")
                }}
                onPointerUp={(e: PointerEvent) => {
                    if (!draggingRef.current) return
                    e.stopPropagation()
                    draggingRef.current = false
                    // Commit the LIVE value, never the prop - the prop is still
                    // pre-gesture because every write so far was interim.
                    const final = apply(e, "commit")
                    onChange(final.angle, final.elevation, "commit")
                    liveRef.current = null
                    setLive(null)
                }}
                onLostPointerCapture={() => {
                    if (!draggingRef.current) return
                    draggingRef.current = false
                    const f = liveRef.current
                    if (f) onChange(f.angle, f.elevation, "commit")
                    liveRef.current = null
                    setLive(null)
                }}
            >
                {/* 45-degree ring: a landmark between straight-on (centre)
                    and grazing (rim), so the elevation readout has something
                    to read against. */}
                <View style={{
                    position: "absolute",
                    left: DOME_R / 2, top: DOME_R / 2,
                    width: DOME_R, height: DOME_R,
                    borderRadius: DOME_R / 2,
                    borderWidth: 1,
                    borderColor: colors.border,
                    opacity: 0.5,
                    pointerEvents: "none",
                }} />
                {/* Axis ticks. Without them the disc has no "up", and a user
                    cannot tell an up-left light from a down-left one without
                    dragging to find out. */}
                {AXIS_TICKS.map(t => (
                    <View
                        key={t.k}
                        style={{
                            position: "absolute",
                            left: DOME_R + t.x - t.w / 2,
                            top: DOME_R + t.y - t.h / 2,
                            width: t.w, height: t.h,
                            backgroundColor: colors.border,
                            opacity: 0.7,
                            pointerEvents: "none",
                        }}
                    />
                ))}
                {/* Handle. Glow makes it read as the source rather than a dot. */}
                <View
                    testID={`material-light-handle-${nodeId}`}
                    style={{
                        position: "absolute",
                        left: DOME_R + off.x - HANDLE / 2,
                        top: DOME_R + off.y - HANDLE / 2,
                        width: HANDLE, height: HANDLE,
                        borderRadius: HANDLE / 2,
                        backgroundColor: colors.accent,
                        glow: { radius: 10, color: colors.accent },
                        alignItems: "center",
                        justifyContent: "center",
                        pointerEvents: "none",
                    }}
                >
                    {/* Hot core: reads as a light source rather than a plain
                        UI dot, and survives the accent colour changing. */}
                    <View style={{
                        width: HANDLE / 2.6, height: HANDLE / 2.6,
                        borderRadius: HANDLE / 5.2,
                        backgroundColor: colors.text,
                        opacity: 0.9,
                        pointerEvents: "none",
                    }} />
                </View>
            </View>
        </View>
    )
})

export interface MaterialLightPanelProps {
    nodeId: string
    left: number
    top: number
    width: number
    /** Radians, as the dome draws them (the params are degrees). */
    angle: number
    elevation: number
    strength: number
    ambient: number
    /** Matches handleParamChange: one key per call. */
    onParamChange: (nodeId: string, key: string, value: unknown, phase?: ChangePhase) => void
    /** Reset: the node's resetLight button, so the four params come back
     *  in one undo step (useGraphPipelineSync writes them). */
    onReset: () => void
}

export const MaterialLightPanel = memo(function MaterialLightPanel({
    nodeId, left, top, width, angle, elevation, strength, ambient, onParamChange, onReset,
}: MaterialLightPanelProps) {
    const colors = useColors()
    const typo = useTypography()
    const sp = useSpacing()

    // Degrees into the params, as the old Material Light's sliders wrote
    // them; the azimuth wraps into [0, 360).
    const commit = (a: number, e: number, phase: ChangePhase) => {
        onParamChange(nodeId, "lightAngle", (toDegrees(a) % 360 + 360) % 360, phase)
        onParamChange(nodeId, "lightElevation", toDegrees(clampElevation(e)), phase)
    }

    const readout = (label: string, value: string, testID: string) => (
        <View style={{ flexDirection: "row", alignItems: "center", gap: sp.xs }}>
            <Text style={{ fontSize: typo.fontSizeSm, color: colors.textSecondary }}>{label}</Text>
            <Text testID={testID} style={{ fontSize: typo.fontSizeSm, color: colors.text, fontWeight: "medium" }}>
                {value}
            </Text>
        </View>
    )

    return (
        <View
            testID={`material-light-panel-${nodeId}`}
            style={{
                position: "absolute", left, top, width,
                backgroundColor: colors.backgroundSecondary,
                borderRadius: 6,
                borderWidth: 1,
                borderColor: colors.border,
                boxShadow: shadows.md,
                paddingLeft: sp.md, paddingRight: sp.md, paddingTop: sp.md, paddingBottom: sp.md,
                gap: sp.sm,
            }}
            onPointerDown={(e: PointerEvent) => e.stopPropagation()}
        >
            <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
                <Text style={{ fontSize: typo.fontSizeSm, fontWeight: "semibold", color: colors.text }}>Light</Text>
                <Tooltip description="Back to the default key light" testID={`material-light-reset-tip-${nodeId}`}>
                    <Pressable
                        testID={`material-light-reset-${nodeId}`}
                        onPress={onReset}
                        style={{
                            height: 22, paddingLeft: 8, paddingRight: 8, borderRadius: 4,
                            alignItems: "center", justifyContent: "center",
                            borderWidth: 1, borderColor: colors.border,
                        }}
                    >
                        <Text style={{ fontSize: typo.fontSizeSm, color: colors.textSecondary }}>Reset</Text>
                    </Pressable>
                </Tooltip>
            </View>

            <LightDome
                nodeId={nodeId}
                angle={angle}
                elevation={elevation}
                onChange={(a, e, phase) => commit(a, e, phase)}
            />

            <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
                {readout("Azimuth", `${deg(angle)}°`, `material-light-azimuth-${nodeId}`)}
                {readout("Elevation", `${deg(clampElevation(elevation))}°`, `material-light-elevation-${nodeId}`)}
            </View>

            <NodeSliderRow
                label="Strength"
                value={strength}
                min={0}
                max={2}
                step={0.01}
                tooltip={{ title: "Strength", description: "How bright the light is: 1 is neutral, 2 doubles it." }}
                valueTestID={`material-light-strength-value-${nodeId}`}
                trackTestID={`material-light-strength-${nodeId}`}
                onChange={(v, phase) => onParamChange(nodeId, "lightStrength", v, phase ?? "commit")}
            />
            <NodeSliderRow
                label="Ambient"
                value={ambient}
                min={0}
                max={1}
                step={0.01}
                tooltip={{ title: "Ambient", description: "Fill light on the shadow side: 0 leaves it black." }}
                valueTestID={`material-light-ambient-value-${nodeId}`}
                trackTestID={`material-light-ambient-${nodeId}`}
                onChange={(v, phase) => onParamChange(nodeId, "ambient", v, phase ?? "commit")}
            />
        </View>
    )
})
