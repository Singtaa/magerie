// Per-Image-node history scrubber over the node's ActionLog range. DRAGGING
// previews read-only frames (`onPreviewCursor`: native renderHistoryFrame +
// ImageNode's display override; no cursor move, no ledger walk); RELEASING
// commits (`onLocalCursorChange`, the ledger walk: linear history at rest, as
// in Photoshop / Procreate). Play previews the whole history and snaps back
// to the committed state at the end; pause holds the frame; skip commits.
//
// Paint undo has no step cap: the history tiers' shared budget bounds it, and
// `limitNote` says so once old steps drop.

import React, { memo, useEffect, useReducer, useRef, useState } from "react"
import { View, Pressable, Icon, Slider, Text, BodyText } from "../components"
import { useColors, useSpacing, useTypography } from "../theme"
import type { PointerEvent } from "../styles"
import { formatRecordingSize } from "./timelapseControls"
import { Tooltip } from "../tooltip"
import type { TooltipKey } from "../tooltip"

// The recording log is deliberately unbounded, and brush-motion capture adds
// ~0.1-1 MB per pen-down second; past this it is real memory and document
// weight, so the label turns caution and a hint offers capture-time levers.
// A stored log can't be thinned afterwards without breaking replay exactness.
const TIMELAPSE_SIZE_WARNING_BYTES = 500 * 1024 * 1024

export interface HistoryPopoverProps {
    imageNodeId: string
    /** Undo + redo entries in the node's paint history. The slider spans
     *  `[0, historySize]`: 0 = before the first stroke, `historySize` = live. */
    historySize: number
    /** Shown whenever no preview is active. */
    localCursor: number
    onLocalCursorChange: (cursor: number) => void
    /** `null` ends the preview. */
    onPreviewCursor: (cursor: number | null) => void
    /** Why history starts where it does (step setting reached, or old steps
     *  dropped for memory). Shown while the cursor sits at the start. */
    limitNote?: string | null
    /** Spawns (or focuses) a wired Timelapse node and bakes at defaults.
     *  Absent hides the affordance. */
    onMakeTimelapse?: () => void
    /** A CALLBACK, not props: toggle/purge mutate native state with no
     *  upstream React change, so the row re-reads and re-renders itself. */
    getTimelapseInfo?: () => { recording: boolean; byteSize: number; dabRecording?: boolean }
    onToggleTimelapseRecording?: (on: boolean) => void
    /** Dab-level capture; needs the recording on. */
    onToggleTimelapseDabRecording?: (on: boolean) => void
    /** Runs after the board's confirmation; `done` fires once it's gone. */
    onPurgeTimelapse?: (done: () => void) => void
    /** `null` when none. A preview cleared externally (new stroke, Cmd+Z,
     *  popover switch) resets the internal preview cursor through this. */
    previewTextureId: string | null
    /** ms. A host on its own clock (the demo recorder) passes it, and Play
     *  steps on elapsed time on it; omitted, once per timer fire. */
    clock?: () => number
}

// Frames are strokes, not time: 10 fps reads as "watch the drawing happen".
const PLAY_FPS = 10
/** Under one 60 fps frame, so a host advancing its clock a frame at a time
 *  sees each step land on its frame. */
const PLAY_SAMPLE_MS = 16

export const HistoryPopover = memo(function HistoryPopover({
    imageNodeId,
    historySize,
    localCursor,
    onLocalCursorChange,
    onPreviewCursor,
    limitNote,
    onMakeTimelapse,
    getTimelapseInfo,
    onToggleTimelapseRecording,
    onToggleTimelapseDabRecording,
    onPurgeTimelapse,
    previewTextureId,
    clock,
}: HistoryPopoverProps) {
    const colors = useColors()
    const sp = useSpacing()
    const typo = useTypography()
    const max = historySize

    // Non-null while dragging or playing; only release / skip commit it.
    const [previewCursor, setPreviewCursor] = useState<number | null>(null)
    const displayedCursor = previewCursor ?? localCursor
    // Skip buttons COMMIT, so during a preview they're always meaningful; at
    // rest they disable at their own boundary.
    const isAtEnd = previewCursor === null && localCursor >= max
    const isAtStart = previewCursor === null && localCursor <= 0

    const [, forceTick] = useReducer((n: number) => n + 1, 0)
    const isPlayingRef = useRef(false)
    const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null)
    const cursorRef = useRef(displayedCursor)
    cursorRef.current = displayedCursor
    const onChangeRef = useRef(onLocalCursorChange)
    onChangeRef.current = onLocalCursorChange
    const onPreviewRef = useRef(onPreviewCursor)
    onPreviewRef.current = onPreviewCursor
    // Through a ref so a re-render never restarts a running ticker.
    const clockRef = useRef(clock)
    clockRef.current = clock

    const [settingsOpen, setSettingsOpen] = useState(false)

    const stopPlayback = () => {
        if (intervalRef.current !== null) {
            clearInterval(intervalRef.current)
            intervalRef.current = null
        }
        if (isPlayingRef.current) {
            isPlayingRef.current = false
            forceTick()
        }
    }

    useEffect(() => {
        return () => stopPlayback()
    }, [])

    const preview = (cursor: number | null) => {
        setPreviewCursor(cursor)
        onPreviewRef.current(cursor)
    }

    // Cleared externally (new stroke, Cmd+Z, node switch): the previewed frame
    // is stale, so drop the preview and stop playback.
    const previewCursorRef = useRef(previewCursor)
    previewCursorRef.current = previewCursor
    useEffect(() => {
        if (previewTextureId === null && previewCursorRef.current !== null) {
            stopPlayback()
            setPreviewCursor(null)
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [previewTextureId])

    const handlePlay = () => {
        if (isPlayingRef.current) return
        // At the end, restart from 0; else resume from the shown frame.
        if (cursorRef.current >= max) preview(0)
        const from = cursorRef.current >= max ? 0 : cursorRef.current
        // Without a clock: one step per timer fire. With one: ELAPSED TIME,
        // because a recorded take pumps timers with both its virtual and the
        // wall clock, so a fire count depends on render speed. The tick then
        // only samples, faster than PLAY_FPS.
        const clockNow = clockRef.current
        const startedAt = clockNow ? clockNow() : 0
        let fires = 0
        isPlayingRef.current = true
        intervalRef.current = setInterval(() => {
            fires++
            const steps = clockNow ? Math.floor((clockNow() - startedAt) * PLAY_FPS / 1000) : fires
            const next = from + steps
            if (next > max) {
                // End the preview: the display snaps back to committed.
                stopPlayback()
                preview(null)
                return
            }
            if (next !== cursorRef.current) preview(next)
        }, clockNow ? PLAY_SAMPLE_MS : Math.round(1000 / PLAY_FPS))
        forceTick()
    }

    // Pause holds the frame (still previewing).
    const handlePause = () => stopPlayback()
    const handleSkipStart = () => {
        stopPlayback()
        preview(null)
        onLocalCursorChange(0)
    }
    const handleSkipEnd = () => {
        stopPlayback()
        preview(null)
        onLocalCursorChange(max)
    }
    const handleSeekPreview = (v: number) => {
        if (isPlayingRef.current) stopPlayback()
        preview(Math.round(v))
    }
    const handleSeekCommit = (v: number) => {
        if (isPlayingRef.current) stopPlayback()
        preview(null)
        onLocalCursorChange(Math.round(v))
    }

    const isPlaying = isPlayingRef.current

    return (
        <View
            testID={`history-popover-${imageNodeId}`}
            style={{
                flexDirection: "column",
                gap: sp.xs,
                paddingHorizontal: sp.sm,
                paddingVertical: 6,
                backgroundColor: colors.backgroundSecondary,
                borderWidth: 1,
                borderColor: colors.border,
                borderRadius: 8,
            }}
            onPointerDown={(e: PointerEvent) => e.stopPropagation()}
        >
            <View style={{ flexDirection: "row", alignItems: "center", gap: sp.xs }}>
                <TransportButton
                    testID="history-skip-start"
                    tooltip="historyPopover.skipStart"
                    icon="ui-skip-back"
                    disabled={isAtStart}
                    onPress={handleSkipStart}
                />
                <TransportButton
                    testID="history-play"
                    tooltip={isPlaying ? "historyPopover.pause" : "historyPopover.play"}
                    icon={isPlaying ? "ui-pause" : "ui-play"}
                    disabled={max === 0}
                    onPress={isPlaying ? handlePause : handlePlay}
                />
                <TransportButton
                    testID="history-skip-end"
                    tooltip="historyPopover.skipEnd"
                    icon="ui-skip-forward"
                    disabled={isAtEnd}
                    onPress={handleSkipEnd}
                />
                <View testID="history-scrubber" style={{ flex: 1, height: 24, marginHorizontal: 4 }}>
                    <Slider
                        value={displayedCursor}
                        min={0}
                        max={Math.max(max, 1)}
                        step={1}
                        height={24}
                        onChange={(v) => handleSeekPreview(v as number)}
                        onChangeEnd={(v) => handleSeekCommit(v as number)}
                        formatValue={() => `${displayedCursor} / ${max}`}
                        trackColor={colors.surface}
                        fillColor={colors.accentFill}
                        textColor={colors.text}
                        disabled={max === 0}
                    />
                </View>
                {/* One-click Timelapse (#458 W1). "Click here" affordance:
                    a labeled chip reads as actionable where a bare icon
                    would not. Disabled until there is SOMETHING to bake:
                    undo history OR a recording log. The recording check
                    goes through getTimelapseInfo because after a doc
                    reopen the undo stack is empty and no session exists
                    yet, while the saved recording is parked and fully
                    bakeable (the byteSize covers both the live log and
                    the parked one). */}
                {onMakeTimelapse && (() => {
                    const canBake = max > 0 || (getTimelapseInfo?.().byteSize ?? 0) > 0
                    return (
                    <Tooltip id="historyPopover.timelapse" testID="history-make-timelapse-tip">
                    <Pressable
                        testID="history-make-timelapse"
                        onPress={onMakeTimelapse}
                        disabled={!canBake}
                        style={({ hovered }) => ({
                            flexDirection: "row",
                            alignItems: "center",
                            gap: 4,
                            height: 26,
                            paddingHorizontal: 8,
                            borderRadius: 4,
                            borderWidth: 1,
                            borderColor: colors.border,
                            backgroundColor: hovered && canBake ? colors.surfaceHover : "transparent",
                            opacity: canBake ? 1 : 0.3,
                        })}
                    >
                        <Icon name="ui-playback" size={12} color={colors.text} />
                        <Text style={{ fontSize: typo.fontSizeXs, color: colors.text }}>Timelapse</Text>
                    </Pressable>
                    </Tooltip>
                    )
                })()}
                <TransportButton
                    testID="history-settings-toggle"
                    tooltip="historyPopover.settings"
                    icon="ui-ellipsis-vertical"
                    onPress={() => setSettingsOpen(v => !v)}
                />
            </View>
            {/* The history limit, said where it is met (#766). Wrapping
                copy, so BodyText (descender reservation) per the repo rule. */}
            {limitNote && displayedCursor === 0 && max > 0 && (
                <BodyText
                    testID="history-limit-note"
                    style={{ fontSize: typo.fontSizeXs, color: colors.textSecondary, paddingLeft: 6, paddingBottom: 2 }}
                >
                    {limitNote}
                </BodyText>
            )}
            {settingsOpen && onToggleTimelapseRecording && getTimelapseInfo && (
                <TimelapseRecordingRow
                    getInfo={getTimelapseInfo}
                    onToggle={onToggleTimelapseRecording}
                    onToggleDab={onToggleTimelapseDabRecording}
                    onPurge={onPurgeTimelapse}
                />
            )}
        </View>
    )
})

function TransportButton({ testID, tooltip, icon, disabled, onPress }: {
    testID: string
    tooltip: TooltipKey
    icon: string
    disabled?: boolean
    onPress: () => void
}) {
    const colors = useColors()
    return (
        <Tooltip id={tooltip} testID={`${testID}-tip`}>
        <Pressable
            testID={testID}
            onPress={onPress}
            disabled={disabled}
            style={({ hovered }) => ({
                width: 26,
                height: 26,
                alignItems: "center",
                justifyContent: "center",
                borderRadius: 4,
                backgroundColor: hovered && !disabled ? colors.surfaceHover : "transparent",
                opacity: disabled ? 0.3 : 1,
            })}
        >
            <Icon name={icon} size={14} color={colors.text} />
        </Pressable>
        </Tooltip>
    )
}

function TimelapseCheckRow({ testID, checked, label, labelColor, onPress }: {
    testID: string
    checked: boolean
    label: string
    labelColor: string
    onPress: () => void
}) {
    const colors = useColors()
    const typo = useTypography()
    return (
        <Pressable
            testID={testID}
            onPress={onPress}
            style={({ hovered }) => ({
                flexDirection: "row",
                alignItems: "center",
                gap: 4,
                paddingHorizontal: 6,
                paddingVertical: 4,
                borderRadius: 4,
                backgroundColor: hovered ? colors.surfaceHover : "transparent",
            })}
        >
            <View
                style={{
                    width: 14,
                    height: 14,
                    borderWidth: 1,
                    borderColor: checked ? colors.accent : colors.border,
                    borderRadius: 3,
                    alignItems: "center",
                    justifyContent: "center",
                    backgroundColor: checked ? colors.accent : "transparent",
                }}
            >
                {checked && (
                    <Icon name="ui-check" size={10} color={colors.background} />
                )}
            </View>
            <Text style={{ fontSize: typo.fontSizeMd, color: labelColor }}>
                {label}
            </Text>
        </Pressable>
    )
}

/** Reads state lazily via `getInfo` and re-renders itself after each action:
 *  native-only mutations give no upstream React change to ride on. */
function TimelapseRecordingRow({ getInfo, onToggle, onToggleDab, onPurge }: {
    getInfo: () => { recording: boolean; byteSize: number; dabRecording?: boolean }
    onToggle: (on: boolean) => void
    onToggleDab?: (on: boolean) => void
    onPurge?: (done: () => void) => void
}) {
    const colors = useColors()
    const typo = useTypography()
    const sp = useSpacing()
    const [, refresh] = useReducer((n: number) => n + 1, 0)
    const { recording, byteSize, dabRecording } = getInfo()
    const sizeLabel = formatRecordingSize(byteSize)
    const oversized = byteSize >= TIMELAPSE_SIZE_WARNING_BYTES
    return (
        <View testID="history-timelapse-recording" style={{ flexDirection: "column" }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: sp.sm, paddingTop: 2, paddingBottom: 2 }}>
                <Tooltip id="historyPopover.record" testID="history-timelapse-record-toggle-tip">
                <TimelapseCheckRow
                    testID="history-timelapse-record-toggle"
                    checked={recording}
                    label="Record timelapse"
                    labelColor={colors.text}
                    onPress={() => { onToggle(!recording); refresh() }}
                />
                </Tooltip>
                <Text testID="history-timelapse-size" style={{ fontSize: typo.fontSizeMd, color: oversized ? colors.warning : colors.textSecondary, flex: 1 }}>
                    {sizeLabel}
                </Text>
                {onPurge && byteSize > 0 && (
                    <Tooltip id="historyPopover.purge" testID="history-timelapse-purge-tip">
                    <Pressable
                        testID="history-timelapse-purge"
                        onPress={() => onPurge(refresh)}
                        style={({ hovered }) => ({
                            height: 22,
                            paddingHorizontal: 8,
                            borderRadius: 4,
                            borderWidth: 1,
                            borderColor: colors.border,
                            alignItems: "center",
                            justifyContent: "center",
                            backgroundColor: hovered ? colors.surfaceHover : "transparent",
                        })}
                    >
                        <Text style={{ fontSize: typo.fontSizeXs, color: colors.text }}>Purge</Text>
                    </Pressable>
                    </Tooltip>
                )}
            </View>
            {/* Oversized-log caution (#554): terse, actionable, and honest
                that Purge is the only after-the-fact lever. Wrapping copy,
                so BodyText (descender reservation) per the repo rule. */}
            {oversized && (
                <BodyText
                    testID="history-timelapse-size-warning"
                    style={{ fontSize: typo.fontSizeXs, color: colors.warning, paddingLeft: 6, paddingBottom: 2 }}
                >
                    Large recording. Uses memory and grows the file. Purge to free space.
                </BodyText>
            )}
            {/* "Record brush motion" (#554 C): opt-in dab-level capture for
                smooth As-drawn replay. Nested + only shown while recording
                is on (stopping the recording pauses both). */}
            {recording && onToggleDab && (
                <View style={{ paddingLeft: 18, paddingBottom: 2 }}>
                    <TimelapseCheckRow
                        testID="history-timelapse-dab-toggle"
                        checked={dabRecording === true}
                        label="Record brush motion"
                        labelColor={colors.text}
                        onPress={() => { onToggleDab(!(dabRecording === true)); refresh() }}
                    />
                </View>
            )}
        </View>
    )
}
