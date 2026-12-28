
import type { CMD } from "./app-commands"
/**
 * Command System Types
 *
 * Commands back shortcuts and menus. Undo/redo is not here:
 * it lives in ActionLog (js/src/actions).
 */

export type CommandId = string

/** Extended by each app's context (AppCommandContext). */
export interface CommandContext {
    timestamp?: number
}

export interface CommandResult {
    success: boolean
    error?: string
    /** With success false: not a failure, the command had nothing to do
     *  (graph.cancel with nothing in flight). Its key passes on. */
    declined?: boolean
    data?: unknown
}

/**
 * `undo`, `redo`, `canMerge` and `merge` stay on the type, but nothing calls
 * them: undo and merging live in ActionLog.
 */
export interface Command<TContext extends CommandContext = CommandContext> {
    readonly id: CommandId

    /** The registry key; also what a serialized command is rebuilt from. */
    readonly type: string

    readonly label: string

    execute(context: TContext): CommandResult

    undo(context: TContext): CommandResult

    /** Defaults to execute(). */
    redo?(context: TContext): CommandResult

    canMerge?(other: Command<TContext>): boolean

    merge?(other: Command<TContext>): Command<TContext>

    toJSON?(): CommandJSON
}

export interface CommandJSON {
    type: string
    id: CommandId
    label: string
    payload: Record<string, unknown>
    timestamp: number
}

export type CommandFactory<TContext extends CommandContext = CommandContext> = (
    json: CommandJSON
) => Command<TContext>

/** Both fields are no-ops: merging and grouping live in ActionLog. */
export interface ExecuteOptions {
    /**
     * @deprecated No effect. Merging now happens at the ActionLog layer.
     */
    tryMerge?: boolean

    /**
     * @deprecated No effect. Grouping now happens at the ActionLog layer
     * (graph snapshots) or the action's own caller (paint strokes).
     */
    groupId?: string
}

/** One key of a KeyTable: a bound command in the one registry. */
export interface KeyDeclaration {
    /** The command type, "<prefix>.<action>": the user's remap is stored
     *  under it. */
    command: string
    /** The default chord, as "Shift+N". */
    chord: string
    /** The chord on Windows, when it is not `chord` with Ctrl for Cmd. */
    chordWindows?: string
    /** More chords it runs on, for a fixed key (Backspace beside Delete). */
    alsoChords?: string[]
    label: string
    /** False skips the held key's repeats, for a key that adds or toggles.
     *  Default true. */
    repeat?: boolean
    /** False runs it on one live handler only, not on each. Default true for
     *  a node key, false in a table that names its `scopes`. */
    fanOut?: boolean
    /** Not remappable: shown read-only, as Escape and Delete. */
    fixed?: boolean
    /** A Space tap on the board (press and release, no pan) runs it too:
     *  the play key of an animation node. */
    spaceTap?: boolean
    /** Its scopes, when not its table's. */
    scopes?: CommandScope[]
}

/** A table of keys kept data-only in a `keys.ts` (type imports only): the
 *  registry, the Shortcuts page and the Handbook's keys tables
 *  (scripts/gen-handbook-keys.mjs) all read it. */
export interface KeyTable {
    /** The Shortcuts page group, and the Handbook table's heading unless
     *  `heading` names one. A node's group is "<name>, while selected". */
    name: string
    heading?: string
    /** The keys' scopes. A node's table leaves it out: its keys live in
     *  node:<type>. */
    scopes?: CommandScope[]
    /** The Handbook section its table goes in: "node" ("While a node is
     *  selected", the default), "members" ("Frame members"), "selection"
     *  ("Selection"), "mesh" ("The 3D editor"), "scene" ("The Scene
     *  editor") or "effect" ("The Effect editor"). */
    handbook?: "node" | "members" | "selection" | "mesh" | "scene" | "effect"
    keys: KeyDeclaration[]
}

/** A key scope (hotkeys review 6.1). A key walks the pushed scopes top-down,
 *  ranked by kind whatever the push order: text, overlay:*, edit:*, members,
 *  node:<type>, board, app; within a kind the newest push is on top. Named
 *  here because keybindings imports commands; keybindings calls it ScopeId. */
export type CommandScope =
    | "text"
    | `overlay:${string}`
    | `edit:${string}`
    | "members"
    | `node:${string}`
    | "board"
    | "app"

export interface CommandRegistration<TContext extends CommandContext = CommandContext> {
    type: string

    factory: CommandFactory<TContext>

    /** Without one, the Keyboard Shortcuts page does not list the command. */
    label?: string

    shortcut?: string

    /**
     * A shortcut the native OS menu owns (macOS NSDocument: New / Open /
     * Save / Save As / Close), shown READ-ONLY in the keybindings UI so these
     * commands display their real chord instead of "Not set". Unlike
     * `shortcut` it is NOT registered as a JS keybinding (the native menu
     * handles the keypress) and cannot be rebound in-app.
     */
    systemShortcut?: string

    /**
     * Hide from the Keyboard Shortcuts page; the keybinding still works. For
     * fixed keys whose behaviour is split by context and so cannot be rebound
     * coherently: Delete / Backspace deletes selected nodes OR the lasso
     * selection, and the lasso half is a separate hardcoded handler.
     */
    hiddenFromShortcuts?: boolean

    icon?: string

    category?: string

    /** More words the Omni menu finds the command by, beside its label and
     *  category ("report a bug" finds Send Feedback…). Matched like a
     *  node's search aliases, never above a label match. */
    keywords?: readonly string[]

    /** A short note beside the label on the Shortcuts page: an extension's
     *  command names its extension there. */
    detail?: string

    /** Where the shortcut lives in the key walk. Default `app`. */
    scope?: CommandScope

    /** A command that lives in several scopes, `scope` first: one row and
     *  one remap, its chord taken in each. A bound one (a Frame tool key:
     *  the Frame selected, its members, its points open) has its handlers
     *  live while any is pushed, ranked by the highest; any other runs from
     *  the nearest one pushed (the brush size keys: the board and the 3D
     *  editor). Read through `commandScopes`. */
    scopes?: CommandScope[]

    /** More chords a fixed bound command runs on (Backspace beside Delete).
     *  Shown beside `shortcut`; never remapped. */
    alsoShortcuts?: string[]

    /**
     * The key runs the handlers components bind with `useCommandHandler`
     * (a node key, on each selected node of its type), not `factory`. Its
     * chord is one per scope, so it may share a chord with a command of
     * another scope: the walk picks by scope.
     */
    bound?: boolean

    /** A bound command: false runs only the first live handler, true (the
     *  default) every live one, as one undo step. */
    fanOut?: boolean

    /** Listed on the Shortcuts page read-only: a key that cannot be
     *  rebound, as Escape and Delete. */
    fixed?: boolean

    /** False skips the held key's repeats, for a key that toggles or
     *  switches tools. Default true. */
    repeat?: boolean

    /** Omit = always enabled. */
    enabled?: (ctx: TContext) => boolean

    /** The OS menu's item only: grey while false, though the key still runs
     *  the command (Undo's key also takes back a stroke that never reached
     *  history). Omit = as `enabled`. */
    menuEnabled?: (ctx: TContext) => boolean
}

/** Supplied by the app shell. Every field is optional: graph operations, for
 *  one, exist only while a graph is active, and a missing callback makes its
 *  command fail quietly. */
export interface AppCommandContext extends CommandContext {
    newDocument?: () => void
    openDocument?: () => void
    closeActiveTab?: () => void
    /** The About dialog, where Check for Updates lives. */
    showAbout?: () => void
    /** Open…, its picker at the User Library folder. */
    openUserLibrary?: () => void
    /** A .mage file picked, added to the board as a Subgraph. */
    importAsSubgraph?: () => void
    saveDocument?: () => void
    saveDocumentAs?: () => void
    /** Show in Finder (Explorer): the board's .mage selected in its folder;
     *  absent while the board is untitled. */
    showDocumentInFolder?: () => void
    /** Opens the Settings page (Cmd+,). */
    openSettings?: () => void
    /** Connect / Disconnect Claude Code or Codex: its Settings > Integrations
     *  switch, and its card (js/src/app/AgentConnect.tsx). */
    connectAgent?: (action: "connect" | "disconnect", agent: "claudeCode" | "codex") => void
    /** Removes the magerie command links Magerie made on PATH, and says so in
     *  a card (js/src/app/AgentConnect.tsx). Connect does the install. */
    removeCommandLine?: () => void
    /** Opens the feedback card for the person to write. */
    sendFeedback?: () => void

    graphUndo?: () => void
    graphRedo?: () => void
    /** What the app's history holds now, for the menu's Undo and Redo. */
    graphUndoState?: () => { canUndo: boolean; canRedo: boolean }
    graphDelete?: () => void
    graphSelectAll?: () => void
    graphCopy?: () => void
    graphCut?: () => void
    graphPaste?: () => void
    graphPasteAsText?: () => void
    graphZoomToFit?: () => void
    /** False when nothing was cancelled: the key passes on. */
    graphCancel?: () => boolean
    graphToggleMinimal?: () => void
    /** #703 */
    graphToggleShowHidden?: () => void
    /** The "rulersVisible" setting; a Frame's guides show with the rulers. */
    graphToggleRulers?: () => void
    /** The "pixelGridVisible" setting. */
    graphTogglePixelGrid?: () => void
    /** Draws every Webpage node on the board again (#1089). */
    graphRefreshWebpages?: () => void
    /** #848 */
    toggleHideUI?: () => void

    graphRenameSelected?: () => void
    graphConvertToSubgraph?: () => void
    graphExportOpenPorts?: () => void
    /** A no-op without a live, invertible lasso. */
    invertLassoSelection?: () => void
    /** For the one selected Image node; a no-op otherwise. */
    toggleNodeHistory?: () => void

    setToolSelect?: () => void
    setToolBrush?: () => void
    setToolErase?: () => void
    setToolSmudge?: () => void
    setToolClone?: () => void
    setToolHeal?: () => void
    setToolSpot?: () => void
    setToolPen?: () => void
    setToolLaser?: () => void
    setToolLasso?: () => void
    setToolPath?: () => void
    setToolRect?: () => void
    setToolEllipse?: () => void
    setToolPolygon?: () => void
    setToolStar?: () => void
    setToolPenPath?: () => void
    setToolLine?: () => void
    setToolArrow?: () => void
    setToolText?: () => void
    /** A no-op unless the lasso tool is active AND a selection exists. */
    toggleLassoTransform?: () => void
    eyedropper?: () => void
    toggleColorPicker?: () => void

    brushSizeUp?: () => void
    brushSizeDown?: () => void

    // Action Bar slot N (0-9) of the active graph (#256), through the
    // GraphCommandBridge. buildActionBarCommands() makes the 40 commands.
    recallActionBarSlot?: (index: number) => void
    assignActionBarSlot?: (index: number) => void
    addToActionBarSlot?: (index: number) => void
    bindCommandSlot?: (index: number) => void

    graphOpenOmniNodes?: () => void
    /** The Library panel (brushes, images, subgraphs). */
    graphOpenLibrary?: () => void

    // For the `enabled` checks.
    hasNodeSelection?: boolean
    /** Frame members or groups: Cmd+C / Cmd+X copy them (#1008). */
    hasMemberSelection?: boolean
    /** Nodes, wires or strokes selected: what Delete removes. */
    hasDeletableSelection?: boolean
    /** Enables Cmd+C / Cmd+X (to the pixel clipboard) with no node
     *  selected. */
    hasLassoSelection?: boolean
    /** At least one brush is loaded (MAL, the user library or the document).
     *  Gates every brush-using tool command. */
    hasAnyBrushPreset?: boolean

    imageZoomToFit?: () => void
    imageFitRatio?: () => void
    imageRealSize?: () => void

    /** The selected Frame members (frame-snap): Figma's Alt keys. The modes
     *  spell out frame-snap's AlignMode / DistributeAxis: commands sit below
     *  the features tier, and App assigns the bridge's typed functions here,
     *  so tsc catches any drift. */
    alignMembers?: (mode: "left" | "hcenter" | "right" | "top" | "vcenter" | "bottom") => void
    distributeMembers?: (axis: "horizontal" | "vertical") => void
    tidyMembers?: () => void
}

export type CommandType = (typeof CMD)[keyof typeof CMD]

/** A command the Omni menu offers to a search (`findableCommands`). */
export interface FindableCommand {
    type: string
    label: string
    category?: string
    keywords: readonly string[]
    /** The native menu's chord, for a command with no key of its own. */
    systemShortcut?: string
    /** As the OS menu greys it: `enabled`, then `menuEnabled`. */
    enabled: boolean
}
