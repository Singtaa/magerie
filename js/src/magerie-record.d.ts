// Mirrors src/core/scripting/bindings/RecordBindings.cpp (Record Mode's take
// recorder, src/core/record/TakeRecorder.h). A take is one .mgr file: the
// board's .mage tables at Record plus take_* tables.

export interface NativeTakeStartOptions {
    /** The .mgr written while the take runs (the support folder). */
    path: string
    /** A saved, clean .mage cloned as the take's board; omit when the
     *  board was baked to `path` already. */
    cloneFrom?: string
    /** One JSON object, written into take_meta one row a member. */
    metaJson?: string
    /** The finish moves the file to "<saveBeside> N.mgr", the first free N. */
    saveBeside?: string
    /** The board is still being written to `path` (an unsaved board's bake,
     *  off the main thread): the take records from now, and its rows wait
     *  for boardReady. */
    boardPending?: boolean
    /** A talk's: no board in the file (take_meta `board` is "none"), so it
     *  does not replay. Files keep a name, a size and a hash, a terminal
     *  only `typed` rows. */
    light?: boolean
    /** A punch-in: the take this recording goes into at the finish (one
     *  atomic replace), in place of saveBeside. Refused when another window
     *  records into it, or it is gone. */
    punchInto?: string
    /** The recording it was punched into (1 for the first). */
    punchParent?: number
    /** Where in that recording's own time it starts, ms. */
    punchAtMs?: number
}

/** What stop() says at once; the file is finished after (start's ended). */
export interface NativeTakeStopped {
    /** Where the take is being written. */
    path: string
    endMs: number
    stoppedBy: "press" | "key" | "call" | "failure"
    startWallClock: string
    /** The write that failed, when that ended it. */
    error?: string
}

export interface NativeTakeCounts {
    input: number
    pointer: number
    keys: number
    deltas: number
    ui: number
    checkpoints: number
    keyframes: number
    payloads: number
    timeline: number
    onPanel: number
}

export interface NativeTakeResult {
    /** Where the .mgr is now (beside the board, or in the support folder). */
    path: string
    endMs: number
    /** "failure": a write the disk refused; "crash": recovered at launch. */
    stoppedBy: "press" | "key" | "call" | "failure" | "crash"
    startWallClock: string
    counts: NativeTakeCounts
    /** False when a write failed (the file holds what reached it) or a
     *  pasted file was lost. */
    complete: boolean
    /** A write failed, and the take stopped there. */
    failed?: boolean
    /** Why the take is not complete, in words ("the disk is full"). */
    error?: string
    /** Pasted files the take could not read whole (moved or changed since
     *  the paste): each is in the take with no bytes (size -1). */
    lost?: string[]
    /** Set when the move beside the board failed. */
    moveError?: string
    /** A punch-in that went into its take: the take (path is it too). */
    foldedInto?: string
    /** A punch-in's recording in its take; saved on its own, the one it
     *  would have been. */
    recording?: number
    /** A punch-in saved on its own beside its take (path), and why. */
    onItsOwn?: boolean
    foldError?: string
}

export interface NativeTakeStatus {
    recording: boolean
    path: string
    elapsedMs: number
    events: number
    deltas: number
    /** What this take has cost the main thread (also take_meta "cost"). */
    cost: NativeTakeCost
    /** The writer thread's work so far (off the main thread); null when no
     *  take runs. */
    writer: NativeTakeWriterStats | null
}

export interface NativeTakeWriterStats {
    /** Row transactions committed (one every 200 ms with rows). */
    commits: number
    /** Payload transactions: one a payload (a paste, a terminal drain). */
    payloads: number
    rows: number
    rowBytes: number
    payloadBytes: number
    /** Time in those transactions, total and slowest. */
    writeMs: number
    writeMaxMs: number
}

/** The recorder's hooks, timed: calls, their total, mean and slowest. */
export interface NativeTakeCost {
    calls: number
    mainMs: number
    meanUs: number
    maxUs: number
    /** The hook the slowest call was in (pointer, graph, payload, ...). */
    maxIn: string
    /** The same cost a frame (an App::Update): frames counted, the ones with
     *  recorder work, their p50, p99 and slowest in µs (the percentiles over
     *  the last 4096 such frames), and how many went over the budget
     *  (100 µs). Absent in takes recorded before 9 Nov 2026. */
    frames?: number
    framesWithWork?: number
    frameP50Us?: number
    frameP99Us?: number
    /** The same frames' p99 in wall time: preemption and any wait included. */
    frameWallP99Us?: number
    frameMaxUs?: number
    framesOverBudget?: number
    /** The same cost by hook (pointer, key, graph, checkpoint, payload, ...). */
    byHook?: Record<string, { calls: number; meanUs: number; maxUs: number }>
    /** In take_meta's cost only: the writer thread's work, every row in. */
    writer?: NativeTakeWriterStats
}

export interface NativeTakePlayStatus {
    loaded: boolean
    playing: boolean
    /** Take time, ms from Record. */
    nowMs: number
    endMs: number
    /** Input rows dispatched since the take loaded. */
    dispatched: number
    rows: number
    pastes: number
    /** The next row to dispatch. */
    next: number
    /** That row's take time, -1 past the last: every row before it has
     *  played (a job's turn waits for that). */
    nextMs: number
    /** A person's press or key paused it (the replay face shows Play). */
    pausedByPerson: boolean
    /** Where the gate holds the clock, -1 for none. */
    gateMs: number
    /** Since Play: the dialogs the app asked for and the take answered, the
     *  answers it reached with no ask (after a wait, holdMs, of up to 2 s),
     *  the asks it cancelled (none ahead at the end, or a play from
     *  elsewhere), and the asks waiting now. No dialog shows while a take
     *  plays. */
    dialogs: { answered: number; missed: number; cancelled: number; waiting: number; holdMs: number }
    /** Since Play: the Webpage renders the app asked for and the take
     *  answered with its PNG (the page is never loaded), the take's renders
     *  no ask took (within 2 s of take time), the asks cancelled, the asks
     *  refused (no render of that address ahead in the take), and the asks
     *  waiting now. */
    web: { answered: number; missed: number; cancelled: number; refused: number; waiting: number }
    /** The open's read of the take, ms. */
    loadMs: number
    /** Since Play: frames ticked, the player's own cost a frame (the tick
     *  less the app's handlers behind its doors), and those handlers all told. */
    ticks: number
    ownUsMean: number
    ownUsMax: number
    doorsMs: number
    /** Frames this play an on-screen export's pace held back: each came
     *  late, so took the take on by two video frames only (#1166). */
    paced: number
    /** The take's window at its start, in points (0 x 0 for a take with
     *  none): a replay plays, and exports, at this size. */
    window: { w: number; h: number }
    /** The take's largest window against the screen's room (0 x 0 when the
     *  platform does not say): a take that does not fit does not play. */
    screen: { fits: boolean; take: { w: number; h: number }; room: { w: number; h: number } }
}

/** A replay's video export (exportStart). */
export interface NativeExportSettings {
    /** The .mp4 to write; it is written beside itself and renamed there. */
    path: string
    /** Window points times the display's scale (true, the default), else
     *  window points. */
    fullDetail?: boolean
    /** A constant frame rate (60). */
    fps?: number
    /** The app's sound as its own track (true). */
    audio?: boolean
    /** The replayed cursor drawn in the frames (true): the capture leaves
     *  the OS's out (record/ExportCursor.h). */
    cursor?: boolean
    /** The keys pressed drawn in the frames (true). The window's overlay
     *  draws them (JS); a background export hands it to its child. */
    keys?: boolean
}

export type NativeExportEvent =
    /** A background export's (a take too big for the screen: a headless
     *  child exports it, record/BackgroundTakeExport.h) carry
     *  `background: true`; its "started" asks for no play. */
    | { type: "started"; background?: boolean }
    /** A background export: where the child's take is, a few times a second. */
    | { type: "progress"; background?: boolean; takeMs: number; endMs: number }
    | {
          type: "finished"
          background?: boolean
          ok: boolean
          /** The file written; "" when none was. */
          path: string
          error: string
          /** "end" the take's end, "press" a person's click or key, "pause" a
           *  call paused it, "stop" exportStop, "failed" the capture. */
          endedBy: "end" | "press" | "pause" | "stop" | "failed"
          /** The video's length, s, and the take time it played, ms: the
           *  same span, the video on the take's clock (a gate's hold adds
           *  nothing). */
          seconds: number
          takeMs: number
          frames: number
          newFrames: number
          /** Of newFrames, those read back to memory for the encoder. A
           *  headless export's go from the GPU straight into the encoder's
           *  buffers where the platform can (the Mac): 0 there. A window
           *  capture's are the OS's: 0. */
          readBack: number
          dropped: number
          /** A headless export's: video session frames its steps drew
           *  without, each waiting past 2 s for its frame at the take's
           *  time (or skipped, stalled since). 0 elsewhere. */
          videoLate: number
          width: number
          height: number
          /** Audio sample frames written (0: the take was silent). */
          audioFrames: number
          /** Whether the process that wrote it may open a sound output: false
           *  in a headless Magerie (a background export's child, `magerie
           *  export-take`), which makes no sound on the speakers, during the
           *  export or after. */
          soundOutput: boolean
      }

/** A scripted capture through the take's frame clock (tests only). Times
 *  are ms on the capture's clock; ids name its frames. */
export interface NativeFrameClockScript {
    fps: number
    steps: Array<
        | { note: [hostMs: number, takeMs: number] }
        | { frame: [hostMs: number, id: number] }
        | { audio: [hostMs: number, ms: number] }
        | { finish: number }
    >
}

export interface NativeFrameClockResult {
    /** The output frames in order, as runs: [frame id, how many]. */
    shown: Array<[id: number, count: number]>
    written: number
    released: number[]
    /** Per audio step: the stretches of the block the take moved through,
     *  [ms from the block's start, ms long, take ms at its start]; null
     *  while the notes do not reach its end. */
    audio: Array<Array<[offsetMs: number, ms: number, takeMs: number]> | null>
}

export interface NativeExportStatus {
    /** This platform captures its window (macOS). */
    available: boolean
    running: boolean
    phase: "idle" | "starting" | "armed" | "running" | "finishing"
    path: string
    /** The export runs in a headless child (a take too big for the screen). */
    background: boolean
    /** A take too big for the screen exports here, in a headless child
     *  (the Mac so far). */
    backgroundAvailable: boolean
}

/** One press of Record inside a take (format 3, take_segments). */
export interface NativeTakeRecording {
    id: number
    /** The recording it was punched into; 0 for the first. */
    parent: number
    /** Where in the parent's own time it starts, ms. */
    atMs: number
    /** Its own length, ms. */
    endMs: number
    /** The wall clock at its press (UTC ISO). */
    started: string
}

/** A stretch of the played path: `recording`'s rows from fromMs to toMs
 *  (null: to its end) play at their time + shiftMs. */
export interface NativeTakePathSpan {
    recording: number
    fromMs: number
    toMs: number | null
    shiftMs: number
}

export interface NativeTakeRecordings {
    /** The file as read now: a switch is refused when it changed since. */
    identity: string
    /** The played path's length, ms. */
    endMs: number
    recordings: NativeTakeRecording[]
    path: NativeTakePathSpan[]
}

/** A take's row tables (src/core/record/TakeFormat.h owns their shape). */
export type NativeTakeTable = "input" | "deltas" | "checkpoints" | "ui" | "keyframes"

export interface NativeTakeView {
    x: number
    y: number
    scale: number
}

// Input rows (take_input): what the App's doors heard.
export interface NativeTakeStateRow { t: number; k: "state"; x: number; y: number; bs: number; m: number; cursor: string; override: string; custom: boolean; focus: string; w: number; h: number; scale: number; focused: boolean }
export interface NativeTakePointerRow {
    t: number
    k: "ptr"
    e: "down" | "move" | "up" | "cancel" | "enter" | "leave"
    x: number
    y: number
    b: number
    bs: number
    m: number
    /** Left out for a mouse; then p is 1, tilt and twist 0. */
    dev?: "pen" | "touch"
    p?: number
    tx?: number
    ty?: number
    tw?: number
    eraser?: true
    id?: number
    ts?: number
    injected?: true
    /** Over the Recorder panel. */
    ui?: true
}
/** hidden: typed into a password prompt; key and code are empty. door:
 *  "equivalent" came in as a Mac key equivalent (the menu bar first); left
 *  out, through the app's key door. */
export interface NativeTakeKeyRow { t: number; k: "key"; e: "down" | "up"; key: string; code: string; m: number; repeat?: true; composing?: true; hidden?: true; door?: "equivalent" }
export interface NativeTakeModsRow { t: number; k: "mods"; m: number }
export interface NativeTakeScrollRow { t: number; k: "scroll"; dx: number; dy: number; x: number; y: number; wheel?: true }
export interface NativeTakePinchRow { t: number; k: "pinch"; mag: number; x: number; y: number }
export interface NativeTakeDropRow { t: number; k: "drop"; x: number; y: number; files: { path: string; size: number; mtime: number }[] }
/** hidden: typed into a password prompt; text is empty. */
export interface NativeTakeTextRow { t: number; k: "text"; e: "insert" | "mark" | "unmark"; text: string; focus: string; hidden?: true }
/** A named style, a custom image by its take_cursors hash, or custom: null (cleared). */
export interface NativeTakeCursorRow { t: number; k: "cursor"; style?: string; override?: true; custom?: string | null; w?: number; h?: number; hx?: number; hy?: number }
export interface NativeTakeWindowRow { t: number; k: "window"; w: number; h: number }
/** The window gained (in) or lost key focus. */
export interface NativeTakeFocusRow { t: number; k: "focus"; in: boolean }
/** The OS took the pointer capture: a drag cut short. */
export interface NativeTakeLostRow { t: number; k: "lost" }
/** The display's backing scale changed. */
export interface NativeTakeScaleRow { t: number; k: "scale"; scale: number }
/** A dialog's answer as the app got it: an alert's button (index, label),
 *  the files an open picked (their bytes kept as dialogFile payloads), the
 *  path a save gave, the colour an eyedropper sampled. Nothing picked: a
 *  cancel. */
export interface NativeTakeDialogRow {
    t: number
    k: "dialog"
    kind: "alert" | "open" | "save" | "eyedropper"
    button?: number
    label?: string
    files?: { path: string; size: number; mtime: number; dir?: true }[]
    path?: string
    color?: string
}
export type NativeTakeInputRow =
    | NativeTakeStateRow | NativeTakePointerRow | NativeTakeKeyRow | NativeTakeModsRow | NativeTakeScrollRow
    | NativeTakePinchRow | NativeTakeDropRow | NativeTakeTextRow | NativeTakeCursorRow | NativeTakeWindowRow
    | NativeTakeFocusRow | NativeTakeLostRow | NativeTakeScaleRow | NativeTakeDialogRow

/** A node as a take holds it; rows() inlines its params. */
export interface NativeTakeNodeState {
    type: string
    label: string
    x: number
    y: number
    /** -1: sized by its content. */
    w: number
    h: number
    rot: number
    /** h hidden, m minimal, e exported, @<managedBy>. */
    flags: string
    params: Record<string, unknown>
}

// Delta rows (take_deltas): the graph's changes, per graph `g`.
export type NativeTakeDeltaRow =
    | ({ t: number; k: "nodeAdded"; g: string; node: string } & NativeTakeNodeState)
    | { t: number; k: "nodeRemoved"; g: string; node: string }
    | { t: number; k: "nodeMoved"; g: string; node: string; x: number; y: number }
    | { t: number; k: "nodeResized"; g: string; node: string; w: number; h: number; rot: number }
    | { t: number; k: "nodeRenamed"; g: string; node: string; label: string }
    | { t: number; k: "nodeFlags"; g: string; node: string; flags: string }
    /** `values` holds the changed keys' new values. */
    | { t: number; k: "params"; g: string; node: string; keys: string[]; values: Record<string, unknown> }
    | { t: number; k: "wireAdded" | "wireRemoved"; g: string; wire: string; from: string; fromPort: string; to: string; toPort: string }
    /** An undo journal event (ActionLog). */
    | { t: number; k: "action"; id: string; e: "append" | "undo" | "redo" | "merge"; log: string; kind: string; scope: string; label: string }

/** Every second: what a player compares. `rects` holds the node rects that
 *  changed since the take's last checkpoint ([x, y, w, h]; all in the first). */
export interface NativeTakeCheckpointRow {
    t: number
    k: "checkpoint"
    view: NativeTakeView | null
    selection: string[]
    tool: string
    subgraphPath: unknown[]
    rects: Record<string, [number, number, number, number]>
    wires: number
    /** The board's content hash whole (absent in a take from before them),
     *  then by node id and by "w:" + wire id the hashes that changed since
     *  the last checkpoint (all in the first), and the ones gone since. */
    board?: string
    hashes?: Record<string, string>
    gone?: string[]
}

/** A board's content as hashes (src/core/record/BoardHash.h). */
export interface NativeBoardHashes {
    board: string
    nodes?: Record<string, [string, string, string]>
    wires?: Record<string, string>
}

/** Every graph whole, so a player can scrub. */
export interface NativeTakeKeyframeRow {
    t: number
    k: "keyframe"
    view: NativeTakeView | null
    graphs: {
        id: string
        nodes: ({ id: string } & NativeTakeNodeState)[]
        wires: { id: string; from: string; fromPort: string; to: string; toPort: string }[]
    }[]
}

/** JS's own notes (selection, view, paste, web, terminal...), as JS wrote them. */
export interface NativeTakeUiRow {
    t: number
    k: string
    [field: string]: unknown
}

export interface NativeTakeRowOf {
    input: NativeTakeInputRow
    deltas: NativeTakeDeltaRow
    checkpoints: NativeTakeCheckpointRow
    ui: NativeTakeUiRow
    keyframes: NativeTakeKeyframeRow
}

declare module "./magerie" {
  interface MagerieGlobal {
    // Absent in some test hosts: null-check.
    record?: {
      /** `ended` once the take's file is finished, however it ends: stop, a
       *  write the disk refused (the take stops at once), the window closing. */
      start(options: NativeTakeStartOptions, ended?: (result: NativeTakeResult) => void): { ok: true; path: string } | { ok: false; error: string };
      /** A take's file of its own: `path`, else "<stem> 2.mgr", ..., the
       *  first this process makes exclusively. A board JS bakes goes there;
       *  a clone (start's cloneFrom) reserves its own, and start's `path` says where. */
      reserve(path: string): { ok: true; path: string } | { ok: false; error: string };
      /** A reservation no take started on: its file and lock go. False for
       *  a path not reserved here, or one a take writes. */
      release(path: string): boolean;
      /** The board a take started with boardPending is written (ok), or
       *  could not be: the take fails and says `error`. False when no take
       *  waits for one. A take that ends blocking (the quit) before it
       *  lands fails the same way. */
      boardReady(ok: boolean, error?: string): boolean;
      /** Ends the take at once; the writer finishes the file on its own
       *  thread and start's `ended` follows. null when no take runs. */
      stop(via: "press" | "key" | "call"): NativeTakeStopped | null;
      /** `provider()` returns this window's view, selection, tool and
       *  subgraph level as one JSON string; the recorder reads it for each
       *  checkpoint (at most once a second, after activity). null clears. */
      setUiStateProvider(provider: (() => string) | null): void;
      /** Test mode only: waits for every take ending to finish (their
       *  `ended` called); the last one's result, null for none. */
      _finishEndingForTests?(): NativeTakeResult | null;
      /** Test mode only: the running take stops as a crash stops it. */
      _abandonForTests?(): void;
      /** Test mode only: one more player tick with no layout or draw
       *  between, as a platform's second Update in one frame gives; true
       *  when a row went out. */
      _tickPlayerForTests?(): boolean;
      /** Test mode only: exports go to a capture with no window or file,
       *  one frame a frame-loop tick, placed by the take's clock as the
       *  platform's are. */
      _fakeExportCaptureForTests?(on: boolean): void;
      /** Tests: how long a take's dialog answer waits for the app's ask, ms
       *  (2000); < 0 hands it back. */
      _dialogWaitForTests?(ms: number): void;
      /** Test mode only: the screen's room for a replay's window, in
       *  points, instead of the platform's; 0, 0 hands it back. */
      _screenRoomForTests?(w: number, h: number): void;
      /** Test mode only: exports draw the app's own frames a step at a
       *  time into a real .mp4, as a headless app's do; off brings the
       *  window's capture back. readBack: every step reads its frame back
       *  instead of the GPU copying it into the encoder. */
      _offscreenExportCaptureForTests?(on: boolean, readBack?: boolean): void;
      /** Test mode only: up to `n` export steps (App::StepFrame) while the
       *  export drives frames, as the headless host runs them; the steps run. */
      _stepExportForTests?(n: number): number;
      /** Test mode only: the next export step throws, its readback fails,
       *  or its frame's GPU copy into the encoder fails ("capture"), as a
       *  broken step would. */
      _faultExportStepForTests?(kind: "throw" | "readback" | "capture"): void;
      /** Test mode only: a sine on the wall clock through the sound's
       *  joins at the holds a scripted clock makes (TakeSoundJoin). */
      _soundJoinForTests?(script: { rate: number; crossfade?: boolean; freq: number; amp: number; block: number; wallMs: number; notes: Array<[number, number]> }): { written: number; fade: number; lagMax: number; joins: number[]; windows: number[][] } | null;
      /** Test mode only: what an export's last frame drew for the cursor
       *  (record/ExportCursor.h); kind "" before its first. */
      /** Test mode only (#1166): the export's kept cursor images go, and the
       *  platform's next `n` image calls answer as if it had none. False with
       *  no export here. */
      _failExportCursorImagesForTests?(n: number): boolean;
      _exportCursorForTests?(): {
          kind: string; drawn: boolean; pointerX: number; pointerY: number; x: number; y: number; width: number; height: number; customWidth: number; customGeneration: number
          /** A drag from another app: the items drawn, the count, its badge's rect and the first item's. */
          dragItems: number; dragCount: number; badge: boolean
          badgeX: number; badgeY: number; badgeWidth: number; badgeHeight: number
          itemX: number; itemY: number; itemWidth: number; itemHeight: number
      } | null;
      /** Test mode only: the output frames a scripted capture places. */
      _frameClockStepsForTests?(script: NativeFrameClockScript): NativeFrameClockResult | null;
      /** Test mode only: every take write fails as on a full disk. */
      _failWritesForTests?(on: boolean): void;
      /** Tests: the next payload's write fails as on a full disk. */
      _failNextPayloadForTests?(): void;
      /** Test mode only: the next punch-in's fold into its take fails after
       *  its copy is made. */
      _failNextFoldForTests?(): void;
      /** Test mode only: payloads go in chunks of `bytes`; 0 restores. */
      _setChunkBytesForTests?(bytes: number): void;
      /** Test only: the most that may wait for the disk before the take
       *  fails (256 MB); 0 restores it. */
      _setQueueCapForTests?(bytes: number): void;
      /** Test only: recover as another instance would, this process's takes
       *  judged by their locks alone (#1123). */
      _recoverAsAnotherInstanceForTests?(folder: string): NativeTakeResult[];
      /** The takes in `folder` a crash left unfinished, each finished from
       *  its rows ("recovered", ended at its last row) and moved beside its
       *  board. A take any instance still writes is left alone (its writer
       *  holds an OS lock on "<take>.lock", #1123). An empty file whose lock
       *  is free, a reservation whose board never landed, is deleted. */
      recover(folder: string): NativeTakeResult[];
      /** recover() on a thread of its own: done(results) on the main thread
       *  (a long take's finish never stalls a launch). False when this
       *  window has no recorder. */
      recoverInBackground(folder: string, done: (results: NativeTakeResult[]) => void): boolean;
      isRecording(): boolean;
      /** Test mode only: the running take's clock jumps `ms` on. */
      _advanceClockForTests?(ms: number): void;
      status(): NativeTakeStatus | null;
      /** Take time in ms, to the microsecond; while the app handles an
       *  input the take has a row for, that row's time. 0 when no take runs. */
      nowMs(): number;
      /** One JSON object. A "timeline" note with a `text` also becomes a
       *  readable line (`kind`, optional `coalesce` key). */
      note(stream: "timeline" | "checkpoint" | "ui", json: string): void;
      /** A file's bytes (read and hashed on the writer thread), text, or
       *  bytes in hand (`data`), into take_payloads. Returns its seq, 0 when
       *  no take runs. */
      addPayload(payload: { kind: string; name?: string; mime?: string; path?: string; text?: string; data?: ArrayBuffer }): number;
      /** The Recorder panel's rect in window points; w or h <= 0 clears. */
      setPanelRect(x: number, y: number, w: number, h: number): void;
      /** A row table of a take, each row decoded by the native format and
       *  whole (params inlined). Refused whole when a row does not decode or
       *  names params the take lacks. */
      rows<T extends NativeTakeTable>(path: string, table: T): { ok: true; rows: NativeTakeRowOf[T][] } | { ok: false; error: string };
      /** Test mode only: the readable layer built again from a take's
       *  stored rows, as Stop builds it. */
      _timelineForTests?(path: string): { lines: { t: number; tEnd: number; kind: string; text: string; count: number }[]; markdown: string } | null;
      /** Test mode only: a row decoded and encoded again (params stay
       *  hashes); null when it does not decode. */
      _roundTripForTests?(table: NativeTakeTable, json: string): string | null;
      /** A take_* table of a .mgr as stored cells (a blob reads as its byte
       *  length), as any SQLite client sees them: for agent tools and the
       *  format's tests; the app reads rows(). Null when the file or table
       *  cannot be read. */
      readTable(path: string, table: string): Record<string, string | number | null>[] | null;
      /** This window becomes a replay of the take at `mgrPath`: its board is
       *  cloned to `scratchPath` for the window to load (the .mgr is only
       *  read), and this window's recorder refuses Start from then on. In
       *  `holdFolder` it says that it shows the take: heldOpen. */
      openReplay(mgrPath: string, scratchPath: string, holdFolder?: string): { ok: true; meta: Record<string, string> } | { ok: false; error: string };
      /** A replay window shows the take at `path`, in this instance or another. */
      heldOpen(holdFolder: string, path: string): boolean;
      /** This window is a board again, and may record. */
      closeReplay(): void;
      /** A take's recordings and its played path; null when it cannot be read. */
      recordings(path: string): NativeTakeRecordings | null;
      /** take_edits rows (each a JSON text, `{"recording": n, "use": bool}`)
       *  into the take by one atomic replace, off the main thread, while it
       *  is the file `identity` (recordings()'s) names: done("") when it is
       *  replaced, else why, and the take is as it was. False when this
       *  window has no recorder. */
      editTake(path: string, identity: string, rows: string[], done: (error: string) => void): boolean;
      /** The replay's player reads its take again (a punch-in or a switch
       *  changed it), pasted files into `payloadDir`; the board is the
       *  caller's to start over. */
      reloadReplay(mgrPath: string, payloadDir: string): { ok: true } | { ok: false; error: string };
      /** Test mode only: append a raw row to a take's row table (a row from
       *  another build, or a damaged write). */
      _appendTakeRowForTests?(path: string, table: NativeTakeTable, kind: string, json: string): boolean;
      /** Test mode only: the played path of a take's recordings
       *  (`[{id, parent, atMs, endMs}]`) with its take_edits rows (each a JSON
       *  text): the spans it plays, recording by recording. */
      _playedPathForTests?(recordingsJson: string, editsJson: string): { recording: number; fromMs: number; toMs: number | null; shiftMs: number }[] | null;
      /** Test mode only: set a take_meta row (a take from another build). */
      _setTakeMetaForTests?(path: string, key: string, value: string): boolean;
      /** The replay's take plays from `fromMs` (0) at `rate` (1 is real
       *  time; 0 dispatches every row as fast as the frames go). False when
       *  no take is loaded. */
      play(options?: { fromMs?: number; rate?: number }): boolean;
      pause(): void;
      /** The player does not pass take time `ms` (its clock waits there)
       *  until the gate moves; < 0 lifts it. Play lifts it. */
      setGate(ms: number): void;
      /** Go on from where pause() left the take, at `rate` (the same when
       *  left out); false at its end. */
      resume(rate?: number): boolean;
      /** Pause on reaching take time `ms`, once every row and change before
       *  it is through (a scrub's catch-up); < 0 clears it. */
      playUntil(ms: number): void;
      /** The take's board at Record, cloned afresh to `scratchPath`. */
      cloneBoard(mgrPath: string, scratchPath: string): { ok: true } | { ok: false; error: string };
      playStatus(): NativeTakePlayStatus | null;
      /** The loaded take's key presses, take order: [take ms, key, code,
       *  modifiers (magerie.Modifier bits)], each down but a held key's
       *  repeats. Null with no player. */
      playKeys(): Array<[number, string, string, number]> | null;
      /** The loaded take's dialog answers, take order: [take ms, kind
       *  ("alert" | "open" | "save" | "eyedropper"), name (the first file an
       *  open picked, the name a save gave, the colour sampled; "" for a
       *  cancel), how many more files the open picked, an alert's button].
       *  Null with no player. */
      playDialogs(): Array<[number, string, string, number, string]> | null;
      /** The video posters the loaded take's board showed: each one's key
       *  (`youtube-<id>`), the oEmbed's words as recorded, and its
       *  thumbnail in the replay's work folder ("" when the take has none).
       *  Null with no player. */
      playPosters(): Array<{ key: string; poster: { title: string; author: string; thumbnailUrl: string; width: number; height: number; durationSec?: number }; path: string }> | null;
      /** The playing take's time in ms, to the microsecond; while a row is
       *  handled, that row's time. */
      playNowMs(): number;
      /** The file holds a take (take_input and take_meta). */
      isTake(path: string): boolean;
      /** A steady clock, µs: a replay times its own work with it. */
      clockUs(): number;
      /** The param keys a board's hashes skip (determinism's VOLATILE_PARAM_KEYS). */
      setVolatileParamKeys(keys: readonly { key: string; inside?: string }[]): void;
      /** The board now as a take's checkpoint hashes it, over every graph:
       *  its hash whole and, with `withEntries`, each node's ([hash, type,
       *  label]) and each wire's. Null without a graph registry. */
      boardHashes(withEntries: boolean): NativeBoardHashes | null;
      /** Capture this window for the replay's next play (core/record/
       *  TakeExport.h): the video starts at the play's first frame and ends
       *  when the play stops (the take's end, a person's click or key) or at
       *  exportStop. `onEvent` hears "started" (play now), then "finished". */
      exportStart(settings: NativeExportSettings, onEvent: (event: NativeExportEvent) => void): { ok: true } | { ok: false; error: string };
      /** End the export's video now (endedBy "stop"). */
      exportStop(): void;
      exportStatus(): NativeExportStatus;
      /** Test mode only: set over a background export's child's environment
       *  (its HOME); {} hands it back. */
      _backgroundExportEnvForTests?(env: Record<string, string>): void;
      /** Test mode only: the background export's child's stdin closes, as
       *  when this app quits or crashes. False with none running. */
      _closeBackgroundExportInputForTests?(): boolean;
      /** Tests: as on a platform with no headless export, or back. */
      _hideBackgroundExportForTests?(hide: boolean): void;
    };
  }
}

export {}
