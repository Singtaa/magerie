// The export's card in a replay window (docs/design/record-mode.md section
// 5): size, frame rate, the cursor and the keys pressed in the frames, and
// where the .mp4 goes. It opens above the replay pill from its Export
// button. Export plays the whole take from its start (exportVideo.ts); the
// line after says what it made. A take too big for the screen exports in the
// background: a line shows how far it is, with Stop.

import React, { useMemo } from "react"
import { View, Text, BodyText, Pressable, GlassPill, Select, Switch, Button } from "../components"
import { useColors, useOverlay, useSizing, useSpacing, useTypography } from "../theme"
import { formatElapsed } from "./useRecordState"
import { shownFolder } from "./exportVideo"
import type { ExportRun, ExportSettings } from "./types"

const CARD_W = 360
const LABEL_W = 96
const LINE_MAX_W = 420

function timeOf(ms: number): string {
    return formatElapsed(Math.floor(Math.max(0, ms) / 1000))
}

/** The video's size in points: the take's window at its start, which the
 *  export sizes the window to before it captures (TakeExport::Start); the
 *  window's own for a take that has none. */
function videoPoints(): { w: number; h: number } {
    const take = magerie.record?.playStatus()?.window
    if (take && take.w > 0 && take.h > 0) return { w: take.w, h: take.h }
    const r = magerie.findElementByTestId("app-root")?.getScreenRect()
    return { w: Math.round(r?.width ?? 1440), h: Math.round(r?.height ?? 900) }
}

/** An even number of pixels, as the video's are. */
function even(n: number): number {
    const r = Math.round(n)
    return r - (r % 2)
}

function Row({ label, children, testID }: { label: string; children: React.ReactNode; testID: string }) {
    const colors = useColors()
    const sizing = useSizing()
    const spacing = useSpacing()
    const typography = useTypography()
    return (
        <View testID={testID} style={{ flexDirection: "row", alignItems: "center", minHeight: sizing.rowHeight, gap: spacing.sm }}>
            <Text style={{ width: LABEL_W, fontSize: typography.fontSizeMd, color: colors.textSecondary }}>{label}</Text>
            <View style={{ flex: 1, flexDirection: "row", alignItems: "center", gap: spacing.sm }}>{children}</View>
        </View>
    )
}

export function ExportCard({ lengthMs, background = false, settings, onChange, onCancel, onExport }: {
    lengthMs: number
    /** The take is too big to play here: it exports in the background. */
    background?: boolean
    settings: ExportSettings
    onChange: (next: ExportSettings) => void
    onCancel: () => void
    onExport: () => void
}) {
    const colors = useColors()
    const overlay = useOverlay()
    const sizing = useSizing()
    const spacing = useSpacing()
    const typography = useTypography()
    const win = useMemo(videoPoints, [])
    const scale = magerie.getDevicePixelRatio() || 1
    const sizeOptions = useMemo(() => [
        { value: "full", label: `${even(win.w * scale)} × ${even(win.h * scale)}, full detail` },
        { value: "half", label: `${even(win.w)} × ${even(win.h)}, half size` },
    ], [win, scale])
    const set = (patch: Partial<ExportSettings>) => onChange({ ...settings, ...patch })
    return (
        <GlassPill
            testID="replay-export-card"
            borderRadius={sizing.radiusLg}
            boxShadow={overlay.omniShadow}
            style={{ width: CARD_W, padding: spacing.md, gap: spacing.xs }}
        >
            <Text style={{ fontSize: typography.fontSizeMd, fontWeight: typography.fontWeightSemibold, color: colors.text, marginBottom: spacing.xs }}>
                Export video
            </Text>
            <Row label="Size" testID="replay-export-size-row">
                <View style={{ flex: 1 }}>
                    <Select testID="replay-export-size" value={settings.size} options={sizeOptions} onChange={(v) => set({ size: v === "half" ? "half" : "full" })} />
                </View>
            </Row>
            <Row label="Frame rate" testID="replay-export-fps-row">
                <View style={{ flex: 1 }}>
                    <Select
                        testID="replay-export-fps"
                        value={String(settings.fps)}
                        options={[{ value: "60", label: "60 frames a second" }, { value: "30", label: "30 frames a second" }]}
                        onChange={(v) => set({ fps: v === "30" ? 30 : 60 })}
                    />
                </View>
            </Row>
            <Row label="Cursor" testID="replay-export-cursor-row">
                <Switch testID="replay-export-cursor" onPressSelf value={settings.cursor} onChange={(v) => set({ cursor: v })} />
            </Row>
            <Row label="Keys pressed" testID="replay-export-keys-row">
                <Switch testID="replay-export-keys" onPressSelf value={settings.keys} onChange={(v) => set({ keys: v })} />
            </Row>
            <Row label="Save to" testID="replay-export-folder-row">
                <Text testID="replay-export-folder" numberOfLines={1} style={{ flex: 1, fontSize: typography.fontSizeMd, color: colors.text }}>
                    {shownFolder(settings.folder)}
                </Text>
                <Pressable testID="replay-export-folder-change" onPress={() => {
                    magerie.dialog?.showOpenDialog({ title: "Save exports to", directory: true }, (paths) => { if (paths[0]) set({ folder: paths[0] }) })
                }}>
                    {({ hovered }) => (
                        <Text style={{ fontSize: typography.fontSizeMd, fontWeight: typography.fontWeightMedium, color: colors.text, opacity: hovered ? 1 : 0.85 }}>
                            Change
                        </Text>
                    )}
                </Pressable>
            </Row>
            <BodyText testID="replay-export-note" style={{ marginTop: spacing.xs, fontSize: typography.fontSizeSm, color: colors.textSecondary }}>
                {background
                    ? `Exports the whole take (${timeOf(lengthMs)}) in the background.`
                    : `Plays the whole take (${timeOf(lengthMs)}). A click or key stops it.`}
            </BodyText>
            <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: spacing.sm, marginTop: spacing.sm }}>
                <Button testID="replay-export-cancel" label="Cancel" variant="ghost" size="sm" height={sizing.controlHeightXl} onPress={onCancel} />
                <Button testID="replay-export-start" label="Export" intent="primary" size="sm" height={sizing.controlHeightXl} onPress={onExport} />
            </View>
        </GlassPill>
    )
}

/** The line a finished export leaves, in its words. */
function exportLineWords(run: Extract<ExportRun, { phase: "done" }>): string {
    const file = run.path ? magerie.fs.basename(run.path) : ""
    if (run.endedBy === "end" && file) return `Exported ${file}.`
    if ((run.endedBy === "press" || run.endedBy === "stop") && file) return `Stopped at ${timeOf(run.takeMs)}. Saved ${file}.`
    const why = (run.error ?? "it did not finish").replace(/\.$/, "")
    return file ? `${why}. Saved ${file} up to ${timeOf(run.takeMs)}.` : `Could not export: ${why}.`
}

/** A background export running: how far the child is, and Stop, which
 *  ends the video there as a click does in a window export. */
export function ExportProgressLine({ takeMs, endMs, onStop }: { takeMs: number; endMs: number; onStop: () => void }) {
    const colors = useColors()
    const overlay = useOverlay()
    const sizing = useSizing()
    const spacing = useSpacing()
    const typography = useTypography()
    return (
        <GlassPill
            testID="replay-export-progress"
            borderRadius={sizing.radiusLg}
            boxShadow={overlay.omniShadow}
            style={{ maxWidth: LINE_MAX_W, flexDirection: "row", alignItems: "center", gap: spacing.sm, paddingLeft: spacing.md, paddingRight: spacing.xs, paddingVertical: 2 }}
        >
            <BodyText testID="replay-export-progress-text" style={{ flexShrink: 1, fontSize: typography.fontSizeSm, color: colors.text }}>
                {`Exporting in the background. ${timeOf(Math.min(takeMs, endMs))} of ${timeOf(endMs)}.`}
            </BodyText>
            <Pressable testID="replay-export-stop" onPress={onStop}>
                {({ hovered }) => (
                    <View style={{ height: sizing.controlHeightXl, paddingHorizontal: spacing.sm, justifyContent: "center" }}>
                        <Text style={{ fontSize: typography.fontSizeMd, fontWeight: typography.fontWeightMedium, color: colors.text, opacity: hovered ? 1 : 0.85 }}>
                            Stop
                        </Text>
                    </View>
                )}
            </Pressable>
        </GlassPill>
    )
}

/** What a finished export leaves: the file, and a way to it. */
export function ExportDoneLine({ run, showLabel, onShow }: { run: Extract<ExportRun, { phase: "done" }>; showLabel: string; onShow: () => void }) {
    const colors = useColors()
    const overlay = useOverlay()
    const sizing = useSizing()
    const spacing = useSpacing()
    const typography = useTypography()
    const ok = !!run.path && run.endedBy !== "failed"
    return (
        <GlassPill
            testID="replay-export-done"
            borderRadius={sizing.radiusLg}
            boxShadow={overlay.omniShadow}
            style={{ maxWidth: LINE_MAX_W, flexDirection: "row", alignItems: "center", gap: spacing.sm, paddingLeft: spacing.md, paddingRight: run.path ? spacing.xs : spacing.md, paddingVertical: 2 }}
        >
            <BodyText testID="replay-export-done-text" style={{ flexShrink: 1, fontSize: typography.fontSizeSm, color: ok ? colors.text : colors.errorText, paddingVertical: run.path ? 0 : spacing.xs }}>
                {exportLineWords(run)}
            </BodyText>
            {run.path && (
                <Pressable testID="replay-export-show" onPress={onShow}>
                    {({ hovered }) => (
                        <View style={{ height: sizing.controlHeightXl, paddingHorizontal: spacing.sm, justifyContent: "center" }}>
                            <Text style={{ fontSize: typography.fontSizeMd, fontWeight: typography.fontWeightMedium, color: colors.text, opacity: hovered ? 1 : 0.85 }}>
                                {showLabel}
                            </Text>
                        </View>
                    )}
                </Pressable>
            )}
        </GlassPill>
    )
}
