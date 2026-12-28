// Action Bar: public type surface (shape file).
//
// The Action Bar is a per-graph 10-slot hotkey bar pinned to the
// bottom-center of the board. Each slot holds one of six heterogeneous
// payloads, recalled with a bare number key (1..9, 0):
//
//   - nodeGroup: a saved node selection; recall focuses/frames it.
//   - color: a paint color; recall sets the active paint tool's color.
//   - lasso: a lasso selection; recall restores it + switches to Lasso.
//   - brush: a brush; recall picks it for the active brush tool.
//   - command: a command with its params (Action Bar 2); recall replays it.
//   - tool: a tool with its brush and colour (Action Bar 2).
//
// Each kind of editor (3D, Skeleton, Scene) has its own bar too, in
// DocumentWorkspace.viewBars (viewBarStore.ts).
//
// Data is persisted PER GRAPH: the Main Board's bar lives in
// DocumentWorkspace; each subgraph's bar lives in its SubgraphInternalGraph
// sidecar. See ./README.md and #256 for the full design.
//
// Types only; the slot helpers live in slots.ts. The persisted slot shapes
// are the document's (document/types.ts) and re-exported here.

// The persisted slot shapes are the document's (document/types.ts, #926 A3).
import type { NodeGroupSlot, ColorSlot, LassoSlot, BrushSlot, BrushSlotSnapshot, ActionBarSlot, ActionBarData, ActionBarView, CommandView, ReplayableCommand, ToolSlot, DocumentWorkspace } from "../document"
import type { Action, ActionLog } from "../actions"
import type { PointerEvent } from "../styles"
export type { NodeGroupSlot, ColorSlot, LassoSlot, BrushSlot, BrushSlotSnapshot, ActionBarSlot, ActionBarData, ActionBarView, CommandView, CommandNeeds, ReplayableCommand, CommandSlot, ToolSlot } from "../document"

export type ActionBarSlotKind = ActionBarSlot["kind"]

/** A world-space rectangle (a node box or a stroke bounds) in a slot view. */
export interface SlotRect {
    x: number
    y: number
    width: number
    height: number
}

/**
 * What a node-group chip draws, computed from the LIVE board by whoever owns
 * it (NodeGraph, via `nodeGroupView`), never from the stored ids alone: a
 * deleted member drops out of the count, the silhouette and the tooltip.
 */
export interface NodeGroupSlotView {
    /** Live nodes + connections + strokes. 0 = every member is gone. */
    liveCount: number
    nodeCount: number
    connectionCount: number
    strokeCount: number
    /** World-space boxes of the live nodes and strokes, for the silhouette. */
    rects: ReadonlyArray<SlotRect>
    /** Labels of the live nodes, in board order, for the tooltip. */
    labels: ReadonlyArray<string>
}

/** A node as far as a slot view cares. */
export interface SlotViewNode {
    id: string
    x: number
    y: number
    width?: number
    height?: number
    label?: string
}

/** A pen stroke as far as a slot view cares. */
export interface SlotViewStroke {
    id: string
    points: ReadonlyArray<{ x: number; y: number }>
}

/** A pointer position over the board, in screen points, or null when the
 *  pointer has left the board. */
/** `pressed`: a button is down (a drag): the bar does not rise under it. */
export type ActionBarPointer = { x: number; y: number; pressed?: boolean } | null

/** Where the pointer is over the board: the bar shows only while it is near. */
export interface ActionBarPointerFeed {
    subscribe(listener: (pointer: ActionBarPointer) => void): () => void
}

/** The feed with its writer, held by the board's owner. */
export interface ActionBarPointerSource extends ActionBarPointerFeed {
    emit(pointer: ActionBarPointer): void
}

/** What `createViewBarStore` needs: an editor's view and the document. */
export interface ViewBarStoreOptions {
    view: ActionBarView
    /** The open document's workspace, read at each call (a document switch
     *  changes it under the store). */
    getWorkspace: () => DocumentWorkspace | undefined
    /** Writes the workspace back (`DocumentHandle.updateWorkspace`) and marks
     *  the document dirty. */
    setWorkspace: (workspace: DocumentWorkspace) => void
    /** The log each edit is a step in, or a getter for the open document's
     *  (null: the edit is written with no step). */
    actionLog: ActionLog | (() => ActionLog | null)
}

export interface ViewBarStore {
    readonly view: ActionBarView
    /** The log its edits are steps in, now (null: none). */
    log(): ActionLog | null
    get(): ActionBarData
    slot(index: number): ActionBarSlot | null
    /** Puts `value` in the slot (null clears it) as one undo step labelled
     *  `label`. No step when nothing changes. */
    setSlot(index: number, value: ActionBarSlot | null, label: string): void
    subscribe(listener: (bar: ActionBarData) => void): () => void
}

/** A press on the bar, for the flash and the peek: `token` bumps on every
 *  one. `index` is the slot (-1: none, a refused bind). `refusal` is why it
 *  did nothing, shown above the bar while it peeks. */
export interface ActionBarTrigger {
    index: number
    token: number
    refusal?: string
}

/** Whoever holds the paint tools (the App): what a tool slot captures and
 *  what recalling one does. */
export interface ToolSlotHost {
    /** The paint tool in hand with its brush and colour; null off the paint tools. */
    capture(): ToolSlot | null
    /** Pick the slot's tool, then load its brush and colour into it. */
    recall(slot: ToolSlot): void
}

/** The commands run on one ActionLog (commandMemory.ts). */
export interface CommandMemory {
    /** `command` made `action` (null: it made no step, so it is not noted). */
    note(command: ReplayableCommand, action: Action | null): void
    /** The newest command of `view` whose step is still applied. */
    last(view: CommandView): ReplayableCommand | null
}

/** The bar keys of the editor up now (digit, Cmd+, Shift+, Cmd+Alt+digit):
 *  the app runs the Action Bar's commands on these over the board's while an
 *  editor's bar is open. */
export interface ViewBarKeys {
    recall(index: number): void
    assign(index: number): void
    add(index: number): void
    bind(index: number): void
    /** False while the view takes the keys itself (a number typed into a
     *  live op): the bar keys pass to it. */
    live(): boolean
}

/** What an editor gives `useViewBar`. */
export interface UseViewBarOptions {
    /** The editor's bar in the document; null with no document. */
    store: ViewBarStore | null
    /** The log the editor's edits are steps in; the store's by default. */
    getLog?: () => ActionLog | null
    /** Runs one of the view's commands on what is selected now. */
    replay(command: ReplayableCommand): { ok: boolean; refusal: string }
    /** A command of the view the refusal names ("Extrude"); absent for a
     *  view with no commands yet, which says so. */
    example?: string
    /** The view as a person names it, for that refusal: "The Skeleton editor". */
    name: string
    /** After a stroke, Cmd+Alt+digit binds the tool in hand. Absent: it never does. */
    toolSlots?: ToolSlotHost
    /** Cmd+digit: what to keep (in the 3D editors, the tool in hand); null
     *  with nothing to keep, which says so. */
    capture?: () => ActionBarSlot | null
    /** What Cmd+digit says with nothing to keep; by default "Pick a tool". */
    nothingToKeep?: string
    /** A slot of a kind the bar does not run itself (a selection). */
    recallOther?: (slot: ActionBarSlot) => void
    /** Called with the keys on mount and null on unmount. */
    onKeys?: (keys: ViewBarKeys | null) => void
    /** False while the view takes the digits itself; always live by default. */
    live?: () => boolean
}

export interface EditorBarPointerOptions {
    /** The editor's root testID: its rect is the editor's. */
    rootID: string
    /** The bar's testID root. */
    barID: string
    /** How far in from the editor's left edge the low-left readouts reach:
     *  a raised bar whose left end comes nearer covers them. */
    lowLeftWidth: number
}

/** An editor bar's pointer: the root's handlers that feed it, where the
 *  pointer last was, and how far up the raised bar reaches. */
export interface EditorBarPointer {
    feed: ActionBarPointerFeed
    onPointerMoveCapture: (e: PointerEvent) => void
    onPointerLeave: () => void
    /** The pointer's last place over the editor (the middle before any move). */
    pointer: () => { x: number; y: number }
    /** For the bar's `onUpChange`. */
    onUpChange: (up: boolean) => void
    /** How far up from the editor's bottom the raised bar comes in a narrow
     *  editor; null while it leaves the low left alone. */
    reach: number | null
}

/** An editor's bar: what `ActionBar` draws and what its keys do. */
export interface ViewBar {
    data: ActionBarData
    triggered: ActionBarTrigger | null
    assigned: { index: number; token: number } | null
    keys: ViewBarKeys
    clear(index: number): void
}

/** A slot's commands its view does not run itself (an extension's,
 *  docs/develop-your-own-tool.md Part 8), run by the App instead: provided
 *  above the board with `SlotCommandsProvider`. */
export interface SlotCommandHost {
    /** Runs `command` again as its slot does; null when it is not one of these. */
    replay(command: ReplayableCommand): { ok: boolean; refusal: string } | null
    /** Why `command` cannot run now (its extension is gone or broken), or
     *  null; its cell dims while it says so. */
    unavailable(command: ReplayableCommand): string | null
}
