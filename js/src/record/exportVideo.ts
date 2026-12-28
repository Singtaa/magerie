// A replay's video export (docs/design/record-mode.md section 5, phase 3):
// the whole take, from its start, played in real time while the window's
// own capture writes an .mp4 (native: core/record/TakeExport.h over the
// platform's capture). The face hides while it runs; the take's cursor and
// the keys pressed are drawn by the app (ReplayOverlay.tsx), so they are in
// the frames. A click or key on the board pauses the replay, which ends the
// video there. A take too big for the screen cannot play here: native runs
// its export in a headless child at the take's size (TakeExport,
// BackgroundTakeExport.h), the window plays nothing, and the face shows how
// far the child is, with Stop.

import { replayPosition, replayWindow, resumeReplay, scrubReplay, tooBigForScreen } from "./replay"
import { savedTakesFolder, savedTakesFolderPath } from "./session"
import { getRecordState, setRecordState } from "./store"
import { takeName } from "./takeName"
import type { ExportSettings } from "./types"
import type { NativeExportEvent } from "../magerie"

let settings: ExportSettings | null = null

/** The card's settings: what was last used in this window, else the
 *  defaults (full detail, 60 fps, cursor and keys on, Magerie Takes). */
export function exportSettings(): ExportSettings {
    // The folder made only when an export writes there (exportReplay).
    if (!settings) settings = { size: "full", fps: 60, cursor: true, keys: true, folder: savedTakesFolderPath() || savedTakesFolder() }
    return settings
}

export function setExportSettings(next: ExportSettings): void {
    settings = next
}

/** Tests: the next exportSettings() is the defaults again. */
export function _resetExportSettingsForTests(): void {
    settings = null
}

/** This platform can export (the Mac and Windows), this take included: one
 *  too big for the screen only where it exports in the background. */
export function exportAvailable(): boolean {
    const status = magerie.record?.exportStatus?.()
    return !!replayWindow() && !!status?.available && (!tooBigForScreen() || status.backgroundAvailable)
}

/** `folder` with the home folder as ~, as the card shows it. */
export function shownFolder(folder: string): string {
    const home = magerie.fs.homeDir
    return home && (folder === home || folder.startsWith(home + magerie.fs.separator)) ? "~" + folder.slice(home.length) : folder
}

/** `<take>.mp4` in `folder`, else `<take> 2.mp4`, and so on. */
function freePath(folder: string, name: string): string {
    const fs = magerie.fs
    for (let n = 1; ; n++) {
        const path = fs.join(folder, n === 1 ? `${name}.mp4` : `${name} ${n}.mp4`)
        if (!fs.exists(path)) return path
    }
}

function nextFrame(): Promise<void> {
    return new Promise((resolve) => requestAnimationFrame(function exportFrame() { resolve() }))
}

/** Export the take with `options` (the card's settings): the board goes
 *  back to the take's start, the face hides, and the take plays through
 *  while the video is written. Resolves once the file is written (or the
 *  export failed), with what it made; the face's line says the same. A take
 *  too big for the screen exports in the background instead. `to.path`:
 *  the .mp4 itself (a background export's child, told it by its parent). */
export async function exportReplay(options?: ExportSettings, to?: { path?: string }): Promise<{ ok: true; path: string; endedBy: string } | { ok: false; error: string }> {
    const rec = magerie.record
    const replay = replayWindow()
    const pos = replayPosition()
    if (!rec || !replay || !pos) return { ok: false, error: "This window is not a replay" }
    if (!exportAvailable()) return { ok: false, error: "Export is not available here yet" }
    if (getRecordState().exportRun?.phase === "running" || pos.scrubbing || rec.isRecording()) return { ok: false, error: "The replay is busy" }
    const background = tooBigForScreen()
    const s = options ?? exportSettings()
    settings = s
    const fs = magerie.fs
    if (!fs.exists(s.folder)) fs.mkdir(s.folder, true)
    if (!fs.exists(s.folder)) return fail(`The folder ${shownFolder(s.folder)} could not be made.`)
    const path = to?.path ?? freePath(s.folder, takeName(replay.takePath))
    setRecordState({
        exportRun: background ? { phase: "running", path, background: true, takeMs: 0, endMs: pos.endMs } : { phase: "running", path },
        punch: null,
        error: null,
    })
    if (!background) {
        // Always the whole take: the board goes back to its start first.
        if (pos.started || pos.nowMs > 0) {
            if (!(await scrubReplay(0))) return fail("The replay could not go back to its start.")
        }
        // The face is gone from the frames before the first one is taken.
        await nextFrame()
        await nextFrame()
    }
    return new Promise((resolve) => {
        const onEvent = (event: NativeExportEvent) => {
            // The child plays the take: the face shows how far it is.
            if (event.type === "progress") {
                setRecordState({ exportRun: { phase: "running", path, background: true, takeMs: event.takeMs, endMs: event.endMs } })
                return
            }
            if (event.type === "started") {
                if (event.background) return
                void resumeReplay().then((playing) => {
                    if (!playing) rec.exportStop()
                })
                return
            }
            const endedBy = !event.ok ? "failed" : event.endedBy === "pause" ? "stop" : event.endedBy
            setRecordState({
                exportRun: { phase: "done", path: event.ok ? event.path : null, endedBy, takeMs: event.takeMs, seconds: event.seconds, error: event.error || null },
            })
            resolve(event.ok ? { ok: true, path: event.path, endedBy } : { ok: false, error: event.error })
        }
        const started = rec.exportStart({ path, fullDetail: s.size === "full", fps: s.fps, audio: true, cursor: s.cursor, keys: s.keys }, onEvent)
        if (!started.ok) resolve(fail(started.error))
    })
}

function fail(error: string): { ok: false; error: string } {
    setRecordState({ exportRun: { phase: "done", path: null, endedBy: "failed", takeMs: 0, seconds: 0, error } })
    return { ok: false, error }
}

/** The export's line goes (its close, the next Play). */
export function clearExportLine(): void {
    if (getRecordState().exportRun?.phase === "done") setRecordState({ exportRun: null })
}

/** The cursor and the keys go into the frames: off only while an export
 *  runs with them off. */
export function overlayShows(): { cursor: boolean; keys: boolean } {
    const run = getRecordState().exportRun
    if (run?.phase !== "running") return { cursor: true, keys: true }
    const s = exportSettings()
    return { cursor: s.cursor, keys: s.keys }
}
