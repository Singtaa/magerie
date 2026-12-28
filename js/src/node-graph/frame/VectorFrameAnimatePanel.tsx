// A Frame animates as STATES (captured arrangements, sprung between) or
// KEYFRAMES (a timeline with per-channel keys; Lottie). Exclusive, but both
// blocks stay in the params, so a converted Frame can flip back.
//
// The mode is picked once (choice cards), then only the body shows; the
// switch is a low-emphasis row at the bottom, rendered only when legal and
// replaced by the reason when not, so nothing offered is ever refused.
// States -> Keyframes with states offers Convert or Start empty; Keyframes ->
// States with keys and no states is impossible
// (docs/frame-keyframes-design.md § 3.1).

import React, { memo, useCallback, useState } from "react"
import { View, Text, Pressable, Icon, BodyText } from "../../components"
import { useColors } from "../../theme"
import { Tooltip } from "../../tooltip"
import { NumberControl, SelectControl } from "../controls"
import { StateStrip } from "../StateStrip"
import type { StateStripAction } from "../StateStrip"
import { SPRING_PRESETS } from "../../pipeline-core"
import type { SpringPresetName } from "../../pipeline-core"
import { VectorFrameKeyframesPanel } from "./VectorFrameKeyframesPanel"
import type { FrameKeyframesPanelProps } from "./VectorFrameKeyframesPanel"
import type { PointerEvent } from "../../styles"
import type { FrameStateTransition } from "../../node-types"
import type { ChangePhase } from "../../utils"

const STRIP_HEIGHT = 48
const STRIP_THUMB = 40

const PRESET_ORDER: SpringPresetName[] = ["gentle", "snappy", "bouncy", "wobbly"]
const PRESET_LABELS: Record<SpringPresetName, string> = { gentle: "Gentle", snappy: "Snappy", bouncy: "Bouncy", wobbly: "Wobbly" }
const STAGGER_FROM_OPTIONS = [
    { label: "First to last", value: "start" },
    { label: "Last to first", value: "end" },
    { label: "Center out", value: "center" },
    { label: "Edges in", value: "edges" },
    { label: "Random", value: "random" },
]
const ENTER_EXIT_OPTIONS = [
    { label: "Fade", value: "fade" },
    { label: "Fade + scale", value: "fadeScale" },
    { label: "Slide up", value: "slideUp" },
    { label: "Slide down", value: "slideDown" },
    { label: "Slide left", value: "slideLeft" },
    { label: "Slide right", value: "slideRight" },
]

export interface FrameStatesPanelProps {
    entries: ReadonlyArray<{ id: string }>
    activeIndex: number
    statesCount: number
    totalDuration: number
    renderThumb?: (id: string, index: number) => React.ReactNode
    revision?: number
    getScale: () => number
    onStripAction: (action: StateStripAction) => void
    onTogglePreview: () => void
    isPreviewing: boolean
    loop: boolean
    onToggleLoop: () => void
    /** INTO the active state (transitions[active-1]); null on the base. */
    transition: FrameStateTransition | null
    /** Seconds. */
    holdSec: number
    onTransitionChange: (patch: Partial<FrameStateTransition>, phase?: ChangePhase) => void
    onHoldChange: (holdSec: number, phase?: ChangePhase) => void
    bakeState: "unbaked" | "fresh" | "stale"
    onRenderVideo: () => void
    /** States are sampled at the fps into keys. */
    onExportLottie: () => void
    /** Panel selects MUST open menus through this. */
    openSelect?: (
        screenPosition: { x: number; y: number },
        width: number,
        options: Array<{ label: string; value: string }>,
        currentValue: string,
        commit: (value: string) => void,
    ) => void
}

export interface FrameAnimatePanelProps {
    nodeId: string
    width: number
    /** Undefined: unset. */
    mode: "states" | "keyframes" | undefined
    hasStates: boolean
    hasKeys: boolean
    onSetMode: (mode: "states" | "keyframes") => void
    /** Approximates the motion. */
    onConvertToKeyframes: () => void
    states?: FrameStatesPanelProps
    keyframes?: FrameKeyframesPanelProps
}

/** The segment's testIDs: the click IS the pick, no confirm. */
function ModeChoice({ nodeId, onPick }: { nodeId: string; onPick: (m: "states" | "keyframes") => void }) {
    const colors = useColors()
    const card = (m: "states" | "keyframes", title: string, body: string) => (
        <Pressable
            testID={`frame-animate-mode-${m}-${nodeId}`}
            onPress={() => onPick(m)}
            onPointerDown={(e: PointerEvent) => e.stopPropagation()}
            style={({ hovered }) => ({
                padding: 8,
                borderRadius: 6,
                gap: 2,
                borderWidth: 1,
                borderColor: hovered ? colors.accent : colors.border,
                backgroundColor: hovered ? colors.surfaceHover : "transparent",
            })}
        >
            <Text style={{ fontSize: 11, color: colors.text, fontWeight: "medium" }}>{title}</Text>
            <BodyText style={{ fontSize: 11, color: colors.textSecondary }}>{body}</BodyText>
        </Pressable>
    )
    return (
        <View testID={`frame-animate-choice-${nodeId}`} style={{ gap: 6 }}>
            {card("states", "States", "Capture arrangements and play between them. No timeline.")}
            {card("keyframes", "Keyframes", "A timeline with keys and easing. Imports and exports Lottie.")}
        </View>
    )
}

/** When the switch is illegal the row carries the reason instead. */
function SwitchRow({ nodeId, target, onPick }: {
    nodeId: string
    target: "states" | "keyframes" | null
    onPick: (m: "states" | "keyframes") => void
}) {
    const colors = useColors()
    if (!target) {
        return (
            <BodyText testID={`frame-animate-switch-blocked-${nodeId}`} style={{ fontSize: 11, color: colors.textMuted }}>
                Keyframes cannot become states. Duplicate the Frame to start a States version.
            </BodyText>
        )
    }
    return (
        <Pressable
            testID={`frame-animate-switch-${nodeId}`}
            onPress={() => onPick(target)}
            onPointerDown={(e: PointerEvent) => e.stopPropagation()}
            style={({ hovered }) => ({
                height: 22,
                alignSelf: "flex-start",
                paddingHorizontal: 6,
                borderRadius: 4,
                justifyContent: "center",
                backgroundColor: hovered ? colors.surfaceHover : "transparent",
            })}
        >
            <Text style={{ fontSize: 11, color: colors.textSecondary }}>
                {target === "keyframes" ? "Switch to Keyframes" : "Switch to States"}
            </Text>
        </Pressable>
    )
}

export function StatesPanelBody({ nodeId, width, fs }: { nodeId: string; width: number; fs: FrameStatesPanelProps }) {
    const colors = useColors()
    const activePresetName: SpringPresetName | null = fs.transition
        ? (PRESET_ORDER.find(p =>
            Math.abs(SPRING_PRESETS[p].duration - fs.transition!.duration) < 1e-6 &&
            Math.abs(SPRING_PRESETS[p].bounce - fs.transition!.bounce) < 1e-6) ?? null)
        : null
    return (
        <View style={{ gap: 8 }}>
            {/* In flow here, not its Flipbook absolute-bottom. */}
            <StateStrip
                testIDPrefix="frame-states"
                nodeId={nodeId}
                entries={fs.entries}
                activeIndex={fs.activeIndex}
                viewportWidth={width}
                height={STRIP_HEIGHT}
                thumbSize={STRIP_THUMB}
                getScale={fs.getScale}
                renderThumb={fs.renderThumb}
                thumbFallback="index"
                revision={fs.revision}
                menu={{ duplicateLabel: "Duplicate State", deleteLabel: "Delete State", minEntries: 1 }}
                onAction={fs.onStripAction}
                containerStyle={{ position: "relative", left: undefined, right: undefined, bottom: undefined, width, borderRadius: 4 }}
            />

            {fs.statesCount >= 2 && (
                <View testID={`frame-transport-${nodeId}`} style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                    <Pressable
                        testID={`frame-play-${nodeId}`}
                        onPress={fs.onTogglePreview}
                        style={{ width: 24, height: 24, borderRadius: 4, alignItems: "center", justifyContent: "center", backgroundColor: colors.surfaceHover }}
                    >
                        <Icon name={fs.isPreviewing ? "ui-pause" : "ui-play"} size={12} color={colors.text} />
                    </Pressable>
                    <Text style={{ fontSize: 11, color: colors.textSecondary }}>{`${fs.totalDuration.toFixed(1)}s`}</Text>
                    <Pressable
                        testID={`frame-loop-${nodeId}`}
                        onPress={fs.onToggleLoop}
                        onPointerDown={(e: PointerEvent) => e.stopPropagation()}
                        style={{ width: 24, height: 24, borderRadius: 4, alignItems: "center", justifyContent: "center" }}
                    >
                        <Icon name="ui-rotate-cw" size={12} color={fs.loop ? colors.accent : colors.textSecondary} />
                    </Pressable>
                    <View style={{ flex: 1 }} />
                    <Tooltip id="frameAnimate.render" testID={`frame-render-tip-${nodeId}`}>
                        <Pressable
                            testID={`frame-render-${nodeId}`}
                            onPress={fs.onRenderVideo}
                            style={{ height: 24, paddingHorizontal: 8, borderRadius: 4, flexDirection: "row", alignItems: "center", gap: 5, backgroundColor: colors.surfaceHover }}
                        >
                            {fs.bakeState === "stale" && (
                                <View testID={`frame-render-stale-${nodeId}`} style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: colors.accent }} />
                            )}
                            <Text style={{ fontSize: 11, color: colors.text }}>
                                {fs.bakeState === "unbaked" ? "Render" : fs.bakeState === "stale" ? "Render again" : "Rendered"}
                            </Text>
                        </Pressable>
                    </Tooltip>
                    <Pressable
                        testID={`frame-export-lottie-${nodeId}`}
                        onPress={fs.onExportLottie}
                        onPointerDown={(e: PointerEvent) => e.stopPropagation()}
                        style={{ height: 24, paddingHorizontal: 8, borderRadius: 4, alignItems: "center", justifyContent: "center", borderWidth: 1, borderColor: colors.border }}
                    >
                        <Text style={{ fontSize: 11, color: colors.text }}>Lottie</Text>
                    </Pressable>
                </View>
            )}

            {fs.transition ? (
                <View style={{ gap: 4 }}>
                    <Text style={{ fontSize: 11, color: colors.textSecondary, fontWeight: "medium" }}>
                        {`Transition into state ${fs.activeIndex + 1}`}
                    </Text>
                    <View style={{ flexDirection: "row", gap: 2 }}>
                        {PRESET_ORDER.map(p => (
                            <Pressable
                                key={p}
                                testID={`frame-preset-${p}-${nodeId}`}
                                onPress={() => fs.onTransitionChange({ ...SPRING_PRESETS[p] })}
                                style={{ flex: 1, height: 22, borderRadius: 4, alignItems: "center", justifyContent: "center", backgroundColor: activePresetName === p ? colors.surfaceHover : "transparent", borderWidth: 1, borderColor: activePresetName === p ? colors.accent : colors.border }}
                            >
                                <Text style={{ fontSize: 10, color: activePresetName === p ? colors.text : colors.textSecondary }}>{PRESET_LABELS[p]}</Text>
                            </Pressable>
                        ))}
                    </View>
                    <NumberControl label="Duration" value={fs.transition.duration} min={0.1} max={5} step={0.05}
                        onChange={(v, phase) => fs.onTransitionChange({ duration: v }, phase)} />
                    <NumberControl label="Bounce" value={fs.transition.bounce} min={-0.9} max={0.9} step={0.05}
                        onChange={(v, phase) => fs.onTransitionChange({ bounce: v }, phase)} />
                    <NumberControl label="Stagger" value={fs.transition.stagger} min={0} max={2} step={0.05}
                        onChange={(v, phase) => fs.onTransitionChange({ stagger: v }, phase)} />
                    {fs.transition.stagger > 0 && (
                        <SelectControl label="Stagger from" value={fs.transition.staggerFrom}
                            options={STAGGER_FROM_OPTIONS}
                            testID={`frame-stagger-from-${nodeId}`}
                            onChange={(v) => fs.onTransitionChange({ staggerFrom: v as FrameStateTransition["staggerFrom"] })}
                            onOpenDropdown={fs.openSelect ? (pos, w, opts, cur) =>
                                fs.openSelect!(pos, w, opts, cur, (v) => fs.onTransitionChange({ staggerFrom: v as FrameStateTransition["staggerFrom"] })) : undefined} />
                    )}
                    <SelectControl label="Enter/Exit" value={fs.transition.enterExit} options={ENTER_EXIT_OPTIONS}
                        testID={`frame-enter-exit-${nodeId}`}
                        onChange={(v) => fs.onTransitionChange({ enterExit: v as FrameStateTransition["enterExit"] })}
                        onOpenDropdown={fs.openSelect ? (pos, w, opts, cur) =>
                            fs.openSelect!(pos, w, opts, cur, (v) => fs.onTransitionChange({ enterExit: v as FrameStateTransition["enterExit"] })) : undefined} />
                    <NumberControl label="Hold" value={fs.holdSec} min={0} max={10} step={0.1}
                        onChange={(v, phase) => fs.onHoldChange(v, phase)} />
                </View>
            ) : fs.statesCount >= 2 ? (
                <BodyText style={{ fontSize: 11, color: colors.textSecondary }}>
                    Select state 2 or later to tune its transition.
                </BodyText>
            ) : (
                <BodyText style={{ fontSize: 11, color: colors.textSecondary }}>
                    Press + to capture this arrangement as a second state. Then move things and press play.
                </BodyText>
            )}
        </View>
    )
}

export const VectorFrameAnimatePanel = memo(function VectorFrameAnimatePanel(p: FrameAnimatePanelProps) {
    const colors = useColors()
    const [convertPrompt, setConvertPrompt] = useState(false)
    const pick = useCallback((m: "states" | "keyframes") => {
        if (m === p.mode) return
        if (m === "keyframes" && p.hasStates && !p.hasKeys) { setConvertPrompt(true); return }
        // A guard: the switch is never offered here.
        if (m === "states" && p.hasKeys && !p.hasStates) return
        setConvertPrompt(false)
        p.onSetMode(m)
    }, [p])

    // Null when it would be refused.
    const switchTarget: "states" | "keyframes" | null =
        p.mode === "states" ? "keyframes"
        : p.mode === "keyframes" ? (p.hasKeys && !p.hasStates ? null : "states")
        : null

    return (
        <View style={{ gap: 8 }}>
            {p.mode === undefined && !convertPrompt && <ModeChoice nodeId={p.nodeId} onPick={pick} />}
            {convertPrompt && (
                <View testID={`frame-animate-convert-${p.nodeId}`} style={{ gap: 4 }}>
                    <BodyText style={{ fontSize: 11, color: colors.textSecondary }}>
                        Turn the states into keys? Springs become eases; stagger is not carried.
                    </BodyText>
                    <View style={{ flexDirection: "row", gap: 4 }}>
                        <Pressable testID={`frame-animate-convert-yes-${p.nodeId}`} onPress={() => { setConvertPrompt(false); p.onConvertToKeyframes() }} onPointerDown={(e: PointerEvent) => e.stopPropagation()}
                            style={{ flex: 1, height: 22, borderRadius: 4, alignItems: "center", justifyContent: "center", backgroundColor: colors.accentFill }}>
                            <Text style={{ fontSize: 11, color: colors.text }}>Convert to keyframes</Text>
                        </Pressable>
                        <Pressable testID={`frame-animate-convert-empty-${p.nodeId}`} onPress={() => { setConvertPrompt(false); p.onSetMode("keyframes") }} onPointerDown={(e: PointerEvent) => e.stopPropagation()}
                            style={{ flex: 1, height: 22, borderRadius: 4, alignItems: "center", justifyContent: "center", borderWidth: 1, borderColor: colors.border }}>
                            <Text style={{ fontSize: 11, color: colors.text }}>Start empty</Text>
                        </Pressable>
                    </View>
                </View>
            )}
            {p.mode === "states" && p.states && <StatesPanelBody nodeId={p.nodeId} width={p.width} fs={p.states} />}
            {p.mode === "keyframes" && p.keyframes && <VectorFrameKeyframesPanel {...p.keyframes} />}
            {p.mode !== undefined && !convertPrompt && (
                <SwitchRow nodeId={p.nodeId} target={switchTarget} onPick={pick} />
            )}
        </View>
    )
})
