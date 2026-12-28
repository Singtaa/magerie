// Selected-clip properties. Pure controls: every edit goes back through the
// callbacks the timeline wires into its timelineOps commits.

import React from "react"
import { View, Text, Pressable, Slider } from "../../components"
import { getPortColor } from "../../graph-model"
import { hexAlpha } from "../../utils"
import type { SignalChannelOption } from "../../video"
import { useColors, useTypography, useSpacing, shadows } from "../../theme"
import { formatVideoTime, parseVideoTime } from "../../video"
import { NumberControl } from "../controls"
import type { TimelineClip, ClipFitMode, ClipTransform, SignalBindableParam } from "../../video"
import type { PointerEvent } from "../../styles"
import type { ChangePhase } from "../../utils"

export 
/** Views, not the \u25c6 glyph: its symbol-font fallback inks well below the
 *  SF baseline, so text metrics can't centre it. */
function DiamondPlus({ color }: { color: string }) {
    return (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 3 }}>
            <View style={{ width: 6, height: 6, borderRadius: 1, backgroundColor: color, transform: [{ rotate: "45deg" }] }} />
            <View style={{ width: 7, height: 7 }}>
                <View style={{ position: "absolute", left: 0, top: 3, width: 7, height: 1, backgroundColor: color }} />
                <View style={{ position: "absolute", left: 3, top: 0, width: 1, height: 7, backgroundColor: color }} />
            </View>
        </View>
    )
}

interface TimelineInspectorProps {
    nodeId: string
    /** None: the driven-by affordance is absent (an empty picker is worse than
     *  none). */
    channels?: SignalChannelOption[]
    /** From the executor. */
    drivenValues?: Map<string, number>
    /** A decode is in flight: tells "decoding" from "no signal". */
    decodePending?: boolean
    /** Routed to the timeline's context-menu portal: the Inspector is world-space
     *  chrome, and an inline menu is mispositioned under zoom. */
    onPickDrivenBy?: (param: SignalBindableParam, x: number, y: number) => void
    left: number
    top: number
    width: number
    /** From the LIVE display tracks, so interim edits show at once. */
    clip: TimelineClip | null
    /** "?" when unresolved. */
    sourceLabel?: string
    selectedIsVideo: boolean
    selectedCanDetach: boolean
    selectedHasAudio: boolean
    selectedAudioEnabled: boolean
    selectedHasTransform: boolean
    fit: ClipFitMode
    transform: ClipTransform
    fadeIn: number
    fadeOut: number
    maxFadeIn: number
    maxFadeOut: number
    volume: number
    /** 0 = flat. With points the Volume slider works AT THE PLAYHEAD. */
    volumeRampCount: number
    onAddVolumePoint: () => void
    onClearVolumeRamps: () => void
    /** 0 = static. */
    transformKeyCount: number
    onAddTransformKey: () => void
    onClearTransformKeys: () => void
    /** The filter feeding the clip, while the engine reports its frames late;
     *  undefined hides the hint. */
    renderHintLabel?: string
    onRenderHint: () => void
    /** Null hides the section. */
    transitionSec: number | null
    maxTransitionSec: number
    onTransitionChange: (v: number, phase: ChangePhase) => void
    onTransitionRemove: () => void
    /** A CUSTOM transition graph's label, shown instead of "Dissolve". */
    transitionGraphLabel?: string
    /** `canLoop` false (unknown source length) hides the row. */
    selectedLoop: boolean
    canLoop: boolean
    onToggleLoop: () => void
    onSpeedChange: (v: number, phase: ChangePhase) => void
    onVolumeChange: (v: number, phase: ChangePhase) => void
    onToggleMute: () => void
    onDetachAudio: () => void
    onToggleAudioEnabled: () => void
    onFitChange: (fit: ClipFitMode) => void
    onTransformChange: (field: keyof ClipTransform, v: number, phase: ChangePhase) => void
    onResetTransform: () => void
    onFadeChange: (which: "in" | "out", v: number, phase: ChangePhase) => void
    /** Typed or scrubbed: a move, clamped like the arrow nudge. */
    onStartChange: (v: number, phase: ChangePhase) => void
    /** Typed or scrubbed: the right-edge trim, with its clamps. */
    onDurationChange: (v: number, phase: ChangePhase) => void
}

/** Seconds to the hundredth, as the trim readout shows them. */
const formatSeconds = (v: number) => `${v.toFixed(2)}s`

// One click = one undoable commit.
const SPEED_CHIPS = [0.25, 0.5, 1, 1.5, 2]

export function TimelineInspector({
    nodeId,
    channels,
    drivenValues,
    decodePending,
    onPickDrivenBy, left, top, width,
    clip, sourceLabel,
    selectedIsVideo, selectedCanDetach, selectedHasAudio, selectedAudioEnabled, selectedHasTransform,
    fit, transform, fadeIn, fadeOut, maxFadeIn, maxFadeOut, volume,
    volumeRampCount, onAddVolumePoint, onClearVolumeRamps,
    transformKeyCount, onAddTransformKey, onClearTransformKeys,
    renderHintLabel, onRenderHint,
    transitionSec, maxTransitionSec, onTransitionChange, onTransitionRemove, transitionGraphLabel,
    selectedLoop, canLoop, onToggleLoop,
    onSpeedChange, onVolumeChange, onToggleMute, onDetachAudio, onToggleAudioEnabled,
    onFitChange, onTransformChange, onResetTransform, onFadeChange,
    onStartChange, onDurationChange,
}: TimelineInspectorProps) {
    const colors = useColors()
    const typo = useTypography()
    const sp = useSpacing()

    const sliderRow = (label: string, key: string, value: number, display: string, min: number, max: number, step: number,
                       onDrag: (v: number, phase: ChangePhase) => void, param?: SignalBindableParam) => {
        const drivenBy = param ? drivenLabel(param) : undefined
        // Only a drivable field on a timeline that HAS channels.
        const pickable = !!param && !!onPickDrivenBy && ((channels?.length ?? 0) > 0 || !!drivenBy)
        const drivenNow = drivenBy ? drivenValues?.get(drivenBy) : undefined
        // A channel with no values isn't driving anything; naming it alone
        // would claim something that isn't happening. A decode in flight is a
        // WAIT; a clip that produced nothing is a problem to act on, so the
        // two read differently.
        const drivenText = drivenBy && drivenNow === undefined
            ? `${drivenBy} (${decodePending ? "decoding" : "no signal"})`
            : drivenBy
        return (
        <View key={key}>
            <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", height: 20 }}>
                <Text style={{ fontSize: typo.fontSizeSm, color: colors.textSecondary }}>{label}</Text>
                {/* A signal-bound field says WHAT DRIVES IT instead of showing a
                    value the next execute overwrites (docs/signal-design.md).
                    Bound or not, when there are channels the value is the
                    button that picks one - which is the whole "driven by" UX. */}
                {pickable ? (
                    <Pressable
                        testID={`timeline-inspector-${key}driven-${nodeId}`}
                        onPointerDown={(e: PointerEvent) => { e.stopPropagation(); onPickDrivenBy!(param!, e.x, e.y) }}
                        style={({ hovered }) => ({
                            height: 18, paddingLeft: 6, paddingRight: 6, borderRadius: 4,
                            alignItems: "center", justifyContent: "center",
                            backgroundColor: drivenBy ? hexAlpha(getPortColor("signal"), 0.18)
                                : (hovered ? colors.surfaceHover : "transparent"),
                            borderWidth: 1,
                            borderColor: drivenBy ? hexAlpha(getPortColor("signal"), 0.5) : colors.border,
                        })}
                    >
                        <Text testID={`timeline-inspector-${key}value-${nodeId}`} style={{ fontSize: typo.fontSizeSm, color: drivenBy ? colors.text : colors.textSecondary }}>{drivenText ?? display}</Text>
                    </Pressable>
                ) : (
                    <Text testID={`timeline-inspector-${key}value-${nodeId}`} style={{ fontSize: typo.fontSizeSm, color: drivenBy ? colors.textSecondary : colors.text }}>{drivenText ?? display}</Text>
                )}
            </View>
            {/* A DRIVEN field shows what the channel is doing at the playhead,
                not the static value it is ignoring. The dimmed slider that used
                to sit here read 1.00 under a bound opacity while the graphic
                was being driven to zero - a number that is not what is on
                screen, directly under a chip saying the field is driven, which
                is how a working binding read as broken. */}
            {drivenBy ? (
                <View testID={`timeline-inspector-${key}-${nodeId}`} style={{ height: 20, justifyContent: "center" }}>
                    <Text testID={`timeline-inspector-${key}now-${nodeId}`}
                        style={{ fontSize: typo.fontSizeSm, color: colors.textSecondary }}>
                        {drivenNow === undefined ? "-" : drivenNow.toFixed(2)}
                    </Text>
                </View>
            ) : (
                <View testID={`timeline-inspector-${key}-${nodeId}`}>
                    <Slider value={value} min={min} max={max} step={step}
                        onChange={(v) => onDrag(v as number, "live")}
                        onChangeEnd={(v) => onDrag(v as number, "commit")} />
                </View>
            )}
        </View>
        )
    }
    /** Read-only, not live-but-overwritten: accepting a drag the executor
     *  discards is the dishonest option. */
    const drivenLabel = (param: SignalBindableParam): string | undefined =>
        clip?.signalBindings?.find(x => x.param === param)?.channel
    const inspectorRow = (label: string, value: string, key: string) => (
        <View key={key} style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", height: 24, gap: sp.sm }}>
            <Text style={{ fontSize: typo.fontSizeSm, color: colors.textSecondary }}>{label}</Text>
            <Text testID={`timeline-inspector-${key}-${nodeId}`} style={{ fontSize: typo.fontSizeSm, color: colors.text }}>{value}</Text>
        </View>
    )

    return (
        <View
            testID={`timeline-inspector-${nodeId}`}
            style={{
                position: "absolute", left, top, width,
                backgroundColor: colors.backgroundSecondary, borderRadius: 6,
                borderWidth: 1, borderColor: colors.border,
                boxShadow: shadows.md,
                paddingLeft: sp.md, paddingRight: sp.md, paddingTop: sp.md, paddingBottom: sp.md, gap: sp.sm,
            }}
            onPointerDown={(e: PointerEvent) => e.stopPropagation()}
        >
            {!clip ? (
                <Text testID={`timeline-inspector-empty-${nodeId}`} style={{ fontSize: typo.fontSizeSm, color: colors.textSecondary, textAlign: "center" }}>
                    Select a clip
                </Text>
            ) : (
                <>
                    {/* Header: source label + clip duration */}
                    <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: sp.sm }}>
                        <Text testID={`timeline-inspector-source-${nodeId}`} style={{ flexShrink: 1, fontSize: typo.fontSizeSm, fontWeight: "semibold", color: colors.text }} numberOfLines={1}>
                            {sourceLabel ?? "?"}
                        </Text>
                        <Text style={{ fontSize: typo.fontSizeSm, color: colors.textSecondary }}>
                            {formatVideoTime(clip.duration)}
                        </Text>
                    </View>
                    {/* Detach Audio (#419 V1e): splits an INDEPENDENT audio clip
                        onto a new track below (no linked pairing). */}
                    {selectedCanDetach && (
                        <View style={{ flexDirection: "row", justifyContent: "flex-end", alignItems: "center" }}>
                            <Pressable
                                testID={`timeline-inspector-detach-${nodeId}`}
                                onPress={onDetachAudio}
                                style={({ hovered }) => ({
                                    height: 22, paddingLeft: 8, paddingRight: 8, borderRadius: 4,
                                    alignItems: "center", justifyContent: "center",
                                    backgroundColor: hovered ? colors.surfaceHover : "transparent",
                                    borderWidth: 1, borderColor: colors.border,
                                })}
                            >
                                <Text style={{ fontSize: typo.fontSizeXs, fontWeight: "semibold", color: colors.text }}>Detach Audio</Text>
                            </Pressable>
                        </View>
                    )}
                    {/* Speed: label + live value, slider, quick chips. A held
                        clip (speed 0: a still, video/still.ts) has no rate. */}
                    {clip.speed > 0 && (<>
                    <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
                        <Text style={{ fontSize: typo.fontSizeSm, color: colors.textSecondary }}>Speed</Text>
                        <Text testID={`timeline-inspector-speedvalue-${nodeId}`} style={{ fontSize: typo.fontSizeSm, color: colors.text }}>
                            {`${clip.speed.toFixed(2)}x`}
                        </Text>
                    </View>
                    <View testID={`timeline-inspector-speed-${nodeId}`}>
                        <Slider
                            value={clip.speed}
                            min={0.25}
                            max={4}
                            step={0.05}
                            onChange={(v) => onSpeedChange(v as number, "live")}
                            onChangeEnd={(v) => onSpeedChange(v as number, "commit")}
                        />
                    </View>
                    <View style={{ flexDirection: "row", gap: sp.xs }}>
                        {SPEED_CHIPS.map(v => {
                            const active = Math.abs(clip.speed - v) < 1e-6
                            return (
                                <Pressable
                                    key={v}
                                    testID={`timeline-inspector-chip-${v}-${nodeId}`}
                                    onPress={() => onSpeedChange(v, "commit")}
                                    style={({ hovered }) => ({
                                        height: 22, paddingLeft: 8, paddingRight: 8, borderRadius: 4,
                                        alignItems: "center", justifyContent: "center",
                                        backgroundColor: active ? colors.accent : (hovered ? colors.surfaceHover : "transparent"),
                                    })}
                                >
                                    <Text testID={`timeline-inspector-chiplabel-${v}-${nodeId}`} style={{ fontSize: typo.fontSizeXs, fontWeight: "semibold", color: active ? colors.background : colors.text }}>
                                        {`${v}x`}
                                    </Text>
                                </Pressable>
                            )
                        })}
                    </View>
                    </>)}
                    {/* Loop (#477): the source wraps, so the right-edge trim
                        extends to any length. Hidden for unknown-length
                        sources. */}
                    {canLoop && (
                        <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
                            <Text style={{ fontSize: typo.fontSizeSm, color: colors.textSecondary }}>Loop</Text>
                            <Pressable
                                testID={`timeline-inspector-loop-${nodeId}`}
                                onPress={onToggleLoop}
                                style={({ hovered }) => ({
                                    height: 22, paddingLeft: 8, paddingRight: 8, borderRadius: 4,
                                    alignItems: "center", justifyContent: "center",
                                    backgroundColor: selectedLoop ? colors.accent : (hovered ? colors.surfaceHover : "transparent"),
                                    borderWidth: 1, borderColor: selectedLoop ? colors.accent : colors.border,
                                })}
                            >
                                <Text style={{ fontSize: typo.fontSizeXs, fontWeight: "semibold", color: selectedLoop ? colors.background : colors.text }}>
                                    {selectedLoop ? "On" : "Off"}
                                </Text>
                            </Pressable>
                        </View>
                    )}
                    {/* Transform section (#419 V1): video-kind clips only. */}
                    {selectedIsVideo && (
                        <>
                            <View style={{ height: 1, backgroundColor: colors.border }} />
                            <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
                                <Text style={{ fontSize: typo.fontSizeSm, fontWeight: "semibold", color: colors.text }}>
                                    {transformKeyCount > 0 ? "Transform (at playhead)" : "Transform"}
                                </Text>
                                <View style={{ flexDirection: "row", alignItems: "center", gap: sp.xs }}>
                                <Pressable
                                    testID={`timeline-inspector-tkey-${nodeId}`}
                                    onPress={onAddTransformKey}
                                    style={({ hovered }) => ({
                                        height: 20, paddingLeft: 6, paddingRight: 6, borderRadius: 4,
                                        alignItems: "center", justifyContent: "center",
                                        backgroundColor: hovered ? colors.surfaceHover : "transparent",
                                        borderWidth: 1, borderColor: colors.border,
                                    })}
                                >
                                    <View testID={`timeline-inspector-tkey-glyph-${nodeId}`}><DiamondPlus color={colors.text} /></View>
                                </Pressable>
                                {transformKeyCount > 0 && (
                                    <Pressable
                                        testID={`timeline-inspector-tkeyclear-${nodeId}`}
                                        onPress={onClearTransformKeys}
                                        style={({ hovered }) => ({ height: 20, paddingLeft: 6, paddingRight: 6, borderRadius: 4, alignItems: "center", justifyContent: "center", backgroundColor: hovered ? colors.surfaceHover : "transparent" })}
                                    >
                                        <Text style={{ fontSize: typo.fontSizeXs, color: colors.textSecondary }}>{`${transformKeyCount} keys \u00b7 Clear`}</Text>
                                    </Pressable>
                                )}
                                {selectedHasTransform && transformKeyCount === 0 && (
                                    <Pressable
                                        testID={`timeline-inspector-transform-reset-${nodeId}`}
                                        onPress={onResetTransform}
                                        style={({ hovered }) => ({ height: 20, paddingLeft: 6, paddingRight: 6, borderRadius: 4, alignItems: "center", justifyContent: "center", backgroundColor: hovered ? colors.surfaceHover : "transparent" })}
                                    >
                                        <Text style={{ fontSize: typo.fontSizeXs, color: colors.textSecondary }}>Reset</Text>
                                    </Pressable>
                                )}
                                </View>
                            </View>
                            <View style={{ flexDirection: "row", gap: sp.xs }}>
                                {(([["fit", "Fit"], ["fill", "Fill"], ["stretch", "Stretch"], ["source", "Source"]]) as [ClipFitMode, string][]).map(([mode, label]) => {
                                    const active = fit === mode
                                    return (
                                        <Pressable
                                            key={mode}
                                            testID={`timeline-inspector-fit-${mode}-${nodeId}`}
                                            onPress={() => onFitChange(mode)}
                                            style={({ hovered }) => ({ height: 22, paddingLeft: 8, paddingRight: 8, borderRadius: 4, alignItems: "center", justifyContent: "center", backgroundColor: active ? colors.accent : (hovered ? colors.surfaceHover : "transparent") })}
                                        >
                                            <Text style={{ fontSize: typo.fontSizeXs, fontWeight: "semibold", color: active ? colors.background : colors.text }}>{label}</Text>
                                        </Pressable>
                                    )
                                })}
                            </View>
                            {sliderRow("X", "tx", transform.x ?? 0, `${Math.round((transform.x ?? 0) * 100)}%`, -1, 1, 0.01, (v, phase) => onTransformChange("x", v, phase), "x")}
                            {sliderRow("Y", "ty", transform.y ?? 0, `${Math.round((transform.y ?? 0) * 100)}%`, -1, 1, 0.01, (v, phase) => onTransformChange("y", v, phase), "y")}
                            {sliderRow("Scale", "scale", transform.scale ?? 1, `${Math.round((transform.scale ?? 1) * 100)}%`, 0.1, 3, 0.01, (v, phase) => onTransformChange("scale", v, phase), "scale")}
                            {sliderRow("Rotation", "rotation", transform.rotation ?? 0, `${Math.round(transform.rotation ?? 0)} deg`, -180, 180, 1, (v, phase) => onTransformChange("rotation", v, phase), "rotation")}
                            {sliderRow("Opacity", "opacity", transform.opacity ?? 1, `${Math.round((transform.opacity ?? 1) * 100)}%`, 0, 1, 0.01, (v, phase) => onTransformChange("opacity", v, phase), "opacity")}
                        </>
                    )}
                    {renderHintLabel !== undefined && (
                        <Pressable
                            testID={`timeline-inspector-render-hint-${nodeId}`}
                            onPress={onRenderHint}
                            style={{ height: 22, paddingLeft: 8, paddingRight: 8, borderRadius: 4, justifyContent: "center", backgroundColor: colors.warning }}
                        >
                            <Text testID={`timeline-inspector-render-hint-text-${nodeId}`} numberOfLines={1} style={{ fontSize: typo.fontSizeXs, color: colors.background, textBoxTrim: "none" }}>
                                {`Can't keep up: Render ${renderHintLabel}`}
                            </Text>
                        </Pressable>
                    )}
                    {/* Junction transition (#446, custom graphs #456): shown only
                        when this clip's OUT edge carries one. Custom graphs show
                        their board label in place of "Dissolve". */}
                    {transitionSec !== null && (
                        <>
                            <View style={{ height: 1, backgroundColor: colors.border }} />
                            <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
                                <Text testID={`timeline-inspector-transition-title-${nodeId}`} numberOfLines={1} style={{ flexShrink: 1, fontSize: typo.fontSizeSm, fontWeight: "semibold", color: colors.text }}>{transitionGraphLabel ?? "Dissolve"}</Text>
                                <Pressable
                                    testID={`timeline-inspector-transition-remove-${nodeId}`}
                                    onPress={onTransitionRemove}
                                    style={({ hovered }) => ({ height: 20, paddingLeft: 6, paddingRight: 6, borderRadius: 4, alignItems: "center", justifyContent: "center", backgroundColor: hovered ? colors.surfaceHover : "transparent" })}
                                >
                                    <Text style={{ fontSize: typo.fontSizeXs, color: colors.textSecondary }}>Remove</Text>
                                </Pressable>
                            </View>
                            {sliderRow("Duration", "transition", transitionSec, `${transitionSec.toFixed(2)}s`,
                                0.1, Math.max(0.1, maxTransitionSec), 0.05, onTransitionChange)}
                        </>
                    )}
                    {/* Fade section (#419 V1): all clips (linked pairs mirror via the op). */}
                    <View style={{ height: 1, backgroundColor: colors.border }} />
                    <Text style={{ fontSize: typo.fontSizeSm, fontWeight: "semibold", color: colors.text }}>Fades</Text>
                    {sliderRow("Fade In", "fadein", fadeIn, `${fadeIn.toFixed(2)}s`, 0, Math.max(0.01, maxFadeIn), 0.05, (v, phase) => onFadeChange("in", v, phase))}
                    {sliderRow("Fade Out", "fadeout", fadeOut, `${fadeOut.toFixed(2)}s`, 0, Math.max(0.01, maxFadeOut), 0.05, (v, phase) => onFadeChange("out", v, phase))}
                    {/* Audio section: volume + mute, for clips with audio */}
                    {selectedHasAudio && (
                        <>
                            <View style={{ height: 1, backgroundColor: colors.border }} />
                            {/* Video clip: an Audio on/off toggle for its embedded audio. */}
                            {selectedIsVideo && (
                                <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
                                    <Text style={{ fontSize: typo.fontSizeSm, color: colors.textSecondary }}>Audio</Text>
                                    <Pressable
                                        testID={`timeline-inspector-audiotoggle-${nodeId}`}
                                        onPress={onToggleAudioEnabled}
                                        style={({ hovered }) => ({
                                            height: 22, paddingLeft: 8, paddingRight: 8, borderRadius: 4,
                                            alignItems: "center", justifyContent: "center",
                                            backgroundColor: selectedAudioEnabled ? colors.accent : (hovered ? colors.surfaceHover : "transparent"),
                                            borderWidth: 1, borderColor: selectedAudioEnabled ? colors.accent : colors.border,
                                        })}
                                    >
                                        <Text style={{ fontSize: typo.fontSizeXs, fontWeight: "semibold", color: selectedAudioEnabled ? colors.background : colors.text }}>
                                            {selectedAudioEnabled ? "On" : "Off"}
                                        </Text>
                                    </Pressable>
                                </View>
                            )}
                            <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: sp.xs }}>
                                <Text style={{ fontSize: typo.fontSizeSm, color: colors.textSecondary }}>
                                    {volumeRampCount > 0 ? "Volume (at playhead)" : "Volume"}
                                </Text>
                                <View style={{ flexDirection: "row", alignItems: "center", gap: sp.xs }}>
                                    {/* Pin the envelope's value at the playhead (#448): the
                                        arming gesture - after the first point, the slider
                                        writes at the playhead. */}
                                    <Pressable
                                        testID={`timeline-inspector-volpoint-${nodeId}`}
                                        onPress={onAddVolumePoint}
                                        style={({ hovered }) => ({
                                            height: 20, paddingLeft: 6, paddingRight: 6, borderRadius: 4,
                                            alignItems: "center", justifyContent: "center",
                                            backgroundColor: hovered ? colors.surfaceHover : "transparent",
                                            borderWidth: 1, borderColor: colors.border,
                                        })}
                                    >
                                        <View testID={`timeline-inspector-volpoint-glyph-${nodeId}`}><DiamondPlus color={colors.text} /></View>
                                    </Pressable>
                                    {volumeRampCount > 0 && (
                                        <Pressable
                                            testID={`timeline-inspector-volclear-${nodeId}`}
                                            onPress={onClearVolumeRamps}
                                            style={({ hovered }) => ({ height: 20, paddingLeft: 6, paddingRight: 6, borderRadius: 4, alignItems: "center", justifyContent: "center", backgroundColor: hovered ? colors.surfaceHover : "transparent" })}
                                        >
                                            <Text style={{ fontSize: typo.fontSizeXs, color: colors.textSecondary }}>{`${volumeRampCount} pts \u00b7 Clear`}</Text>
                                        </Pressable>
                                    )}
                                    <Text testID={`timeline-inspector-volumevalue-${nodeId}`} style={{ fontSize: typo.fontSizeSm, color: colors.text }}>
                                        {`${Math.round(volume * 100)}%`}
                                    </Text>
                                </View>
                            </View>
                            <View testID={`timeline-inspector-volume-${nodeId}`}>
                                <Slider
                                    value={volume}
                                    min={0}
                                    max={2}
                                    step={0.05}
                                    onChange={(v) => onVolumeChange(v as number, "live")}
                                    onChangeEnd={(v) => onVolumeChange(v as number, "commit")}
                                />
                            </View>
                            <Pressable
                                testID={`timeline-inspector-mute-${nodeId}`}
                                onPress={onToggleMute}
                                style={({ hovered }) => ({
                                    height: 22, paddingLeft: 8, paddingRight: 8, borderRadius: 4,
                                    alignSelf: "flex-start", alignItems: "center", justifyContent: "center",
                                    backgroundColor: clip.muted ? colors.accent : (hovered ? colors.surfaceHover : "transparent"),
                                })}
                            >
                                <Text style={{ fontSize: typo.fontSizeXs, fontWeight: "semibold", color: clip.muted ? colors.background : colors.text }}>
                                    Mute
                                </Text>
                            </Pressable>
                        </>
                    )}
                    <View style={{ height: 1, backgroundColor: colors.border }} />
                    {/* Click to type an exact time, or drag to scrub. */}
                    <NumberControl label="Start" value={clip.timelineStart} min={0} step={0.01}
                        formatValue={formatSeconds} parseValue={parseVideoTime}
                        size="sm" valueTestID={`timeline-inspector-start-${nodeId}`}
                        onChange={(v, phase) => onStartChange(v, phase ?? "commit")} />
                    <NumberControl label="Duration" value={clip.duration} min={0.01} step={0.01}
                        formatValue={formatSeconds} parseValue={parseVideoTime}
                        size="sm" valueTestID={`timeline-inspector-duration-${nodeId}`}
                        onChange={(v, phase) => onDurationChange(v, phase ?? "commit")} />
                    {inspectorRow("Source In", formatVideoTime(clip.sourceIn), "sourcein")}
                </>
            )}
        </View>
    )
}
