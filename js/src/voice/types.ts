// Voice Notes' public types (docs/design/voice-notes.md).

/** A final word from the speech engine, ms on the session's clock. */
export interface VoiceWord {
    w: string
    t0: number
    t1: number
}

/** A node as a footnote names it. */
export interface VoiceNodeRef {
    id: string
    type: string
    label: string
}

export type VoiceActKind = "click" | "drag" | "wire" | "add" | "select" | "paint" | "move" | "circle" | "point" | "trace" | "underline" | "hover"
    /** Went to another level of the board, or another board (`place`). */
    | "open"

/** Where on a picture an act was: the part it covered, 0 to 1 of the
 *  picture's width and height from its top left (a point: x0 = x1, y0 = y1). */
export interface VoiceSpot {
    node: VoiceNodeRef
    box: { x0: number; y0: number; x1: number; y1: number }
    /** A point on the node but off its picture (its title, a control): no place on it. */
    off?: boolean
    /** The picture's own size in pixels, when the board knows it. */
    size?: { width: number; height: number }
    /** The file it came from (its path as recorded), when it came from one. */
    source?: string
    /** A video: the frame it showed at the act (null: its still poster, not playing). */
    video?: { time: number; frame: number; fps: number; playing: boolean } | null
}

/** Something the person pointed at on the board, ms on the session's clock.
 *  A press runs from `t` to `tEnd`; an instant act has tEnd == t. */
export interface VoiceAct {
    kind: VoiceActKind
    t: number
    tEnd: number
    /** The node the act is on (a click, a paint, a move, an add, a select). */
    node?: VoiceNodeRef
    /** A drag or a wire: where it started and where it was dropped. */
    from?: VoiceNodeRef
    to?: VoiceNodeRef
    /** Board points of the press and its release. */
    point?: { x: number; y: number }
    end?: { x: number; y: number }
    tool?: string
    /** A selection of several: how many beside `node`. */
    more?: number
    /** A laser's path, board points, sampled (a circle, a trace). */
    path?: { x: number; y: number }[]
    /** Each picture the act covered, and where on it. */
    spots?: VoiceSpot[]
    /** Nothing under it: the nearest node, and which side of it. */
    near?: { node: VoiceNodeRef; side: string }
    /** "open": where to, as a line says it (into "Roof", to the board "Pairs").
     *  Any other act: made in an editor over the board, the part of it ("the
     *  UV Editor"); its points are then window points. */
    place?: string
    /** In an editor: what it was on there, one line. */
    detail?: string
    /** The same, whole, for a script (a mesh's face ids). */
    data?: unknown
    /** A laser stroke over another app's window (window.ts): the window, and
     *  the box the stroke covered, 0 to 1 of it from its top left. */
    window?: { app: string; title: string; box: { x0: number; y0: number; x1: number; y1: number } }
}

/** What a press in an editor named: one line for the note, and the whole of it for the track. */
export interface VoiceSurfacePick {
    text: string
    data?: unknown
}

/** An editor open over the board (setVoiceSurface), for the acts and the
 *  track: window points in, words out. */
export interface VoiceSurface {
    /** The board node it edits. */
    node: VoiceNodeRef
    /** The editor, as "went into ..." says it. */
    name: string
    tool(): string
    /** The part of the editor under a point: "the 3D view". */
    placeAt(x: number, y: number): string
    /** What a finished press was on, asked once: a laser stroke's path, or
     *  a still press with another tool ("point"). */
    pick(kind: "point" | "circle" | "underline" | "trace", win: { x: number; y: number }[]): VoiceSurfacePick | null
    /** What a picture of the path shows. */
    rect(win: { x: number; y: number }[]): { x: number; y: number; width: number; height: number }
}

/** A pointing word and what it names. Keyed by the word's time, never its
 *  place in the text: the transcriber rewrites text, not time. */
export interface VoiceMark {
    /** The word's start, ms: the mark's identity. */
    t: number
    /** Its number in the note, the token "[n]" after its phrase. */
    n: number
    /** "this", "here", "these", "that", "there". */
    word: string
    /** What the text shows: "this one", "this here" or the word. */
    phrase: string
    act: VoiceAct | null
    /** Ms from the word to the act (negative: the act came first; 0: during it). */
    dt: number | null
    /** The node the word names: a drag's start for "this", its drop end for "here". */
    names: VoiceNodeRef | null
    /** True until the window after the word has passed (an act may still come). */
    provisional: boolean
}

export interface VoiceJoinOptions {
    /** How long before a word an act may be, ms (1500). */
    beforeMs?: number
    /** How long after, ms (3000). */
    afterMs?: number
}

/** What a poke hands an agent: a note, and where it is read. */
export interface VoicePoke {
    note: number
    /** When it was made, Date.now(). */
    at: number
    /** The board's name, and its `magerie --target` id ("" for none). */
    board: string
    target: string
}

/** A piece of the talk, for the panel: its number, its words, whom it is for
 *  ("" before any agent), and whether that agent has it yet. */
export interface VoicePiece {
    n: number
    text: string
    /** The same with what it pointed at named in it, for the panel. */
    spans: VoiceFlowSpan[]
    to: string
    /** Not handed over yet, handed over, or printed by the agent's `--read`. */
    state: "waiting" | "sent" | "read"
}

/** A run of a row's text: what was said; the name of what a "this" pointed
 *  at; words still being said; words sent; whom they went to. */
export interface VoiceFlowSpan {
    text: string
    as: "words" | "name" | "live" | "gone" | "to"
}

/** A row of the panel's text box (flow.ts). */
export interface VoiceFlowRow {
    key: string
    spans: VoiceFlowSpan[]
    /** The text its height is measured by. */
    measure: string
}

/** A note no agent has read, as its folder (`dir`) keeps it (left.ts). */
export interface VoiceLeftNote {
    dir: string
    n: number
    /** The words alone, for the panel's list. */
    words: string
    text: string
    plain: string
    /** Its board: the name, the file (`draft`: never saved, gone with the
     *  board) and the window it was made in. */
    board: string
    file: string
    draft?: boolean
    target: string
}

/** The panel's state (session.ts): closed, open with nothing recorded, the
 *  recording on (the mic only while the key is held), or the last words coming. */
export type VoicePhase = "off" | "ready" | "listening" | "stopping"

/** An agent listening through `magerie voice --listen`, under the name it gave. */
export interface VoiceAgent {
    id: string
    name: string
    /** Who it is across its `--listen` runs (each is a new id): its name in its folder. */
    key: string
    /** The Terminal session its shell runs in (MAGERIE_TERMINAL_ID), "" for none. */
    terminal: string
}

/** A press of the talk key, ms on the sound's clock: its down, its up
 *  (infinite while held), and whether Esc ended it. `cutFrom`, `cutTo`: where
 *  the engine ended its sentence for the down and the up, when it could. */
export interface VoiceHold {
    from: number
    to: number
    cancelled: boolean
    cutFrom?: number
    cutTo?: number
    /** Over another app's window: the board's strokes are none of its. */
    overWindow?: true
}

/** A stroke's times, ms; `shownTo`: when it left the screen, if not by itself. */
export interface VoiceStrokeSpan {
    t: number
    tEnd: number
    shownTo?: number
}

/** Whom a word or a stroke was for: the agent, whoever watches the recording,
 *  or nobody (Esc while the key was held). */
export type VoiceWho = "agent" | "viewers" | "cancelled"

/** A mic the engine lists (`magerie.voice.mics`). */
export type VoiceMic = ReturnType<typeof magerie.voice.mics>[number]

/** The mic the person picked, kept in the settings. */
export interface VoiceMicPick {
    id: string
    name: string
}

export interface VoiceState {
    phase: VoicePhase
    /** The talk key: held, held while nothing can be heard yet ("waiting", `getting`),
     *  or just ended with Esc ("cancelled", for a moment). */
    held: "" | "talking" | "waiting" | "cancelled"
    /** Apple's speech model is on its way to this Mac: nothing is heard until it is here. */
    getting: boolean
    /** While `getting`: this Mac has no network, and the engine waits for one. */
    offline: boolean
    /** The words being said while it is held, not final yet. */
    heldLive: string
    /** The last hold had no words and no strokes in it. */
    nothing: boolean
    /** The transcriber hung and a new talk took its place: that the last hold's words did not
     *  come, to be said again. Stays until a hold is heard. */
    lost: string
    /** The mics connected; none where the engine offers no choice. */
    mics: VoiceMic[]
    /** The one the person picked; null: the system's default. */
    mic: VoiceMicPick | null
    /** The last hold got no sound: which mic, and why if known. Stays until a
     *  hold is heard or another mic is picked. */
    silent: string
    /** The mic words last came from, as it was then; null before any. */
    micHeard: VoiceMic | null
    /** Sound comes from the mic. Held and not yet, it is still opening: what is said is lost. */
    hears: boolean
    /** The Terminal session the agent picked runs in, "" when not in one of this window's. */
    terminal: string
    /** Why Voice Notes cannot run here; "" when it can. */
    unavailable: string
    /** The words for the agent in no note yet, and a mark's token ("[1]") after its phrase. */
    text: string
    /** The words being said, not final yet, whoever they are for. */
    live: string
    marks: VoiceMark[]
    error: string
    /** Who listens now, first come first. */
    agents: VoiceAgent[]
    /** The agent the notes go to: the one picked (or a note last went to) while
     *  it listens; "working" while it works on its last note; "" when it is not
     *  listening. The first listed before any pick. */
    agent: string
    /** The agent picked, while it is off the list: working on its last note,
     *  or not listening (it left, or stopped). null while it listens, or
     *  before any pick. */
    picked: { name: string; state: "working" | "gone" } | null
    /** The panel is minimized to its bar. */
    folded: boolean
    /** The panel says that the board is recorded, and where it is kept: not yet read by this person. */
    firstTime: boolean
    /** The pieces since the panel opened, oldest first (PIECES at most). */
    pieces: VoicePiece[]
    /** Notes left unread on this board when its window closed: the person sends or deletes each. */
    left: VoiceLeftNote[]
    /** Notes waiting for the agent picked, any talk's. */
    waiting: number
    /** The agents this machine has, and whether each has the connect skill. */
    skill: VoiceSkillStatus
    /** Why the skill could not be written or removed; "" when it could. */
    skillError: string
    /** The listen command was copied. */
    listenCopied: boolean
}

/** An agent harness the connect skill is written for. */
export type VoiceSkillHarness = "claudeCode" | "codex"

/** The agents this machine has (each one's folder is there). */
export interface VoiceSkillStatus {
    agents: {
        harness: VoiceSkillHarness
        /** "Claude Code", "Codex". */
        name: string
        /** Where its copy goes, as the panel says it: ~/.claude/skills/magerie-voice. */
        dir: string
        state: VoiceSkillState
    }[]
}

/** An agent's copy of the skill. "written": by this Magerie or a newer one;
 *  "older": by an older one; "theirs": the person changed it. */
export type VoiceSkillState = "absent" | "older" | "written" | "theirs"

/** The agents whose copy was written or removed, and the first failure as the
 *  panel says it ("" for none). */
export interface VoiceSkillOutcome {
    ok: boolean
    agents: string[]
    error: string
}

/** What the board gives Voice Notes (set by app/VoiceNotesBridge). */
/** `file`: the board's file (a draft's while never saved); `doc`: which
 *  document this window shows: another one opened changes it, a save under a
 *  new name does not; `level`: the subgraph shown, the ids from the
 *  root ("" there), and its name. */
export interface VoiceBoard {
    name: string
    target: string
    windowId: string
    file?: string
    draft?: boolean
    doc?: string
    level?: string
    levelName?: string
}

export interface VoiceHost {
    /** The board's name, its `magerie --target` id ("85068/w1") and its window
     *  id ("w1"), for the poke. */
    getBoard(): VoiceBoard
    /** The view: board point = (local - x) / scale. */
    getViewport(): { x: number; y: number; scale: number } | null
    getSelection(): string[]
    getTool(): string
    /** Picks one of the board's tools, as its key does. */
    setTool?(tool: "laser" | "pointer"): void
    /** The nodes and wires on the level shown. */
    getGraph(): { nodes: { id: string; type: string; label?: string; x: number; y: number; width?: number; height?: number }[]; connections: { id: string; fromNodeId: string; toNodeId: string }[] }
    /** Each node's params now, by id: Stop diffs them against the first word's. */
    getParams(): Record<string, Record<string, unknown>>
    /** Called on each change the undo journal takes (a graph edit, a stroke). */
    subscribeEdits(listener: (kind: string) => void): () => void
    /** A node's picture: its own size in pixels and the file it came from,
     *  each when known. */
    pictureInfo?(nodeId: string): { size?: { width: number; height: number }; source?: string }
    /** A video node's frame shown now; null with no live session (its poster). */
    videoAt?(nodeId: string): { time: number; frame: number; fps: number; playing: boolean } | null
    /** Every clip with a live player on the board now (a Video's preview, a
     *  Monitor, a Render, a Timelapse): its playhead, s. */
    mediaNow?(): { node: string; time: number; duration: number; playing: boolean; fps: number }[]
    /** The clips a player plays (a Monitor's timeline), with the board node each came from. */
    mediaClips?(nodeId: string): VoiceTrackClip[]
    /** Each play, pause and seek a player is told, at once, with the time it went to. */
    subscribeMedia?(listener: (e: { node: string; kind: "play" | "pause" | "seek"; time: number }) => void): () => void
}

/** Where the pointer was at one moment: ms on the note's clock, the board
 *  point, and the node under it with the place on its picture, 0 to 1 from
 *  its top left (no u, v: on the node but off its picture). No node: the
 *  empty board. A sample holds until the next. In an editor over the board x
 *  and y are window points and no u, v. */
export interface VoiceTrackPoint {
    t: number
    x: number
    y: number
    /** The cursor went to this part of an editor ("the UV Editor"), or back to
     *  the board (""): said when it changes, it holds until the next. */
    place?: string
    node?: string
    u?: number
    v?: number
}

/** One laser press, every point of it as it moved, timed. */
export interface VoiceTrackStroke {
    /** 1, 2, ... in the order pressed. */
    id: number
    /** "underline": a flat line, mostly left to right; "line": any other open path. */
    kind: "point" | "circle" | "underline" | "line"
    t: number
    tEnd: number
    points: VoiceTrackPoint[]
    /** The picture taken at its release, a path. */
    picture?: string
    /** Drawn in an editor over the board: where, what it was on (VoiceAct). */
    place?: string
    detail?: string
    data?: unknown
    /** A circle or a line: what it went round, at twice its size, ringed (a small thing, a leaf, seen without the video). */
    zoom?: string
    /** Drawn on the window the note was made over (its points' u v are of the window). */
    window?: true
    /** What the page said was under it (the browser extension): the
     *  elements at its start, middle and end, in words. */
    under?: string[]
    /** The page it was drawn on, and the box it covered in the page's own CSS pixels. `frame`: drawn over a frame
     *  (another page in it, a game's say), where that page comes from and the box in its own CSS pixels and 0 to 1 of it. */
    page?: {
        url: string
        box: { x0: number; y0: number; x1: number; y1: number }
        frame?: { origin: string; box: { x0: number; y0: number; x1: number; y1: number }; uv: { u0: number; v0: number; u1: number; v1: number } }
    }
}

/** A change in what a clip plays: "start" is its state when the mic came on
 *  or its session opened, "stop" its session closing. `time` is its
 *  playhead then, s; while `playing` it runs at 1x until the next event. */
export interface VoiceMediaEvent {
    t: number
    node: string
    kind: "start" | "play" | "pause" | "seek" | "stop"
    time: number
    playing: boolean
}

/** A clip a node plays (a Monitor's timeline), and the node it came from. */
export interface VoiceTrackClip {
    /** The board node the clip came from (a Video, an Audio Source), when known. */
    node?: string
    kind: "video" | "audio"
    source: string
    /** Its span on the node's timeline, s, and where in the source it starts. */
    start: number
    duration: number
    in: number
    speed: number
}

/** A node the track names. */
export interface VoiceTrackNode {
    type: string
    label: string
    size?: { width: number; height: number }
    source?: string
    /** A node that plays: its frame rate, length, s, and clips (a Monitor). */
    fps?: number
    duration?: number
    clips?: VoiceTrackClip[]
}

/** A picture taken while recording, a PNG path: the board round a laser
 *  release with its path ringed, or what a mark named. */
export interface VoiceTrackPicture {
    path: string
    /** When it was taken, ms. */
    t: number
    stroke?: number
    /** The stroke's crop at twice its size, not its whole picture. */
    zoom?: true
    mark?: number
    node?: string
}

/** Everything a note recorded while the mic was on, for a script
 *  (`magerie voice --read N --track <file>`; docs/design/voice-notes.md
 *  section 10.2g). Ms on the note's clock; board points; 0 to 1 on pictures. */
export interface VoiceTrack {
    version: 1
    note: number
    board: string
    recordedAt: string
    durationMs: number
    words: VoiceWord[]
    nodes: Record<string, VoiceTrackNode>
    /** The cursor, about 20 a second while it moves. */
    cursor: VoiceTrackPoint[]
    laser: VoiceTrackStroke[]
    media: VoiceMediaEvent[]
    /** Presses and the edits they made (no cursor rests: those are `cursor`). */
    acts: VoiceAct[]
    /** Magerie's guess: each pointing word and the act it took for it. */
    marks: { n: number; word: string; t: number; act: VoiceActKind | null; node: string | null; stroke?: number }[]
    pictures: VoiceTrackPicture[]
    /** A note made over another app's window, not the board: then every
     *  point is on that window, x y its points and u v 0 to 1 of it. */
    window?: VoiceTrackWindow
}

/** The window a note was made over (docs/design/voice-notes-any-app.md). */
export interface VoiceTrackWindow {
    app: string
    /** Its app's bundle id ("com.google.Chrome"), "" when unknown. */
    bundle: string
    title: string
    /** Its size, points, when picked. */
    width: number
    height: number
    /** Its video while the mic was on: the file, the note's ms at its first
     *  frame, frames a second. None when it could not be written. */
    video?: { path: string; t0: number; fps: number }
    /** The apps that spoke over the App Link while the mic was on
     *  (docs/design/app-link.md), each with its events in a file beside. */
    apps?: VoiceTrackApp[]
    /** What the apps said was under the laser and the pointer. */
    answers?: VoiceTrackAnswer[]
}

/** An app that spoke over the App Link during a note. */
export interface VoiceTrackApp {
    id: string
    name: string
    /** A page's origin ("https://play.example.com"); "" for a local app. */
    origin: string
    version: string
    build: string
    /** Its events, one JSON a line, `t` on the note's clock (ms), `appT` its own. */
    file: string
    events: number
    /** It sent more than a note keeps: the rest were dropped. */
    full?: boolean
}

/** An app's answer to "what is under this point" (the spec's 9.1), or to "what did this stroke go round" (9.3:
 *  `why` "ring", `stroke` its id, `u v` its middle; `hits` ranked, each with its `share` and `inside`). */
export interface VoiceTrackAnswer {
    /** The note's ms it was asked at; `at` when the app answered for another moment. */
    t: number
    app: string
    /** 0 to 1 of the window. */
    u: number
    v: number
    why: "press" | "release" | "rest" | "ring"
    /** A path ask's stroke and its shape as sent. */
    stroke?: number
    shape?: "ring" | "line"
    hits?: unknown[]
    none?: true
    /** No answer within 250 ms. A path ask's hits may still follow within 2 s, and are kept. */
    late?: true
    at?: number
}

/** The App Link's listener and who is on it (link.ts). */
export interface VoiceLinkState {
    on: boolean
    port: number
    apps: { id: string; name: string; origin: string; pid: number; recording: boolean }[]
}

/** What a note keeps of a hold over another app's window (window.ts). */
export interface RecordedWindow {
    info: Omit<VoiceTrackWindow, "video">
    /** The video's start on the note's clock and its rate; null with no video. */
    video: { t0: number; fps: number } | null
    /** Puts the video at `path` (now, or once it is written). */
    keepVideo(path: string): void
    /** The App Link's apps (their events in `tmp` until the note keeps them) and answers. */
    link: { apps: (VoiceTrackApp & { tmp: string })[]; answers: VoiceTrackAnswer[] } | null
}

/** Voice Notes over another app's window (window.ts). */
export interface VoiceWindowState {
    /** Its switch is on, and it runs here. */
    on: boolean
    /** The window the talks are over, its size in points when picked. */
    picked: Omit<VoiceTrackWindow, "video"> | null
    /** What went wrong last; "" for nothing. */
    error: string
    /** The person talks over it now. */
    talking: boolean
    /** The browser extension's toolbar is in that window. */
    toolbar: boolean
}

/** One hold over another app's window as the session drives it (window.ts):
 *  its acts and its track in place of the board's, on the recording's clock. */
export interface WindowTake {
    acts(): VoiceAct[]
    track(): TrackRecording
    /** Stopped, and a still or an app's answer is still to come. */
    busy(): boolean
    /** The hold ended: the video and the apps stop, a stroke under way ends. Once. */
    stop(): void
    /** What a note keeps, on a clock that starts at `from`. */
    recorded(from: number): RecordedWindow
    /** The session is done with it: note `how` holds it, or why there is none
     *  ("" for nothing to say). What no note keeps goes. Once. */
    over(how: number | string): void
}

/** A window shot kept until its note is saved: the board as it was at the act,
 *  with the laser's loop or the pointed spot (`ring`, window points) on it, so
 *  the picture shows what the words name. */
export interface VoiceShot {
    /** The PNG, made on a worker: waits when asked for too soon. Null when nothing could be read. */
    png(): Uint8Array | null
    /** What a loop went round (or a line over) at twice its size, ringed: a window's still, for a small thing on it. */
    zoom?(): Uint8Array | null
    ring: { x: number; y: number }[]
    t: number
}

/** What a recording's track holds at Stop, the pictures still in memory. */
export interface TrackRecording {
    nodes: Record<string, VoiceTrackNode>
    cursor: VoiceTrackPoint[]
    laser: (VoiceTrackStroke & { shot?: VoiceShot })[]
    media: VoiceMediaEvent[]
}

/** The track of one listen (track.ts). */
export interface TrackRecorder {
    pointerDown(e: { x: number; y: number; containerX: number; containerY: number; button: number }): void
    pointerMove(e: { x: number; y: number; containerX: number; containerY: number; buttons: number }): void
    /** Reads every clip's playhead now (the recorder's own timer does, 20 a second). */
    sampleMedia(): void
    /** A shot of `nodeId` as it shows now, ringed at `at` (board point); for a
     *  mark. `place`: its act was in an editor (`at` a window point), whose
     *  view is shot while it is still open. */
    shotOf(nodeId: string, at?: { x: number; y: number }, place?: string): VoiceShot | null
    /** What it holds now, while it records on (a press long still is over). */
    soFar(any?: boolean): TrackRecording
    /** Lets go of what ended before `before`, ms, and frees its pictures' room. */
    forget(before: number): void
    finish(): TrackRecording
    dispose(): void
}

/** A recording as Stop has it. */
export interface RecordedVoiceNote {
    board: string
    /** The board's `magerie --target` id, for the commands the note gives ("" for none). */
    target: string
    /** Which document it was made on, and its file (VoiceBoard). */
    doc?: string
    file?: string
    draft?: boolean
    recordedAt: string
    durationMs: number
    /** The words with the marks' tokens ("this one[1]"). */
    text: string
    words: VoiceWord[]
    /** The marks the text holds. */
    marks: VoiceMark[]
    changes: string[]
    acts: VoiceAct[]
    recording: TrackRecording
    /** The picture of what each mark named, by the mark's word time, when its act took none. */
    markShots: Map<number, VoiceShot>
    /** A piece of a talk; `after`: the note it goes on from, when the person
     *  had hardly stopped between them. */
    talk?: { after?: number }
    /** Made over another app's window, not the board. */
    window?: RecordedWindow
}

/** A final from the engine: its text as shown and its timed words. */
export interface VoiceFinal {
    text: string
    /** Never changed in place: a revise brings a new one. */
    words: readonly VoiceWord[]
    /** The engine's number for it: a later "revise" with it puts the person's names in. */
    seq?: number
    /** That revise is still to come. */
    naming?: boolean
}

/** The acts of one listen (capture.ts). */
export interface ActCapture {
    /** The acts so far; a press whose release no move has shown yet is a
     *  click to its last held move. */
    snapshot(): VoiceAct[]
    /** A press is moving now: the person is drawing or dragging. */
    pressing(): boolean
    /** Sees whether another level or board is shown now. */
    follow(): void
    /** Ends a press long still, whose release no move has shown; `any`: whatever press there is. */
    settle(any?: boolean): void
    /** Lets go of the acts that ended before `before`, ms. */
    forget(before: number): void
    /** The board's pointer handlers: window points and board-local ones. */
    pointerDown(e: { x: number; y: number; containerX: number; containerY: number; button: number }): void
    pointerMove(e: { x: number; y: number; containerX: number; containerY: number; buttons: number }): void
    dispose(): void
}

/** The board's pointer as NodeGraph feeds it (its Action Bar feed), or null
 *  when it leaves: the mic button fades in near its corner. */
export interface VoicePointerFeed {
    subscribe(listener: (pointer: { x: number; y: number } | null) => void): () => void
}

export interface VoiceNotesPanelProps {
    pointerFeed?: VoicePointerFeed
    /** From the window's bottom edge, points. */
    bottomInset?: number
    /** Over an open Mesh, Scene or Effect editor, which covers the board: the
     *  panel while it is open, no mic button; the board's own steps aside. */
    overEditor?: boolean
    /** The interface is hidden (Tab): nothing but the bar, and only while the mic is on. */
    chromeHidden?: boolean
}
