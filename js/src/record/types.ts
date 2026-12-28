// Record Mode's public types (docs/design/record-mode.md).

import type { NativeBoardHashes, NativeTakeResult } from "../magerie"
import type { LiveGraph } from "../determinism"

/** What the app tells the recorder at the press and every second. Set once
 *  by the app (`setRecordHost`); every call reads the moment. */
/** A board being written for a take: poll each frame until it says how it
 *  ended. */
export interface BoardBake {
    poll(): "pending" | { ok: true } | { ok: false; error: string }
}

export interface RecordHost {
    /** The board in this window: its saved path ("" when untitled), name,
     *  and whether it has unsaved changes. */
    getBoard(): { filePath: string; name: string; dirty: boolean }
    /** Begin writing the board as it is now to `path`, a .mage that stands
     *  alone, for an unsaved or untitled board. What must be read at once
     *  is read here (the graph, each painted layer's readback queued); the
     *  rest lands off the main thread, and the take records meanwhile. Null
     *  when it cannot begin. */
    bakeBoard(path: string): BoardBake | null
    /** The board's view and UI state, for the checkpoints. */
    getUiState(): RecordUiState
    /** Jump the board's view (a replay sets the take's). */
    setView(view: { x: number; y: number; scale: number }): void
    /** The board's nodes (those in `nodeIds`, else all) and wires as they
     *  are now, for a replay's check. */
    getBoardState(nodeIds?: string[]): ReplayBoardState
    /** Every level's content as hashes (`magerie.record.boardHashes`), for
     *  a replay's checkpoints; left out, they check the view, selection and
     *  tool alone. */
    getBoardHashes?(withEntries: boolean): NativeBoardHashes | null
    /** The board's graph, every level with its wires, for which nodes a
     *  live one (a Webpage, a Terminal) reaches: a replay counts their own
     *  way as expected. Left out, only the live nodes themselves are. */
    getLiveGraph?(): LiveGraph | null
    /** Set a node to the take's state (a replay's snap on drift). */
    snapNode(nodeId: string, patch: ReplayNodePatch): void
    /** Add a node the take made and the replay did not; remove one the
     *  take removed and the replay kept. */
    addNode(node: ReplayNode): void
    removeNode(nodeId: string): void
    /** Load the take's board at Record again (`freshReplayBoard`), for a
     *  scrub back. */
    restartBoard(): Promise<boolean>
    /** The tool, colour and brushes in hand, kept in the take's meta at
     *  Record; left out, a take keeps none. */
    getPaintState?(): RecordPaintState | null
    /** Put the take's back, at every play from 0. */
    setPaintState?(state: RecordPaintState): void
    /** File > Open Recent: a take joins it at Stop, and leaves it when it is
     *  renamed (the new name joins) or moved to the Trash. */
    addRecent?(path: string): void
    removeRecent?(path: string): void
}

/** What paints, outside the board: the tool in hand, the colour every paint
 *  tool paints with, and each paint tool's brush. A replay puts the take's
 *  back, or its strokes paint with whatever brush is picked then. */
export interface RecordPaintState {
    /** The active tool (ActiveTool). */
    tool: string
    /** Hex. */
    color: string
    /** By paint tool (PaintTool): its preset id and BrushSettings. */
    tools: Record<string, { presetId: string; settings: Record<string, unknown> }>
}

/** The board's own door to its paint state (GraphContentArea fills it). */
export interface RecordPaintDoor {
    get(): RecordPaintState
    /** Synchronous: the next input paints with it. A tool `tools` leaves
     *  out keeps its own. */
    set(state: RecordPaintState): void
}

/** Where a replay's take is, for its face. */
export interface ReplayPosition {
    nowMs: number
    endMs: number
    playing: boolean
    /** Played at all since the window opened (before, Play starts it). */
    started: boolean
    /** A scrub's catch-up runs. */
    scrubbing: boolean
    /** A person's press or key paused it. */
    pausedByPerson: boolean
}

/** A board node as a replay compares it with the take. */
export interface ReplayNode {
    id: string
    type: string
    x: number
    y: number
    width?: number
    height?: number
    label?: string
    params: Record<string, unknown>
}

export interface ReplayBoardState {
    nodes: ReplayNode[]
    wireIds: string[]
}

export interface ReplayNodePatch {
    x?: number
    y?: number
    width?: number
    height?: number
    label?: string
    params?: Record<string, unknown>
}

export interface RecordUiState {
    /** Pan (screen px of the world origin) and zoom; null when no board. */
    view: { x: number; y: number; scale: number } | null
    selection: string[]
    tool: string
    /** The subgraph level shown, outermost first; [] at the root. */
    subgraphPath: string[]
}

/** The recorder as the UI sees it. */
export interface RecordState {
    recording: boolean
    /** The one running is a talk's (Voice Notes saves it by itself): nothing here shows it. */
    quiet: boolean
    /** Date.now() at Record; 0 when not recording. */
    startedAt: number
    /** The last take this window saved. */
    lastTake: NativeTakeResult | null
    /** Why the last Record or Stop failed; null after a good one. */
    error: string | null
    /** A replay window's punch-in: recording, or what Stop made of it
     *  (until the next Play, scrub or Record from here); null for none. */
    punch: PunchIn | null
    /** A replay window's video export: running (the face hides), or how the
     *  last one ended (its line, until the next Play or Export); null for none. */
    exportRun: ExportRun | null
}

/** The export's settings in a replay window (the Export card). */
export interface ExportSettings {
    /** "full": window points times the display's scale; "half": window points. */
    size: "full" | "half"
    fps: 60 | 30
    /** The take's cursor drawn into the frames. */
    cursor: boolean
    /** The keys pressed, drawn into the frames. */
    keys: boolean
    /** Where the .mp4 goes (Magerie Takes in Movies by default). */
    folder: string
}

/** An export in a replay window: "running" from Export until the file is
 *  written (the face hides), then what it made. A take too big for the
 *  screen exports in the background (a headless child): the face stays,
 *  with the take time the child is at. */
export type ExportRun =
    | { phase: "running"; path: string; background?: false }
    | { phase: "running"; path: string; background: true; takeMs: number; endMs: number }
    | {
          phase: "done"
          /** The file written; null when none was. */
          path: string | null
          /** "end": the whole take; "press": a click or key stopped it at
           *  `takeMs`; "failed": it did not finish (`error`). */
          endedBy: "end" | "press" | "stop" | "failed"
          takeMs: number
          seconds: number
          error: string | null
      }

/** What started or stopped a take: a press in the replay's bar, which is not in
 *  the take, or a call (a talk, a board switch, a test). */
export type RecordVia = "press" | "call"

export interface RecorderPanelProps {
    /** Distance from the window's bottom edge, px. */
    bottomInset?: number
}

/** A punch-in in a replay window (docs/design/record-mode.md section 9,
 *  states 6 and 7): Record from here, then what Stop made of it. */
export interface PunchIn {
    /** Where on the played path it starts, ms. */
    atPathMs: number
    /** recording: the board is live and the take records (and, once Stop
     *  is pressed, until the recording is in the take); added: it went in;
     *  onItsOwn: the take changed meanwhile, so it is a take of its own;
     *  failed: it could not go in (saved on its own too, when there is a
     *  file). */
    phase: "recording" | "added" | "onItsOwn" | "failed"
    /** Its id in the take (added), or the one it would have been. */
    recording?: number
    /** Saved on its own: the file. */
    ownPath?: string
    /** Failed: why, in words. */
    error?: string
}

/** A point on the played path where a punch-in starts, for the scrubber's
 *  tick and its menu (state 5). */
export interface PunchPoint {
    /** On the played path, ms. */
    pathMs: number
    /** The recording in use from here. */
    inUse: number
    /** The recording they were punched into (the original from here). */
    parent: number
    /** The recordings that can play from here, newest first: the ones
     *  punched in here and the one they were punched into. */
    choices: { id: number; lengthMs: number; started: string }[]
}

/** A replay window's take (record/replay.ts). */
export interface ReplayWindow {
    /** The .mgr, only ever read. */
    takePath: string
    /** The board the window loaded: a clone of the take, in the session folder. */
    scratchPath: string
    /** The take's file name without .mgr. */
    name: string
    /** take_meta, each value as written. */
    meta: Record<string, string>
    /** Where the player puts the take's pasted files. */
    payloadDir: string
}

/** One line of a replay's report: where the board was held or snapped. */
export interface ReplayReportLine {
    /** Take time, ms. */
    t: number
    /** Expected: a node whose content is live (a Webpage, a Terminal)
     *  went its own way, as it may. */
    kind: "slip" | "drift" | "expected"
    text: string
}

/** What a replay has cost, for its report: the native player's own work a
 *  frame (less the app's handlers, which a person's input costs too) and the
 *  JS check's a step. */
export interface ReplayCost {
    loadMs: number
    ticks: number
    playerUsMean: number
    playerUsMax: number
    steps: number
    checkUsMean: number
    checkUsMax: number
    /** Checkpoints the board was checked at. */
    checkpoints: number
}

/** A take recorded and replayed in one go (tests: `recordAndReplayForTests`). */
export interface TakeRoundTrip {
    /** The board as it is at Record: called before the take and again
     *  before its replay. The host (`setRecordHost`) shows a saved board
     *  with no unsaved changes, so the take clones its file. */
    setUp: () => void | Promise<void>
    /** What a person does while the take records. */
    act: () => void | Promise<void>
    /** One frame of the app (`advanceFrames(1)`): the replay plays on it. */
    frame: () => void
    /** Where the replay's scratch board goes. */
    scratchDir: string
    /** Frames the replay may take, a hang's bound (10 000). */
    maxFrames?: number
}

export interface TakeRoundTripResult {
    take: string
    /** Drift, expected and slip, in take order: [] when the replay was the take. */
    report: ReplayReportLine[]
    cost: ReplayCost
}

/** A background export's job, as its parent wrote it (job.json in the
 *  job's folder; exportJob.ts reads it). */
export interface ExportJob {
    take: string
    /** The .mp4 to write. */
    out: string
    fps: 60 | 30
    cursor: boolean
    keys: boolean
}
