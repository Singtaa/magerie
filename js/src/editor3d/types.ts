// The 3D editors' shared pieces (README.md): their public types.

import type { ReactNode } from "react"
import type { VoiceNodeRef, VoiceSurfacePick } from "../voice"

/** One row's thing: a mesh's part, a scene's node. */
export interface HierarchyItem {
    /** Stable across edits (a part's number, a node's id), as text. */
    key: string
    name: string
    /** Its folder path, "Body/Arms"; "" at the top. */
    folder: string
    /** The count column, short: "812", "12.4k", "1,240". */
    count: string
    /** A second column, quiet (a part's variant, a set's sources); absent or "" for none. */
    detail?: string
    /** A short mark before the count, in a Keycap (a part's material slot, "2"); absent for none. */
    mark?: string
    /** The mark's words where the row has room for them beside the whole
     *  name (a slot's name, "hair"); `mark` where it has not. */
    markName?: string
    /** The mark's tooltip (the slot's name). */
    markTooltip?: string
    /** The mark's fill (a slot's swatch, "#rrggbb", light enough for textInverse on it); absent: the Keycap's own. */
    markColor?: string
}

export type HierarchyRow =
    | { kind: "folder"; folder: string; name: string; depth: number; items: HierarchyItem[]; folded: boolean }
    | { kind: "item"; item: HierarchyItem; depth: number }

/** A selection's reach over a row's items: "all" lights the row, "some" faintly. */
export type HierarchyLit = "all" | "some" | "none"

/** What a drag in the list moves: every item's order after it, each moved
 *  item's new folder, and a moved folder's path (its folds follow). */
export interface HierarchyMove {
    order: string[]
    set: Array<{ key: string; folder: string }>
    folder?: { from: string; to: string }
}

/** What the panel reports. `eye` is one change, whether a click, a drag down
 *  the eyes (every row it crossed) or an Alt-click solo: one undo step. A
 *  `rename` or `move` the caller refuses returns false, and folds stay. */
export type HierarchyAction =
    | { type: "select"; row: HierarchyRow; keys: string[]; shift: boolean }
    | { type: "hover"; row: HierarchyRow; on: boolean }
    | { type: "eye"; set: Array<{ key: string; shown: boolean }> }
    | { type: "lock"; row: HierarchyRow; keys: string[] }
    | { type: "rename"; row: HierarchyRow; name: string }
    | { type: "menu"; row: HierarchyRow; x: number; y: number }
    | { type: "move"; move: HierarchyMove }

export interface HierarchyPanelProps {
    /** The header's title: "Hierarchy". */
    title: string
    /** The items in their order; their folders make the tree. */
    items: readonly HierarchyItem[]
    /** Whether an item shows now (the panel draws a paint drag's pending state over it). */
    shown: (key: string) => boolean
    /** How much of an item the selection holds. */
    lit: (key: string) => HierarchyLit
    /** Whether an item is locked; absent: no lock column. */
    locked?: (key: string) => boolean
    /** Look only: no rename, reorder, lock or row menu. Eyes, select,
     *  hover, search and fold still work. */
    readOnly?: boolean
    /** False: no eye column, and the header counts the items ("4 parts")
     *  instead of the shown ones. Default true. */
    eyes?: boolean
    onAction: (action: HierarchyAction) => boolean | void
    /** The shell's test ids: `${testID}-panel`, `-title`, `-shown`,
     *  `-search`, `-rows`, `-list`, `-none`, `-no-match`. */
    testID: string
    /** The rows' test ids: `${rowTestID}-${itemWord}-<key>`,
     *  `${rowTestID}-${itemWord}-eye-<key>`, `${rowTestID}-group-<folder>`, ... */
    rowTestID: string
    itemWord: string
    /** Folds are kept under this key while the app runs (a mesh's id). */
    foldMemory?: string
    /** Opens a row's rename (its hierarchyRowKey); bump seq to open it again. */
    renameRequest?: { key: string; seq: number } | null
    /** Shown when there are no items. */
    emptyText: string
    /** Shown when a search matches none. */
    noMatchText: string
    searchPlaceholder: string
    /** Below the rows behind a line, above the footer: the selected item's
     *  inspector. Its height is its own; the rows take what is left. */
    detail?: ReactNode
    /** Below the rows behind a line: the editor's buttons. */
    footer?: ReactNode
}

/** A footer button of the Hierarchy panel. */
export interface HierarchyBarButtonProps {
    testID: string
    icon: string
    /** Its tooltip's id (tooltip/registry.ts). */
    tooltip: string
    /** Gets the button's top left, for a menu opening upward from it. */
    onPress: (at: { x: number; y: number }) => void
    disabled?: boolean
}

export interface HierarchyDockProps {
    testID: string
    /** From the editor's top: its title bar and a gap. */
    top: number
    children: ReactNode
}

/** Where the View menu turns a view: an axis disc of the view cube, or the
 *  cube itself (the flat view on or off). */
export type ViewTurnTo = "x" | "y" | "z" | "cube"

/** A 3D view the View menu can turn (the native mesh view is one). */
export interface ViewTurner {
    turnTo(to: ViewTurnTo): unknown
}

/** What an editor tells Voice Notes of itself (useVoiceSurface). */
export interface VoiceSurfaceOptions {
    node: VoiceNodeRef
    /** What the editor calls itself: "the Mesh editor". */
    name: string
    /** The tool in hand; "laser" is the laser. */
    tool: string
    /** Its views, a later one over an earlier, each with the note's words for it. */
    panes: ReadonlyArray<{ testID: string; place: string }>
    /** What a stroke on a pane is on; none: the note has its picture alone. */
    pick?: (pane: string, kind: string, win: readonly { x: number; y: number }[]) => VoiceSurfacePick | null
}
