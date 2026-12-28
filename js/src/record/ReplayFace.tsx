// The Recorder panel in a replay window (docs/design/record-mode.md section
// 1, phase 2 slice 4; section 9, states 4 to 7): Play or Pause, the time, a
// scrubber over the played path with a tick at each punch-in (a click opens
// the recordings that can play from there), Continue from here and Record
// from here (Record more at the end). While a punch-in records, the
// recording pill; after its Stop, the line that says what became of it.
// Compact: one pill, bottom left, as on a board, with a note above it when
// the take was recovered, is incomplete or was recorded at another display
// scale. Drift is the report's, not the panel's.

import React, { useCallback, useEffect, useRef, useState } from "react"
import { View, Text, BodyText, Pressable, GlassPill, Icon, useContextMenuOptional } from "../components"
import { Tooltip } from "../tooltip"
import { useColors, useOverlay, useSizing, useSpacing, useTypography } from "../theme"
import { subscribeReplayPosition, replayNotes, replayPosition, pauseReplay, resumeReplay, scrubReplay, continueFromHere, recordFromHere, punchPoints, chooseRecording, replayWindow, replayRecordings, tooBigForScreen } from "./replay"
import { RECORDER_PANEL_TEST_ID, notePanelLayout, stopTake } from "./session"
import { setRecordState } from "./store"
import { formatElapsed, useRecordState } from "./useRecordState"
import { RecordClock } from "./RecordClock"
import { showInFolderLabel, takeName } from "./takeName"
import { ExportCard, ExportDoneLine, ExportProgressLine } from "./ExportCard"
import { clearExportLine, exportAvailable, exportReplay, exportSettings, overlayShows, setExportSettings } from "./exportVideo"
import { KeyChips, DialogChips } from "./KeyChips"
import type { ExportSettings, PunchIn, PunchPoint, ReplayPosition } from "./types"

const POLL_MS = 100
const TRACK_W = 180
const TRACK_H = 4
const THUMB = 10
const NOTE_MAX_W = 420
const TICK_W = 2
const TICK_H = 12
const TICK_HIT = 12
const DOT = 10
/** Within this of the path's end, Record from here is Record more. */
const AT_END_MS = 1

function timeOf(ms: number): string {
    return formatElapsed(Math.floor(Math.max(0, ms) / 1000))
}

/** The face's view of the take: polled, as the player runs natively. The
 *  panel's rect goes to the player too, so a person's press on it is the
 *  panel's while the take plays. While it plays the app's JS timers run on
 *  take time (a gate's hold stops them), so the face polls each frame then,
 *  and on a timer only while paused. */
function useReplayPosition(): ReplayPosition | null {
    const [pos, setPos] = useState<ReplayPosition | null>(() => replayPosition())
    useEffect(() => {
        let frame: number | null = null
        let timer: ReturnType<typeof setInterval> | null = null
        let alive = true
        const poll = (): boolean => {
            const next = replayPosition()
            setPos((prev) => (prev && next && prev.nowMs === next.nowMs && prev.playing === next.playing && prev.scrubbing === next.scrubbing ? prev : next))
            // No panel (an export hides it): every press is the board's.
            const r = magerie.findElementByTestId(RECORDER_PANEL_TEST_ID)?.getScreenRect()
            if (r) magerie.record?.setPanelRect(r.x, r.y, r.width, r.height)
            else magerie.record?.setPanelRect(0, 0, 0, 0)
            return next?.playing ?? false
        }
        const schedule = (playing: boolean) => {
            if (!alive) return
            if (playing) {
                if (timer !== null) clearInterval(timer)
                timer = null
                if (frame === null) frame = requestAnimationFrame(function pollReplayFrame() { frame = null; schedule(poll()) })
            } else if (timer === null) {
                timer = setInterval(function pollReplayPaused() { schedule(poll()) }, POLL_MS)
            }
        }
        schedule(replayPosition()?.playing ?? false)
        const unsubscribe = subscribeReplayPosition(function replayPositionChanged() { schedule(poll()) })
        return () => {
            unsubscribe()
            alive = false
            if (frame !== null) cancelAnimationFrame(frame)
            if (timer !== null) clearInterval(timer)
            magerie.record?.setPanelRect(0, 0, 0, 0)
        }
    }, [])
    return pos
}

function TextButton({ testID, label, tooltip, onPress, disabled }: { testID: string; label: string; tooltip?: string; onPress: () => void; disabled?: boolean }) {
    const colors = useColors()
    const overlay = useOverlay()
    const sizing = useSizing()
    const spacing = useSpacing()
    const typography = useTypography()
    const button = (
        <Pressable testID={testID} onPress={onPress} disabled={disabled}>
            {({ hovered, pressed }) => (
                // eslint-disable-next-line magerie/no-hand-built-pill -- a text button's hover fill inside its Pressable, not a key pill
                <View
                    style={{
                        height: sizing.controlHeightXl,
                        paddingHorizontal: spacing.md,
                        borderRadius: sizing.radiusFull,
                        justifyContent: "center",
                        backgroundColor: pressed ? overlay.omniItemHighlight : hovered ? overlay.omniItemHover : "transparent",
                    }}
                >
                    <Text testID={`${testID}-label`} style={{ fontSize: typography.fontSizeMd, fontWeight: typography.fontWeightMedium, color: colors.text }}>
                        {label}
                    </Text>
                </View>
            )}
        </Pressable>
    )
    return tooltip ? <Tooltip title={tooltip}>{button}</Tooltip> : button
}

/** "recorded 15:20", or "recorded 4 Nov 14:02" for another day. */
function recordedWords(started: string): string {
    const d = new Date(started)
    if (Number.isNaN(d.getTime())) return ""
    const pad = (n: number) => String(n).padStart(2, "0")
    const time = `${pad(d.getHours())}:${pad(d.getMinutes())}`
    const now = new Date()
    const today = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate()
    if (today) return `recorded ${time}`
    const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
    return `recorded ${d.getDate()} ${months[d.getMonth()]} ${time}`
}

/** A point's menu rows (state 5): its header, then each recording that can
 *  play from there, the one in use checked. */
export function punchMenuRows(point: PunchPoint): { label: string; id: number | null; checked: boolean }[] {
    return [
        { label: `From ${timeOf(point.pathMs)}`, id: null, checked: false },
        ...point.choices.map((c) => {
            const when = recordedWords(c.started)
            return { label: `Recording ${c.id}, ${timeOf(c.lengthMs)}${when ? `, ${when}` : ""}`, id: c.id, checked: c.id === point.inUse }
        }),
    ]
}

/** What Stop made of a punch-in (state 7), in the line's words. */
function punchWords(punch: PunchIn): string {
    const name = takeName(replayWindow()?.takePath ?? "")
    const own = punch.ownPath ? takeName(punch.ownPath) : ""
    if (punch.phase === "added") return `Recording ${punch.recording} added at ${timeOf(punch.atPathMs)}.`
    if (punch.phase === "onItsOwn") return `${name} changed while recording, so this recording is saved on its own as ${own}.`
    const why = (punch.error ?? "").replace(/\.$/, "")
    return own ? `Could not add the recording: ${why}. It is saved on its own as ${own}.` : `Could not record: ${why}`
}

/** State 6: the board is live and recorded from the press. */
function PunchRecordingPill({ punch }: { punch: PunchIn }) {
    const colors = useColors()
    const overlay = useOverlay()
    const sizing = useSizing()
    const spacing = useSpacing()
    const typography = useTypography()
    const { startedAt } = useRecordState()
    const handleStop = useCallback(() => stopTake("press"), [])
    return (
        <GlassPill
            testID={RECORDER_PANEL_TEST_ID}
            borderRadius={sizing.radiusFull}
            boxShadow={overlay.omniShadow}
            style={{ flexDirection: "row", alignItems: "center", gap: spacing.sm, padding: 2, paddingRight: spacing.md }}
        >
            <Tooltip title="Stop and add this recording to the take">
                <Pressable testID="replay-stop-button" onPress={handleStop}>
                    {({ hovered, pressed }) => (
                        <View
                            style={{
                                flexDirection: "row",
                                alignItems: "center",
                                gap: spacing.sm,
                                height: sizing.controlHeightXl,
                                paddingHorizontal: spacing.md,
                                borderRadius: sizing.radiusFull,
                                backgroundColor: pressed ? overlay.omniItemHighlight : hovered ? overlay.omniItemHover : "transparent",
                            }}
                        >
                            <View style={{ width: DOT, height: DOT, borderRadius: 2, backgroundColor: colors.error }} />
                            <Text testID="replay-stop-label" style={{ fontSize: typography.fontSizeMd, fontWeight: typography.fontWeightMedium, color: colors.text }}>
                                Stop
                            </Text>
                            <RecordClock testID="replay-punch-time" startedAt={startedAt} fontSize={typography.fontSizeMd} color={colors.textSecondary} />
                        </View>
                    )}
                </Pressable>
            </Tooltip>
            <Text testID="replay-punch-from" style={{ fontSize: typography.fontSizeSm, color: colors.textSecondary }}>
                {`from ${timeOf(punch.atPathMs)}`}
            </Text>
        </GlassPill>
    )
}

/** State 7's line: what Stop made of the punch-in, and what to do next. */
function PunchLine({ punch, onUseOriginal }: { punch: PunchIn; onUseOriginal: (() => void) | null }) {
    const colors = useColors()
    const overlay = useOverlay()
    const sizing = useSizing()
    const spacing = useSpacing()
    const typography = useTypography()
    const point = punchPoints().find((p) => Math.abs(p.pathMs - punch.atPathMs) < 0.5)
    const ownPath = punch.ownPath
    return (
        <GlassPill
            testID="replay-punch-line"
            borderRadius={sizing.radiusLg}
            boxShadow={overlay.omniShadow}
            style={{ maxWidth: NOTE_MAX_W, flexDirection: "row", alignItems: "center", gap: spacing.xs, paddingLeft: spacing.md, paddingRight: 2, paddingVertical: 2 }}
        >
            <BodyText testID="replay-punch-line-text" style={{ flexShrink: 1, fontSize: typography.fontSizeSm, color: punch.phase === "added" ? colors.text : colors.errorText }}>
                {punchWords(punch)}
            </BodyText>
            {punch.phase === "added" && onUseOriginal && point && (
                <TextButton
                    testID="replay-use-original"
                    label="Use the original"
                    tooltip={`Skip Recording ${punch.recording} and play on with Recording ${point.parent}`}
                    onPress={onUseOriginal}
                />
            )}
            {punch.phase !== "added" && ownPath && (
                <TextButton testID="replay-punch-show" label={showInFolderLabel()} onPress={() => { magerie.shell.revealInFolder(ownPath) }} />
            )}
        </GlassPill>
    )
}

export function ReplayFace({ bottomInset = 16 }: { bottomInset?: number }) {
    const colors = useColors()
    const overlay = useOverlay()
    const sizing = useSizing()
    const spacing = useSpacing()
    const typography = useTypography()
    const pos = useReplayPosition()
    const { punch, recording, error: recordError, exportRun } = useRecordState()
    const menu = useContextMenuOptional()
    // A drag on the scrubber shows its time; the take moves on release.
    const [dragMs, setDragMs] = useState<number | null>(null)
    const dragRef = useRef<number | null>(null)
    const [error, setError] = useState<string | null>(null)
    const [exportOpen, setExportOpen] = useState(false)
    const [settings, setSettings] = useState<ExportSettings>(exportSettings)

    const togglePlay = useCallback(() => {
        const p = replayPosition()
        if (!p) return
        setRecordState({ punch: null, error: null })
        clearExportLine()
        if (p.playing) pauseReplay()
        else void resumeReplay()
    }, [])

    const handleRecord = useCallback(() => {
        setRecordState({ punch: null, error: null })
        const started = recordFromHere()
        setError(started.ok ? null : started.error)
    }, [])

    const choose = useCallback((point: PunchPoint, id: number) => {
        setRecordState({ punch: null, error: null })
        void chooseRecording(point, id).then((done) => setError(done.ok ? null : done.error))
    }, [])

    const openPointMenu = useCallback((point: PunchPoint, testID: string) => {
        const r = magerie.findElementByTestId(testID)?.getScreenRect()
        if (!menu || !r) return
        const rows = punchMenuRows(point)
        menu.openContextMenu(
            rows.map((row) => ({ label: row.label, checked: row.checked, disabled: row.id === null, onSelect: () => { if (row.id !== null) choose(point, row.id) } })),
            { x: r.x, y: r.y },
            { placement: "above", minWidth: 220 },
        )
    }, [menu, choose])

    const msAt = useCallback((screenX: number): number | null => {
        const p = replayPosition()
        const r = magerie.findElementByTestId("replay-scrubber")?.getScreenRect()
        if (!p || !r || r.width <= 0) return null
        return Math.max(0, Math.min(1, (screenX - r.x) / r.width)) * p.endMs
    }, [])

    const changeSettings = useCallback((next: ExportSettings) => {
        setSettings(next)
        setExportSettings(next)
    }, [])

    const handleExport = useCallback(() => {
        setExportOpen(false)
        void exportReplay(exportSettings())
    }, [])

    const handleContinue = useCallback(() => {
        void continueFromHere().then((done) => setError(done.ok ? null : done.error))
    }, [])

    if (!pos) return null
    // An export plays the take with the face out of its frames: only the
    // keys pressed, when its settings show them. A background export plays
    // nothing here: the face stays, with how far it is.
    if (exportRun?.phase === "running" && !exportRun.background) return overlayShows().keys ? <KeyChips nowMs={pos.nowMs} bottomInset={bottomInset} /> : null
    const shownMs = dragMs ?? pos.nowMs
    const frac = pos.endMs > 0 ? Math.max(0, Math.min(1, shownMs / pos.endMs)) : 0
    // A punch-in Stop has pressed is going into the take: the face waits.
    const saving = punch?.phase === "recording" && !recording
    const exporting = exportRun?.phase === "running"
    const busy = pos.scrubbing || saving || exporting
    // Too big for this screen: it does not play here (Export still works).
    const tooBig = tooBigForScreen()
    const notes = replayNotes()
    const points = punchPoints()
    const atEnd = pos.endMs - pos.nowMs < AT_END_MS
    const shownError = error ?? recordError

    if (punch?.phase === "recording" && recording) {
        return (
            <View
                testID="recorder-panel-container"
                style={{ position: "absolute", left: spacing.lg, bottom: bottomInset, alignItems: "flex-start", gap: spacing.xs, pointerEvents: "box-none" }}
                onLayout={notePanelLayout}
            >
                <PunchRecordingPill punch={punch} />
            </View>
        )
    }

    const line = punch && punch.phase !== "recording" ? punch : null
    const pointHere = line ? points.find((p) => Math.abs(p.pathMs - line.atPathMs) < 0.5) : undefined

    return (
        <View
            testID="recorder-panel-container"
            style={{ position: "absolute", left: spacing.lg, bottom: bottomInset, alignItems: "flex-start", gap: spacing.xs, pointerEvents: "box-none" }}
        >
            {exportOpen && !busy && (
                <ExportCard lengthMs={pos.endMs} background={tooBig} settings={settings} onChange={changeSettings} onCancel={() => setExportOpen(false)} onExport={handleExport} />
            )}
            {exportRun?.phase === "running" && exportRun.background && (
                <ExportProgressLine takeMs={exportRun.takeMs} endMs={exportRun.endMs} onStop={() => magerie.record?.exportStop()} />
            )}
            {exportRun?.phase === "done" && (
                <ExportDoneLine run={exportRun} showLabel={showInFolderLabel()} onShow={() => { if (exportRun.path) magerie.shell.revealInFolder(exportRun.path) }} />
            )}
            {line && <PunchLine punch={line} onUseOriginal={pointHere && !busy ? () => choose(pointHere, pointHere.parent) : null} />}
            {!exporting && <DialogChips nowMs={shownMs} take={replayRecordings()} />}
            {notes.length > 0 && (
                <GlassPill
                    testID="replay-note"
                    borderRadius={sizing.radiusLg}
                    boxShadow={overlay.omniShadow}
                    style={{ maxWidth: NOTE_MAX_W, paddingHorizontal: spacing.md, paddingVertical: spacing.xs, pointerEvents: "none" }}
                >
                    <BodyText testID="replay-note-text" style={{ fontSize: typography.fontSizeSm, color: colors.textSecondary }}>
                        {notes.join(" ")}
                    </BodyText>
                </GlassPill>
            )}
            <GlassPill
                testID={RECORDER_PANEL_TEST_ID}
                borderRadius={sizing.radiusFull}
                boxShadow={overlay.omniShadow}
                style={{ flexDirection: "row", alignItems: "center", gap: spacing.sm, padding: 2, paddingRight: spacing.sm }}
            >
                <Pressable testID="replay-play-button" onPress={togglePlay} disabled={busy || tooBig}>
                    {({ hovered, pressed }) => (
                        <View
                            style={{
                                width: sizing.controlHeightXl,
                                height: sizing.controlHeightXl,
                                borderRadius: sizing.radiusFull,
                                alignItems: "center",
                                justifyContent: "center",
                                backgroundColor: pressed ? overlay.omniItemHighlight : hovered ? overlay.omniItemHover : "transparent",
                                opacity: tooBig ? 0.4 : 1,
                            }}
                        >
                            <Icon name={pos.playing ? "ui-pause" : "ui-play"} size={16} color={colors.text} />
                        </View>
                    )}
                </Pressable>
                <Text testID="replay-time" style={{ fontSize: typography.fontSizeSm, color: colors.textSecondary }}>
                    {`${timeOf(shownMs)} / ${timeOf(pos.endMs)}`}
                </Text>
                <View style={{ width: TRACK_W, height: sizing.controlHeightXl }}>
                <View
                    testID="replay-scrubber"
                    style={{ width: TRACK_W, height: sizing.controlHeightXl, justifyContent: "center" }}
                    onPointerDown={(e) => {
                        if (busy) return
                        e.stopPropagation()
                        e.currentTarget.setPointerCapture?.()
                        const ms = msAt(e.x)
                        dragRef.current = ms
                        setDragMs(ms)
                    }}
                    onPointerMove={(e) => {
                        if (dragRef.current === null) return
                        const ms = msAt(e.x)
                        dragRef.current = ms
                        setDragMs(ms)
                    }}
                    onPointerUp={() => {
                        const ms = dragRef.current
                        dragRef.current = null
                        if (ms === null) return
                        setRecordState({ punch: null, error: null })
                        clearExportLine()
                        void scrubReplay(ms).finally(() => setDragMs(null))
                    }}
                >
                    <View style={{ height: TRACK_H, borderRadius: TRACK_H / 2, backgroundColor: colors.border, pointerEvents: "none" }}>
                        {frac > 0 && (
                            <View
                                testID="replay-scrubber-fill"
                                style={{ width: TRACK_W * frac, height: TRACK_H, borderRadius: TRACK_H / 2, backgroundColor: colors.text }}
                            />
                        )}
                    </View>
                    <View
                        style={{
                            position: "absolute",
                            left: TRACK_W * frac - THUMB / 2,
                            width: THUMB,
                            height: THUMB,
                            borderRadius: THUMB / 2,
                            backgroundColor: colors.text,
                            pointerEvents: "none",
                        }}
                    />
                </View>
                {pos.endMs > 0 && points.map((point, i) => {
                    const testID = `replay-tick-${i}`
                    return (
                        <View
                            key={testID}
                            style={{ position: "absolute", left: TRACK_W * Math.min(1, point.pathMs / pos.endMs) - TICK_HIT / 2, top: 0, width: TICK_HIT, height: sizing.controlHeightXl }}
                        >
                            <Tooltip title={`Recording ${point.inUse}, from ${timeOf(point.pathMs)}`}>
                                <Pressable
                                    testID={testID}
                                    onPress={() => { if (!busy) openPointMenu(point, testID) }}
                                    style={{ width: TICK_HIT, height: sizing.controlHeightXl, alignItems: "center", justifyContent: "center" }}
                                >
                                    <View style={{ width: TICK_W, height: TICK_H, borderRadius: 1, backgroundColor: colors.error, pointerEvents: "none" }} />
                                </Pressable>
                            </Tooltip>
                        </View>
                    )
                })}
                </View>
                <Pressable testID="replay-continue-button" onPress={handleContinue} disabled={busy}>
                    {({ hovered, pressed }) => (
                        <View
                            style={{
                                height: sizing.controlHeightXl,
                                paddingHorizontal: spacing.md,
                                borderRadius: sizing.radiusFull,
                                justifyContent: "center",
                                backgroundColor: pressed ? overlay.omniItemHighlight : hovered ? overlay.omniItemHover : "transparent",
                            }}
                        >
                            <Text style={{ fontSize: typography.fontSizeMd, fontWeight: typography.fontWeightMedium, color: colors.text }}>
                                Continue from here
                            </Text>
                        </View>
                    )}
                </Pressable>
                <TextButton
                    testID="replay-record-button"
                    label={atEnd ? "Record more" : "Record from here"}
                    tooltip={atEnd ? "Record more at the end" : "Record from this point. What follows is kept, and you can switch back to it."}
                    onPress={handleRecord}
                    disabled={busy}
                />
                {exportAvailable() && (
                    <TextButton
                        testID="replay-export-button"
                        label="Export"
                        tooltip="Export the take as a video"
                        onPress={() => { clearExportLine(); setExportOpen((o) => !o) }}
                        disabled={busy}
                    />
                )}
                {shownError && (
                    <Text testID="replay-error" style={{ fontSize: typography.fontSizeSm, color: colors.errorText }}>
                        {shownError}
                    </Text>
                )}
            </GlassPill>
        </View>
    )
}
